package com.ingoau.ham.data

import android.security.keystore.UserNotAuthenticatedException
import com.ingoau.ham.hca.HcaApi
import com.ingoau.ham.hca.ProfileInput
import com.ingoau.ham.hca.ProfileOutcome
import com.ingoau.ham.hca.SaveOutcome
import com.ingoau.ham.net.AccountCookieJar
import com.ingoau.ham.net.StoredCookie
import com.ingoau.ham.slack.SlackOutcome
import com.ingoau.ham.slack.SlackProfileApi
import com.ingoau.ham.slack.SlackRead
import com.ingoau.ham.sync.Conflict
import com.ingoau.ham.sync.DesktopException
import com.ingoau.ham.sync.OutboxField
import com.ingoau.ham.sync.Pairing
import com.ingoau.ham.sync.PairingLink
import com.ingoau.ham.sync.RemoteAccount
import com.ingoau.ham.sync.SyncReply
import com.ingoau.ham.sync.SyncRequest
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonPrimitive
import java.time.Instant
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap

sealed interface Phase {
    /** The device has no screen lock, so the store's key can't exist. */
    data object NoScreenLock : Phase

    /** [firstRun]: there's no store yet. [broken]: the store can't be opened and must be reset. */
    data class Locked(val firstRun: Boolean, val error: String? = null, val broken: Boolean = false) : Phase
    data object Unpaired : Phase
    data object Ready : Phase
}

sealed interface SyncProblem {
    data object Offline : SyncProblem
    data object DesktopLocked : SyncProblem
    data object Unpaired : SyncProblem
    data class Failed(val message: String) : SyncProblem
}

data class SyncState(val running: Boolean = false, val problem: SyncProblem? = null)

/** A save to Hack Club Auth or Slack, run in the repository's scope so leaving the screen doesn't stop it. */
sealed interface SaveState<out T> {
    data object Running : SaveState<Nothing>
    data class Done<T>(val outcome: T) : SaveState<T>
}

sealed interface PairState {
    data object Idle : PairState
    data class Waiting(val desktopName: String) : PairState
    data class Failed(val message: String) : PairState
    data class Done(val desktopName: String) : PairState
}

/**
 * The app's state while it runs: the decrypted store, sync with the desktop, and the per-account
 * cookie jars and clients. Everything is dropped when the app locks.
 */
