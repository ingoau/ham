package com.ingoau.ham.net

import com.ingoau.ham.sync.RemoteCookie
import okhttp3.Cookie
import okhttp3.HttpUrl.Companion.toHttpUrl
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class AccountCookieJarTest {
    private var now = 1_800_000_000_000L
    private val changes = mutableListOf<List<StoredCookie>>()
    private fun jar(vararg cookies: StoredCookie) = AccountCookieJar(cookies.toList(), { now }) { changes += it }

    private val token = StoredCookie("session_token", "tok", "auth.hackclub.com", hostOnly = true, expires = 1_900_000_000, secure = true, httpOnly = true)
    private val d = StoredCookie("d", "xoxd", "slack.com", hostOnly = false, expires = 1_900_000_000, secure = true)

    private fun names(j: AccountCookieJar, url: String) = j.loadForRequest(url.toHttpUrl()).map { it.name }

    @Test
    fun `host-only cookies go only to their host`() {
        val j = jar(token)
        assertEquals(listOf("session_token"), names(j, "https://auth.hackclub.com/identity/edit"))
        assertEquals(emptyList<String>(), names(j, "https://sub.auth.hackclub.com/"))
        assertEquals(emptyList<String>(), names(j, "https://hackclub.com/"))
    }

    @Test
    fun `domain cookies go to the domain and its subdomains`() {
        val j = jar(d)
        assertEquals(listOf("d"), names(j, "https://slack.com/"))
        assertEquals(listOf("d"), names(j, "https://app.slack.com/auth?app=client"))
        assertEquals(listOf("d"), names(j, "https://hackclub.enterprise.slack.com/api/users.profile.get"))
        assertEquals(emptyList<String>(), names(j, "https://notslack.com/"))
        assertEquals(emptyList<String>(), names(j, "https://slack.com.evil.example/"))
    }

    @Test
    fun `secure cookies stay off plain http`() {
        assertEquals(emptyList<String>(), names(jar(token), "http://auth.hackclub.com/"))
    }

    @Test
    fun `paths match on boundaries`() {
        val c = StoredCookie("p", "1", "example.com", hostOnly = true, path = "/docs")
        val j = jar(c)
        assertTrue(c.pathMatches("/docs"))
        assertTrue(c.pathMatches("/docs/a"))
        assertFalse(c.pathMatches("/docsx"))
        assertFalse(c.pathMatches("/"))
        assertEquals(listOf("p"), names(j, "http://example.com/docs/x"))
        assertTrue(StoredCookie("q", "1", "example.com", hostOnly = true, path = "/").pathMatches("/anything"))
    }

    @Test
    fun `expired cookies are never sent, session cookies are`() {
        val session = StoredCookie("s", "1", "example.com", hostOnly = true, expires = null)
        val old = StoredCookie("o", "1", "example.com", hostOnly = true, expires = now / 1000 - 1)
        assertEquals(listOf("s"), names(jar(session, old), "http://example.com/"))
        now += 10L * 365 * 24 * 3600 * 1000
        assertEquals(listOf("s"), names(jar(session), "http://example.com/"))
    }

    @Test
    fun `Set-Cookie replaces by name, domain and path, and deletes when expired`() {
        val j = jar(token)
        val url = "https://auth.hackclub.com/identity".toHttpUrl()
        j.saveFromResponse(url, listOf(Cookie.parse(url, "_identity_vault_session_v2=abc; path=/; secure; HttpOnly; SameSite=Lax")!!))
        assertEquals(setOf("session_token", "_identity_vault_session_v2"), j.all().map { it.name }.toSet())
        val rails = j.all().first { it.name == "_identity_vault_session_v2" }
        assertTrue(rails.hostOnly)
        assertEquals(null, rails.expires)
        assertEquals("lax", rails.sameSite?.lowercase())
        j.saveFromResponse(url, listOf(Cookie.parse(url, "_identity_vault_session_v2=def; path=/")!!))
        assertEquals("def", j.all().first { it.name == "_identity_vault_session_v2" }.value)
        assertEquals(2, j.all().size)
        j.saveFromResponse(url, listOf(Cookie.parse(url, "session_token=; path=/; expires=Thu, 01 Jan 1970 00:00:00 GMT")!!))
        assertEquals(listOf("_identity_vault_session_v2"), j.all().map { it.name })
        assertEquals(3, changes.size)
    }

    @Test
    fun `cookies for other sites are ignored`() {
        val j = jar()
        val url = "https://auth.hackclub.com/".toHttpUrl()
        j.store(url, listOf(StoredCookie("x", "1", "slack.com", hostOnly = false)))
        assertTrue(j.all().isEmpty())
    }

    @Test
    fun `desktop cookies convert and round-trip through OkHttp`() {
        val remote = RemoteCookie("d", "xoxd-EXAMPLE%2Bvalue", ".slack.com", false, "/", 1830506400, true, true, "lax")
        val stored = StoredCookie.from(remote)
        assertEquals("slack.com", stored.domain)
        assertEquals(stored, StoredCookie.from(stored.toOkHttp()))
        val hostOnly = StoredCookie.from(RemoteCookie("session_token", "v", "auth.hackclub.com", true, "/", null, true, true, null))
        val ok = hostOnly.toOkHttp()
        assertTrue(ok.hostOnly)
        assertFalse(ok.persistent)
        assertEquals(hostOnly, StoredCookie.from(ok))
        assertTrue(jar(stored).has("d", "slack.com"))
    }
}
