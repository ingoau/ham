package com.ingoau.ham.slack

import com.ingoau.ham.Fixtures
import com.ingoau.ham.sync.HamJson
import com.ingoau.ham.sync.SlackFieldKind
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Test

/** The same fixtures and expectations as tests/slack-profile.test.ts. */
class SlackProfileTest {
    private val sections = sectionsOf(HamJson.parseToJsonElement(Fixtures.text("slack_sections.json")))
    private fun section(id: String) = sections.first { it.sectionId == id }
    private fun json(text: String): JsonElement = HamJson.parseToJsonElement(text)
    private fun list(vararg items: String): List<JsonObject> = items.map { json(it) as JsonObject }

    private fun page(teams: String) =
        "<script>sessionStorage.incomingConfig = JSON.stringify({\"teams\":$teams,\"lc\":\"1\"});\nlocation = \"https:\\/\\/app.slack.com\\/client\";</script>"

    @Test
    fun `parseClientAuth prefers the enterprise token on the org host`() {
        val html = page(
            """{"E09V59WQY1E":{"id":"E09V59WQY1E","url":"https://hackclub.enterprise.slack.com/","domain":"hackclub","token":"xoxc-org","user_id":"U1"},""" +
                """"T0266FRGM":{"id":"T0266FRGM","url":"https://hackclub.slack.com/","domain":"hackclub","token":"xoxc-team","user_id":"U1","enterprise_id":"E09V59WQY1E","enterprise_api_token":"xoxc-ent"}}""",
        )
        assertEquals(SlackAuth("xoxc-ent", "https://hackclub.enterprise.slack.com/", "U1"), parseClientAuth(html))
    }

    @Test
    fun `parseClientAuth falls back to the workspace token`() {
        val html = page("""{"T0266FRGM":{"id":"T0266FRGM","url":"https://hackclub.slack.com","domain":"hackclub","token":"xoxc-team","user_id":"U1"}}""")
        assertEquals(SlackAuth("xoxc-team", "https://hackclub.slack.com/", "U1"), parseClientAuth(html))
    }

    @Test
    fun `parseClientAuth is null when signed out or for other workspaces`() {
        assertNull(parseClientAuth("<html>Sign in to Slack</html>"))
        assertNull(parseClientAuth(page("""{"T999":{"id":"T999","url":"https://other.slack.com/","domain":"other","token":"x","user_id":"U1"}}""")))
    }

    @Test
    fun `parseSections lists the workspace fields HAM can show, by section`() {
        val (fields, _) = parseSections(sections)
        assertEquals(
            listOf(
                listOf("Header", "Name Pronunciation", SlackFieldKind.Text, "name_pronunciation", true),
                listOf("Contact information", "Phone", SlackFieldKind.Text, "phone", true),
                listOf("People", "Manager", SlackFieldKind.Person, "manager", true),
                listOf("About me", "Start Date", SlackFieldKind.Date, "start_date", true),
                listOf("About me", "Website", SlackFieldKind.Link, "website", true),
                listOf("About me", "School", SlackFieldKind.Text, "school", true),
                listOf("About me", "Fav Food(s)", SlackFieldKind.Text, "fav_food_s", true),
                listOf("About me", "Hack Club Gold since", SlackFieldKind.Text, "hack_club_gold_since", false),
            ),
            fields.map { listOf(it.sectionLabel, it.label, it.kind, it.key, it.editable) },
        )
        assertEquals("HEADER", fields[0].sectionType)
    }

    @Test
    fun `parseSections reads values, with the title and both halves of links`() {
        val (fields, values) = parseSections(sections)
        val expected = mapOf(
            "title" to "Club leader", "PeMGR" to "U0MANAGER", "PeSTART" to "2025-12-13",
            "PeWEB.text" to "fiona.dev", "PeWEB.url" to "https://fiona.dev", "PeFOOD" to "Dumplings", "PeSCHOOL" to "",
        )
        expected.forEach { (k, v) -> assertEquals(k, v, values[k]) }
        assertFalse(values.containsKey("PeEMAIL"))
        assertFalse(values.containsKey("PeBSKY"))
        assertEquals(listOf("U0MANAGER"), referencedUsers(fields, values))
    }

    @Test
    fun `parseSections keeps keys unique`() {
        val school = section("PsABOUT").profileElements!![2]
        val twice = parseSections(listOf(RawSection("Ps1", "A", null, listOf(school, school.copy(elementId = "PeOTHER")))))
        assertEquals(listOf("school", "school_2"), twice.fields.map { it.key })
    }