class HamRepository(
    val services: Services,
    private val scope: CoroutineScope,
    private val now: () -> Long = System::currentTimeMillis,
    private val io: CoroutineDispatcher = Dispatchers.IO,
) {
    private val _data = MutableStateFlow<StoreData?>(null)
    val data: StateFlow<StoreData?> = _data.asStateFlow()

    private val _phase = MutableStateFlow(initialPhase())
    val phase: StateFlow<Phase> = _phase.asStateFlow()

    private val _sync = MutableStateFlow(SyncState())
    val sync: StateFlow<SyncState> = _sync.asStateFlow()

    private val _pair = MutableStateFlow<PairState>(PairState.Idle)
    val pair: StateFlow<PairState> = _pair.asStateFlow()

    private val _hcaSaves = MutableStateFlow<Map<String, SaveState<SaveOutcome>>>(emptyMap())
    val hcaSaves: StateFlow<Map<String, SaveState<SaveOutcome>>> = _hcaSaves.asStateFlow()

    private val _slackSaves = MutableStateFlow<Map<String, SaveState<SlackOutcome>>>(emptyMap())
    val slackSaves: StateFlow<Map<String, SaveState<SlackOutcome>>> = _slackSaves.asStateFlow()

    private var session: StoreSession? = null
    private val jars = ConcurrentHashMap<String, AccountCookieJar>()
    private val hcaClients = ConcurrentHashMap<String, HcaApi>()
    private val slackClients = ConcurrentHashMap<String, SlackProfileApi>()
    private val syncMutex = Mutex()
    private val writeMutex = Mutex()
    @Volatile private var inFlight: Set<String> = emptySet()
    private val retouched = ConcurrentHashMap.newKeySet<String>()
    @Volatile private var syncing = false
    private val writes = Channel<Unit>(Channel.CONFLATED)

    // Sync scheduling, guarded by syncLock: a pending delay can be moved, a running sync is never
    // cancelled (its reply says which edits the desktop applied), and a request while one runs
    // runs exactly one more after it.
    private val syncLock = Any()
    private var delayJob: Job? = null
    private var runJob: Job? = null
    private var running = false
    private var again = false

    /** Guards swapping the in-memory session, so a late lock can't clear a newer unlock. */
    private val memoryLock = Any()
    @Volatile private var generation = 0L

    init {
        scope.launch(io) { for (unit in writes) writeNow() }
    }

    private fun initialPhase(): Phase = when {
        !services.deviceSecure() -> Phase.NoScreenLock
        else -> Phase.Locked(firstRun = !services.store.exists())
    }

    /** Check the screen lock again (after the user comes back from Settings). */
    fun recheck() {
        if (_phase.value is Phase.NoScreenLock || (_phase.value is Phase.Locked && !services.deviceSecure())) _phase.value = initialPhase()
    }

    // --- store ---------------------------------------------------------------------------------

    /** Open (or on first run, create) the store. Call right after the user authenticated. */
    fun unlock() {
        val store = services.store
        try {
            val (s, opened) = if (store.exists()) store.open() else store.create()
            val d = synchronized(memoryLock) {
                generation++
                val kept = _data.value
                if (session != null && kept != null) {
                    // Locked a moment ago and not cleared yet: memory is newer than the file.
                    s.close()
                    kept
                } else {
                    session = s
                    _data.value = opened
                    opened
                }
            }
            _phase.value = if (d.pairing == null) Phase.Unpaired else Phase.Ready
            if (d.pairing != null) syncSoon()
        } catch (e: UserNotAuthenticatedException) {
            _phase.value = Phase.Locked(firstRun = !store.exists(), error = "Try again")
        } catch (e: StoreUnreadable) {
            _phase.value = Phase.Locked(firstRun = false, error = e.message, broken = true)
        } catch (e: Exception) {
            _phase.value = Phase.Locked(firstRun = !store.exists(), error = e.message ?: "Couldn't unlock")
        }
    }

    /** Drop everything from memory. A running sync and pending writes finish first. */
    fun lock() {
        if (_data.value == null && _phase.value !is Phase.Ready && _phase.value !is Phase.Unpaired) return
        val syncRun = synchronized(syncLock) {
            delayJob?.cancel()
            again = false
            runJob
        }
        val gen = generation
        _phase.value = initialPhase()
        scope.launch(io) {
            syncRun?.join()
            writeNow()
            writeMutex.withLock {
                synchronized(memoryLock) {
                    if (generation == gen) {
                        clearMemory()
                        generation++
                    }
                }
            }
        }
    }

    private fun clearMemory() {
        _data.value = null
        session?.close()
        session = null
        jars.clear()
        hcaClients.clear()
        slackClients.values.forEach { it.reset() }
        slackClients.clear()
        _sync.value = SyncState()
        _pair.value = PairState.Idle
        _hcaSaves.value = emptyMap()
        _slackSaves.value = emptyMap()
    }

    /** Delete the store and its key, and start over. */
    fun reset() {
        synchronized(syncLock) {
            delayJob?.cancel()
            runJob?.cancel()
            again = false
        }
        synchronized(memoryLock) { generation++ }
        scope.launch(io) {
            // No save can slip in between: it would write the file back without its key.
            writeMutex.withLock {
                synchronized(memoryLock) { clearMemory() }
                services.store.wipe()
            }
            _phase.value = initialPhase()
        }
    }

    fun unpair() = reset()

    private fun update(fn: (StoreData) -> StoreData) {
        _data.update { d -> d?.let(fn) }
        writes.trySend(Unit)
    }

    private suspend fun writeNow() = writeMutex.withLock {
        val s = session ?: return@withLock
        val d = _data.value ?: return@withLock
        runCatching { withContext(io) { services.store.save(s, d) } }
    }

    // --- pairing -------------------------------------------------------------------------------

    fun pair(link: PairingLink) {
        if (_pair.value is PairState.Waiting) return
        _pair.value = PairState.Waiting(link.desktopName)
        scope.launch {
            try {
                val reply = services.desktop.pair(link, services.deviceName)
                val pairing = Pairing(reply.deviceId, reply.deviceToken, reply.desktopName, link.pin, link.hosts, link.port)
                update { StoreData(pairing = pairing) }
                writeNow()
                _pair.value = PairState.Done(reply.desktopName)
                sync()
            } catch (e: DesktopException.Http) {
                _pair.value = PairState.Failed(
                    when (e.code) {
                        "declined" -> "Declined on the desktop"
                        "expired" -> "Code expired"
                        "busy" -> "Another pairing is waiting"
                        "unavailable" -> "HAM can't pair right now"
                        "locked" -> "Unlock HAM on the desktop"
                        else -> e.message ?: "Pairing failed"
                    },
                )
            } catch (e: DesktopException.Unreachable) {
                _pair.value = PairState.Failed("Can't reach the desktop")
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                _pair.value = PairState.Failed(e.message ?: "Pairing failed")
            }
        }
    }

    fun resetPairState() {
        _pair.value = PairState.Idle
    }

    /** Leave the "Paired" screen. */
    fun finishPairing() {
        _pair.value = PairState.Idle
        if (_data.value?.pairing != null) _phase.value = Phase.Ready
    }

    // --- sync ----------------------------------------------------------------------------------

    /**
     * Sync in a moment (edits come in bursts). Calling again moves the wait; it never cancels a
     * sync that's already talking to the desktop. A request while one runs syncs once more after.
     */
    fun syncSoon(delayMs: Long = 0) {
        synchronized(syncLock) {
            delayJob?.cancel()
            delayJob = scope.launch {
                if (delayMs > 0) delay(delayMs)
                startSync()
            }
        }
    }

    private fun startSync() {
        synchronized(syncLock) {
            if (running) {
                again = true
                return
            }
            running = true
            runJob = scope.launch {
                try {
                    do sync() while (oneMore())
                } finally {
                    synchronized(syncLock) {
                        running = false
                        again = false
                    }
                }
            }
        }
    }

    /** Whether to sync again; if not, the run ends here (atomically, so no request is lost). */
    private fun oneMore(): Boolean = synchronized(syncLock) {
        if (again && (_phase.value is Phase.Ready || _phase.value is Phase.Unpaired)) {
            again = false
            true
        } else {
            running = false
            false
        }
    }

    suspend fun sync() = syncMutex.withLock {
        val d = _data.value ?: return@withLock
        val pairing = d.pairing ?: return@withLock
        val sent = d.outbox.edits
        val sentTouched = d.touched
        inFlight = sent.map { it.id }.toSet()
        retouched.clear()
        syncing = true
        _sync.update { it.copy(running = true) }
        val problem: SyncProblem? = try {
            val answer = services.desktop.sync(pairing, SyncRequest(sent, sentTouched))
            apply(answer.value, answer.host, sentTouched.toSet())
            if (answer.value.locked) SyncProblem.DesktopLocked else null
        } catch (e: DesktopException.Unreachable) {
            SyncProblem.Offline
        } catch (e: DesktopException.Http) {
            when (e.status) {
                401 -> SyncProblem.Unpaired
                423 -> SyncProblem.DesktopLocked
                else -> SyncProblem.Failed(e.message ?: "Sync failed")
            }
        } catch (e: CancellationException) {
            _sync.value = SyncState(running = false, problem = _sync.value.problem)
            throw e
        } catch (e: Exception) {
            SyncProblem.Failed(e.message ?: "Sync failed")
        } finally {
            inFlight = emptySet()
            syncing = false
        }
        _sync.value = SyncState(running = false, problem = problem)
    }

    private fun apply(reply: SyncReply, host: String, sentTouched: Set<String>) {
        val known = reply.accounts.map { it.id }.toSet()
        var replaced: Map<String, List<StoredCookie>> = emptyMap()
        update { d ->
            val (outbox, newConflicts) = d.outbox.afterSync(reply)
            val jarsNow = d.jars.toMutableMap()
            val incoming = reply.sessions.orEmpty().mapValues { (id, cookies) -> mergeSessions(jarsNow[id], cookies.map(StoredCookie::from)) }
            jarsNow.putAll(incoming)
            replaced = incoming
            jarsNow.keys.retainAll(known)
            d.copy(
                pairing = d.pairing?.copy(desktopName = reply.desktopName, addresses = reply.addresses, port = reply.port, lastHost = host),
                accounts = reply.accounts,
                groups = reply.groups,
                tags = reply.tags,
                slackFields = reply.slackFields,
                jars = jarsNow,
                outbox = outbox,
                conflicts = (d.conflicts.filterNot { c -> newConflicts.any { it.accountId == c.accountId && it.field == c.field && it.tagId == c.tagId } } + newConflicts)
                    .filter { it.accountId in known },
                touched = (d.touched.toSet() - sentTouched + retouched).toList(),
                hcaEnded = d.hcaEnded.filter { (id, v) -> cookieValue(jarsNow[id], HCA_SESSION, HCA_HOST) == v },
                slackEnded = d.slackEnded.filter { (id, v) -> cookieValue(jarsNow[id], SLACK_SESSION, SLACK_DOMAIN) == v },
                lastSyncAt = now(),
                desktopLocked = reply.locked,
            )
        }
        for ((id, cookies) in replaced) {
            val jar = jars[id] ?: continue
            if (jar.all() != cookies) {
                jar.replaceAll(cookies)
                hcaClients.remove(id)
                slackClients.remove(id)?.reset()
            }
        }
        jars.keys.retainAll(known)
        hcaClients.keys.retainAll(known)
        slackClients.keys.filterNot { it in known }.forEach { slackClients.remove(it)?.reset() }
    }

    /**
     * The desktop's cookies for an account replace the phone's, except the phone's own Rails
     * session on auth.hackclub.com, which stays while `session_token` is the same.
     */
    private fun mergeSessions(old: List<StoredCookie>?, incoming: List<StoredCookie>): List<StoredCookie> {
        val sameToken = cookieValue(old, HCA_SESSION, HCA_HOST)?.let { it == cookieValue(incoming, HCA_SESSION, HCA_HOST) } == true
        if (!sameToken) return incoming
        val own = old.orEmpty().filter { it.domain == HCA_HOST && it.name != HCA_SESSION && incoming.none { n -> n.sameSlot(it) } }
        return incoming + own
    }

    // --- HAM-only edits ------------------------------------------------------------------------

    private fun newId() = UUID.randomUUID().toString()

    private fun queue(accountId: String, field: OutboxField?, tagId: String? = null, fn: (com.ingoau.ham.sync.Outbox, RemoteAccount) -> com.ingoau.ham.sync.Outbox) {
        update { d ->
            val a = d.accounts.firstOrNull { it.id == accountId } ?: return@update d
            d.copy(
                outbox = fn(d.outbox, a),
                conflicts = d.conflicts.filterNot { it.accountId == accountId && it.field == field && it.tagId == tagId },
            )
        }
        syncSoon(1500)
    }

    fun setLocalName(id: String, value: String) =
        queue(id, OutboxField.LocalName) { o, a -> o.setField(a, OutboxField.LocalName, JsonPrimitive(value.trim()), inFlight, ::newId) }

    fun setGroup(id: String, groupId: String?) =
        queue(id, OutboxField.GroupId) { o, a -> o.setField(a, OutboxField.GroupId, JsonPrimitive(groupId), inFlight, ::newId) }

    fun setPinned(id: String, pinned: Boolean) =
        queue(id, OutboxField.Pinned) { o, a -> o.setField(a, OutboxField.Pinned, JsonPrimitive(pinned), inFlight, ::newId) }

    fun setTag(id: String, tagId: String, on: Boolean) =
        queue(id, null, tagId) { o, a -> o.setTag(a, tagId, on, inFlight, ::newId) }

    fun dismissConflict(conflict: Conflict) = update { d -> d.copy(conflicts = d.conflicts - conflict) }

    // --- direct edits --------------------------------------------------------------------------

    private fun jar(id: String): AccountCookieJar = jars.getOrPut(id) {
        AccountCookieJar(_data.value?.jars?.get(id).orEmpty(), now) { cookies ->
            update { d -> if (d.accounts.any { it.id == id }) d.copy(jars = d.jars + (id to cookies)) else d }
        }
    }

    private fun hca(id: String) = hcaClients.getOrPut(id) { services.hca(id, jar(id)) }
    private fun slack(id: String) = slackClients.getOrPut(id) { services.slack(id, jar(id)) }

    private fun touch(id: String) {
        if (syncing) retouched += id
        update { d -> d.copy(touched = (d.touched + id).distinct()) }
        syncSoon(500)
    }

    private fun updateAccount(id: String, fn: (RemoteAccount) -> RemoteAccount) =
        update { d -> d.copy(accounts = d.accounts.map { if (it.id == id) fn(it) else it }) }

    private fun hcaToken(id: String) = cookieValue(jar(id).all(), HCA_SESSION, HCA_HOST)
    private fun slackToken(id: String) = cookieValue(jar(id).all(), SLACK_SESSION, SLACK_DOMAIN)

    /**
     * [before] is the token sent with the request: the signed-out reply may have cleared it with
     * Set-Cookie. The desktop hears either way.
     */
    private fun sawHcaSignedOut(id: String, before: String?) {
        val token = before ?: hcaToken(id)
        if (token != null) update { d -> d.copy(hcaEnded = d.hcaEnded + (id to token)) }
        touch(id)
    }

    private fun sawSlackSignedOut(id: String, before: String?) {
        val token = before ?: slackToken(id)
        if (token != null) update { d -> d.copy(slackEnded = d.slackEnded + (id to token)) }
        touch(id)
    }

    private fun applyHca(id: String, p: com.ingoau.ham.hca.ParsedProfile) =
        updateAccount(id) { it.copy(firstName = p.firstName, lastName = p.lastName, phone = p.phone, hasLegalName = p.hasLegalName) }

    private fun applySlack(id: String, read: SlackRead) {
        update { d ->
            d.copy(
                accounts = d.accounts.map {
                    if (it.id != id) it
                    else it.copy(slack = it.slack.copy(id = read.userId, profile = read.profile, users = read.users, fetchedAt = Instant.ofEpochMilli(now()).toString(), linked = true))
                },
                slackFields = read.fields.ifEmpty { d.slackFields },
            )
        }
    }

    suspend fun readHca(id: String): ProfileOutcome {
        val before = hcaToken(id)
        val out = hca(id).readProfile()
        when (out) {
            is ProfileOutcome.Ok -> applyHca(id, out.profile)
            ProfileOutcome.SignedOut -> sawHcaSignedOut(id, before)
            else -> Unit
        }
        return out
    }

    suspend fun saveHca(id: String, input: ProfileInput): SaveOutcome {
        hcaProblems(input.firstName, input.lastName).takeIf { it.isNotEmpty() }?.let { return SaveOutcome.Validation(it) }
        val before = hcaToken(id)
        val out = hca(id).saveProfile(input)
        when (out) {
            is SaveOutcome.Ok -> {
                applyHca(id, out.profile)
                touch(id)
            }
            ProfileOutcome.SignedOut -> sawHcaSignedOut(id, before)
            else -> Unit
        }
        return out
    }

    suspend fun readSlack(id: String): SlackOutcome {
        val before = slackToken(id)
        val out = slack(id).read()
        when (out) {
            is SlackOutcome.Ok -> applySlack(id, out.read)
            SlackOutcome.SignedOut -> sawSlackSignedOut(id, before)
            else -> Unit
        }
        return out
    }

    suspend fun saveSlack(id: String, changes: Map<String, String>): SlackOutcome {
        val d = _data.value ?: return SlackOutcome.Rejected("Locked")
        val a = d.accounts.firstOrNull { it.id == id } ?: return SlackOutcome.Rejected("Account not found.")
        slackChangeProblem(d.slackFields, a.slack.profile, changes)?.let { return SlackOutcome.Rejected(it) }
        if (changes.isEmpty()) return SlackOutcome.Ok(SlackRead(a.slack.id ?: "", a.slack.profile, d.slackFields, a.slack.users))
        val before = slackToken(id)
        val out = slack(id).save(changes)
        when (out) {
            is SlackOutcome.Ok -> {
                applySlack(id, out.read)
                touch(id)
            }
            SlackOutcome.SignedOut -> sawSlackSignedOut(id, before)
            // Part of the save may have landed: tell the desktop to look.
            is SlackOutcome.Rejected, is SlackOutcome.Network -> touch(id)
        }
        return out
    }

    // --- saves that outlive the screen ---------------------------------------------------------

    /** Save to Hack Club Auth in the background; watch [hcaSaves] for the outcome. */
    fun startSaveHca(id: String, input: ProfileInput) =
        start(_hcaSaves, id, { ProfileOutcome.Unexpected(it) }) { saveHca(id, input) }

    /** Save to Slack in the background; watch [slackSaves] for the outcome. */
    fun startSaveSlack(id: String, changes: Map<String, String>) =
        start(_slackSaves, id, { SlackOutcome.Rejected(it) }) { saveSlack(id, changes) }

    /** The screen has shown a finished save. */
    fun consumeHcaSave(id: String) = _hcaSaves.update { if (it[id] is SaveState.Done) it - id else it }
    fun consumeSlackSave(id: String) = _slackSaves.update { if (it[id] is SaveState.Done) it - id else it }

    private fun <T> start(states: MutableStateFlow<Map<String, SaveState<T>>>, id: String, failed: (String) -> T, fn: suspend () -> T) {
        while (true) {
            val cur = states.value
            if (cur[id] is SaveState.Running) return
            if (states.compareAndSet(cur, cur + (id to SaveState.Running))) break
        }
        val gen = generation
        scope.launch {
            val out = try {
                fn()
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                failed(e.message ?: "Couldn't save.")
            }
            // Locked (and cleared) meanwhile: nobody's watching.
            if (generation == gen) states.update { it + (id to SaveState.Done(out)) }
        }
    }
}
