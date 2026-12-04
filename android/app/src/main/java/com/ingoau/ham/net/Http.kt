package com.ingoau.ham.net

import com.ingoau.ham.hca.RawResponse
import com.ingoau.ham.hca.parseRetryAfter
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import okhttp3.Call
import okhttp3.Callback
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import java.io.IOException
import java.io.InterruptedIOException
import java.net.UnknownHostException
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

class NetworkException(message: String) : IOException(message)

/** Run a call, cancelling it with the coroutine. */
suspend fun Call.await(): Response = suspendCancellableCoroutine { cont ->
    cont.invokeOnCancellation { runCatching { cancel() } }
    enqueue(object : Callback {
        override fun onFailure(call: Call, e: IOException) = cont.resumeWithException(e)
        override fun onResponse(call: Call, response: Response) = cont.resume(response) { _, _, _ -> response.close() }
    })
}

/** Make a request without following redirects, as a [RawResponse]. Network failures become [NetworkException]. */
suspend fun OkHttpClient.execute(req: Request, site: String): RawResponse = withContext(Dispatchers.IO) {
    val res = try {
        newCall(req).await()
    } catch (e: IOException) {
        throw NetworkException(friendly(e, site))
    }
    res.use {
        val location = if (it.isRedirect) it.header("Location")?.let { l -> req.url.resolve(l)?.toString() ?: l } else null
        val body = try {
            it.body.string()
        } catch (e: IOException) {
            throw NetworkException("The connection was interrupted.")
        }
        RawResponse(it.code, location, body, if (it.code == 429) parseRetryAfter(it.header("Retry-After")) else null)
    }
}

fun friendly(e: IOException, site: String): String = when (e) {
    is UnknownHostException -> "Can't reach $site. Check your internet connection."
    is InterruptedIOException -> "$site took too long to respond."
    else -> "Can't reach $site."
}
