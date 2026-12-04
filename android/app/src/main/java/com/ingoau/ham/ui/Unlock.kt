package com.ingoau.ham.ui

import android.content.Intent
import android.provider.Settings
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Fingerprint
import androidx.compose.material.icons.rounded.LockReset
import androidx.compose.material.icons.rounded.ScreenLockPortrait
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialShapes
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import com.ingoau.ham.data.Phase

@Composable
private fun Wordmark() {
    SpinningShape(MaterialShapes.Cookie12Sided, MaterialTheme.colorScheme.primaryContainer, 168.dp) {
        Text("HAM", style = MaterialTheme.typography.displayMedium, color = MaterialTheme.colorScheme.onPrimaryContainer)
    }
}

@Composable
fun UnlockScreen(phase: Phase.Locked, onUnlock: () -> Unit, onReset: () -> Unit, autoPrompt: Boolean = true) {
    var confirmReset by remember { mutableStateOf(false) }
    // Open the prompt straight away when there's a store to open.
    LaunchedEffect(Unit) { if (autoPrompt && !phase.firstRun && !phase.broken && phase.error == null) onUnlock() }
    Column(
        Modifier.fillMaxSize().safeDrawingPadding().padding(24.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.Center,
    ) {
        Wordmark()
        Spacer(Modifier.height(40.dp))
        Text(if (phase.firstRun) "Welcome" else "Locked", style = MaterialTheme.typography.headlineMedium)
        phase.error?.let {
            Spacer(Modifier.height(8.dp))
            Text(it, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodyMedium, textAlign = TextAlign.Center)
        }
        Spacer(Modifier.height(32.dp))
        if (phase.broken) {
            Button(onClick = { confirmReset = true }, modifier = Modifier.widthIn(min = 200.dp).height(56.dp)) {
                Icon(Icons.Rounded.LockReset, null, Modifier.size(ButtonDefaults.IconSize))
                Spacer(Modifier.size(ButtonDefaults.IconSpacing))
                Text("Reset and pair again")
            }
        } else {
            Button(onClick = onUnlock, modifier = Modifier.widthIn(min = 200.dp).height(56.dp), shapes = ButtonDefaults.shapes()) {
                Icon(Icons.Rounded.Fingerprint, null, Modifier.size(ButtonDefaults.IconSize))
                Spacer(Modifier.size(ButtonDefaults.IconSpacing))
                Text(if (phase.firstRun) "Get started" else "Unlock")
            }
        }
    }
    if (confirmReset) {
        AlertDialog(
            onDismissRequest = { confirmReset = false },
            title = { Text("Reset HAM?") },
            confirmButton = { TextButton(onClick = { confirmReset = false; onReset() }) { Text("Reset") } },
            dismissButton = { TextButton(onClick = { confirmReset = false }) { Text("Cancel") } },
        )
    }
}

@Composable
fun NoScreenLockScreen() {
    val context = LocalContext.current
    Column(
        Modifier.fillMaxSize().safeDrawingPadding().padding(24.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.Center,
    ) {
        SpinningShape(MaterialShapes.Cookie9Sided, MaterialTheme.colorScheme.errorContainer, 152.dp) {
            Icon(Icons.Rounded.ScreenLockPortrait, null, Modifier.size(56.dp), tint = MaterialTheme.colorScheme.onErrorContainer)
        }
        Spacer(Modifier.height(40.dp))
        Text("Set a screen lock", style = MaterialTheme.typography.headlineMedium, textAlign = TextAlign.Center)
        Spacer(Modifier.height(32.dp))
        OutlinedButton(
            onClick = { context.startActivity(Intent(Settings.ACTION_SECURITY_SETTINGS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) },
            modifier = Modifier.fillMaxWidth(0.7f).height(56.dp),
        ) { Text("Open settings") }
    }
}
