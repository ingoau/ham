// Reading and writing Slack profiles the way Slack's own web client does, as pure functions over
// Slack's JSON. Ported from src/main/slack-profile.ts and tested against the same fixtures.
package com.ingoau.ham.slack

import com.ingoau.ham.sync.HamJson
import com.ingoau.ham.sync.SlackFieldDef
import com.ingoau.ham.sync.SlackFieldKind
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.put
import java.text.Normalizer
import java.time.Instant
import java.time.OffsetDateTime

/** Hack Club's Slack workspace. */
const val HACK_CLUB_TEAM = "T0266FRGM"

/** The standard fields users.profile.set takes. */
val STANDARD_KEYS = listOf("real_name", "display_name", "pronouns", "status_emoji", "status_text")

/** Slack's status_expiration (Unix seconds, 0 for never) as HAM keeps it: an ISO time, or "" for never. */
fun expiryFromSlack(seconds: Any?): String {
    val n = when (seconds) {
        is Number -> seconds.toDouble()
        is String -> seconds.trim().ifEmpty { "0" }.toDoubleOrNull()
        is JsonPrimitive -> if (seconds is JsonNull) 0.0 else seconds.doubleOrNull ?: seconds.contentOrNull?.trim()?.ifEmpty { "0" }?.toDoubleOrNull()
        null -> 0.0
        else -> null
    } ?: return ""
    if (!n.isFinite() || n <= 0) return ""
    return Instant.ofEpochMilli((n * 1000).toLong()).toString()
}

/** HAM's status expiry back to Slack's Unix seconds (0 for never). */
fun expiryToSlack(value: String): Long {
    val v = value.trim()
    if (v.isEmpty()) return 0
    val ms = runCatching { Instant.parse(v).toEpochMilli() }
        .recoverCatching { OffsetDateTime.parse(v).toInstant().toEpochMilli() }
        .getOrNull() ?: return 0
    return Math.floorDiv(ms, 1000L)
}

data class SlackAuth(
    val token: String,
    /** Origin for API calls, e.g. "https://hackclub.enterprise.slack.com/". */
    val api: String,
    val userId: String,
)

@Serializable
private data class ClientTeam(
    val id: String? = null,
    val url: String? = null,
    val domain: String? = null,
    val token: String? = null,
    @SerialName("user_id") val userId: String? = null,
    @SerialName("enterprise_id") val enterpriseId: String? = null,
    @SerialName("enterprise_api_token") val enterpriseApiToken: String? = null,
)

@Serializable
private data class IncomingConfig(val teams: Map<String, ClientTeam> = emptyMap())

private val INCOMING = Regex("""incomingConfig\s*=\s*JSON\.stringify\((\{.*\})\);""", RegexOption.DOT_MATCHES_ALL)

private data class FoundTeams(val team: ClientTeam, val userId: String, val org: ClientTeam?)

private fun clientTeams(html: String): FoundTeams? {
    val m = INCOMING.find(html) ?: return null
    val teams = runCatching { HamJson.decodeFromString(IncomingConfig.serializer(), m.groupValues[1]).teams }.getOrNull() ?: return null
    val team = teams[HACK_CLUB_TEAM] ?: teams.values.firstOrNull { it.domain == "hackclub" && it.id?.startsWith("E") != true }
    val userId = team?.userId ?: return null
    return FoundTeams(team, userId, team.enterpriseId?.let { teams[it] })
}

/** The Hack Club token from app.slack.com/auth?app=client, or null if the page has none (signed out). */
fun parseClientAuth(html: String): SlackAuth? {
    val (team, userId, org) = clientTeams(html) ?: return null
    if (team.enterpriseApiToken != null && org?.url != null) return SlackAuth(team.enterpriseApiToken, withSlash(org.url), userId)
    if (team.token != null && team.url != null) return SlackAuth(team.token, withSlash(team.url), userId)
    return null
}

private fun withSlash(url: String) = if (url.endsWith("/")) url else "$url/"

@Serializable
data class WritePermissions(val ui: Boolean? = null)

/** A profile element from users.profile.getSections (only the parts HAM uses). */
@Serializable
data class RawElement(
    @SerialName("__typename") val typename: String? = null,
    val elementId: String? = null,
    val elementKey: String? = null,
    val label: String? = null,
    val hint: String? = null,
    val isHidden: Boolean? = null,
    val isScimManaged: Boolean? = null,
    val permissions: WritePermissions? = null,
    val text: String? = null,
    val date: String? = null,
    val uri: String? = null,
    val displayText: String? = null,
    val persons: JsonElement? = null,
    val fileId: String? = null,
    val blocks: JsonElement? = null,
    val tags: JsonElement? = null,
    val city: String? = null,
    val country: String? = null,
    val description: String? = null,
    val state: String? = null,
)

