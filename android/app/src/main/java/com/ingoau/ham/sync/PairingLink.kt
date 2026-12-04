package com.ingoau.ham.sync

import java.net.URLDecoder
import java.util.Base64

/** What the desktop's QR code says: `ham-pair:1?h=<host>,<host>&p=<port>&fp=<spki>&t=<token>&n=<name>`. */
data class PairingLink(
    /** Hosts in the order to try. */
    val hosts: List<String>,
    val port: Int,
    /** SHA-256 of the desktop certificate's SubjectPublicKeyInfo, unpadded base64url. */
    val pin: String,
    /** One-time pairing token, base64url. */
    val token: String,
    val desktopName: String,
) {
    companion object {
        /** The link, or null when the text isn't a HAM pairing link this version understands. */
        fun parse(text: String): PairingLink? {
            val raw = text.trim()
            if (!raw.startsWith("$PAIR_SCHEME:", ignoreCase = true)) return null
            val rest = raw.substring(PAIR_SCHEME.length + 1).removePrefix("//")
            val q = rest.indexOf('?')
            if (q < 0) return null
            if (rest.substring(0, q).trim('/') != REMOTE_VERSION.toString()) return null
            val params = mutableMapOf<String, String>()
            for (pair in rest.substring(q + 1).split('&')) {
                if (pair.isEmpty()) continue
                val eq = pair.indexOf('=')
                val key = if (eq < 0) pair else pair.substring(0, eq)
                val value = if (eq < 0) "" else pair.substring(eq + 1)
                params[decode(key) ?: return null] = decode(value) ?: return null
            }
            val hosts = params["h"].orEmpty().split(',').map { it.trim() }.filter { it.isNotEmpty() }
            val port = params["p"]?.toIntOrNull() ?: return null
            val pin = params["fp"].orEmpty()
            val token = params["t"].orEmpty()
            if (hosts.isEmpty() || port !in 1..65535 || token.isEmpty()) return null
            if (decodeBase64Url(pin)?.size != 32) return null
            if (decodeBase64Url(token) == null) return null
            return PairingLink(hosts, port, pin, token, params["n"].orEmpty().ifBlank { "HAM" })
        }

        private fun decode(s: String): String? =
            try {
                URLDecoder.decode(s.replace("+", "%2B"), "UTF-8")
            } catch (_: IllegalArgumentException) {
                null
            }
    }
}

fun decodeBase64Url(s: String): ByteArray? =
    if (s.isEmpty() || !s.all { it.isLetterOrDigit() || it == '-' || it == '_' }) null
    else try {
        Base64.getUrlDecoder().decode(s)
    } catch (_: IllegalArgumentException) {
        null
    }

fun encodeBase64Url(bytes: ByteArray): String = Base64.getUrlEncoder().withoutPadding().encodeToString(bytes)

/** A host as it goes in a URL: IPv6 addresses in brackets. */
fun urlHost(host: String): String = if (host.contains(':') && !host.startsWith("[")) "[$host]" else host
