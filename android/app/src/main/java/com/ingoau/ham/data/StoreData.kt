package com.ingoau.ham.data

import com.ingoau.ham.net.StoredCookie
import com.ingoau.ham.sync.AccountGroup
import com.ingoau.ham.sync.AccountTag
import com.ingoau.ham.sync.Conflict
import com.ingoau.ham.sync.Outbox
import com.ingoau.ham.sync.Pairing
import com.ingoau.ham.sync.RemoteAccount
import com.ingoau.ham.sync.SlackFieldDef
import kotlinx.serialization.Serializable

/** Everything the phone keeps, in one encrypted file. */
@Serializable
data class StoreData(
    val version: Int = 1,
    val pairing: Pairing? = null,
    val accounts: List<RemoteAccount> = emptyList(),
    val groups: List<AccountGroup> = emptyList(),
    val tags: List<AccountTag> = emptyList(),
    val slackFields: List<SlackFieldDef> = emptyList(),
    /** Each account's cookies: its Hack Club Auth `session_token` (and the phone's own Rails session) and its Slack cookies. */
    val jars: Map<String, List<StoredCookie>> = emptyMap(),
    val outbox: Outbox = Outbox(),
    val conflicts: List<Conflict> = emptyList(),
    /** Accounts to name in the next sync's `touched`. */
    val touched: List<String> = emptyList(),
    /**
     * Sessions the phone saw end, by account: the cookie value that stopped working. The account
     * shows as signed out until the desktop sends a different cookie.
     */
    val hcaEnded: Map<String, String> = emptyMap(),
    val slackEnded: Map<String, String> = emptyMap(),
    /** When the last sync finished, as Unix millis on the phone. */
    val lastSyncAt: Long? = null,
    val desktopLocked: Boolean = false,
)