@Serializable
data class RawSection(
    val sectionId: String? = null,
    val label: String? = null,
    val type: String? = null,
    val profileElements: List<RawElement>? = null,
)

/** The sections in a users.profile.getSections response. */
fun sectionsOf(res: JsonElement?): List<RawSection> {
    val list = runCatching {
        res!!.jsonObject["result"]!!.jsonObject["data"]!!.jsonObject["user"]!!.jsonObject["profileSections"]
    }.getOrNull() as? JsonArray ?: return emptyList()
    return list.mapNotNull { runCatching { HamJson.decodeFromJsonElement<RawSection>(it) }.getOrNull() }
}

private val KINDS = mapOf(
    "ProfileTextElement" to SlackFieldKind.Text,
    "ProfileDateElement" to SlackFieldKind.Date,
    "ProfileLinkElement" to SlackFieldKind.Link,
    "ProfilePersonElement" to SlackFieldKind.Person,
)

/** Slack's own fields that HAM shows elsewhere: the title (a standard field) and the email (the account's). */
private val ELSEWHERE = setOf("title", "email")

private fun personIds(e: RawElement): List<String> = (e.persons as? JsonArray).orEmpty().mapNotNull { p ->
    when (p) {
        is JsonPrimitive -> p.contentOrNull
        is JsonObject -> (p["id"] as? JsonPrimitive)?.contentOrNull
        else -> null
    }?.takeIf { it.isNotEmpty() }
}

/** A template key from a label, like the desktop's slugKey (src/shared/fields.ts). */
fun slugKey(label: String, fallback: String): String {
    val slug = Normalizer.normalize(label, Normalizer.Form.NFKD)
        .lowercase()
        .replace(Regex("[^a-z0-9]+"), "_")
        .trim('_')
    if (slug.isEmpty()) return fallback.lowercase()
    return if (slug.first().isDigit()) "f_$slug" else slug
}

data class ParsedSections(
    val fields: List<SlackFieldDef>,
    /** Values for the fields, plus `title`. */
    val values: Map<String, String>,
)

private val ZERO_WIDTH = Regex("[\\u200b-\\u200d\\ufeff]")

/** The workspace's own fields and this user's values for them. */
fun parseSections(sections: List<RawSection>): ParsedSections {
    val fields = mutableListOf<SlackFieldDef>()
    val values = linkedMapOf<String, String>()
    val used = mutableSetOf<String>()
    for (s in sections) {
        for (e in s.profileElements.orEmpty()) {
            val id = e.elementId ?: continue
            if (e.elementKey == "title") {
                values["title"] = e.text ?: ""
                continue
            }
            val kind = KINDS[e.typename ?: ""]
            // Fields without a visible label (Hack Club has a "​" one) are decoration, not data.
            val label = (e.label ?: "").replace(ZERO_WIDTH, "").trim()
            if (kind == null || label.isEmpty() || e.isHidden == true || (e.elementKey ?: "") in ELSEWHERE) continue
            var key = slugKey(label, id)
            var n = 2
            while (key in used) key = "${slugKey(label, id)}_${n++}"
            used += key
            fields += SlackFieldDef(
                id = id,
                section = s.sectionId ?: "",
                sectionLabel = s.label ?: "",
                sectionType = s.type ?: "",
                label = label,
                hint = (e.hint ?: "").trim(),
                kind = kind,
                // Slack's own form also leaves out SCIM-managed people fields.
                editable = e.permissions?.ui == true && !(kind == SlackFieldKind.Person && e.isScimManaged == true),
                key = key,
            )
            when (kind) {
                SlackFieldKind.Link -> {
                    values["$id.text"] = e.displayText ?: ""
                    values["$id.url"] = e.uri ?: ""
                }
                SlackFieldKind.Person -> values[id] = personIds(e).joinToString(",")
                SlackFieldKind.Date -> values[id] = e.date ?: ""
                SlackFieldKind.Text -> values[id] = e.text ?: ""
            }
        }
    }
    return ParsedSections(fields, values)
}

/**
 * Which element ids a change to these value keys touches ("Pe1.url" → "Pe1"; "title" → the title
 * element). The desktop matches custom field keys by their "Pe" prefix; this matches them against
 * the sections' element ids, which gives the same answer for Slack's ids.
 */
