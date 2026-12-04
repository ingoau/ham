// Demo mode: fake accounts and fake desktop, Hack Club Auth and Slack, so every screen can be shown
// without a network (screenshots, UI tests). Debug builds only. See android/README.md.
package com.ingoau.ham.demo

import com.ingoau.ham.data.MemoryStore
import com.ingoau.ham.data.Services
import com.ingoau.ham.data.StoreBackend
import com.ingoau.ham.data.StoreData
import com.ingoau.ham.hca.HcaApi
import com.ingoau.ham.hca.ParsedProfile
import com.ingoau.ham.hca.ProfileInput
import com.ingoau.ham.hca.ProfileOutcome
import com.ingoau.ham.hca.SaveOutcome
import com.ingoau.ham.net.AccountCookieJar
import com.ingoau.ham.net.StoredCookie
import com.ingoau.ham.slack.SlackOutcome
import com.ingoau.ham.slack.SlackProfileApi
import com.ingoau.ham.slack.SlackRead
import com.ingoau.ham.sync.AccountGroup
import com.ingoau.ham.sync.AccountTag
import com.ingoau.ham.sync.Conflict
import com.ingoau.ham.sync.DesktopApi
import com.ingoau.ham.sync.DesktopException
import com.ingoau.ham.sync.Outbox
import com.ingoau.ham.sync.OutboxEdit
import com.ingoau.ham.sync.OutboxField
import com.ingoau.ham.sync.PairReply
import com.ingoau.ham.sync.Pairing
import com.ingoau.ham.sync.PairingLink
import com.ingoau.ham.sync.PingReply
import com.ingoau.ham.sync.RejectionReason
import com.ingoau.ham.sync.RemoteAccount
import com.ingoau.ham.sync.RemoteSlack
import com.ingoau.ham.sync.RemoteStatus
import com.ingoau.ham.sync.SlackFieldDef
import com.ingoau.ham.sync.SlackFieldKind
import com.ingoau.ham.sync.SyncRejection
import com.ingoau.ham.sync.SyncReply
import com.ingoau.ham.sync.SyncRequest
import com.ingoau.ham.sync.fieldValue
import com.ingoau.ham.sync.plain
import com.ingoau.ham.sync.withField
import kotlinx.coroutines.delay
import kotlinx.serialization.json.JsonPrimitive
import java.time.Instant

/** How demo mode starts, from the launch intent's extras. */
data class DemoOptions(
    /** "pair", "unlock", "nolock", or null for the account list. */
    val screen: String? = null,
    /** Open this account's page. */
    val account: String? = null,
    /** The desktop can't be reached. */
    val offline: Boolean = false,
)

const val DEMO_DESKTOP = "Ingo’s MacBook"

object DemoData {
    val groups = listOf(AccountGroup("g-personal", "Personal"), AccountGroup("g-events", "Events"), AccountGroup("g-work", "Work"))
    val tags = listOf(
        AccountTag("t-alt", "Alt", "teal"),
        AccountTag("t-org", "Organiser", "purple"),
        AccountTag("t-ship", "Shipwright", "orange"),
        AccountTag("t-test", "Test", "gray"),
    )
    val slackFields = listOf(
        SlackFieldDef("PePRON", "PsHEAD", "Header", "HEADER", "Name Pronunciation", "", SlackFieldKind.Text, true, "name_pronunciation"),
        SlackFieldDef("PePHONE", "PsCONTACT", "Contact information", "CONTACT", "Phone", "", SlackFieldKind.Text, true, "phone"),
        SlackFieldDef("PeMGR", "PsPEOPLE", "People", "PEOPLE", "Manager", "", SlackFieldKind.Person, false, "manager"),
        SlackFieldDef("PeSTART", "PsABOUT", "About me", "ADDITIONAL_INFO", "Start Date", "", SlackFieldKind.Date, true, "start_date"),
        SlackFieldDef("PeWEB", "PsABOUT", "About me", "ADDITIONAL_INFO", "Website", "", SlackFieldKind.Link, true, "website"),
        SlackFieldDef("PeSCHOOL", "PsABOUT", "About me", "ADDITIONAL_INFO", "School", "Where you study", SlackFieldKind.Text, true, "school"),
        SlackFieldDef("PeFOOD", "PsABOUT", "About me", "ADDITIONAL_INFO", "Fav Food(s)", "", SlackFieldKind.Text, true, "fav_food_s"),
        SlackFieldDef("PeGOLD", "PsABOUT", "About me", "ADDITIONAL_INFO", "Hack Club Gold since", "", SlackFieldKind.Text, false, "hack_club_gold_since"),
    )

