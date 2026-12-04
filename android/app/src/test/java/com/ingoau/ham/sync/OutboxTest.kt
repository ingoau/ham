package com.ingoau.ham.sync

import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class OutboxTest {
    private val account = RemoteAccount("a1", "a@b.co", localName = "", groupId = null, pinned = false, tagIds = listOf("t1"))
    private var n = 0
    private val id = { "e${++n}" }

    private fun reply(applied: List<String> = emptyList(), rejected: List<SyncRejection> = emptyList()) =
        SyncReply(v = 1, desktopName = "D", syncedAt = "", locked = false, applied = applied, rejected = rejected)

    @Test
    fun `a field edit carries the value the phone showed`() {
        val o = Outbox().setField(account, OutboxField.LocalName, JsonPrimitive("Club"), emptySet(), id)
        assertEquals(listOf(OutboxEdit.localName("e1", "a1", "", "Club")), o.edits)
        assertEquals("Club", o.effective(account).localName)
        assertTrue(o.pending("a1", OutboxField.LocalName))
    }

    @Test
    fun `a second edit before sync replaces the first and keeps its base`() {
        val o = Outbox()
            .setField(account, OutboxField.GroupId, JsonPrimitive("g1"), emptySet(), id)
            .setField(account, OutboxField.GroupId, JsonPrimitive("g2"), emptySet(), id)
        assertEquals(listOf(OutboxEdit.groupId("e1", "a1", null, "g2")), o.edits)
    }

    @Test
    fun `editing back to the start drops the edit`() {
        val o = Outbox()
            .setField(account, OutboxField.Pinned, JsonPrimitive(true), emptySet(), id)
            .setField(account, OutboxField.Pinned, JsonPrimitive(false), emptySet(), id)
        assertTrue(o.edits.isEmpty())
        assertTrue(Outbox().setField(account, OutboxField.LocalName, JsonPrimitive(""), emptySet(), id).edits.isEmpty())
    }

    @Test
    fun `an edit already sent is left alone, and the next one builds on it`() {
        val sent = Outbox().setField(account, OutboxField.LocalName, JsonPrimitive("A"), emptySet(), id)
        val o = sent.setField(account, OutboxField.LocalName, JsonPrimitive("B"), setOf("e1"), id)
        assertEquals(listOf(OutboxEdit.localName("e1", "a1", "", "A"), OutboxEdit.localName("e2", "a1", "A", "B")), o.edits)
        assertEquals("B", o.effective(account).localName)
        // The reply for the first leaves the second queued.
        val (after, conflicts) = o.afterSync(reply(applied = listOf("e1")))
        assertEquals(listOf(OutboxEdit.localName("e2", "a1", "A", "B")), after.edits)
        assertTrue(conflicts.isEmpty())
    }

    @Test
    fun `tag ops toggle and cancel out`() {
        val off = Outbox().setTag(account, "t1", false, emptySet(), id)
        assertEquals(listOf(OutboxEdit.Tag("e1", "a1", "t1", false)), off.edits)
        assertEquals(emptyList<String>(), off.effective(account).tagIds)
        assertTrue(off.pendingTags("a1"))
        assertTrue(off.setTag(account, "t1", true, emptySet(), id).edits.isEmpty())
        assertTrue(Outbox().setTag(account, "t1", true, emptySet(), id).edits.isEmpty())
        val on = Outbox().setTag(account, "t2", true, emptySet(), id)
        assertEquals(listOf("t1", "t2"), on.effective(account).tagIds)
    }

    @Test
    fun `a sync reply clears applied and rejected edits and turns rejections into conflicts`() {
        val o = Outbox()
            .setField(account, OutboxField.LocalName, JsonPrimitive("Club"), emptySet(), id)
            .setField(account, OutboxField.GroupId, JsonPrimitive("g1"), emptySet(), id)
            .setTag(account, "t9", true, emptySet(), id)
            .setField(account.copy(id = "a2"), OutboxField.Pinned, JsonPrimitive(true), emptySet(), id)
        assertEquals(4, o.edits.size)
        val (after, conflicts) = o.afterSync(
            reply(
                applied = listOf("e1"),
                rejected = listOf(SyncRejection("e2", RejectionReason.Changed, JsonPrimitive("g7")), SyncRejection("e3", RejectionReason.NotFound)),
            ),
        )
        assertEquals(listOf("e4"), after.edits.map { it.id })
        assertEquals(
            listOf(
                Conflict("e2", "a1", field = OutboxField.GroupId, mine = JsonPrimitive("g1"), current = JsonPrimitive("g7"), reason = RejectionReason.Changed),
                Conflict("e3", "a1", tagId = "t9", mine = JsonPrimitive(true), current = JsonNull, reason = RejectionReason.NotFound),
            ),
            conflicts,
        )
    }

    @Test
    fun `a malformed rejection drops the edit and becomes a conflict`() {
        val o = Outbox().setField(account, OutboxField.LocalName, JsonPrimitive("Club"), emptySet(), id)
        val (after, conflicts) = o.afterSync(reply(rejected = listOf(SyncRejection("e1", RejectionReason.Malformed))))
        assertTrue(after.edits.isEmpty())
        assertEquals(RejectionReason.Malformed, conflicts.single().reason)
    }

    @Test
    fun `edits the desktop didn't answer for stay pending`() {
        var o = Outbox()
        repeat(3) { i -> o = o.setField(account.copy(id = "a$i"), OutboxField.Pinned, JsonPrimitive(true), emptySet(), id) }
        val (after, conflicts) = o.afterSync(reply(applied = listOf("e1")))
        assertEquals(listOf("e2", "e3"), after.edits.map { it.id })
        assertTrue(conflicts.isEmpty())
    }

    @Test
    fun `an unanswered edit takes the value of a newer one for the same field`() {
        val sent = Outbox().setField(account, OutboxField.LocalName, JsonPrimitive("A"), emptySet(), id)
        val o = sent.setField(account, OutboxField.LocalName, JsonPrimitive("B"), setOf("e1"), id)
        assertEquals(2, o.edits.size)
        // The desktop didn't get to e1: it still has the old base, so the queue keeps one edit.
        val (after, _) = o.afterSync(reply())
        assertEquals(listOf(OutboxEdit.localName("e1", "a1", "", "B")), after.edits)
        // Edited back to the start: nothing left to send.
        val back = sent.setField(account, OutboxField.LocalName, JsonPrimitive(""), setOf("e1"), id)
        assertTrue(back.afterSync(reply()).first.edits.isEmpty())
    }

    @Test
    fun `the outbox survives the store's JSON`() {
        val o = Outbox()
            .setField(account, OutboxField.GroupId, JsonPrimitive("g1"), emptySet(), id)
            .setTag(account, "t2", true, emptySet(), id)
        assertEquals(o, HamJson.decodeFromString(Outbox.serializer(), HamJson.encodeToString(Outbox.serializer(), o)))
    }
}
