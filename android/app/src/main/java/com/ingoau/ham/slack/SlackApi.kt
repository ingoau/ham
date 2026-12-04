// Slack's web API, called with an account's Slack cookies (synced from the desktop). Ported from
// src/main/slack-api.ts. The xoxc token is read from Slack each time and kept in memory only.
package com.ingoau.ham.slack

import com.ingoau.ham.net.await
import com.ingoau.ham.sync.HamJson
import com.ingoau.ham.sync.SlackFieldDef
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.put
import okhttp3.FormBody
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import java.io.IOException
import java.io.InterruptedIOException

const val SLACK_AUTH_URL = "https://app.slack.com/auth?app=client"
val SIGNED_OUT_ERRORS = setOf("invalid_auth", "not_authed", "token_revoked", "token_expired", "account_inactive", "user_removed_from_team")
private const val MAX_RETRY_WAIT_MS = 30_000L

/** Slack's session has ended: the account needs to open Slack on the desktop again. */
class SlackSignedOut : Exception("Signed out of Slack")

/** Slack turned the request down. `message` is for people. */
class SlackRejected(message: String) : Exception(message)
class SlackNetworkError(message: String) : Exception(message)

data class SlackRead(
    val userId: String,
    val profile: Map<String, String>,
    val fields: List<SlackFieldDef>,
    val users: Map<String, String>,
)

sealed interface SlackOutcome {
    data class Ok(val read: SlackRead) : SlackOutcome
    data object SignedOut : SlackOutcome
    data class Rejected(val message: String) : SlackOutcome
    data class Network(val message: String) : SlackOutcome
}

/** Slack, as the phone uses it. */
interface SlackProfileApi {
    suspend fun read(): SlackOutcome

    /**
     * Re-read the profile, then save only the values that differ from Slack's now, and read it
     * back. The desktop may be editing the same profile, so nothing else is sent.
     */
    suspend fun save(changes: Map<String, String>): SlackOutcome

    /** Forget the token. */
    fun reset()
}

/**
 * [http] carries the account's cookie jar. Unlike Hack Club Auth it follows redirects, like the
 * desktop's fetch: the jar still stores every hop's Set-Cookie.
 */
