package com.ingoau.ham.sync

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive

/** An outbox edit the desktop turned down, shown on the field as "Changed on desktop". */
@Serializable
data class Conflict(
    val editId: String,
    val accountId: String,
    /** The field, or null for a tag op. */
    val field: OutboxField? = null,
    val tagId: String? = null,
    /** What the phone tried to set. */
    val mine: JsonElement = JsonNull,
    /** The desktop's value when it turned the edit down. */
    val current: JsonElement = JsonNull,
    val reason: RejectionReason = RejectionReason.Changed,
)

/**
 * The queue of HAM-only edits waiting for the desktop, oldest first. Pure: every change returns a
 * new Outbox.
 *
 * The desktop checks each field edit's `base` against the account as it was before the batch, so a
 * batch holds at most one edit per account and field: a second edit before the next sync replaces
 * the first, keeping its base. Edits already sent (`inFlight`) are never changed, so a reply for
 * them can't remove a newer one.
 */
@Serializable
data class Outbox(val edits: List<OutboxEdit> = emptyList()) {

    /** The account as the phone should show it: the synced copy with every queued edit applied. */
    fun effective(account: RemoteAccount): RemoteAccount =
        edits.filter { it.accountId == account.id }.fold(account) { a, e ->
            when (e) {
                is OutboxEdit.Field -> a.withField(e.field, e.value)
                is OutboxEdit.Tag -> a.copy(tagIds = if (e.on) (a.tagIds + e.tagId).distinct() else a.tagIds - e.tagId)
            }
        }

    /** Whether an edit for this field (or any tag) is still waiting for the desktop. */
    fun pending(accountId: String, field: OutboxField): Boolean =
        edits.any { it is OutboxEdit.Field && it.accountId == accountId && it.field == field }

    fun pendingTags(accountId: String): Boolean = edits.any { it is OutboxEdit.Tag && it.accountId == accountId }

    /**
     * Queue a field edit. [synced] is the desktop's copy of the account. Returns the outbox
     * unchanged when the value is already what the phone shows.
     */
    fun setField(synced: RemoteAccount, field: OutboxField, value: JsonElement, inFlight: Set<String>, newId: () -> String): Outbox {
        val same = { e: OutboxEdit -> e is OutboxEdit.Field && e.accountId == synced.id && e.field == field }
        val open = edits.lastOrNull { same(it) && it.id !in inFlight } as OutboxEdit.Field?
        // The base is the value the phone showed before any edit that hasn't been sent yet.
        val base = open?.base ?: Outbox(edits.filter { !same(it) || it.id in inFlight }).effective(synced).fieldValue(field)
        val rest = edits.filter { it !== open }
        if (base.plain() == value.plain()) return Outbox(rest)
        val edit = OutboxEdit.Field(open?.id ?: newId(), synced.id, field, base, value)
        return Outbox(if (open == null) rest + edit else edits.map { if (it === open) edit else it })
    }

    /** Queue a tag op. Dropped when it only undoes an op that hasn't been sent. */
    fun setTag(synced: RemoteAccount, tagId: String, on: Boolean, inFlight: Set<String>, newId: () -> String): Outbox {
        val same = { e: OutboxEdit -> e is OutboxEdit.Tag && e.accountId == synced.id && e.tagId == tagId }
        val open = edits.lastOrNull { same(it) && it.id !in inFlight }
        val rest = edits.filter { it !== open }
        val before = Outbox(rest).effective(synced).tagIds.contains(tagId)
        if (before == on) return Outbox(rest)
        return Outbox(rest + OutboxEdit.Tag(open?.id ?: newId(), synced.id, tagId, on))
    }

    /**
     * Fold in a sync reply: applied and rejected edits leave the queue; rejected ones (whatever the
     * reason) become conflicts. Edits the desktop didn't answer for (queued while the sync ran, or
     * past the desktop's per-sync limit) stay.
     */
    fun afterSync(reply: SyncReply): Pair<Outbox, List<Conflict>> {
        val rejected = reply.rejected.associateBy { it.id }
        val done = reply.applied.toSet() + rejected.keys
        val conflicts = edits.mapNotNull { e ->
            val r = rejected[e.id] ?: return@mapNotNull null
            when (e) {
                is OutboxEdit.Field -> Conflict(e.id, e.accountId, field = e.field, mine = e.value, current = r.current, reason = r.reason)
                is OutboxEdit.Tag -> Conflict(e.id, e.accountId, tagId = e.tagId, mine = JsonPrimitive(e.on), current = r.current, reason = r.reason)
            }
        }
        return Outbox(edits.filter { it.id !in done }).merged() to conflicts
    }

    /**
     * One field edit per account and field. An edit the desktop didn't get to can leave two (the
     * unanswered one and a newer one made while it was in flight): the first keeps its id and base
     * and takes the newest value, since the desktop hasn't applied it.
     */
    private fun merged(): Outbox {
        val fields = edits.filterIsInstance<OutboxEdit.Field>().groupBy { it.accountId to it.field }
        if (fields.values.none { it.size > 1 }) return this
        val out = edits.mapNotNull { e ->
            if (e !is OutboxEdit.Field) return@mapNotNull e
            val same = fields.getValue(e.accountId to e.field)
            when {
                same.size == 1 -> e
                e !== same.first() -> null
                else -> e.copy(value = same.last().value).takeIf { it.base.plain() != it.value.plain() }
            }
        }
        return Outbox(out)
    }
}
