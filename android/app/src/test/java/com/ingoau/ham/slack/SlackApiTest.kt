package com.ingoau.ham.slack

import com.ingoau.ham.Fixtures
import com.ingoau.ham.net.AccountCookieJar
import com.ingoau.ham.net.StoredCookie
import com.ingoau.ham.sync.HamJson
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject
import mockwebserver3.Dispatcher
import mockwebserver3.MockResponse
import mockwebserver3.MockWebServer
import mockwebserver3.RecordedRequest
import okhttp3.Headers.Companion.headersOf
import okhttp3.OkHttpClient
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import java.net.URLDecoder
import java.util.Collections

class SlackApiTest {
    private val server = MockWebServer()
    private val sections = Fixtures.text("slack_sections.json")
    private val calls: MutableList<Pair<String, Map<String, String>>> = Collections.synchronizedList(mutableListOf())
    private val sleeps = mutableListOf<Long>()
    private var signedIn = true
    private var profile = mutableMapOf("real_name" to "Fiona O'Hackworth", "display_name" to "fiona", "pronouns" to "she/her", "status_emoji" to "", "status_text" to "", "status_expiration" to "0")
    /** Responses to hand out before the normal ones, per method. */
    private val queued = mutableMapOf<String, ArrayDeque<MockResponse>>()
    private lateinit var api: SlackApi

    private fun json(body: String, code: Int = 200, vararg headers: String) = MockResponse(code, headersOf("Content-Type", "application/json", *headers), body)

    private fun form(body: String) = body.split('&').filter { it.isNotEmpty() }
        .associate { p -> p.split('=', limit = 2).map { URLDecoder.decode(it, Charsets.UTF_8) }.let { it[0] to it.getOrElse(1) { "" } } }

