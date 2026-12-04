package com.ingoau.ham.hca

import com.ingoau.ham.Fixtures
import com.ingoau.ham.net.AccountCookieJar
import com.ingoau.ham.net.StoredCookie
import kotlinx.coroutines.runBlocking
import mockwebserver3.MockResponse
import mockwebserver3.MockWebServer
import okhttp3.Headers.Companion.headersOf
import okhttp3.OkHttpClient
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import java.net.URLDecoder

class HcaClientTest {
    private val server = MockWebServer()
    private lateinit var jar: AccountCookieJar
    private lateinit var client: HcaClient

    private val edit = Fixtures.text("identity_edit.html")
    private val errors = Fixtures.text("identity_edit_errors.html")

    @Before
    fun setUp() {
        server.start()
        // The desktop's session_token, as a sync hands it over (secure off: the test server is plain http).
        jar = AccountCookieJar(listOf(StoredCookie("session_token", "TOKEN", server.hostName, hostOnly = true, expires = 4_000_000_000)))
        val http = OkHttpClient.Builder().cookieJar(jar).followRedirects(false).followSslRedirects(false).build()
        client = HcaClient(http, "TestUA HAM-Android/0.1.0", server.url("/"))
    }

    @After
    fun tearDown() = server.close()

    private fun html(body: String, code: Int = 200, vararg headers: String) = MockResponse(code, headersOf("Content-Type", "text/html", *headers), body)
    private fun redirect(to: String, vararg headers: String) = MockResponse(302, headersOf("Location", to, *headers), "")
    private fun form(body: String) = body.split('&').associate { p -> p.split('=', limit = 2).map { URLDecoder.decode(it, Charsets.UTF_8) }.let { it[0] to it[1] } }

    @Test
    fun `reads the profile with the session cookie`() = runBlocking {
        server.enqueue(html(edit))
        assertEquals(ProfileOutcome.Ok(ParsedProfile("Fiona", "O'Hackworth", "", false)), client.readProfile())
        val req = server.takeRequest()
        assertEquals("/identity/edit", req.url.encodedPath)
        assertEquals("session_token=TOKEN", req.headers["Cookie"])
        assertEquals("TestUA HAM-Android/0.1.0", req.headers["User-Agent"])
    }

    @Test
    fun `saves with the CSRF token, stores Set-Cookie from the 302, and reads back`() = runBlocking {
        server.enqueue(html(edit, 200, "Set-Cookie", "_identity_vault_session_v2=one; path=/; HttpOnly"))
        server.enqueue(redirect("/identity/edit", "Set-Cookie", "_identity_vault_session_v2=two; path=/; HttpOnly"))
        server.enqueue(html(edit.replace("O&#39;Hackworth", "Hackworth")))
        val out = client.saveProfile(ProfileInput(" Fiona ", "Hackworth", ""))
        assertTrue(out.toString(), out is SaveOutcome.Ok)
        server.takeRequest()
        val post = server.takeRequest()
        assertEquals("POST", post.method)
        assertEquals("/identity", post.url.encodedPath)
        val fields = form(post.body!!.utf8())
        assertEquals("FIXTURE_CSRF_TOKEN_123", fields["authenticity_token"])
        assertEquals("patch", fields["_method"])
        assertEquals("Fiona", fields["identity[first_name]"])
        assertEquals("Hackworth", fields["identity[last_name]"])
        assertEquals("", fields["identity[phone_number]"])
        assertEquals(setOf("authenticity_token", "_method", "identity[first_name]", "identity[last_name]", "identity[phone_number]"), fields.keys)
        assertTrue(post.headers["Cookie"]!!.contains("_identity_vault_session_v2=one"))
        // The cookie set on the redirect went with the read-back.
        val back = server.takeRequest()
        assertTrue(back.headers["Cookie"]!!.contains("_identity_vault_session_v2=two"))
        assertEquals("two", jar.all().first { it.name == "_identity_vault_session_v2" }.value)
    }

    @Test
    fun `a stale CSRF token is retried once with a fresh one`() = runBlocking {
        server.enqueue(html(edit))
        server.enqueue(html("", 422))
        server.enqueue(html(edit.replace("FIXTURE_CSRF_TOKEN_123", "FRESH")))
        server.enqueue(redirect("https://${server.hostName}:${server.port}/identity/edit"))
        server.enqueue(html(edit))
        assertTrue(client.saveProfile(ProfileInput("Fiona", "O'Hackworth", "")) is SaveOutcome.Ok)
        server.takeRequest()
        assertEquals("FIXTURE_CSRF_TOKEN_123", form(server.takeRequest().body!!.utf8())["authenticity_token"])
        server.takeRequest()
        assertEquals("FRESH", form(server.takeRequest().body!!.utf8())["authenticity_token"])
        assertEquals(5, server.requestCount)
    }

    @Test
    fun `gives up after a second 422`() = runBlocking {
        server.enqueue(html(edit))
        server.enqueue(html("", 422))
        server.enqueue(html(edit))
        server.enqueue(html("", 422))
        assertEquals(ProfileOutcome.Unexpected("Hack Club rejected the save. Refresh and try again."), client.saveProfile(ProfileInput("Fiona", "X", "")))
    }

    @Test
    fun `a 200 with errors is a validation failure`() = runBlocking {
        server.enqueue(html(edit))
        server.enqueue(html(errors))
        assertEquals(SaveOutcome.Validation(listOf("Last name can't be blank")), client.saveProfile(ProfileInput("Fiona", "", "")))
    }

    @Test
    fun `a 422 with errors is a validation failure, not a CSRF retry`() = runBlocking {
        server.enqueue(html(edit))
        server.enqueue(html(errors, 422))
        assertEquals(SaveOutcome.Validation(listOf("Last name can't be blank")), client.saveProfile(ProfileInput("Fiona", "", "")))
        assertEquals(2, server.requestCount)
    }

    @Test
    fun `redirects to welcome or login mean signed out`() = runBlocking {
        server.enqueue(redirect("/welcome?return_to=%2Fidentity%2Fedit"))
        assertEquals(ProfileOutcome.SignedOut, client.readProfile())
        server.enqueue(html(edit))
        server.enqueue(redirect("/login"))
        assertEquals(ProfileOutcome.SignedOut, client.saveProfile(ProfileInput("Fiona", "X", "")))
        server.enqueue(redirect("/login/AofDe4Q"))
        assertEquals(ProfileOutcome.SignedOut, client.readProfile())
    }

    @Test
    fun `429 reports Retry-After`() = runBlocking {
        server.enqueue(html("Too many requests", 429, "Retry-After", "300"))
        assertEquals(ProfileOutcome.RateLimited(300), client.readProfile())
        server.enqueue(html(edit))
        server.enqueue(html("", 429, "Retry-After", "300"))
        assertEquals(ProfileOutcome.RateLimited(300), client.saveProfile(ProfileInput("Fiona", "X", "")))
    }

    @Test
    fun `an unreachable server is a network error`() = runBlocking {
        server.close()
        assertTrue(client.readProfile() is ProfileOutcome.Network)
    }
}