    private fun slack(id: String, real: String, display: String, title: String, pronouns: String, tz: String, emoji: String = "", status: String = "", extra: Map<String, String> = emptyMap()) =
        RemoteSlack(
            linked = true, id = id, session = true,
            profile = mapOf(
                "real_name" to real, "display_name" to display, "title" to title, "pronouns" to pronouns, "tz" to tz,
                "status_emoji" to emoji, "status_text" to status, "status_expiration" to "",
            ) + extra,
            users = mapOf("U0DEMO000" to "zrl"),
            fetchedAt = "2026-12-04T08:00:00Z",
        )

    val accounts = listOf(
        RemoteAccount(
            "a1", "orpheus@hackclub.com", "Club leads", "Orpheus", "Dinosaur", "+61 400 000 000", false, RemoteStatus.SignedIn,
            "2027-01-03T10:00:00Z", pinned = true, groupId = "g-personal", tagIds = listOf("t-org"),
            slack = slack("U0DEMO001", "Orpheus Dinosaur", "orpheus", "Mascot", "she/her", "Australia/Sydney", ":t-rex:", "Shipping", mapOf("PeWEB.text" to "hackclub.com", "PeWEB.url" to "https://hackclub.com", "PeSCHOOL" to "Hack Club HQ", "PeFOOD" to "Ferns", "PeGOLD" to "2024", "PeMGR" to "U0DEMO000", "PeSTART" to "2014-06-01")),
        ),
        RemoteAccount(
            "a2", "fiona@hackworth.dev", "", "Fiona", "O'Hackworth", "", false, RemoteStatus.SignedIn,
            "2026-12-28T00:00:00Z", pinned = true, groupId = "g-events", tagIds = listOf("t-org", "t-ship"),
            slack = slack("U0DEMO002", "Fiona O'Hackworth", "fiona", "Club leader", "she/they", "Europe/London", ":sparkles:", "Running Haven London", mapOf("PeSCHOOL" to "Hackworth High", "PeFOOD" to "Dumplings")),
        ),
        RemoteAccount(
            "a3", "sam.rivera@example.org", "", "Sam", "Rivera", "+44 7700 900123", true, RemoteStatus.SignedIn,
            "2026-12-20T00:00:00Z", groupId = "g-events", tagIds = listOf("t-ship"),
            slack = slack("U0DEMO003", "Sam Rivera", "sam", "Organiser", "he/him", "America/New_York"),
        ),
        RemoteAccount(
            "a4", "priya@hackclub.app", "Priya (alt)", "Priya", "Natarajan", "", false, RemoteStatus.SignedIn,
            "2027-01-01T00:00:00Z", groupId = "g-personal", tagIds = listOf("t-alt"),
            slack = slack("U0DEMO004", "Priya Natarajan", "priya.n", "", "she/her", "Asia/Kolkata", ":coffee:", "Deep work"),
        ),
        RemoteAccount(
            "a5", "ava@hcb.dev", "", "Ava", "Chen", "", false, RemoteStatus.SignedIn,
            "2026-12-15T00:00:00Z", groupId = "g-work", tagIds = listOf("t-alt", "t-test"),
            slack = slack("U0DEMO005", "Ava Chen", "", "Finance", "", "America/Los_Angeles", ":palm_tree:", "On leave"),
        ),
        RemoteAccount(
            "a6", "leo.m@gmail.com", "", "Leo", "Martins", "", false, RemoteStatus.SignedIn,
            "2026-12-30T00:00:00Z", groupId = "g-work",
            slack = RemoteSlack(linked = false),
        ),
        RemoteAccount(
            "a7", "heidi@hackclub.com", "", "Heidi", "Hakkuun", "", true, RemoteStatus.SignedOut,
            "2026-11-01T00:00:00Z", tagIds = listOf("t-alt"),
            slack = RemoteSlack(linked = true, id = "U0DEMO007", session = false, profile = mapOf("real_name" to "Heidi Hakkuun", "display_name" to "heidi")),
        ),
        RemoteAccount("a8", "new@example.com", status = RemoteStatus.SigningIn, slack = RemoteSlack(linked = null)),
    )

