package com.ingoau.ham.net

import com.ingoau.ham.slack.SlackApi
import com.ingoau.ham.slack.SlackOutcome
import com.ingoau.ham.sync.DesktopClient
import com.ingoau.ham.sync.DesktopException
import com.ingoau.ham.sync.Pairing
import com.ingoau.ham.sync.SyncRequest
import kotlinx.coroutines.runBlocking
import okhttp3.Interceptor
import okhttp3.MediaType
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody
import okhttp3.ResponseBody.Companion.toResponseBody
import okio.Buffer
import okio.BufferedSource
import okio.Source
import okio.Timeout
import okio.buffer
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import java.io.IOException

/** The connection drops after the headers, while the body is being read. */
class BodyReadFailureTest {
    private val dropping = Interceptor { chain ->
        val body = object : ResponseBody() {
            override fun contentType(): MediaType? = null
            override fun contentLength() = 1_000L
            override fun source(): BufferedSource = object : Source {
                override fun read(sink: Buffer, byteCount: Long): Long = throw IOException("connection reset")
                override fun timeout() = Timeout.NONE
                override fun close() = Unit
            }.buffer()
        }
        Response.Builder().request(chain.request()).protocol(Protocol.HTTP_1_1).code(200).message("OK").body(body).build()
    }
    private val http = OkHttpClient.Builder().addInterceptor(dropping).build()

    @Test
    fun `the desktop dropping mid-reply is unreachable, not a crash`() = runBlocking {
        val client = DesktopClient(http, scheme = "http")
        try {
            client.sync(Pairing("d", "t", "Desk", "pin", listOf("127.0.0.1"), 1), SyncRequest(emptyList(), emptyList()))
            fail("expected an exception")
        } catch (e: DesktopException.Unreachable) {
            Unit
        }
    }

    @Test
    fun `slack dropping mid-reply is a network outcome`() = runBlocking {
        val api = SlackApi(http, "UA", authUrl = "http://127.0.0.1:1/auth")
        val out = api.read()
        assertTrue(out.toString(), out is SlackOutcome.Network)
    }

    @Test
    fun `a slack api call dropping mid-reply is a network outcome`() = runBlocking {
        val authPage = Interceptor { chain ->
            if (chain.request().url.encodedPath != "/auth") return@Interceptor chain.proceed(chain.request())
            val team = """{"T1":{"id":"T1","url":"http://127.0.0.1:1/","domain":"hackclub","token":"xoxc-team","user_id":"U1"}}"""
            Response.Builder().request(chain.request()).protocol(Protocol.HTTP_1_1).code(200).message("OK")
                .body("<script>sessionStorage.incomingConfig = JSON.stringify({\"teams\":$team});</script>".toResponseBody())
                .build()
        }
        val api = SlackApi(OkHttpClient.Builder().addInterceptor(authPage).addInterceptor(dropping).build(), "UA", authUrl = "http://127.0.0.1:1/auth")
        val out = api.read()
        assertTrue(out.toString(), out is SlackOutcome.Network)
    }
}
