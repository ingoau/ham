package com.ingoau.ham.net

import android.os.Build
import com.ingoau.ham.BuildConfig

/**
 * A Chrome-style user agent with HAM's version at the end, like the desktop's. Hack Club Auth
 * shows the parsed user agent in the account's Sessions list.
 */
fun hamUserAgent(): String {
    val model = Build.MODEL?.takeIf { it.isNotBlank() } ?: "Android"
    val release = Build.VERSION.RELEASE ?: "16"
    return "Mozilla/5.0 (Linux; Android $release; $model) AppleWebKit/537.36 (KHTML, like Gecko) " +
        "Chrome/142.0.0.0 Mobile Safari/537.36 HAM-Android/${BuildConfig.VERSION_NAME}"
}
