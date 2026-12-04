package com.ingoau.ham.data

import com.ingoau.ham.hca.HcaApi
import com.ingoau.ham.hca.ParsedProfile
import com.ingoau.ham.hca.ProfileInput
import com.ingoau.ham.hca.ProfileOutcome
import com.ingoau.ham.hca.SaveOutcome
import com.ingoau.ham.net.AccountCookieJar
import com.ingoau.ham.net.StoredCookie
import com.ingoau.ham.slack.SlackProfileApi
import com.ingoau.ham.sync.DesktopApi
import com.ingoau.ham.sync.PairReply
import com.ingoau.ham.sync.Pairing
import com.ingoau.ham.sync.PairingLink
import com.ingoau.ham.sync.PingReply
import com.ingoau.ham.sync.RemoteAccount
import com.ingoau.ham.sync.RemoteStatus
import com.ingoau.ham.sync.SyncReply
import com.ingoau.ham.sync.SyncRequest
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.test.StandardTestDispatcher
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The repository's background work, on a dispatcher the test drives. */
class HamRepositoryTasksTest {
    private val a1 = RemoteAccount("a1", "a@b.co", status = RemoteStatus.SignedIn)
    private val token = StoredCookie("session_token", "T1", "auth.hackclub.com", hostOnly = true, secure = true)
    private val dispatcher = StandardTestDispatcher()
    private fun run() = dispatcher.scheduler.advanceUntilIdle()

    private val requests = mutableListOf<SyncRequest>()
    private val replies = ArrayDeque<CompletableDeferred<SyncReply>>()
    private var accounts = listOf(a1)
    private var hcaMade = 0
    private var hcaRead: (AccountCookieJar) -> ProfileOutcome = { ProfileOutcome.SignedOut }
    private var hcaSave: suspend () -> SaveOutcome = { SaveOutcome.Ok(ParsedProfile("A", "B", "", false)) }

    private fun reply(applied: List<String> = emptyList()) =
        SyncReply(1, "Desk", "2026-12-04T10:00:00Z", locked = true, applied = applied, accounts = accounts)

    private val store = MemoryStore(
        StoreData(
            pairing = Pairing("dev", "tok", "Desk", "pin", listOf("10.0.0.1"), 47173),
            accounts = listOf(a1),
            jars = mapOf("a1" to listOf(token)),
        ),
    )

    private val services = object : Services {
        override val store = this@HamRepositoryTasksTest.store
        override val desktop = object : DesktopApi {
            override suspend fun pair(link: PairingLink, deviceName: String): PairReply = error("unused")
            override suspend fun ping(pairing: Pairing): DesktopApi.Answer<PingReply> = error("unused")
            override suspend fun sync(pairing: Pairing, request: SyncRequest): DesktopApi.Answer<SyncReply> {
                requests += request
                val next = replies.removeFirstOrNull() ?: CompletableDeferred(reply())
                return DesktopApi.Answer(next.await(), "10.0.0.1")
            }
        }
        override val deviceName = "Test"
        override fun deviceSecure() = true
        override fun hca(accountId: String, jar: AccountCookieJar): HcaApi {
            hcaMade++
            return object : HcaApi {
                override suspend fun readProfile() = hcaRead(jar)
                override suspend fun saveProfile(input: ProfileInput): SaveOutcome = hcaSave()
            }
        }
        override fun slack(accountId: String, jar: AccountCookieJar): SlackProfileApi = error("unused")
    }

    private val repo = HamRepository(services, CoroutineScope(dispatcher), now = { 1_000L }, io = dispatcher)
    private val data get() = repo.data.value!!

    private fun unlocked(): HamRepository {
        repo.unlock()
        run() // the sync on unlock
        requests.clear()
        return repo
    }

