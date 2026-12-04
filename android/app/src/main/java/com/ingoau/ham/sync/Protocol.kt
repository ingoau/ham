// The protocol between HAM on the desktop and HAM for Android, v1.
// Mirrors src/shared/remote.ts (docs/mobile-protocol.md). Both test suites parse
// the examples in tests/fixtures/remote/.
@file:OptIn(ExperimentalSerializationApi::class)

package com.ingoau.ham.sync

import kotlinx.serialization.ExperimentalSerializationApi
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonClassDiscriminator
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.contentOrNull

const val REMOTE_VERSION = 1
const val REMOTE_DEFAULT_PORT = 47173
const val PAIR_SCHEME = "ham-pair"

/** The JSON settings for the wire and for the phone's store. */
val HamJson = Json {
    ignoreUnknownKeys = true
    encodeDefaults = true
    explicitNulls = true
    coerceInputValues = true
}

/** Where an account is, as the phone needs it. Every sign-in in progress is `signing-in`. */
@Serializable
enum class RemoteStatus {
    @SerialName("signed-in") SignedIn,
    @SerialName("signed-out") SignedOut,
    @SerialName("signing-in") SigningIn,
}

/**
 * Slack profile values, keyed by field id: the standard fields by name (real_name, display_name,
 * title, pronouns, tz, status_emoji, status_text, status_expiration) and the workspace's own fields
 * by Slack element id. A link field has "<id>.text" and "<id>.url"; a people field holds
 * comma-separated user ids.
 */
typealias SlackProfile = Map<String, String>

@Serializable
data class RemoteSlack(
    val linked: Boolean? = null,
    val id: String? = null,
    /** The desktop holds a working Slack session for it. */
    val session: Boolean = false,
    val profile: Map<String, String> = emptyMap(),
    val users: Map<String, String> = emptyMap(),
    val fetchedAt: String? = null,
)

/** One account, as the phone sees it. */
@Serializable
data class RemoteAccount(
    val id: String,
    val email: String,
    val localName: String = "",
    val firstName: String = "",
    val lastName: String = "",
    val phone: String = "",
    val hasLegalName: Boolean = false,
    val status: RemoteStatus = RemoteStatus.SignedOut,
    val expiresAt: String? = null,
    val pinned: Boolean = false,
    val groupId: String? = null,
    val tagIds: List<String> = emptyList(),
    val slack: RemoteSlack = RemoteSlack(),
)

/** A cookie from an account's partition. `expires` is Unix seconds, null for a session cookie. */
@Serializable
data class RemoteCookie(
    val name: String,
    val value: String,
    val domain: String,
    val hostOnly: Boolean,
    val path: String = "/",
    val expires: Long? = null,
    val secure: Boolean = false,
    val httpOnly: Boolean = false,
    val sameSite: String? = null,
)

@Serializable
data class AccountGroup(val id: String, val name: String)

@Serializable
data class AccountTag(val id: String, val name: String, val color: String = "gray")

@Serializable
enum class SlackFieldKind {
    @SerialName("text") Text,
    @SerialName("date") Date,
    @SerialName("link") Link,
    @SerialName("person") Person,
}

/** One of the workspace's own profile fields, as Slack lists it (users.profile.getSections). */
@Serializable
data class SlackFieldDef(
    val id: String,
    val section: String,
    val sectionLabel: String = "",
    val sectionType: String = "",
    val label: String,
    val hint: String = "",
    val kind: SlackFieldKind,
    val editable: Boolean,
    val key: String,
)

@Serializable
enum class OutboxField {
    @SerialName("localName") LocalName,
    @SerialName("groupId") GroupId,
    @SerialName("pinned") Pinned,
}

/** An edit to a HAM-only field, made on the phone. */
@Serializable
@JsonClassDiscriminator("kind")
sealed interface OutboxEdit {
    val id: String
    val accountId: String

    /**
     * `base` and `value` are a string for localName, a string or null for groupId and a boolean
     * for pinned. Use the factory functions to build one.
     */
    @Serializable
    @SerialName("field")
    data class Field(
        override val id: String,
        override val accountId: String,
        val field: OutboxField,
        val base: JsonElement = JsonNull,
        val value: JsonElement = JsonNull,
    ) : OutboxEdit

    @Serializable
    @SerialName("tag")
    data class Tag(
        override val id: String,
        override val accountId: String,
        val tagId: String,
        val on: Boolean,
    ) : OutboxEdit

    companion object {
        fun localName(id: String, accountId: String, base: String, value: String) =
            Field(id, accountId, OutboxField.LocalName, JsonPrimitive(base), JsonPrimitive(value))

        fun groupId(id: String, accountId: String, base: String?, value: String?) =
            Field(id, accountId, OutboxField.GroupId, JsonPrimitive(base), JsonPrimitive(value))

        fun pinned(id: String, accountId: String, base: Boolean, value: Boolean) =
            Field(id, accountId, OutboxField.Pinned, JsonPrimitive(base), JsonPrimitive(value))
    }
}