    @Before
    fun setUp() {
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val path = request.url.encodedPath
                if (path == "/auth") {
                    if (!signedIn) return MockResponse(200, headersOf(), "<html>Sign in to Slack</html>")
                    val team = """{"T0266FRGM":{"id":"T0266FRGM","url":"${server.url("/")}","domain":"hackclub","token":"xoxc-team","user_id":"U0TEST"}}"""
                    return MockResponse(200, headersOf(), "<script>sessionStorage.incomingConfig = JSON.stringify({\"teams\":$team});</script>")
                }
                val method = path.removePrefix("/api/")
                val params = form(request.body?.utf8().orEmpty())
                calls += method to params
                queued[method]?.removeFirstOrNull()?.let { return it }
                return when (method) {
                    "users.profile.get" -> json("""{"ok":true,"profile":${JsonObject(profile.mapValues { JsonPrimitive(it.value) })}}""")
                    "users.info" -> if (params["user"] == "U0TEST") json("""{"ok":true,"user":{"tz":"Europe/London"}}""")
                    else json("""{"ok":true,"user":{"name":"mgr","profile":{"display_name":"","real_name":"Manager Person"}}}""")
                    "users.profile.getSections" -> json(sections)
                    "users.profile.set" -> {
                        val changes = HamJson.parseToJsonElement(params.getValue("profile")).jsonObject
                        changes.forEach { (k, v) -> profile[k] = (v as JsonPrimitive).content }
                        json("""{"ok":true}""")
                    }
                    else -> json("""{"ok":true}""")
                }
            }
        }
        server.start()
        val jar = AccountCookieJar(listOf(StoredCookie("d", "xoxd", server.hostName, hostOnly = false)))
        api = SlackApi(OkHttpClient.Builder().cookieJar(jar).build(), "TestUA", server.url("/auth?app=client").toString(), sleep = { sleeps += it })
    }

    @After
    fun tearDown() = server.close()

    @Test
    fun `reads the whole profile with the web client token`() = runBlocking {
        val out = api.read() as SlackOutcome.Ok
        val p = out.read.profile
        assertEquals("U0TEST", out.read.userId)
        assertEquals("fiona", p["display_name"])
        assertEquals("Club leader", p["title"])
        assertEquals("Europe/London", p["tz"])
        assertEquals("", p["status_expiration"])
        assertEquals("https://fiona.dev", p["PeWEB.url"])
        assertEquals(8, out.read.fields.size)
        assertEquals(mapOf("U0MANAGER" to "Manager Person"), out.read.users)
        val first = calls.first { it.first == "users.profile.get" }.second
        assertEquals("xoxc-team", first["token"])
        assertEquals("U0TEST", first["user"])
    }

    @Test
    fun `sends Origin and the user agent, and the Slack cookie`() = runBlocking {
        api.read()
        val auth = server.takeRequest()
        assertEquals("/auth", auth.url.encodedPath)
        assertEquals("https://app.slack.com", auth.headers["Origin"])
        assertEquals("TestUA", auth.headers["User-Agent"])
        assertEquals("d=xoxd", auth.headers["Cookie"])
    }

    @Test
    fun `a page without tokens is signed out`() = runBlocking {
        signedIn = false
        assertEquals(SlackOutcome.SignedOut, api.read())
    }

    @Test
    fun `waits out rate limits`() = runBlocking {
        queued["users.profile.getSections"] = ArrayDeque(listOf(json("", 429, "Retry-After", "2"), json("""{"ok":false,"error":"ratelimited"}""")))
        assertTrue(api.read() is SlackOutcome.Ok)
        assertEquals(listOf(2000L, 3000L), sleeps)
    }

    @Test
    fun `gets a new token once, then gives up as signed out`() = runBlocking {
        queued["users.profile.get"] = ArrayDeque(listOf(json("""{"ok":false,"error":"invalid_auth"}""")))
        assertTrue(api.read() is SlackOutcome.Ok)
        queued["users.profile.get"] = ArrayDeque(listOf(json("""{"ok":false,"error":"invalid_auth"}"""), json("""{"ok":false,"error":"token_revoked"}""")))
        assertEquals(SlackOutcome.SignedOut, api.read())
    }

    @Test
    fun `other errors are rejections in words`() = runBlocking {
        queued["users.profile.get"] = ArrayDeque(listOf(json("""{"ok":false,"error":"profile_set_failed_not_valid_emoji"}""")))
        assertEquals(SlackOutcome.Rejected("Slack doesn’t know that status emoji."), api.read())
    }

    @Test
    fun `save re-reads and sends only what changed`() = runBlocking {
        val out = api.save(mapOf("display_name" to "fi", "real_name" to "Fiona O'Hackworth", "PeSCHOOL" to "Hackworth High", "tz" to "Europe/London", "PeFOOD" to "Dumplings"))
        assertTrue(out.toString(), out is SlackOutcome.Ok)
        val set = calls.filter { it.first == "users.profile.set" }
        assertEquals(1, set.size)
        assertEquals(mapOf("display_name" to JsonPrimitive("fi")), HamJson.parseToJsonElement(set[0].second.getValue("profile")) as JsonObject)
        // The timezone is already Europe/London, so no prefs call.
        assertTrue(calls.none { it.first == "users.prefs.set" })
        val sectionsSet = calls.filter { it.first == "users.profile.setSections" }
        assertEquals(listOf("PsABOUT"), sectionsSet.map { it.second["section"] })
        val elements = HamJson.parseToJsonElement(sectionsSet[0].second.getValue("elements")).toString()
        assertTrue(elements, elements.contains(""""element_id":"PeSCHOOL","text":{"text":"Hackworth High"}"""))
        assertEquals("fi", (out as SlackOutcome.Ok).read.profile["display_name"])
    }

    @Test
    fun `save with nothing new sends nothing`() = runBlocking {
        assertTrue(api.save(mapOf("display_name" to "fiona")) is SlackOutcome.Ok)
        assertTrue(calls.none { it.first == "users.profile.set" || it.first == "users.profile.setSections" })
    }

    @Test
    fun `timezone and status expiry save through their own calls`() = runBlocking {
        api.save(mapOf("tz" to "Australia/Sydney", "status_expiration" to "2026-11-24T06:00:00Z"))
        assertEquals("Australia/Sydney", calls.first { it.first == "users.prefs.set" }.second["value"])
        val p = HamJson.parseToJsonElement(calls.first { it.first == "users.profile.set" }.second.getValue("profile")).jsonObject
        assertEquals(JsonPrimitive(1795500000L), p["status_expiration"])
    }
}
