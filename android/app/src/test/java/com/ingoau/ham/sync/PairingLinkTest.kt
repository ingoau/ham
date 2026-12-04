package com.ingoau.ham.sync

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class PairingLinkTest {
    private val fp = "n4bQgYhMfWWaL-qgxVrQFaO_TxsrC4Is0V1sFbDwCgg"
    private val token = "q8s0b5mZ0pXcVbGQ6n9n1Xb0b2r8u4nQ6r1x2y3z4A0"

    @Test
    fun `parses the desktop's link`() {
        val link = PairingLink.parse("ham-pair:1?h=100.101.102.103,ham-desktop.tail1234.ts.net&p=47173&fp=$fp&t=$token&n=Ingo%E2%80%99s%20MacBook")!!
        assertEquals(listOf("100.101.102.103", "ham-desktop.tail1234.ts.net"), link.hosts)
        assertEquals(47173, link.port)
        assertEquals(fp, link.pin)
        assertEquals(token, link.token)
        assertEquals("Ingo’s MacBook", link.desktopName)
    }

    @Test
    fun `tolerates whitespace, case and a missing name`() {
        val link = PairingLink.parse("  HAM-PAIR:1?p=1&h=fd7a:115c:a1e0::1&t=$token&fp=$fp \n")!!
        assertEquals(listOf("fd7a:115c:a1e0::1"), link.hosts)
        assertEquals("HAM", link.desktopName)
        assertEquals("[fd7a:115c:a1e0::1]", urlHost(link.hosts[0]))
        assertEquals("10.0.0.1", urlHost("10.0.0.1"))
    }

    @Test
    fun `rejects what it can't use`() {
        val ok = "h=10.0.0.1&p=47173&fp=$fp&t=$token"
        assertNull(PairingLink.parse("https://example.com/?$ok"))
        assertNull(PairingLink.parse("ham-pair:2?$ok"))
        assertNull(PairingLink.parse("ham-pair:1"))
        assertNull(PairingLink.parse("ham-pair:1?h=&p=47173&fp=$fp&t=$token"))
        assertNull(PairingLink.parse("ham-pair:1?h=10.0.0.1&p=0&fp=$fp&t=$token"))
        assertNull(PairingLink.parse("ham-pair:1?h=10.0.0.1&p=70000&fp=$fp&t=$token"))
        assertNull(PairingLink.parse("ham-pair:1?h=10.0.0.1&p=x&fp=$fp&t=$token"))
        assertNull(PairingLink.parse("ham-pair:1?h=10.0.0.1&p=47173&fp=short&t=$token"))
        assertNull(PairingLink.parse("ham-pair:1?h=10.0.0.1&p=47173&fp=$fp=&t=$token"))
        assertNull(PairingLink.parse("ham-pair:1?h=10.0.0.1&p=47173&fp=$fp&t="))
        assertNull(PairingLink.parse("ham-pair:1?h=10.0.0.1&p=47173&fp=$fp&t=not+base64"))
    }
}
