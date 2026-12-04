package com.ingoau.ham.data

import com.ingoau.ham.sync.HamJson
import com.ingoau.ham.sync.SlackFieldDef
import kotlinx.serialization.Serializable
import org.junit.Assert.assertEquals
import org.junit.Test

/** Runs the validation table (inputs and the desktop's messages for them). */
class ValidationTest {
    @Serializable
    data class HcaCase(val firstName: String, val lastName: String, val messages: List<String>)

    @Serializable
    data class SlackCase(val profile: Map<String, String>, val changes: Map<String, String>, val problem: String?)

    @Serializable
    data class Table(val slackFields: List<SlackFieldDef>, val hca: List<HcaCase>, val slack: List<SlackCase>)

    private val table = HamJson.decodeFromString(Table.serializer(), javaClass.getResource("/validation-table.json")!!.readText())

    @Test
    fun `hack club profile checks`() {
        for (c in table.hca) assertEquals(c.toString(), c.messages, hcaProblems(c.firstName, c.lastName))
    }

    @Test
    fun `slack change checks`() {
        for (c in table.slack) assertEquals(c.toString(), c.problem, slackChangeProblem(table.slackFields, c.profile, c.changes))
    }
}