/** A field value as a plain Kotlin value: String, Boolean or null. */
fun JsonElement.plain(): Any? = when {
    this is JsonNull -> null
    this is JsonPrimitive && isString -> content
    this is JsonPrimitive -> booleanOrNull ?: contentOrNull
    else -> toString()
}

/** The field's value on an account, as the wire carries it. */
fun RemoteAccount.fieldValue(field: OutboxField): JsonElement = when (field) {
    OutboxField.LocalName -> JsonPrimitive(localName)
    OutboxField.GroupId -> JsonPrimitive(groupId)
    OutboxField.Pinned -> JsonPrimitive(pinned)
}

/** The account with a field edit applied. */
fun RemoteAccount.withField(field: OutboxField, value: JsonElement): RemoteAccount = when (field) {
    OutboxField.LocalName -> copy(localName = (value.plain() as? String) ?: "")
    OutboxField.GroupId -> copy(groupId = value.plain() as? String)
    OutboxField.Pinned -> copy(pinned = value.plain() as? Boolean ?: false)
}

@Serializable
data class PairRequest(val token: String, val deviceName: String)

@Serializable
data class PairReply(
    val v: Int,
    val deviceId: String,
    /** The phone's bearer token for every later request. */
    val deviceToken: String,
    val desktopName: String,
)

@Serializable
data class SyncRequest(
    val outbox: List<OutboxEdit>,
    /** Accounts the phone saved on Hack Club Auth or Slack, or saw signed out, since the last sync. */
    val touched: List<String>,
)

@Serializable
enum class RejectionReason {
    @SerialName("changed") Changed,
    @SerialName("not-found") NotFound,

    /** The desktop couldn't read the edit. */
    @SerialName("malformed") Malformed,

    /** A reason this version doesn't know. */
    @SerialName("other") Other,
}

@Serializable
data class SyncRejection(
    val id: String,
    /** Unknown reasons decode as [RejectionReason.Other] (`coerceInputValues`). */
    val reason: RejectionReason = RejectionReason.Other,
    /** The desktop's value now (for a field edit), or null. */
    val current: JsonElement = JsonNull,
)

@Serializable
data class SyncReply(
    val v: Int,
    val desktopName: String,
    val syncedAt: String,
    /** HAM is locked on the desktop, so `sessions` was left out. */
    val locked: Boolean,
    val applied: List<String> = emptyList(),
    val rejected: List<SyncRejection> = emptyList(),
    /** In the desktop's order. */
    val accounts: List<RemoteAccount> = emptyList(),
    val groups: List<AccountGroup> = emptyList(),
    val tags: List<AccountTag> = emptyList(),
    val slackFields: List<SlackFieldDef> = emptyList(),
    /** Per account id: its auth.hackclub.com `session_token` and every .slack.com cookie. Absent while locked. */
    val sessions: Map<String, List<RemoteCookie>>? = null,
    /** Where the phone can reach the desktop now. */
    val addresses: List<String> = emptyList(),
    val port: Int = REMOTE_DEFAULT_PORT,
)

@Serializable
data class PingReply(val v: Int, val desktopName: String, val locked: Boolean)

@Serializable
enum class RemoteErrorCode {
    @SerialName("bad-request") BadRequest,
    @SerialName("unpaired") Unpaired,
    @SerialName("locked") Locked,
    @SerialName("expired") Expired,
    @SerialName("declined") Declined,
    @SerialName("busy") Busy,
    @SerialName("not-found") NotFound,
    @SerialName("too-large") TooLarge,
    @SerialName("unavailable") Unavailable,
}

@Serializable
data class RemoteErrorBody(val code: String, val message: String = "") {
    /** The code as an enum, or null for one this version doesn't know. */
    val known: RemoteErrorCode?
        get() = RemoteErrorCode.entries.firstOrNull { it.wireName == code }
}

@Serializable
data class RemoteError(val error: RemoteErrorBody)

val RemoteErrorCode.wireName: String
    get() = when (this) {
        RemoteErrorCode.BadRequest -> "bad-request"
        RemoteErrorCode.Unpaired -> "unpaired"
        RemoteErrorCode.Locked -> "locked"
        RemoteErrorCode.Expired -> "expired"
        RemoteErrorCode.Declined -> "declined"
        RemoteErrorCode.Busy -> "busy"
        RemoteErrorCode.NotFound -> "not-found"
        RemoteErrorCode.TooLarge -> "too-large"
        RemoteErrorCode.Unavailable -> "unavailable"
    }
