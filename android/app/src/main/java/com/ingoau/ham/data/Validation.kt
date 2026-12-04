// The checks the desktop runs before a save (src/main/accounts.ts: save, slackChangeProblem),
// so the phone turns down the same edits with the same words.
package com.ingoau.ham.data

import com.ingoau.ham.slack.STANDARD_KEYS
import com.ingoau.ham.sync.SlackFieldDef
import com.ingoau.ham.sync.SlackFieldKind

/** Messages for a Hack Club Auth profile save, empty when it can go ahead. */
fun hcaProblems(firstName: String, lastName: String): List<String> = buildList {
    if (firstName.isBlank()) add("First name can't be blank")
    if (lastName.isBlank()) add("Last name can't be blank")
}

private val OTHER_STANDARD = setOf("tz", "title", "status_expiration")

/** A reason these Slack changes can't be saved, or null. [profile] is the profile they apply to. */
fun slackChangeProblem(fields: List<SlackFieldDef>, profile: Map<String, String>, changes: Map<String, String>): String? {
    val byId = fields.associateBy { it.id }
    for (key in changes.keys) {
        if (key in STANDARD_KEYS || key in OTHER_STANDARD) continue
        val f = byId[key.substringBefore('.')]
        if (f == null || !f.editable || (f.kind == SlackFieldKind.Link) != key.contains('.')) return "That Slack field can’t be changed here."
    }
    if ("real_name" in changes && changes.getValue("real_name").isBlank()) return "Full name can't be blank."
    for (f in byId.values) {
        if (f.kind != SlackFieldKind.Link || ("${f.id}.text" !in changes && "${f.id}.url" !in changes)) continue
        fun value(part: String) = (changes["${f.id}.$part"] ?: profile["${f.id}.$part"] ?: "").trim()
        if (value("text").isNotEmpty() && value("url").isEmpty()) return "${f.label}: add a URL for the display text."
    }
    return null
}
