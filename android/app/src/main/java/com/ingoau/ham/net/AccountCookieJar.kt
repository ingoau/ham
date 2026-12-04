package com.ingoau.ham.net

import com.ingoau.ham.sync.RemoteCookie
import kotlinx.serialization.Serializable
import okhttp3.Cookie
import okhttp3.CookieJar
import okhttp3.HttpUrl

/** A cookie as the phone keeps it. `expires` is Unix seconds, null for a session cookie. */
@Serializable
data class StoredCookie(
    val name: String,
    val value: String,
    /** Lowercase, without a leading dot. */
    val domain: String,
    val hostOnly: Boolean,
    val path: String = "/",
    val expires: Long? = null,
    val secure: Boolean = false,
    val httpOnly: Boolean = false,
    val sameSite: String? = null,
) {
    fun expired(nowMs: Long): Boolean = expires != null && expires * 1000 <= nowMs

    /** RFC 6265 §5.4: whether this cookie goes with a request to [url]. */
    fun matches(url: HttpUrl, nowMs: Long): Boolean =
        !expired(nowMs) && domainMatches(url.host) && pathMatches(url.encodedPath) && (!secure || url.isHttps)

    fun domainMatches(host: String): Boolean {
        val h = host.lowercase()
        return if (hostOnly) h == domain else h == domain || (h.endsWith(".$domain") && !isIpAddress(h))
    }

    fun pathMatches(requestPath: String): Boolean {
        val p = requestPath.ifEmpty { "/" }
        if (p == path) return true
        if (!p.startsWith(path)) return false
        return path.endsWith("/") || p[path.length] == '/'
    }

    /** Same name, domain and path: a new one replaces the old. */
    fun sameSlot(other: StoredCookie) = name == other.name && domain == other.domain && path == other.path

    fun toOkHttp(): Cookie = Cookie.Builder()
        .name(name)
        .value(value)
        .path(path)
        .apply {
            if (hostOnly) hostOnlyDomain(domain) else domain(domain)
            if (expires != null) expiresAt(expires * 1000)
            if (secure) secure()
            if (httpOnly) httpOnly()
            if (sameSite != null) sameSite(sameSite)
        }
        .build()

    companion object {
        fun from(c: RemoteCookie) = StoredCookie(
            name = c.name,
            value = c.value,
            domain = c.domain.trimStart('.').lowercase(),
            hostOnly = c.hostOnly,
            path = c.path.ifEmpty { "/" },
            expires = c.expires,
            secure = c.secure,
            httpOnly = c.httpOnly,
            sameSite = c.sameSite,
        )

        fun from(c: Cookie) = StoredCookie(
            name = c.name,
            value = c.value,
            domain = c.domain.trimStart('.').lowercase(),
            hostOnly = c.hostOnly,
            path = c.path,
            expires = if (c.persistent) Math.floorDiv(c.expiresAt, 1000L) else null,
            secure = c.secure,
            httpOnly = c.httpOnly,
            sameSite = c.sameSite,
        )

        private fun isIpAddress(host: String) = host.contains(':') || host.all { it.isDigit() || it == '.' }
    }
}

/**
 * One account's cookies. Stores Set-Cookie from every response, redirects included (the clients
 * never follow redirects themselves for Hack Club Auth), and reports each change so the store
 * can save it.
 */
class AccountCookieJar(
    initial: List<StoredCookie> = emptyList(),
    private val now: () -> Long = System::currentTimeMillis,
    private val onChange: (List<StoredCookie>) -> Unit = {},
) : CookieJar {
    private val lock = Any()
    private var cookies: List<StoredCookie> = initial

    fun all(): List<StoredCookie> = synchronized(lock) { cookies }

    fun replaceAll(next: List<StoredCookie>) {
        synchronized(lock) { cookies = next }
        onChange(next)
    }

    /** Cookies for a request to [url], longest path first (RFC 6265 §5.4). */
    fun forUrl(url: HttpUrl): List<StoredCookie> {
        val t = now()
        return all().filter { it.matches(url, t) }.sortedByDescending { it.path.length }
    }

    fun store(url: HttpUrl, incoming: List<StoredCookie>) {
        if (incoming.isEmpty()) return
        val t = now()
        val next = synchronized(lock) {
            var list = cookies.filterNot { it.expired(t) }
            for (c in incoming) {
                // A cookie for another site is ignored, like a browser would.
                if (!c.domainMatches(url.host)) continue
                list = list.filterNot { it.sameSlot(c) }
                if (!c.expired(t)) list = list + c
            }
            cookies = list
            list
        }
        onChange(next)
    }

    /** Whether a live cookie with this name exists for the domain (or any subdomain of it). */
    fun has(name: String, domain: String): Boolean {
        val t = now()
        return all().any { it.name == name && !it.expired(t) && (it.domain == domain || it.domain.endsWith(".$domain")) }
    }

    override fun loadForRequest(url: HttpUrl): List<Cookie> = forUrl(url).map { it.toOkHttp() }

    override fun saveFromResponse(url: HttpUrl, cookies: List<Cookie>) = store(url, cookies.map(StoredCookie::from))
}
