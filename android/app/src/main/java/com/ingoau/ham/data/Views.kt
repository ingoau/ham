package com.ingoau.ham.data

import com.ingoau.ham.net.StoredCookie
import com.ingoau.ham.sync.AccountGroup
import com.ingoau.ham.sync.AccountTag
import com.ingoau.ham.sync.Conflict
import com.ingoau.ham.sync.OutboxField
import com.ingoau.ham.sync.RemoteAccount
import com.ingoau.ham.sync.RemoteStatus

const val HCA_HOST = "auth.hackclub.com"
const val HCA_SESSION = "session_token"
const val SLACK_DOMAIN = "slack.com"
const val SLACK_SESSION = "d"

/** One account as the screens show it: the synced copy with the phone's queued edits and what it has seen. */
data class AccountView(
    val account: RemoteAccount,
    val status: RemoteStatus,
    /** The phone holds a Slack session for it that hasn't stopped working. */
    val slackSession: Boolean,
    /** The phone holds a Hack Club Auth session for it. */
    val hcaSession: Boolean,
    val pendingFields: Set<OutboxField>,
    val pendingTags: Boolean,
    val conflicts: List<Conflict>,
    val group: AccountGroup?,
    val tags: List<AccountTag>,
) {
    val id get() = account.id
    val displayName get() = displayName(account)
    val pending get() = pendingFields.isNotEmpty() || pendingTags
}

/** Local name, Slack display name, Slack full name, Hack Club first and last name, email. */
fun displayName(a: RemoteAccount): String =
    listOf(
        a.localName,
        a.slack.profile["display_name"].orEmpty(),
        a.slack.profile["real_name"].orEmpty(),
        "${a.firstName} ${a.lastName}",
        a.email,
    ).map { it.trim() }.firstOrNull { it.isNotEmpty() } ?: a.email

/** Up to two letters for an avatar. */
fun initials(name: String): String {
    val words = name.trim().split(Regex("[\\s._@-]+")).filter { it.isNotEmpty() && it.first().isLetterOrDigit() }
    return when {
        words.isEmpty() -> "?"
        words.size == 1 -> words[0].take(2).replaceFirstChar { it.uppercase() }
        else -> "${words[0].first()}${words[1].first()}".uppercase()
    }
}

fun cookieValue(cookies: List<StoredCookie>?, name: String, domain: String): String? =
    cookies?.firstOrNull { it.name == name && (it.domain == domain || it.domain.endsWith(".$domain")) }?.value

fun StoreData.view(a: RemoteAccount, nowMs: Long = System.currentTimeMillis()): AccountView {
    val jar = jars[a.id].orEmpty().filterNot { it.expired(nowMs) }
    val hcaToken = cookieValue(jar, HCA_SESSION, HCA_HOST)
    val slackToken = cookieValue(jar, SLACK_SESSION, SLACK_DOMAIN)
    val hcaEndedHere = hcaToken != null && hcaEnded[a.id] == hcaToken
    val effective = outbox.effective(a)
    val status = if (a.status == RemoteStatus.SignedIn && (hcaEndedHere)) RemoteStatus.SignedOut else a.status
    return AccountView(
        account = effective,
        status = status,
        slackSession = slackToken != null && slackEnded[a.id] != slackToken,
        hcaSession = hcaToken != null && !hcaEndedHere,
        pendingFields = OutboxField.entries.filter { outbox.pending(a.id, it) }.toSet(),
        pendingTags = outbox.pendingTags(a.id),
        conflicts = conflicts.filter { it.accountId == a.id },
        group = groups.firstOrNull { it.id == effective.groupId },
        tags = effective.tagIds.mapNotNull { id -> tags.firstOrNull { it.id == id } },
    )
}

fun StoreData.views(nowMs: Long = System.currentTimeMillis()): List<AccountView> = accounts.map { view(it, nowMs) }

/** Filters on the account list. */
sealed interface AccountFilter {
    data class Group(val id: String) : AccountFilter
    data class Tag(val id: String) : AccountFilter
    data class Status(val status: RemoteStatus) : AccountFilter
    data object Pending : AccountFilter
    data object Pinned : AccountFilter
}

/** A filter as a string, for saved UI state. */
fun AccountFilter.encode(): String = when (this) {
    is AccountFilter.Group -> "g:$id"
    is AccountFilter.Tag -> "t:$id"
    is AccountFilter.Status -> "s:${status.name}"
    AccountFilter.Pending -> "pending"
    AccountFilter.Pinned -> "pinned"
}

fun decodeAccountFilter(s: String): AccountFilter? = when {
    s.startsWith("g:") -> AccountFilter.Group(s.removePrefix("g:"))
    s.startsWith("t:") -> AccountFilter.Tag(s.removePrefix("t:"))
    s.startsWith("s:") -> RemoteStatus.entries.firstOrNull { it.name == s.removePrefix("s:") }?.let { AccountFilter.Status(it) }
    s == "pending" -> AccountFilter.Pending
    s == "pinned" -> AccountFilter.Pinned
    else -> null
}

fun List<AccountView>.filtered(query: String, filters: Set<AccountFilter>): List<AccountView> {
    val q = query.trim().lowercase()
    return filter { v ->
        val text = q.isEmpty() || listOf(
            v.displayName, v.account.email, v.account.localName, v.account.firstName, v.account.lastName,
            v.account.slack.profile["display_name"].orEmpty(), v.account.slack.profile["real_name"].orEmpty(),
            v.group?.name.orEmpty(),
        ).any { it.lowercase().contains(q) } || v.tags.any { it.name.lowercase().contains(q) }
        // Within a kind, any match; across kinds, all.
        val groups = filters.filterIsInstance<AccountFilter.Group>()
        val tags = filters.filterIsInstance<AccountFilter.Tag>()
        val statuses = filters.filterIsInstance<AccountFilter.Status>()
        text &&
            (groups.isEmpty() || groups.any { it.id == v.account.groupId }) &&
            (tags.isEmpty() || tags.any { it.id in v.account.tagIds }) &&
            (statuses.isEmpty() || statuses.any { it.status == v.status }) &&
            (AccountFilter.Pending !in filters || v.pending) &&
            (AccountFilter.Pinned !in filters || v.account.pinned)
    }
}
