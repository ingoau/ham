package com.ingoau.ham.data

import android.content.Context
import android.os.Build
import android.provider.Settings
import com.ingoau.ham.hca.HcaApi
import com.ingoau.ham.hca.HcaClient
import com.ingoau.ham.net.AccountCookieJar
import com.ingoau.ham.net.hamUserAgent
import com.ingoau.ham.slack.SlackApi
import com.ingoau.ham.slack.SlackProfileApi
import com.ingoau.ham.sync.DesktopApi
import com.ingoau.ham.sync.DesktopClient
import okhttp3.OkHttpClient
import java.util.concurrent.TimeUnit

/** What the app talks to. Demo mode swaps in fakes. */
interface Services {
    val store: StoreBackend
    val desktop: DesktopApi
    val deviceName: String

    /** Whether the device has a screen lock (the store's key needs one). */
    fun deviceSecure(): Boolean
    fun hca(accountId: String, jar: AccountCookieJar): HcaApi
    fun slack(accountId: String, jar: AccountCookieJar): SlackProfileApi

    /** Demo mode skips the system prompt. */
    val needsSystemAuth: Boolean get() = true
}

class RealServices(private val context: Context) : Services {
    private val base: OkHttpClient = OkHttpClient.Builder()
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(30, TimeUnit.SECONDS)
        .callTimeout(45, TimeUnit.SECONDS)
        .build()
    private val userAgent = hamUserAgent()

    override val store: StoreBackend = SecureStore(context)
    override val desktop: DesktopApi = DesktopClient(base)

    override val deviceName: String
        get() = Settings.Global.getString(context.contentResolver, Settings.Global.DEVICE_NAME)?.takeIf { it.isNotBlank() }
            ?: Build.MODEL ?: "Android"

    override fun deviceSecure(): Boolean =
        context.getSystemService(android.app.KeyguardManager::class.java)?.isDeviceSecure == true

    override fun hca(accountId: String, jar: AccountCookieJar): HcaApi =
        HcaClient(base.newBuilder().cookieJar(jar).followRedirects(false).followSslRedirects(false).build(), userAgent)

    override fun slack(accountId: String, jar: AccountCookieJar): SlackProfileApi =
        SlackApi(base.newBuilder().cookieJar(jar).build(), userAgent)
}
