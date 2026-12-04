package com.ingoau.ham.hca

import com.ingoau.ham.Fixtures
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The same fixtures and expectations as tests/pages.test.ts. */
class PagesTest {
    private fun fixture(name: String) = Fixtures.text(name)

    @Test
    fun `parseCsrf reads the meta token, not a form token`() {
        assertEquals("FIXTURE_CSRF_TOKEN_123", parseCsrf(fixture("identity_edit.html")))
    }

    @Test
    fun `parseCsrf returns null when missing`() {
        assertNull(parseCsrf("<html></html>"))
    }

    @Test
    fun `parseProfile reads name and phone, decoding entities`() {
        assertEquals(ParsedProfile("Fiona", "O'Hackworth", "", false), parseProfile(fixture("identity_edit.html")))
    }

    @Test
    fun `parseProfile spots the legal name notice`() {
        assertEquals(ParsedProfile("Sam", "Rivera", "+44 7700 900123", true), parseProfile(fixture("identity_edit_legal.html")))
    }

    @Test
    fun `parseProfile returns null on a page without the form`() {
        assertNull(parseProfile(fixture("login_email.html")))
    }

    @Test
    fun `parseErrors reads validation messages`() {
        assertEquals(listOf("Last name can't be blank"), parseErrors(fixture("identity_edit_errors.html")))
    }

    @Test
    fun `parseErrors reads error flash banners`() {
        assertEquals(listOf("Invalid or expired code, please try again"), parseErrors(fixture("login_email.html")))
    }

    @Test
    fun `parseErrors ignores success and info banners`() {
        assertEquals(emptyList<String>(), parseErrors(fixture("identity_edit.html")))
        assertEquals(emptyList<String>(), parseErrors(fixture("identity_edit_legal.html")))
    }

    @Test
    fun `parseSlackId reads a linked Slack ID`() {
        assertEquals(SlackIdResult.Linked("U0123ABCD45"), parseSlackId(fixture("slack_id_linked.html")))
    }

    @Test
    fun `parseSlackId knows when none is linked`() {
        assertEquals(SlackIdResult.None, parseSlackId(fixture("slack_id_none.html")))
    }

    @Test
    fun `parseSlackId doesn't guess on other pages`() {
        assertEquals(SlackIdResult.Unknown, parseSlackId(fixture("identity_edit.html")))
    }

    @Test
    fun `hasCodeField finds the code input`() {
        assertTrue(hasCodeField(fixture("login_email.html")))
        assertFalse(hasCodeField(fixture("identity_edit.html")))
    }

    @Test
    fun `isSignedOutRedirect spots the welcome and login redirects`() {
        fun at(location: String?, status: Int = 302) = RawResponse(status, location, "")
        assertTrue(isSignedOutRedirect(at("https://auth.hackclub.com/welcome?return_to=%2Fidentity%2Fedit")))
        assertTrue(isSignedOutRedirect(at("https://auth.hackclub.com/login")))
        assertTrue(isSignedOutRedirect(at("/login/AofDe4Q")))
        assertFalse(isSignedOutRedirect(at("https://auth.hackclub.com/identity/edit")))
        assertFalse(isSignedOutRedirect(at(null, 200)))
        assertFalse(isSignedOutRedirect(at("https://auth.hackclub.com/login", 200)))
    }

    @Test
    fun `Retry-After as seconds or a date`() {
        assertEquals(300L, parseRetryAfter("300"))
        assertNull(parseRetryAfter(null))
        assertNull(parseRetryAfter("soon"))
        assertEquals(120L, parseRetryAfter("Fri, 04 Dec 2026 10:02:00 GMT", nowMs = java.time.Instant.parse("2026-12-04T10:00:00Z").toEpochMilli()))
    }
}
