package com.ingoau.ham.sync

import android.annotation.SuppressLint
import okhttp3.ConnectionSpec
import okhttp3.OkHttpClient
import okhttp3.TlsVersion
import java.security.MessageDigest
import java.security.SecureRandom
import java.security.cert.CertificateException
import java.security.cert.X509Certificate
import javax.net.ssl.HostnameVerifier
import javax.net.ssl.SSLContext
import javax.net.ssl.X509TrustManager

/** SHA-256 of a certificate's SubjectPublicKeyInfo, unpadded base64url (the QR code's `fp`). */
fun spkiPin(cert: X509Certificate): String =
    encodeBase64Url(MessageDigest.getInstance("SHA-256").digest(cert.publicKey.encoded))

/** Whether the certificate's public key is the pinned one. Ignores the chain, names and dates. */
fun matchesPin(cert: X509Certificate, pin: String): Boolean =
    MessageDigest.isEqual(spkiPin(cert).toByteArray(), pin.toByteArray())

/**
 * Trusts exactly the server certificate whose SPKI hash is [pin], and nothing else. The desktop's
 * certificate is self-signed, so the platform's CA checks can't apply; the pin from the QR code is
 * stricter than they are.
 */
@SuppressLint("CustomX509TrustManager")
class PinnedTrustManager(private val pin: String) : X509TrustManager {
    override fun checkServerTrusted(chain: Array<out X509Certificate>?, authType: String?) {
        val leaf = chain?.firstOrNull() ?: throw CertificateException("No certificate")
        if (!matchesPin(leaf, pin)) throw CertificateException("This isn't the paired desktop")
    }

    override fun checkClientTrusted(chain: Array<out X509Certificate>?, authType: String?) =
        throw CertificateException("Client certificates aren't used")

    override fun getAcceptedIssuers(): Array<X509Certificate> = emptyArray()
}

/**
 * Accepts the connection when its peer is the pinned certificate. The desktop is reached by raw
 * IP or MagicDNS name, so the certificate's names can't be checked.
 */
class PinnedHostnameVerifier(private val pin: String) : HostnameVerifier {
    override fun verify(hostname: String?, session: javax.net.ssl.SSLSession?): Boolean =
        runCatching { matchesPin(session!!.peerCertificates.first() as X509Certificate, pin) }.getOrDefault(false)
}

/** TLS 1.3 only. */
val PinnedConnectionSpec: ConnectionSpec =
    ConnectionSpec.Builder(ConnectionSpec.RESTRICTED_TLS).tlsVersions(TlsVersion.TLS_1_3).build()

/** A client that talks only to the desktop with this pin. */
fun OkHttpClient.Builder.pinnedTo(pin: String): OkHttpClient.Builder {
    val tm = PinnedTrustManager(pin)
    val ctx = SSLContext.getInstance("TLS").apply { init(null, arrayOf(tm), SecureRandom()) }
    return sslSocketFactory(ctx.socketFactory, tm)
        .hostnameVerifier(PinnedHostnameVerifier(pin))
        .connectionSpecs(listOf(PinnedConnectionSpec))
        .followRedirects(false)
        .followSslRedirects(false)
}