    @Test
    fun `status expiry converts between Slack's seconds and ISO times`() {
        assertEquals("", expiryFromSlack(0))
        assertEquals("2026-11-24T06:00:00Z", expiryFromSlack(1795500000))
        assertEquals("2026-11-24T06:00:00Z", expiryFromSlack("1795500000"))
        assertEquals("", expiryFromSlack(null))
        assertEquals(1795500000L, expiryToSlack("2026-11-24T06:00:00Z"))
        assertEquals(0L, expiryToSlack(""))
        assertEquals(0L, expiryToSlack("soon"))
    }

    @Test
    fun `changedElements finds the elements a change touches`() {
        assertEquals(setOf("PeTITLE", "PeWEB"), changedElements(sections, mapOf("title" to "x", "PeWEB.url" to "https://a.b", "real_name" to "y")))
    }

    @Test
    fun `sectionElements sends the whole section like Slack's form, empties as null`() {
        assertEquals(
            list(
                """{"element_id":"PeSTART","date":{"date":"2026-01-02"}}""",
                """{"element_id":"PeWEB","link":null}""",
                """{"element_id":"PeSCHOOL","text":{"text":"Hackworth High"}}""",
                """{"element_id":"PeFOOD","text":{"text":"Dumplings"}}""",
                """{"element_id":"PeGOLD","text":{"text":"2025"}}""",
                """{"element_id":"PeBLANK","text":null}""",
                """{"element_id":"PeBSKY","link":null}""",
            ),
            sectionElements(section("PsABOUT"), mapOf("PeSCHOOL" to "Hackworth High", "PeWEB.url" to "", "PeSTART" to "2026-01-02")),
        )
    }

    @Test
    fun `sectionElements saves the title and keeps files in the header`() {
        assertEquals(
            list(
                """{"element_id":"PeTITLE","text":{"text":"Organizer"}}""",
                """{"element_id":"PeREC","file":{"fileId":"F123"}}""",
                """{"element_id":"PePRON","text":null}""",
            ),
            sectionElements(section("PsHEAD"), mapOf("title" to "Organizer")),
        )
    }

    @Test
    fun `sectionElements tidies only the values being changed`() {
        val sec = RawSection("Ps1", profileElements = listOf(RawElement("ProfileTextElement", "Pe1", text = " spaced "), RawElement("ProfileTextElement", "Pe2", text = "x")))
        assertEquals(
            list("""{"element_id":"Pe1","text":{"text":" spaced "}}""", """{"element_id":"Pe2","text":{"text":"new"}}"""),
            sectionElements(sec, mapOf("Pe2" to "  new  ")),
        )
    }

    @Test
    fun `sectionElements refuses to save a section with an element it would drop`() {
        val sec = RawSection("Ps1", profileElements = listOf(RawElement("ProfileMysteryElement", "Pe9", label = "Mystery")))
        assertThrows(UnknownElementException::class.java) { sectionElements(sec, emptyMap()) }
    }

    @Test
    fun `sectionElements sends people as user ids`() {
        assertEquals(list("""{"element_id":"PeMGR","person":{"persons":["U1","U2"]}}"""), sectionElements(section("PsPEOPLE"), mapOf("PeMGR" to "U1, U2")))
        assertEquals(list("""{"element_id":"PeMGR","person":{"persons":[]}}"""), sectionElements(section("PsPEOPLE"), mapOf("PeMGR" to "")))
        assertEquals(list("""{"element_id":"PeMGR","person":{"persons":["U0MANAGER"]}}"""), sectionElements(section("PsPEOPLE"), emptyMap()))
    }

    @Test
    fun `slug keys like the desktop`() {
        assertEquals("fav_food_s", slugKey("Fav Food(s)", "Pe1"))
        assertEquals("f_2fa", slugKey("2FA", "Pe1"))
        assertEquals("pe1", slugKey("✨", "Pe1"))
        assertEquals("cafe", slugKey("Café", "Pe1"))
    }

    @Test
    fun `error messages`() {
        assertEquals("Slack doesn’t know that status emoji.", slackErrorMessage("profile_set_failed_not_valid_emoji"))
        assertEquals("Slack said “some thing”.", slackErrorMessage("some_thing"))
        assertEquals(buildJsonObject { put("a", 1) }, json("""{"a":1}"""))
    }
}
