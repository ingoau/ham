// Pure helpers for auth.hackclub.com responses, ported from src/main/auth/flow.ts (profile parts).
package com.ingoau.ham.hca

import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrl

val AUTH_ORIGIN: HttpUrl = "https://auth.hackclub.com/".toHttpUrl()

data class RawResponse(
    val status: Int,
    /** Absolute URL from the Location header, for 3xx responses. */
    val location: String?,
    val body: String,
    /** Seconds from Retry-After, for 429s. */
    val retryAfter: Long? = null,
)

/** Whether a response to an authenticated page means the session is gone. */
fun isSignedOutRedirect(res: RawResponse, origin: HttpUrl = AUTH_ORIGIN): Boolean {
    if (res.status < 300 || res.status >= 400 || res.location == null) return false
    val path = origin.resolve(res.location)?.encodedPath ?: return false
    return path == "/welcome" || path == "/login" || path.startsWith("/login/")
}

/** Retry-After as seconds: a number, or an HTTP date. */
fun parseRetryAfter(value: String?, nowMs: Long = System.currentTimeMillis()): Long? {
    val v = value?.trim().orEmpty()
    if (v.isEmpty()) return null
    v.toLongOrNull()?.let { return it.coerceAtLeast(0) }
    return runCatching {
        val at = java.time.ZonedDateTime.parse(v, java.time.format.DateTimeFormatter.RFC_1123_DATE_TIME).toInstant().toEpochMilli()
        ((at - nowMs) / 1000).coerceAtLeast(0)
    }.getOrNull()
}