    private fun cookies(a: RemoteAccount): List<StoredCookie> = buildList {
        if (a.status == RemoteStatus.SignedIn) add(StoredCookie("session_token", "demo-${a.id}", "auth.hackclub.com", hostOnly = true, expires = 1830000000, secure = true, httpOnly = true))
        if (a.slack.session) add(StoredCookie("d", "xoxd-demo-${a.id}", "slack.com", hostOnly = false, expires = 1830000000, secure = true, httpOnly = true))
    }

    fun store(paired: Boolean, nowMs: Long): StoreData {
        if (!paired) return StoreData()
        return StoreData(
            pairing = Pairing("demo-device", "demo-token", DEMO_DESKTOP, "demo-pin", listOf("100.101.102.103", "ham-desktop.tail1234.ts.net"), 47173, addresses = listOf("100.101.102.103", "ham-desktop.tail1234.ts.net", "192.168.1.20")),
            accounts = accounts,
            groups = groups,
            tags = tags,
            slackFields = slackFields,
            jars = accounts.associate { it.id to cookies(it) },
            outbox = Outbox(listOf(OutboxEdit.localName("demo-e1", "a3", "", "Sam (events)"))),
            conflicts = listOf(Conflict("demo-e0", "a5", field = OutboxField.GroupId, mine = JsonPrimitive("g-personal"), current = JsonPrimitive("g-work"), reason = RejectionReason.Changed)),
            lastSyncAt = nowMs - 2 * 60 * 60 * 1000,
        )
    }
}

/** The desktop's and the servers' side of demo mode, shared so a save shows up in the next sync. */
private class DemoWorld {
    var accounts = DemoData.accounts
    operator fun get(id: String) = accounts.firstOrNull { it.id == id }
    operator fun set(id: String, a: RemoteAccount) {
        accounts = accounts.map { if (it.id == id) a else it }
    }
}

class DemoServices(private val options: DemoOptions) : Services {
    private val profiles = DemoWorld()
    override val store: StoreBackend = MemoryStore(if (options.screen == "pair") StoreData() else DemoData.store(true, System.currentTimeMillis()))
    override val desktop: DesktopApi = DemoDesktop(options.offline, profiles)
    override val deviceName = "Pixel 8"
    override val needsSystemAuth = false
    override fun deviceSecure() = options.screen != "nolock"

    override fun hca(accountId: String, jar: AccountCookieJar): HcaApi = object : HcaApi {
        override suspend fun readProfile(): ProfileOutcome {
            delay(450)
            val a = profiles[accountId] ?: return ProfileOutcome.SignedOut
            return ProfileOutcome.Ok(ParsedProfile(a.firstName, a.lastName, a.phone, a.hasLegalName))
        }

        override suspend fun saveProfile(input: ProfileInput): SaveOutcome {
            delay(700)
            if (input.phone.isNotBlank() && !input.phone.trim().startsWith("+")) return SaveOutcome.Validation(listOf("Phone number must include a country code"))
            val a = profiles[accountId]?.copy(firstName = input.firstName.trim(), lastName = input.lastName.trim(), phone = input.phone.trim()) ?: return ProfileOutcome.SignedOut
            profiles[accountId] = a
            return SaveOutcome.Ok(ParsedProfile(a.firstName, a.lastName, a.phone, a.hasLegalName))
        }
    }

