package com.ingoau.ham.sync

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.KSerializer
import kotlinx.serialization.Serializable
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.io.IOException
import java.util.concurrent.TimeUnit

/** How the phone reaches its desktop. Kept in the encrypted store. */
@Serializable
data class Pairing(
    val deviceId: String,
    val deviceToken: String,
    val desktopName: String,
    val pin: String,
    /** From the QR code. */
    val hosts: List<String>,
    val port: Int,
    /** The desktop's latest `addresses`, from the last sync. */
    val addresses: List<String> = emptyList(),
    /** The host that answered last, tried first. */
    val lastHost: String? = null,
) {
    /** Hosts to try, best first, without repeats. */
    val candidates: List<String>
        get() = (listOfNotNull(lastHost) + addresses + hosts).distinct()
}

sealed class DesktopException(message: String) : Exception(message) {
    /** No host answered. */
    class Unreachable(message: String) : DesktopException(message)

    /** The desktop answered with an error. */
    class Http(val status: Int, val code: String?, message: String) : DesktopException(message)
}

/** The desktop side of the phone, so demo mode and tests can stand in for it. */
interface DesktopApi {
    suspend fun pair(link: PairingLink, deviceName: String): PairReply
    suspend fun ping(pairing: Pairing): Answer<PingReply>
    suspend fun sync(pairing: Pairing, request: SyncRequest): Answer<SyncReply>

    /** A reply, and the host that gave it. */
    data class Answer<T>(val value: T, val host: String)
}

/** Talks to HAM on the desktop over HTTPS, trusting only the pinned certificate. */
class DesktopClient(
    private val base: OkHttpClient = OkHttpClient(),
    private val scheme: String = "https",
) : DesktopApi {
    private val jsonType = "application/json; charset=utf-8".toMediaType()

    private fun client(pin: String, readTimeoutSec: Long): OkHttpClient =
        base.newBuilder()
            .apply { if (scheme == "https") pinnedTo(pin) else followRedirects(false) }
            .cookieJar(okhttp3.CookieJar.NO_COOKIES)
            .connectTimeout(4, TimeUnit.SECONDS)
            .readTimeout(readTimeoutSec, TimeUnit.SECONDS)
            .callTimeout(readTimeoutSec + 10, TimeUnit.SECONDS)
            .build()

    override suspend fun pair(link: PairingLink, deviceName: String): PairReply =
        // The desktop holds the request open for up to 2 minutes while it asks.
        call(client(link.pin, 150), link.hosts, link.port, "/v1/pair", null, PairRequest(link.token, deviceName), PairRequest.serializer(), PairReply.serializer()).value

    override suspend fun ping(pairing: Pairing): DesktopApi.Answer<PingReply> =
        call(client(pairing.pin, 10), pairing.candidates, pairing.port, "/v1/ping", pairing.deviceToken, null, PairRequest.serializer(), PingReply.serializer())

    override suspend fun sync(pairing: Pairing, request: SyncRequest): DesktopApi.Answer<SyncReply> =
        call(client(pairing.pin, 30), pairing.candidates, pairing.port, "/v1/sync", pairing.deviceToken, request, SyncRequest.serializer(), SyncReply.serializer())

    private suspend fun <B, T> call(
        http: OkHttpClient,
        hosts: List<String>,
        port: Int,
        path: String,
        token: String?,
        body: B?,
        bodySerializer: KSerializer<B>,
        replySerializer: KSerializer<T>,
    ): DesktopApi.Answer<T> = withContext(Dispatchers.IO) {
        var lastError: IOException? = null
        for (host in hosts) {
            val req = Request.Builder()
                .url("$scheme://${urlHost(host)}:$port$path")
                .apply {
                    if (token != null) header("Authorization", "Bearer $token")
                    if (body != null) post(HamJson.encodeToString(bodySerializer, body).toRequestBody(jsonType)) else get()
                }
                .build()
            val res = try {
                http.newCall(req).execute()
            } catch (e: IOException) {
                // Wrong network, desktop off, or not the pinned certificate: try the next host.
                android.util.Log.w("HamDesktop", "No answer from $host", e)
                lastError = e
                continue
            }
            res.use {
                val text = try {
                    it.body.string()
                } catch (e: IOException) {
                    // The connection dropped mid-reply: the request may have landed, so don't try another host.
                    throw DesktopException.Unreachable(e.message ?: "The connection was interrupted.")
                }
                if (it.isSuccessful) {
                    val value = try {
                        HamJson.decodeFromString(replySerializer, text)
                    } catch (e: IllegalArgumentException) {
                        throw DesktopException.Http(it.code, "bad-reply", "The desktop sent a reply this version can't read.")
                    }
                    return@withContext DesktopApi.Answer(value, host)
                }
                val err = runCatching { HamJson.decodeFromString(RemoteError.serializer(), text).error }.getOrNull()
                throw DesktopException.Http(it.code, err?.code, err?.message?.ifBlank { null } ?: "The desktop answered ${it.code}.")
            }
        }
        throw DesktopException.Unreachable(lastError?.message ?: "No address to try.")
    }
}
