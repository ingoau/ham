package com.ingoau.ham.ui

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.provider.Settings
import androidx.activity.compose.LocalActivity
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.scaleIn
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.CheckCircle
import androidx.compose.material.icons.rounded.ContentPaste
import androidx.compose.material.icons.rounded.Done
import androidx.compose.material.icons.rounded.Link
import androidx.compose.material.icons.rounded.PhotoCamera
import androidx.compose.material.icons.rounded.QrCodeScanner
import androidx.compose.material.icons.rounded.Settings
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.ContainedLoadingIndicator
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LargeFlexibleTopAppBar
import androidx.compose.material3.MaterialShapes
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.platform.LocalClipboard
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import androidx.lifecycle.compose.LifecycleResumeEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.ingoau.ham.data.HamRepository
import com.ingoau.ham.data.PairState
import com.ingoau.ham.sync.PairingLink
import kotlinx.coroutines.launch

@Composable
fun PairScreen(repository: HamRepository) {
    val state by repository.pair.collectAsStateWithLifecycle()
    val scroll = TopAppBarDefaults.exitUntilCollapsedScrollBehavior()
    val effects = MaterialTheme.motionScheme.defaultEffectsSpec<Float>()
    Scaffold(
        modifier = Modifier.nestedScroll(scroll.nestedScrollConnection),
        topBar = { LargeFlexibleTopAppBar(title = { Text("Pair with desktop") }, scrollBehavior = scroll) },
    ) { padding ->
        AnimatedContent(
            targetState = state,
            contentKey = { it::class },
            transitionSpec = { (fadeIn(effects) + scaleIn(initialScale = 0.92f)) togetherWith fadeOut() },
            label = "pair",
            modifier = Modifier.padding(padding).fillMaxSize(),
        ) { s ->
            when (s) {
                PairState.Idle -> PairStart(null, repository::pair)
                is PairState.Failed -> PairStart(s.message, repository::pair)
                is PairState.Waiting -> PairWaiting(s.desktopName)
                is PairState.Done -> PairDone(s.desktopName, repository::finishPairing)
            }
        }
    }
}