    override fun slack(accountId: String, jar: AccountCookieJar): SlackProfileApi = object : SlackProfileApi {
        override suspend fun read(): SlackOutcome {
            delay(600)
            val a = profiles[accountId] ?: return SlackOutcome.SignedOut
            if (!a.slack.session) return SlackOutcome.SignedOut
            return SlackOutcome.Ok(SlackRead(a.slack.id ?: "", a.slack.profile, DemoData.slackFields, a.slack.users))
        }

        override suspend fun save(changes: Map<String, String>): SlackOutcome {
            delay(800)
            if (changes["status_emoji"]?.let { it.isNotBlank() && !Regex("^:[a-z0-9_+-]+:$").matches(it.trim()) } == true) return SlackOutcome.Rejected("Slack doesn’t know that status emoji.")
            val a = profiles[accountId] ?: return SlackOutcome.SignedOut
            val next = a.copy(slack = a.slack.copy(profile = a.slack.profile + changes.mapValues { it.value.trim() }))
            profiles[accountId] = next
            return SlackOutcome.Ok(SlackRead(next.slack.id ?: "", next.slack.profile, DemoData.slackFields, next.slack.users))
        }

        override fun reset() = Unit
    }
}

/** A desktop that applies the outbox by the protocol's rules. */
private class DemoDesktop(private val offline: Boolean, private val world: DemoWorld) : DesktopApi {
    private var accounts: List<RemoteAccount>
        get() = world.accounts
        set(value) {
            world.accounts = value
        }
    private val host = "100.101.102.103"

    override suspend fun pair(link: PairingLink, deviceName: String): PairReply {
        delay(2500)
        if (offline) throw DesktopException.Unreachable("offline")
        return PairReply(1, "demo-device", "demo-token", link.desktopName)
    }

    override suspend fun ping(pairing: Pairing): DesktopApi.Answer<PingReply> {
        if (offline) throw DesktopException.Unreachable("offline")
        return DesktopApi.Answer(PingReply(1, DEMO_DESKTOP, false), host)
    }

    override suspend fun sync(pairing: Pairing, request: SyncRequest): DesktopApi.Answer<SyncReply> {
        delay(900)
        if (offline) throw DesktopException.Unreachable("offline")
        val before = accounts.associateBy { it.id }
        val applied = mutableListOf<String>()
        val rejected = mutableListOf<SyncRejection>()
        for (e in request.outbox) {
            val a = accounts.firstOrNull { it.id == e.accountId }
            if (a == null) {
                rejected += SyncRejection(e.id, RejectionReason.NotFound)
                continue
            }
            when (e) {
                is OutboxEdit.Field -> {
                    val current = a.fieldValue(e.field)
                    if (current.plain() == e.value.plain() || before.getValue(a.id).fieldValue(e.field).plain() == e.base.plain()) {
                        accounts = accounts.map { if (it.id == a.id) it.withField(e.field, e.value) else it }
                        applied += e.id
                    } else {
                        rejected += SyncRejection(e.id, RejectionReason.Changed, current)
                    }
                }
                is OutboxEdit.Tag -> {
                    accounts = accounts.map { if (it.id == a.id) it.copy(tagIds = if (e.on) (it.tagIds + e.tagId).distinct() else it.tagIds - e.tagId) else it }
                    applied += e.id
                }
            }
        }
        return DesktopApi.Answer(
            SyncReply(
                v = 1, desktopName = DEMO_DESKTOP, syncedAt = Instant.now().toString(), locked = false,
                applied = applied, rejected = rejected, accounts = accounts, groups = DemoData.groups, tags = DemoData.tags,
                slackFields = DemoData.slackFields, addresses = pairing.addresses.ifEmpty { pairing.hosts }, port = pairing.port,
            ),
            host,
        )
    }
}
