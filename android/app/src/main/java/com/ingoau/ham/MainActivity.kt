package com.ingoau.ham

import android.app.Activity
import android.app.KeyguardManager
import android.os.Build
import android.os.Bundle
import android.view.WindowManager
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.biometric.BiometricManager
import androidx.biometric.BiometricManager.Authenticators
import androidx.biometric.BiometricPrompt
import androidx.core.content.ContextCompat
import androidx.fragment.app.FragmentActivity
import com.ingoau.ham.demo.DemoOptions
import com.ingoau.ham.ui.HamRoot
import com.ingoau.ham.ui.theme.HamTheme

class MainActivity : FragmentActivity() {
    private val app get() = application as HamApp

    /** The system's screen lock prompt (API 29, where BiometricPrompt can't offer it next to a strong biometric). */
    private val confirmCredential = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) {
        if (it.resultCode == Activity.RESULT_OK) app.repository.unlock()
    }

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

    /**
     * Ask for a strong biometric or the screen lock, then open the store. Only those unlock the
     * store's Keystore key (see SecureStore), so a weak biometric is never offered.
     */
    private fun authenticate() {
        val repo = app.repository
        if (!repo.services.needsSystemAuth) {
            repo.unlock()
            return
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            prompt(Authenticators.BIOMETRIC_STRONG or Authenticators.DEVICE_CREDENTIAL, negative = null)
            return
        }
        // API 29: BiometricPrompt can't combine a strong biometric with the screen lock.
        val strong = BiometricManager.from(this).canAuthenticate(Authenticators.BIOMETRIC_STRONG) == BiometricManager.BIOMETRIC_SUCCESS
        if (strong) prompt(Authenticators.BIOMETRIC_STRONG, negative = "Use screen lock") else confirmScreenLock()
    }

    private fun prompt(authenticators: Int, negative: String?) {
        val repo = app.repository
        val prompt = BiometricPrompt(this, ContextCompat.getMainExecutor(this), object : BiometricPrompt.AuthenticationCallback() {
            override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) = repo.unlock()

            override fun onAuthenticationError(errorCode: Int, errString: CharSequence) {
                if (errorCode == BiometricPrompt.ERROR_NEGATIVE_BUTTON) confirmScreenLock()
            }
        })
        prompt.authenticate(
            BiometricPrompt.PromptInfo.Builder()
                .setTitle("Unlock HAM")
                .setAllowedAuthenticators(authenticators)
                .apply { if (negative != null) setNegativeButtonText(negative) }
                .build(),
        )
    }

    private fun confirmScreenLock() {
        @Suppress("DEPRECATION")
        val intent = getSystemService(KeyguardManager::class.java)?.createConfirmDeviceCredentialIntent("Unlock HAM", null)
        if (intent != null) confirmCredential.launch(intent) else app.repository.unlock()
    }
}
