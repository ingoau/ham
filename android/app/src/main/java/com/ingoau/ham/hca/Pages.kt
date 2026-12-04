// Everything the phone knows about the HTML auth.hackclub.com serves, ported from
// src/main/auth/pages.ts. Tested against the same fixtures in tests/fixtures/.
package com.ingoau.ham.hca

import kotlinx.serialization.Serializable
import org.jsoup.Jsoup
import org.jsoup.nodes.Document

@Serializable
data class ParsedProfile(
    val firstName: String,
    val lastName: String,
    val phone: String,
    val hasLegalName: Boolean,
)

private val LEGAL_NAME_NOTICE = Regex("different legal name on file", RegexOption.IGNORE_CASE)
private val ERROR_CLASS = Regex("\\b(danger|error|alert)\\b")
private val SLACK_ID = Regex("^[UW][A-Z0-9]{6,}$")

private fun root(html: String): Document = Jsoup.parse(html)

private fun clean(text: String) = text.replace(Regex("\\s+"), " ").trim()

/** The Rails CSRF token from `<meta name="csrf-token">`. */
fun parseCsrf(html: String): String? =
    root(html).selectFirst("meta[name=csrf-token]")?.takeIf { it.hasAttr("content") }?.attr("content")

/** Name and phone from the account settings page (`/identity/edit`). */
fun parseProfile(html: String): ParsedProfile? {
    val doc = root(html)
    fun input(name: String) = doc.selectFirst("input[name=\"identity[$name]\"]")
    val first = input("first_name") ?: return null
    val last = input("last_name") ?: return null
    return ParsedProfile(
        firstName = first.attr("value"),
        lastName = last.attr("value"),
        phone = input("phone_number")?.attr("value") ?: "",
        hasLegalName = LEGAL_NAME_NOTICE.containsMatchIn(doc.text()),
    )
}

/** Error messages on a page: the form's validation list and any error flash banners. */
fun parseErrors(html: String): List<String> {
    val messages = mutableListOf<String>()
    for (banner in root(html).select(".banner")) {
        if (!ERROR_CLASS.containsMatchIn(banner.className())) continue
        val items = banner.select("li")
        if (items.isNotEmpty()) {
            items.forEach { messages += clean(it.text()) }
        } else {
            clean(banner.text()).takeIf { it.isNotEmpty() }?.let { messages += it }
        }
    }
    return messages.filter { it.isNotEmpty() }.distinct()
}

/** What /slack-id says. */
sealed interface SlackIdResult {
    data class Linked(val id: String) : SlackIdResult
    data object None : SlackIdResult
    data object Unknown : SlackIdResult
}

/** The Slack ID on /slack-id: a "U…" id, None when the page says none is linked, or Unknown. */
fun parseSlackId(html: String): SlackIdResult {
    val doc = root(html)
    val id = doc.selectFirst(".slack-id-page code.slack-id, code.slack-id")?.text()?.trim()
    if (id != null && SLACK_ID.matches(id)) return SlackIdResult.Linked(id)
    if (Regex("No Slack ID linked", RegexOption.IGNORE_CASE).containsMatchIn(doc.text())) return SlackIdResult.None
    return SlackIdResult.Unknown
}

/** Whether a page contains a form field named `code` (the login code pages). */
fun hasCodeField(html: String): Boolean = root(html).selectFirst("input[name=code]") != null