    @Test
    fun `a sync request while one runs doesn't cancel it, and runs exactly one more after`() {
        unlocked()
        val first = CompletableDeferred<SyncReply>()
        replies += first
        repo.setPinned("a1", true)
        run()
        assertEquals(1, requests.size)
        val sent = requests[0].outbox.single().id
        // More edits and taps while the first is in flight.
        repo.syncSoon()
        repo.syncSoon(500)
        repo.setGroup("a1", "g1")
        run()
        assertEquals(1, requests.size)
        // The first reply still lands: the desktop applied the pin.
        first.complete(reply(applied = listOf(sent)))
        run()
        assertEquals(2, requests.size)
        assertFalse(requests[1].outbox.any { it.id == sent })
        assertEquals(1, requests[1].outbox.size)
        run()
        assertEquals(2, requests.size)
        assertFalse(repo.sync.value.running)
    }

    @Test
    fun `a pending delay moves when asked again`() {
        unlocked()
        repo.syncSoon(1_500)
        dispatcher.scheduler.advanceTimeBy(1_000)
        repo.syncSoon(1_500)
        dispatcher.scheduler.advanceTimeBy(1_000)
        dispatcher.scheduler.runCurrent()
        assertEquals(0, requests.size)
        run()
        assertEquals(1, requests.size)
    }

    @Test
    fun `a signed-out reply that cleared the token is still reported`() {
        unlocked()
        hcaRead = { jar ->
            jar.replaceAll(jar.all().filter { it.name != "session_token" })
            ProfileOutcome.SignedOut
        }
        kotlinx.coroutines.runBlocking { repo.readHca("a1") }
        assertEquals(listOf("a1"), data.touched)
        assertEquals("T1", data.hcaEnded["a1"])
        run()
        assertEquals(listOf("a1"), requests.single().touched)
    }

    @Test
    fun `accounts that leave in a sync drop their clients`() {
        unlocked()
        kotlinx.coroutines.runBlocking { repo.readHca("a1") }
        assertEquals(1, hcaMade)
        accounts = emptyList()
        repo.syncSoon()
        run()
        accounts = listOf(a1)
        repo.syncSoon()
        run()
        kotlinx.coroutines.runBlocking { repo.readHca("a1") }
        assertEquals(2, hcaMade)
    }

    @Test
    fun `a save runs in the repository and its outcome waits to be shown`() {
        unlocked()
        val gate = CompletableDeferred<Unit>()
        hcaSave = {
            gate.await()
            SaveOutcome.Ok(ParsedProfile("A", "B", "", false))
        }
        repo.startSaveHca("a1", ProfileInput("A", "B", ""))
        run()
        assertEquals(SaveState.Running, repo.hcaSaves.value["a1"])
        // A second tap while it runs doesn't start another.
        repo.startSaveHca("a1", ProfileInput("A", "C", ""))
        gate.complete(Unit)
        run()
        val done = repo.hcaSaves.value["a1"] as SaveState.Done
        assertEquals(SaveOutcome.Ok(ParsedProfile("A", "B", "", false)), done.outcome)
        // The desktop is told to refresh the account.
        assertEquals(listOf("a1"), requests.last().touched)
        repo.consumeHcaSave("a1")
        assertNull(repo.hcaSaves.value["a1"])
    }

    @Test
    fun `reset wipes the store and starts over`() {
        unlocked()
        repo.reset()
        run()
        assertFalse(store.exists())
        assertNull(repo.data.value)
        assertEquals(Phase.Locked(firstRun = true), repo.phase.value)
    }

    @Test
    fun `locking waits for a running sync, so its reply isn't lost`() {
        unlocked()
        val first = CompletableDeferred<SyncReply>()
        replies += first
        repo.setPinned("a1", true)
        run()
        val sent = requests.single().outbox.single().id
        repo.lock()
        run()
        assertTrue(repo.phase.value is Phase.Locked)
        first.complete(reply(applied = listOf(sent)))
        run()
        assertNull(repo.data.value)
        // What the store holds has the edit applied, not still queued.
        repo.unlock()
        assertTrue(data.outbox.edits.isEmpty())
    }
}
