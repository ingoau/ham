package com.ingoau.ham.sync

import com.ingoau.ham.Fixtures
import kotlinx.serialization.KSerializer
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

class ProtocolTest {
    private fun <T> parse(name: String, serializer: KSerializer<T>): T = HamJson.decodeFromString(serializer, Fixtures.text("remote/$name"))

    private val serializers: Map<String, KSerializer<*>> = mapOf(
        "error-locked.json" to RemoteError.serializer(),
        "pair-reply.json" to PairReply.serializer(),
        "pair-request.json" to PairRequest.serializer(),
        "ping-reply.json" to PingReply.serializer(),
        "sync-reply.json" to SyncReply.serializer(),
        "sync-reply-locked.json" to SyncReply.serializer(),
        "sync-request.json" to SyncRequest.serializer(),
    )

    @Test
    fun `every contract fixture parses`() {
        val files = File(Fixtures.dir, "remote").listFiles { f -> f.extension == "json" }!!.map { it.name }.sorted()
        assertTrue("fixtures found", files.isNotEmpty())
        for (name in files) {
            val serializer = serializers[name] ?: error("No type for fixture $name: add it to ProtocolTest")
            assertNotNull(name, HamJson.decodeFromString(serializer, Fixtures.text("remote/$name")))
        }
    }

    @Test
    fun `sync reply`() {
        val r = parse("sync-reply.json", SyncReply.serializer())
        assertEquals(1, r.v)
        assertFalse(r.locked)
        assertEquals(listOf("e1", "e2", "e3", "e4"), r.applied)
        assertEquals(3, r.accounts.size)
        val a1 = r.accounts[0]
        assertEquals("Club leads", a1.localName)
        assertEquals(RemoteStatus.SignedIn, a1.status)
        assertTrue(a1.pinned)
        assertEquals("g1", a1.groupId)
        assertEquals("U0123ABCD", a1.slack.id)
        assertEquals("https://hackclub.com", a1.slack.profile["Xf01.url"])
        assertEquals(RemoteStatus.SignedOut, r.accounts[1].status)
        assertEquals(listOf("t1"), r.accounts[1].tagIds)
        assertEquals(RemoteStatus.SigningIn, r.accounts[2].status)
        assertNull(r.accounts[2].slack.linked)
        assertEquals(listOf(AccountGroup("g1", "Personal")), r.groups)
        assertEquals(AccountTag("t1", "Alt", "teal"), r.tags.single())
        assertEquals(listOf(SlackFieldKind.Link, SlackFieldKind.Text, SlackFieldKind.Date, SlackFieldKind.Person), r.slackFields.map { it.kind })
        assertFalse(r.slackFields.last().editable)
        val cookies = r.sessions!!.getValue("a1")
        assertEquals(listOf("session_token", "d", "d-s", "b"), cookies.map { it.name })
        assertTrue(cookies[0].hostOnly)
        assertEquals(1798970400L, cookies[0].expires)
        assertNull(cookies[3].expires)
        assertNull(cookies[3].sameSite)
        assertEquals(listOf("100.101.102.103", "ham-desktop.tail1234.ts.net"), r.addresses)
        assertEquals(47173, r.port)
    }

    @Test
    fun `locked sync reply has no sessions and keeps rejections`() {
        val r = parse("sync-reply-locked.json", SyncReply.serializer())
        assertTrue(r.locked)
        assertNull(r.sessions)
        assertEquals(SyncRejection("e9", RejectionReason.Changed, JsonPrimitive("Work")), r.rejected[0])
        assertEquals(SyncRejection("e10", RejectionReason.NotFound, JsonNull), r.rejected[1])
    }

    @Test
    fun `malformed and unknown rejection reasons decode`() {
        val r = HamJson.decodeFromString(
            SyncReply.serializer(),
            """{"v":1,"desktopName":"D","syncedAt":"","locked":true,"rejected":[{"id":"e1","reason":"malformed","current":null},{"id":"e2","reason":"something-new","current":null}]}""",
        )
        assertEquals(listOf(RejectionReason.Malformed, RejectionReason.Other), r.rejected.map { it.reason })
    }

    @Test
    fun `sync request round-trips exactly`() {
        val text = Fixtures.text("remote/sync-request.json")
        val req = HamJson.decodeFromString(SyncRequest.serializer(), text)
        assertEquals(
            listOf(
                OutboxEdit.localName("e1", "a1", "", "Club leads"),
                OutboxEdit.groupId("e2", "a1", null, "g1"),
                OutboxEdit.pinned("e3", "a1", false, true),
                OutboxEdit.Tag("e4", "a2", "t1", true),
            ),
            req.outbox,
        )
        assertEquals(listOf("a2"), req.touched)
        // What the phone sends is what the desktop's fixture says, key for key (base: null included).
        assertEquals(HamJson.parseToJsonElement(text), HamJson.encodeToJsonElement(SyncRequest.serializer(), req))
    }

    @Test
    fun `pairing and ping`() {
        assertEquals(PairRequest("q8s0b5mZ0pXcVbGQ6n9n1Xb0b2r8u4nQ6r1x2y3z4A0", "Pixel 8"), parse("pair-request.json", PairRequest.serializer()))
        val reply = parse("pair-reply.json", PairReply.serializer())
        assertEquals("Ingo’s MacBook", reply.desktopName)
        assertEquals("Zx9Kp2Lm4Nq6Rs8Tu0Vw2Xy4Za6Bc8De0Fg2Hi4Jk6", reply.deviceToken)
        assertEquals(PingReply(1, "Ingo’s MacBook", false), parse("ping-reply.json", PingReply.serializer()))
        assertEquals(HamJson.parseToJsonElement(Fixtures.text("remote/pair-request.json")), HamJson.encodeToJsonElement(PairRequest.serializer(), parse("pair-request.json", PairRequest.serializer())))
    }

    @Test
    fun `errors`() {
        val e = parse("error-locked.json", RemoteError.serializer()).error
        assertEquals("locked", e.code)
        assertEquals(RemoteErrorCode.Locked, e.known)
        assertNull(RemoteErrorBody("something-new").known)
    }
}
