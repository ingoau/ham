package com.ingoau.ham.data

import com.ingoau.ham.hca.HcaApi
import com.ingoau.ham.hca.ProfileInput
import com.ingoau.ham.hca.ProfileOutcome
import com.ingoau.ham.hca.SaveOutcome
import com.ingoau.ham.net.AccountCookieJar
import com.ingoau.ham.net.StoredCookie
import com.ingoau.ham.slack.SlackOutcome
import com.ingoau.ham.slack.SlackProfileApi
import com.ingoau.ham.sync.DesktopApi
import com.ingoau.ham.sync.DesktopException
import com.ingoau.ham.sync.OutboxField
import com.ingoau.ham.sync.PairReply
import com.ingoau.ham.sync.Pairing
import com.ingoau.ham.sync.PairingLink
import com.ingoau.ham.sync.PingReply
import com.ingoau.ham.sync.RejectionReason
import com.ingoau.ham.sync.RemoteAccount
import com.ingoau.ham.sync.RemoteCookie
import com.ingoau.ham.sync.RemoteStatus
import com.ingoau.ham.sync.SyncRejection
import com.ingoau.ham.sync.SyncReply
import com.ingoau.ham.sync.SyncRequest
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class HamRepositoryTest {
    private val a1 = RemoteAccount("a1", "a@b.co", status = RemoteStatus.SignedIn)
    private val token = StoredCookie("session_token", "T1", "auth.hackclub.com", hostOnly = true, secure = true)
    private val rails = StoredCookie("_identity_vault_session_v2", "R", "auth.hackclub.com", hostOnly = true, secure = true)
    private val requests = mutableListOf<SyncRequest>()
    private var next: () -> SyncReply = { reply() }
    private var hcaRead: ProfileOutcome = ProfileOutcome.SignedOut

    private fun reply(
        accounts: List<RemoteAccount> = listOf(a1),
        sessions: Map<String, List<RemoteCookie>>? = null,
        applied: List<String> = emptyList(),
        rejected: List<SyncRejection> = emptyList(),
    ) = SyncReply(1, "Desk 2", "2026-12-04T10:00:00Z", locked = sessions == null, applied = applied, rejected = rejected, accounts = accounts, sessions = sessions, addresses = listOf("10.0.0.9"), port = 47999)

    private val services = object : Services {
        override val store = MemoryStore(
            StoreData(
                pairing = Pairing("dev", "tok", "Desk", "pin", listOf("10.0.0.1"), 47173),
                accounts = listOf(a1),
                jars = mapOf("a1" to listOf(token, rails)),
            ),
        )
        override val desktop = object : DesktopApi {
            override suspend fun pair(link: PairingLink, deviceName: String): PairReply = error("unused")
            override suspend fun ping(pairing: Pairing): DesktopApi.Answer<PingReply> = error("unused")
            override suspend fun sync(pairing: Pairing, request: SyncRequest): DesktopApi.Answer<SyncReply> {
                requests += request
                return DesktopApi.Answer(next(), "10.0.0.1")
            }
        }
        override val deviceName = "Test"
        override fun deviceSecure() = true
        override fun hca(accountId: String, jar: AccountCookieJar): HcaApi = object : HcaApi {
            override suspend fun readProfile() = hcaRead
            override suspend fun saveProfile(input: ProfileInput): SaveOutcome = ProfileOutcome.SignedOut
        }
        override fun slack(accountId: String, jar: AccountCookieJar): SlackProfileApi = error("unused")
    }

    // Delayed syncs never run: the tests call sync() themselves.
    private val repo = HamRepository(services, CoroutineScope(StandardTestDispatcher()), now = { 1_000L }).also { it.unlock() }
    private val data get() = repo.data.value!!

    @Test
    fun `unlocking a paired store is ready`() {
        assertEquals(Phase.Ready, repo.phase.value)
    }

    @Test
    fun `a sync applies the reply`() = runBlocking {
        repo.setLocalName("a1", "Club")
        repo.setGroup("a1", "g1")
        val sent = data.outbox.edits.map { it.id }
        next = {
            reply(
                accounts = listOf(a1.copy(localName = "Club")),
                applied = listOf(sent[0]),
                rejected = listOf(SyncRejection(sent[1], RejectionReason.Changed, JsonPrimitive("g9"))),
                sessions = mapOf("a1" to listOf(RemoteCookie("session_token", "T2", "auth.hackclub.com", true, "/", null, true, true, "lax"))),
            )
        }
        repo.sync()
        assertEquals(2, requests.single().outbox.size)
        assertTrue(data.outbox.edits.isEmpty())
        assertEquals(OutboxField.GroupId, data.conflicts.single().field)
        assertEquals(JsonPrimitive("g9"), data.conflicts.single().current)
        assertEquals("Club", data.view(data.accounts[0]).displayName)
        // A new session_token replaces the whole jar, the phone's Rails session with it.
        assertEquals(listOf("session_token"), data.jars.getValue("a1").map { it.name })
        assertEquals("T2", data.jars.getValue("a1")[0].value)
        assertEquals(listOf("10.0.0.9"), data.pairing!!.addresses)
        assertEquals(47999, data.pairing!!.port)
        assertEquals("10.0.0.1", data.pairing!!.lastHost)
        assertEquals("Desk 2", data.pairing!!.desktopName)
        assertEquals(1_000L, data.lastSyncAt)
        assertEquals(null, repo.sync.value.problem)
    }

    @Test
    fun `the same session_token keeps the phone's own Rails session`() = runBlocking {
        next = { reply(sessions = mapOf("a1" to listOf(RemoteCookie("session_token", "T1", "auth.hackclub.com", true, "/", null, true, true, null)))) }
        repo.sync()
        assertEquals(setOf("session_token", "_identity_vault_session_v2"), data.jars.getValue("a1").map { it.name }.toSet())
    }

    @Test
    fun `a locked desktop keeps the jars`() = runBlocking {
        repo.sync()
        assertEquals(listOf(token, rails), data.jars.getValue("a1"))
        assertEquals(SyncProblem.DesktopLocked, repo.sync.value.problem)
    }

    @Test
    fun `seeing a session end marks the account until the desktop sends a new one`() = runBlocking {
        assertEquals(ProfileOutcome.SignedOut, repo.readHca("a1"))
        assertEquals(RemoteStatus.SignedOut, data.view(data.accounts[0]).status)
        assertEquals(listOf("a1"), data.touched)
        // The desktop hasn't refreshed yet: still the old token, still signed out here.
        next = { reply(sessions = mapOf("a1" to listOf(RemoteCookie("session_token", "T1", "auth.hackclub.com", true, "/", null, true, true, null)))) }
        repo.sync()
        assertEquals(listOf("a1"), requests.last().touched)
        assertTrue(data.touched.isEmpty())
        assertEquals(RemoteStatus.SignedOut, data.view(data.accounts[0]).status)
        // Signed in again on the desktop: a new token clears it.
        next = { reply(sessions = mapOf("a1" to listOf(RemoteCookie("session_token", "T3", "auth.hackclub.com", true, "/", null, true, true, null)))) }
        repo.sync()
        assertEquals(RemoteStatus.SignedIn, data.view(data.accounts[0]).status)
        assertTrue(data.hcaEnded.isEmpty())
    }

    @Test
    fun `an unreachable desktop is offline and nothing is lost`() = runBlocking {
        repo.setPinned("a1", true)
        next = { throw DesktopException.Unreachable("no route") }
        repo.sync()
        assertEquals(SyncProblem.Offline, repo.sync.value.problem)
        assertEquals(1, data.outbox.edits.size)
        assertTrue(data.view(data.accounts[0]).account.pinned)
    }

    @Test
    fun `a 401 means unpaired, a 423 locked`() = runBlocking {
        next = { throw DesktopException.Http(401, "unpaired", "x") }
        repo.sync()
        assertEquals(SyncProblem.Unpaired, repo.sync.value.problem)
        next = { throw DesktopException.Http(423, "locked", "x") }
        repo.sync()
        assertEquals(SyncProblem.DesktopLocked, repo.sync.value.problem)
    }

    @Test
    fun `hca validation runs before any request`() = runBlocking {
        assertEquals(SaveOutcome.Validation(listOf("First name can't be blank")), repo.saveHca("a1", ProfileInput(" ", "X", "")))
    }
}