class SlackApi(
    private val http: OkHttpClient,
    private val userAgent: String,
    private val authUrl: String = SLACK_AUTH_URL,
    private val sleep: suspend (Long) -> Unit = { delay(it) },
) : SlackProfileApi {
    @Volatile
    private var auth: SlackAuth? = null
    private val authLock = Mutex()

    override fun reset() {
        auth = null
    }

    private suspend fun fetch(req: Request.Builder): Response = withContext(Dispatchers.IO) {
        try {
            http.newCall(req.header("User-Agent", userAgent).header("Origin", "https://app.slack.com").build()).await()
        } catch (e: IOException) {
            throw SlackNetworkError(if (e is InterruptedIOException) "Slack took too long to respond." else "Can't reach Slack. Check your internet connection.")
        }
    }

    private suspend fun readBody(res: Response): String = withContext(Dispatchers.IO) {
        try {
            res.body.string()
        } catch (e: IOException) {
            throw SlackNetworkError(if (e is InterruptedIOException) "Slack took too long to respond." else "The connection to Slack was interrupted.")
        }
    }

    private suspend fun getAuth(): SlackAuth = auth ?: authLock.withLock {
        auth ?: run {
            val res = fetch(Request.Builder().url(authUrl))
            val html = res.use {
                // Only a page without tokens means signed out; an error page is Slack having a moment.
                if (!it.isSuccessful) throw SlackNetworkError("Slack isn’t responding (${it.code}). Try again in a minute.")
                readBody(it)
            }
            (parseClientAuth(html) ?: throw SlackSignedOut()).also { auth = it }
        }
    }

    /** Call a Slack API method, getting a new token once if the old one stopped working, and waiting out rate limits. */
    suspend fun call(method: String, params: Map<String, String> = emptyMap()): JsonObject {
        var renewed = false
        var attempt = 0
        while (true) {
            val a = getAuth()
            val body = FormBody.Builder().add("token", a.token).apply { params.forEach { (k, v) -> add(k, v) } }.build()
            val res = fetch(Request.Builder().url("${a.api}api/$method").post(body))
            val (status, retryAfter, json) = res.use {
                val text = readBody(it)
                Triple(it.code, it.header("Retry-After"), runCatching { HamJson.parseToJsonElement(text) as? JsonObject }.getOrNull())
            }
            val ok = (json?.get("ok") as? JsonPrimitive)?.booleanOrNull == true
            val error = when {
                status == 429 -> "ratelimited"
                ok -> null
                else -> (json?.get("error") as? JsonPrimitive)?.contentOrNull ?: "http_$status"
            }
            if (error == null) return json!!
            if (error == "ratelimited" && attempt < 3) {
                attempt++
                val wait = (retryAfter?.trim()?.toLongOrNull() ?: 0) * 1000
                val ms = if (wait > 0) wait else 3000
                if (ms <= MAX_RETRY_WAIT_MS) {
                    sleep(ms)
                    continue
                }
            }
            if (error in SIGNED_OUT_ERRORS) {
                auth = null
                if (!renewed) {
                    renewed = true
                    continue
                }
                throw SlackSignedOut()
            }
            throw SlackRejected(slackErrorMessage(error))
        }
    }

    private suspend fun readNow(): SlackRead = coroutineScope {
        val userId = getAuth().userId
        val prof = async { call("users.profile.get", mapOf("user" to userId)) }
        val info = async { call("users.info", mapOf("user" to userId)) }
        val sections = async { call("users.profile.getSections", mapOf("user" to userId)) }
        val (fields, values) = parseSections(sectionsOf(sections.await()))
        val p = prof.await()["profile"] as? JsonObject
        val profile = LinkedHashMap(values)
        for (key in STANDARD_KEYS) profile[key] = p.str(key)
        profile["status_expiration"] = expiryFromSlack(p?.get("status_expiration"))
        if ("title" !in profile) profile["title"] = p.str("title")
        profile["tz"] = ((info.await()["user"] as? JsonObject)?.get("tz") as? JsonPrimitive)?.contentOrNull ?: ""
        SlackRead(userId, profile, fields, names(referencedUsers(fields, profile)))
    }

    /** Display names for user ids (best effort: unknown ids are left out). */
    private suspend fun names(ids: List<String>): Map<String, String> = coroutineScope {
        ids.take(20).map { id ->
            async {
                runCatching {
                    val u = call("users.info", mapOf("user" to id))["user"] as? JsonObject
                    val p = u?.get("profile") as? JsonObject
                    listOf(p.str("display_name"), p.str("real_name"), u.str("real_name"), u.str("name")).firstOrNull { it.isNotEmpty() }
                }.getOrNull()?.let { id to it }
            }
        }.mapNotNull { it.await() }.toMap()
    }

    private suspend fun saveNow(changes: Map<String, String>): SlackRead {
        val userId = getAuth().userId
        val sections = sectionsOf(call("users.profile.getSections", mapOf("user" to userId)))
        val touched = changedElements(sections, changes)
        // Build every section first, so one HAM can't send back stops the save before anything is written.
        val writes = mutableListOf<Pair<String, List<JsonObject>>>()
        for (s in sections) {
            val sid = s.sectionId ?: continue
            if (s.profileElements.orEmpty().none { it.elementId != null && it.elementId in touched }) continue
            try {
                writes += sid to sectionElements(s, changes)
            } catch (e: UnknownElementException) {
                throw SlackRejected(e.message ?: "Slack rejected the save.")
            }
        }
        val standard = buildJsonObject {
            for (key in STANDARD_KEYS) changes[key]?.let { put(key, it.trim()) }
            changes["status_expiration"]?.let { put("status_expiration", expiryToSlack(it)) }
        }
        if (standard.isNotEmpty()) call("users.profile.set", mapOf("profile" to standard.toString()))
        changes["tz"]?.trim()?.takeIf { it.isNotEmpty() }?.let { call("users.prefs.set", mapOf("name" to "tz", "value" to it)) }
        for ((section, elements) in writes) {
            call("users.profile.setSections", mapOf("user" to userId, "section" to section, "elements" to HamJson.encodeToString(kotlinx.serialization.json.JsonArray.serializer(), kotlinx.serialization.json.JsonArray(elements))))
        }
        return readNow()
    }

    override suspend fun read(): SlackOutcome = guard { readNow() }

    override suspend fun save(changes: Map<String, String>): SlackOutcome = guard {
        val fresh = readNow()
        val changed = changes.filter { (k, v) -> (fresh.profile[k] ?: "").trim() != v.trim() }
        if (changed.isEmpty()) fresh else saveNow(changed)
    }

    private suspend fun guard(fn: suspend () -> SlackRead): SlackOutcome =
        try {
            SlackOutcome.Ok(fn())
        } catch (e: SlackSignedOut) {
            SlackOutcome.SignedOut
        } catch (e: SlackRejected) {
            SlackOutcome.Rejected(e.message ?: "Slack rejected the request.")
        } catch (e: SlackNetworkError) {
            SlackOutcome.Network(e.message ?: "Can't reach Slack.")
        }
}

private fun JsonObject?.str(key: String): String = ((this?.get(key)) as? JsonPrimitive)?.contentOrNull ?: ""