@Composable
private fun PairStart(error: String?, onLink: (PairingLink) -> Unit) {
    val context = LocalContext.current
    val activity = LocalActivity.current
    fun granted() = ContextCompat.checkSelfPermission(context, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED
    var camera by remember { mutableStateOf(granted()) }
    // Denied with "don't ask again": the system won't show the dialog, only Settings can grant it.
    var blocked by rememberSaveable { mutableStateOf(false) }
    val askCamera = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { ok ->
        camera = ok
        blocked = !ok && activity != null && !ActivityCompat.shouldShowRequestPermissionRationale(activity, Manifest.permission.CAMERA)
    }
    // Back from Settings.
    LifecycleResumeEffect(Unit) {
        camera = granted()
        if (camera) blocked = false
        onPauseOrDispose {}
    }
    var text by rememberSaveable { mutableStateOf("") }
    var problem by remember { mutableStateOf<String?>(null) }
    var scanProblem by remember { mutableStateOf<String?>(null) }
    val clipboard = LocalClipboard.current
    val scope = rememberCoroutineScope()
    fun submit(value: String) {
        val link = PairingLink.parse(value)
        if (link == null) problem = "Not a HAM pairing link" else onLink(link)
    }
    Column(
        Modifier.fillMaxSize().imePadding().verticalScroll(rememberScrollState()).padding(horizontal = 20.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        AnimatedVisibility(error != null) {
            ErrorBanner(error ?: "", Modifier.padding(bottom = 16.dp))
        }
        Box(
            Modifier
                .fillMaxWidth()
                .widthIn(max = 420.dp)
                .aspectRatio(1f)
                .clip(RoundedCornerShape(40.dp))
                .background(MaterialTheme.colorScheme.surfaceContainerHigh),
            contentAlignment = Alignment.Center,
        ) {
            if (camera) {
                var lastBad by remember { mutableStateOf<String?>(null) }
                QrScanner(
                    onText = { scanned ->
                        val link = PairingLink.parse(scanned)
                        if (link != null) onLink(link) else if (scanned != lastBad) {
                            lastBad = scanned
                            scanProblem = "Not a HAM pairing code"
                        }
                    },
                    modifier = Modifier.fillMaxSize(),
                )
                // A viewfinder.
                Box(
                    Modifier.fillMaxSize(0.62f).border(4.dp, MaterialTheme.colorScheme.primary.copy(alpha = 0.9f), RoundedCornerShape(28.dp)),
                )
                androidx.compose.animation.AnimatedVisibility(scanProblem != null, modifier = Modifier.align(Alignment.BottomCenter).padding(16.dp)) {
                    ErrorBanner(scanProblem.orEmpty(), Modifier.widthIn(max = 320.dp))
                }
            } else {
                Column(horizontalAlignment = Alignment.CenterHorizontally) {
                    SpinningShape(MaterialShapes.Cookie9Sided, MaterialTheme.colorScheme.secondaryContainer, 120.dp) {
                        Icon(Icons.Rounded.QrCodeScanner, null, Modifier.size(48.dp), tint = MaterialTheme.colorScheme.onSecondaryContainer)
                    }
                    Spacer(Modifier.height(24.dp))
                    if (blocked) {
                        FilledTonalButton(
                            onClick = {
                                context.startActivity(
                                    Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", context.packageName, null)),
                                )
                            },
                            shapes = ButtonDefaults.shapes(),
                        ) {
                            Icon(Icons.Rounded.Settings, null, Modifier.size(ButtonDefaults.IconSize))
                            Spacer(Modifier.size(ButtonDefaults.IconSpacing))
                            Text("Allow camera in Settings")
                        }
                    } else {
                        FilledTonalButton(onClick = { askCamera.launch(Manifest.permission.CAMERA) }, shapes = ButtonDefaults.shapes()) {
                            Icon(Icons.Rounded.PhotoCamera, null, Modifier.size(ButtonDefaults.IconSize))
                            Spacer(Modifier.size(ButtonDefaults.IconSpacing))
                            Text("Scan QR code")
                        }
                    }
                }
            }
        }
        Spacer(Modifier.height(24.dp))
        OutlinedTextField(
            value = text,
            onValueChange = {
                text = it
                problem = null
            },
            label = { Text("Pairing link") },
            leadingIcon = { Icon(Icons.Rounded.Link, null) },
            trailingIcon = {
                IconButton(onClick = {
                    scope.launch {
                        val pasted = clipboard.getClipEntry()?.clipData?.takeIf { it.itemCount > 0 }?.getItemAt(0)?.coerceToText(context)?.toString()
                        if (!pasted.isNullOrBlank()) {
                            text = pasted.trim()
                            submit(text)
                        }
                    }
                }) { Icon(Icons.Rounded.ContentPaste, contentDescription = "Paste") }
            },
            isError = problem != null,
            supportingText = problem?.let { { Text(it) } },
            singleLine = true,
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri, imeAction = ImeAction.Go),
            keyboardActions = KeyboardActions(onGo = { submit(text) }),
            shape = RoundedCornerShape(20.dp),
            modifier = Modifier.fillMaxWidth().widthIn(max = 420.dp),
        )
        Spacer(Modifier.height(12.dp))
        Button(
            onClick = { submit(text) },
            enabled = text.isNotBlank(),
            shapes = ButtonDefaults.shapes(),
            modifier = Modifier.fillMaxWidth().widthIn(max = 420.dp).height(56.dp),
        ) { Text("Pair") }
        Spacer(Modifier.height(32.dp))
    }
}

@Composable
private fun PairWaiting(desktopName: String) {
    Column(Modifier.fillMaxSize().padding(24.dp), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.Center) {
        ContainedLoadingIndicator(Modifier.size(112.dp))
        Spacer(Modifier.height(32.dp))
        Text("Confirm on the desktop", style = MaterialTheme.typography.headlineSmall, textAlign = TextAlign.Center)
        Spacer(Modifier.height(8.dp))
        Text(desktopName, style = MaterialTheme.typography.titleMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

@Composable
private fun PairDone(desktopName: String, onDone: () -> Unit) {
    Column(Modifier.fillMaxSize().padding(24.dp), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.Center) {
        SpinningShape(MaterialShapes.Sunny, MaterialTheme.colorScheme.primaryContainer, 160.dp) {
            Icon(Icons.Rounded.CheckCircle, null, Modifier.size(64.dp), tint = MaterialTheme.colorScheme.onPrimaryContainer)
        }
        Spacer(Modifier.height(32.dp))
        Text("Paired", style = MaterialTheme.typography.headlineMedium)
        Spacer(Modifier.height(8.dp))
        Text(desktopName, style = MaterialTheme.typography.titleMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
        Spacer(Modifier.height(40.dp))
        Button(onClick = onDone, shapes = ButtonDefaults.shapes(), modifier = Modifier.widthIn(min = 200.dp).height(56.dp)) {
            Icon(Icons.Rounded.Done, null, Modifier.size(ButtonDefaults.IconSize))
            Spacer(Modifier.size(ButtonDefaults.IconSpacing))
            Text("Done")
        }
    }
}

@Composable
fun ErrorBanner(message: String, modifier: Modifier = Modifier) {
    Row(
        modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(20.dp))
            .background(MaterialTheme.colorScheme.errorContainer)
            .padding(horizontal = 16.dp, vertical = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(message, color = MaterialTheme.colorScheme.onErrorContainer, style = MaterialTheme.typography.bodyMedium)
    }
}