fun changedElements(sections: List<RawSection>, changes: Map<String, String>): Set<String> {
    val elements = sections.flatMap { it.profileElements.orEmpty() }
    val ids = elements.mapNotNull { it.elementId }.toSet()
    val out = linkedSetOf<String>()
    for (key in changes.keys) {
        if (key == "title") {
            elements.firstOrNull { it.elementKey == "title" }?.elementId?.let { out += it }
        } else {
            val id = key.substringBefore('.')
            if (id.startsWith("Pe") || id in ids) out += id
        }
    }
    return out
}

/** A section holds an element HAM doesn't know how to send back. */
class UnknownElementException(label: String) :
    Exception("HAM can’t save this part of the Slack profile yet (it has a “$label” field HAM doesn’t know).")

/**
 * The `elements` users.profile.setSections takes for one section: every element in it, as Slack's
 * form sends them (empty ones as null), with the changes applied.
 */
fun sectionElements(section: RawSection, changes: Map<String, String>): List<JsonObject> {
    val out = mutableListOf<JsonObject>()
    for (e in section.profileElements.orEmpty()) {
        val id = e.elementId ?: continue
        // Only new values are tidied: untouched ones go back exactly as Slack has them.
        fun pick(key: String, current: String?) = changes[key]?.trim() ?: (current ?: "")
        when (e.typename) {
            "ProfileTextElement" -> {
                val text = pick(if (e.elementKey == "title") "title" else id, e.text)
                out += buildJsonObject {
                    put("element_id", id)
                    put("text", if (text.isNotEmpty()) buildJsonObject { put("text", text) } else JsonNull)
                }
            }
            "ProfileDateElement" -> {
                val date = pick(id, e.date)
                out += buildJsonObject {
                    put("element_id", id)
                    put("date", if (date.isNotEmpty()) buildJsonObject { put("date", date) } else JsonNull)
                }
            }
            "ProfileLinkElement" -> {
                val displayText = pick("$id.text", e.displayText)
                val uri = pick("$id.url", e.uri)
                out += buildJsonObject {
                    put("element_id", id)
                    put("link", if (uri.isNotEmpty()) buildJsonObject { put("displayText", displayText); put("uri", uri) } else JsonNull)
                }
            }
            "ProfilePersonElement" -> {
                if (e.isScimManaged == true) continue
                val persons = changes[id]?.split(',')?.map { it.trim() }?.filter { it.isNotEmpty() } ?: personIds(e)
                out += buildJsonObject {
                    put("element_id", id)
                    put("person", buildJsonObject { put("persons", buildJsonArray { persons.forEach { add(JsonPrimitive(it)) } }) })
                }
            }
            "ProfileFileElement" -> out += buildJsonObject {
                put("element_id", id)
                put("file", if (!e.fileId.isNullOrEmpty()) buildJsonObject { put("fileId", e.fileId) } else JsonNull)
            }
            "ProfileLongTextElement" -> out += buildJsonObject {
                put("element_id", id)
                put("long_text", buildJsonObject { put("blocks", e.blocks.orNull() ?: JsonPrimitive("")) })
            }
            "ProfileTagsElement" -> out += buildJsonObject {
                put("element_id", id)
                put("tags", buildJsonObject { put("tags", e.tags.orNull() ?: JsonArray(emptyList())) })
            }
            "ProfileCurrentLocationElement" -> out += buildJsonObject {
                put("element_id", id)
                put("currentLocation", buildJsonObject {
                    put("city", e.city ?: "")
                    put("country", e.country ?: "")
                    put("description", e.description ?: "")
                    put("state", e.state ?: "")
                })
            }
            // Leaving an element out of a section save would clear it.
            else -> throw UnknownElementException(e.label?.ifEmpty { null } ?: id)
        }
    }
    return out
}

private fun JsonElement?.orNull(): JsonElement? = if (this == null || this is JsonNull) null else this

/** User ids named in people fields, to look up their names. */
fun referencedUsers(fields: List<SlackFieldDef>, values: Map<String, String>): List<String> {
    val ids = linkedSetOf<String>()
    for (f in fields) if (f.kind == SlackFieldKind.Person) for (id in (values[f.id] ?: "").split(',')) if (id.isNotEmpty()) ids += id
    return ids.toList()
}

/** A sentence for a Slack API error code. */
fun slackErrorMessage(code: String): String = when {
    Regex("not_valid_emoji").containsMatchIn(code) -> "Slack doesn’t know that status emoji."
    code.startsWith("invalid_name") || code == "name_not_allowed" -> "Slack doesn’t allow that name."
    code == "ratelimited" -> "Slack is rate limiting this account. Try again in a minute."
    code == "failed_to_set_sections" -> "Slack didn’t accept those field values."
    code == "invalid_timezone" || code == "invalid_tz" -> "Slack doesn’t know that timezone."
    else -> "Slack said “${code.replace('_', ' ')}”."
}
