package com.ingoau.ham

import android.os.Build
import android.os.Bundle
import android.view.WindowManager
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.biometric.BiometricManager.Authenticators
import androidx.biometric.BiometricPrompt
import androidx.core.content.ContextCompat
import androidx.fragment.app.FragmentActivity
import com.ingoau.ham.demo.DemoOptions
import com.ingoau.ham.ui.HamRoot
import com.ingoau.ham.ui.theme.HamTheme

class MainActivity : FragmentActivity() {
    private val app get() = application as HamApp

    override fun onCreate(savedInstanceState: Bundle?) {
        // Keep account data out of screenshots and the recents list. Demo mode allows screenshots.
        val demo = demoOptions()
        if (demo != null) app.startDemo(demo)
        if (app.demo == null) window.setFlags(WindowManager.LayoutParams.FLAG_SECURE, WindowManager.LayoutParams.FLAG_SECURE)
        enableEdgeToEdge()
        super.onCreate(savedInstanceState)
        setContent {
            HamTheme {
                HamRoot(repository = app.repository, demo = app.demo, authenticate = ::authenticate)
            }
        }
    }

    private fun demoOptions(): DemoOptions? {
        if (!BuildConfig.DEBUG || !intent.getBooleanExtra("demo", false)) return null
        return DemoOptions(
            screen = intent.getStringExtra("screen"),
            account = intent.getStringExtra("account"),
            offline = intent.getBooleanExtra("offline", false),
        )
    }

    /** Ask for fingerprint, face or the screen lock, then open the store. */
    private fun authenticate() {
        val repo = app.repository
        if (!repo.services.needsSystemAuth) {
            repo.unlock()
            return
        }
        val prompt = BiometricPrompt(this, ContextCompat.getMainExecutor(this), object : BiometricPrompt.AuthenticationCallback() {
            override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) = repo.unlock()
        })
        val authenticators = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            Authenticators.BIOMETRIC_STRONG or Authenticators.DEVICE_CREDENTIAL
        } else {
            Authenticators.BIOMETRIC_WEAK or Authenticators.DEVICE_CREDENTIAL
        }
        prompt.authenticate(
            BiometricPrompt.PromptInfo.Builder()
                .setTitle("Unlock HAM")
                .setAllowedAuthenticators(authenticators)
                .build(),
        )
    }
}
