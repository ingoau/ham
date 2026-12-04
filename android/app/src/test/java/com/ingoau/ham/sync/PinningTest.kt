package com.ingoau.ham.sync

import kotlinx.coroutines.runBlocking
import mockwebserver3.MockResponse
import mockwebserver3.MockWebServer
import okhttp3.Headers.Companion.headersOf
import okhttp3.tls.HandshakeCertificates
import okhttp3.tls.HeldCertificate
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import java.security.MessageDigest
import java.security.cert.CertificateException
import java.util.Base64

class PinningTest {
    // Like the desktop's: self-signed ECDSA P-256, names that don't match the host.
    private val cert = HeldCertificate.Builder().ecdsa256().commonName("HAM").addSubjectAlternativeName("ham.invalid").build()
    private val other = HeldCertificate.Builder().ecdsa256().commonName("HAM").build()
    private val pin = spkiPin(cert.certificate)
    private val server = MockWebServer()

    @Before
    fun start() {
        server.useHttps(HandshakeCertificates.Builder().heldCertificate(cert).build().sslSocketFactory())
        server.start()
    }

    @After
    fun stop() = server.close()

    private fun pairing(vararg hosts: String, p: String = pin) =
        Pairing("dev", "device-token", "Desk", p, hosts.toList(), server.port)

    @Test
    fun `the pin is the SPKI SHA-256, unpadded base64url`() {
        val expected = Base64.getUrlEncoder().withoutPadding().encodeToString(MessageDigest.getInstance("SHA-256").digest(cert.keyPair.public.encoded))
        assertEquals(expected, pin)
        assertEquals(43, pin.length)
        assertTrue(matchesPin(cert.certificate, pin))
        assertFalse(matchesPin(other.certificate, pin))
    }

    @Test
    fun `the trust manager accepts exactly the pinned certificate`() {
        val tm = PinnedTrustManager(pin)
        tm.checkServerTrusted(arrayOf(cert.certificate), "EC")
        assertThrows(CertificateException::class.java) { tm.checkServerTrusted(arrayOf(other.certificate), "EC") }
        assertThrows(CertificateException::class.java) { tm.checkServerTrusted(emptyArray(), "EC") }
    }

    @Test
    fun `talks TLS 1_3 to the pinned desktop by raw IP, with the device token`() = runBlocking {
        server.enqueue(MockResponse(200, headersOf("Content-Type", "application/json"), """{"v":1,"desktopName":"Desk","locked":false}"""))
        val answer = DesktopClient().ping(pairing("127.0.0.1"))
        assertEquals(PingReply(1, "Desk", false), answer.value)
        assertEquals("127.0.0.1", answer.host)
        val req = server.takeRequest()
        assertEquals("Bearer device-token", req.headers["Authorization"])
        assertEquals(okhttp3.TlsVersion.TLS_1_3, req.handshake!!.tlsVersion)
    }

    @Test
    fun `a different certificate is not the desktop`() = runBlocking {
        server.enqueue(MockResponse(200, headersOf(), "{}"))
        val wrong = spkiPin(other.certificate)
        val e = runCatching { DesktopClient().ping(pairing("127.0.0.1", p = wrong)) }.exceptionOrNull()
        assertTrue(e.toString(), e is DesktopException.Unreachable)
    }

    @Test
    fun `tries the next host when one doesn't answer`() = runBlocking {
        server.enqueue(MockResponse(200, headersOf(), """{"v":1,"desktopName":"Desk","locked":true}"""))
        // Nothing listens on 127.0.0.2 (MockWebServer binds 127.0.0.1).
        val answer = DesktopClient().ping(pairing("127.0.0.2", "127.0.0.1"))
        assertEquals("127.0.0.1", answer.host)
        assertTrue(answer.value.locked)
    }

    @Test
    fun `errors carry the desktop's code`() = runBlocking {
        server.enqueue(MockResponse(423, headersOf(), """{ "error": { "code": "locked", "message": "HAM is locked on the desktop." } }"""))
        val e = runCatching { DesktopClient().sync(pairing("127.0.0.1"), SyncRequest(emptyList(), emptyList())) }.exceptionOrNull() as DesktopException.Http
        assertEquals(423, e.status)
        assertEquals("locked", e.code)
        assertEquals("HAM is locked on the desktop.", e.message)
    }

    @Test
    fun `pairing posts the token and device name`() = runBlocking {
        server.enqueue(MockResponse(200, headersOf(), """{"v":1,"deviceId":"d1","deviceToken":"tok","desktopName":"Desk"}"""))
        val link = PairingLink(listOf("127.0.0.1"), server.port, pin, "q8s0b5mZ0pXcVbGQ6n9n1Xb0b2r8u4nQ6r1x2y3z4A0", "Desk")
        assertEquals(PairReply(1, "d1", "tok", "Desk"), DesktopClient().pair(link, "Pixel 8"))
        val req = server.takeRequest()
        assertEquals("/v1/pair", req.url.encodedPath)
        assertEquals(null, req.headers["Authorization"])
        assertEquals(HamJson.parseToJsonElement("""{"token":"q8s0b5mZ0pXcVbGQ6n9n1Xb0b2r8u4nQ6r1x2y3z4A0","deviceName":"Pixel 8"}"""), HamJson.parseToJsonElement(req.body!!.utf8()))
        assertTrue(req.headers["Content-Type"]!!.startsWith("application/json"))
    }
}
