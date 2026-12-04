// Talks to auth.hackclub.com the way its own pages do: form posts with the Rails CSRF token,
// with one account's cookies. Ported from src/main/auth/client.ts (profile parts only: the
// phone never signs in or out).
package com.ingoau.ham.hca

import com.ingoau.ham.net.NetworkException
import com.ingoau.ham.net.execute
import kotlinx.serialization.Serializable
import okhttp3.FormBody
import okhttp3.HttpUrl
import okhttp3.OkHttpClient
import okhttp3.Request

@Serializable
data class ProfileInput(val firstName: String, val lastName: String, val phone: String)

sealed interface ProfileOutcome {
    data class Ok(val profile: ParsedProfile) : ProfileOutcome
    data object SignedOut : ProfileOutcome, SaveOutcome
    data class RateLimited(val retryAfterSec: Long?) : ProfileOutcome, SaveOutcome
    data class Network(val message: String) : ProfileOutcome, SaveOutcome
    data class Unexpected(val message: String) : ProfileOutcome, SaveOutcome
}

sealed interface SaveOutcome {
    data class Ok(val profile: ParsedProfile) : SaveOutcome
    data class Validation(val messages: List<String>) : SaveOutcome
}

private const val RATE_LIMITED = 429

/** Hack Club Auth, as the phone uses it. */
interface HcaApi {
    suspend fun readProfile(): ProfileOutcome
    suspend fun saveProfile(input: ProfileInput): SaveOutcome
}

/**
 * [http] must carry the account's cookie jar and must not follow redirects: the client reads them,
 * and the jar stores Set-Cookie from them.
 */
class HcaClient(
    private val http: OkHttpClient,
    private val userAgent: String,
    private val origin: HttpUrl = AUTH_ORIGIN,
) : HcaApi {
    private var csrf: String? = null

    private suspend fun send(path: String, form: Map<String, String>?): RawResponse {
        val url = origin.resolve(path)!!
        val req = Request.Builder()
            .url(url)
            .header("User-Agent", userAgent)
            .header("Accept", "text/html,application/xhtml+xml")
            .header("Cache-Control", "no-store")
            .apply {
                if (form != null) post(FormBody.Builder().apply { form.forEach { (k, v) -> add(k, v) } }.build())
            }
            .build()
        val res = http.execute(req, "auth.hackclub.com")
        // Keep the newest CSRF token.
        if (res.body.isNotEmpty()) parseCsrf(res.body)?.let { csrf = it }
        return res
    }

    override suspend fun readProfile(): ProfileOutcome = guard {
        val res = send("/identity/edit", null)
        when {
            isSignedOutRedirect(res, origin) -> ProfileOutcome.SignedOut
            res.status == RATE_LIMITED -> ProfileOutcome.RateLimited(res.retryAfter)
            else -> {
                val profile = if (res.status == 200) parseProfile(res.body) else null
                profile?.let { ProfileOutcome.Ok(it) } ?: ProfileOutcome.Unexpected("Couldn't read the account page (${res.status}).")
            }
        }
    }

    override suspend fun saveProfile(input: ProfileInput): SaveOutcome = guard {
        for (attempt in 0 until 2) {
            if (csrf == null || attempt > 0) {
                when (val fresh = readProfile()) {
                    is ProfileOutcome.Ok -> Unit
                    is SaveOutcome -> return@guard fresh
                }
            }
            // Only these three fields: leaving developer_mode out keeps it unchanged.
            val res = send(
                "/identity",
                linkedMapOf(
                    "authenticity_token" to (csrf ?: ""),
                    "_method" to "patch",
                    "identity[first_name]" to input.firstName.trim(),
                    "identity[last_name]" to input.lastName.trim(),
                    "identity[phone_number]" to input.phone.trim(),
                ),
            )
            if (isSignedOutRedirect(res, origin)) return@guard ProfileOutcome.SignedOut
            if (res.status == RATE_LIMITED) return@guard ProfileOutcome.RateLimited(res.retryAfter)
            if (res.location != null) {
                // Saved: the server redirects back to the edit page. Read it to confirm.
                return@guard when (val after = readProfile()) {
                    is ProfileOutcome.Ok -> SaveOutcome.Ok(after.profile)
                    is SaveOutcome -> after
                }
            }
            val messages = parseErrors(res.body)
            if (messages.isNotEmpty()) return@guard SaveOutcome.Validation(messages)
            if (res.status == 422) continue // no field errors: a stale CSRF token. Fetch a new one and retry once.
            return@guard ProfileOutcome.Unexpected("Unexpected response (${res.status}).")
        }
        ProfileOutcome.Unexpected("Hack Club rejected the save. Refresh and try again.")
    }

    private inline fun <T> guard(fn: () -> T): T where T : Any =
        try {
            fn()
        } catch (e: NetworkException) {
            @Suppress("UNCHECKED_CAST")
            ProfileOutcome.Network(e.message ?: "Network error") as T
        }
}
