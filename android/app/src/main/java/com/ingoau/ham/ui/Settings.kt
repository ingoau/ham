package com.ingoau.ham.ui

import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material.icons.rounded.Computer
import androidx.compose.material.icons.rounded.DarkMode
import androidx.compose.material.icons.rounded.Info
import androidx.compose.material.icons.rounded.LinkOff
import androidx.compose.material.icons.rounded.Lan
import androidx.compose.material.icons.rounded.Router
import androidx.compose.material.icons.rounded.Schedule
import androidx.compose.material.icons.rounded.Sync
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LargeFlexibleTopAppBar
import androidx.compose.material3.ListItemDefaults
import androidx.compose.material3.LoadingIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SegmentedListItem
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.ingoau.ham.BuildConfig
import com.ingoau.ham.data.HamRepository
import com.ingoau.ham.data.SyncProblem

private data class Row(val icon: ImageVector, val label: String, val value: String, val action: (@Composable () -> Unit)? = null)

@Composable
private fun Group(rows: List<Row>) {
    Column {
        rows.forEachIndexed { i, r ->
            SegmentedListItem(
                shapes = ListItemDefaults.segmentedShapes(i, rows.size),
                modifier = Modifier.padding(horizontal = 16.dp, vertical = ListItemDefaults.SegmentedGap / 2),
                leadingContent = { Icon(r.icon, null) },
                supportingContent = { Text(r.value) },
                trailingContent = r.action,
            ) { Text(r.label) }
        }
    }
}

@Composable
fun SettingsScreen(repository: HamRepository, onBack: () -> Unit) {
    val data by repository.data.collectAsStateWithLifecycle()
    val sync by repository.sync.collectAsStateWithLifecycle()
    val d = data ?: return
    val pairing = d.pairing
    val context = LocalContext.current
    var confirmUnpair by remember { mutableStateOf(false) }
    var localNetwork by remember { mutableStateOf(!needsLocalNetworkPermission(context)) }
    val askLocal = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { localNetwork = it }
    val scroll = TopAppBarDefaults.exitUntilCollapsedScrollBehavior()
    val now = rememberNow()

    Scaffold(
        modifier = Modifier.nestedScroll(scroll.nestedScrollConnection),
        topBar = {
            LargeFlexibleTopAppBar(
                title = { Text("Settings") },
                navigationIcon = { IconButton(onClick = onBack) { Icon(Icons.AutoMirrored.Rounded.ArrowBack, contentDescription = "Back") } },
                scrollBehavior = scroll,
            )
        },
    ) { padding ->
        Column(Modifier.padding(padding).fillMaxSize().verticalScroll(rememberScrollState()).padding(bottom = 32.dp)) {
            SectionHeader("Desktop")
            val status = when (sync.problem) {
                null -> "Connected"
                SyncProblem.Offline -> "Offline"
                SyncProblem.DesktopLocked -> "Locked"
                SyncProblem.Unpaired -> "Unpaired on desktop"
                is SyncProblem.Failed -> "Sync failed"
            }
            Group(
                listOfNotNull(
                    Row(Icons.Rounded.Computer, pairing?.desktopName ?: "Desktop", status),
                    Row(Icons.Rounded.Router, "Addresses", (pairing?.candidates.orEmpty()).joinToString("\n").ifEmpty { "—" }),
                    Row(Icons.Rounded.Lan, "Port", pairing?.port?.toString() ?: "—"),
                    Row(Icons.Rounded.Schedule, "Last sync", ago(d.lastSyncAt, now).replaceFirstChar { it.uppercase() }),
                ),
            )
            Spacer(Modifier.height(12.dp))
            Button(
                onClick = { repository.syncSoon() },
                enabled = !sync.running,
                shapes = ButtonDefaults.shapes(),
                modifier = Modifier.padding(horizontal = 16.dp).fillMaxWidth().height(56.dp),
            ) {
                if (sync.running) LoadingIndicator(Modifier.size(24.dp), color = MaterialTheme.colorScheme.onPrimary)
                else {
                    Icon(Icons.Rounded.Sync, null, Modifier.size(ButtonDefaults.IconSize))
                    Spacer(Modifier.size(ButtonDefaults.IconSpacing))
                    Text("Sync now")
                }
            }

            SectionHeader("Phone")
            Group(
                listOfNotNull(
                    if (android.os.Build.VERSION.SDK_INT >= 37) {
                        Row(
                            Icons.Rounded.Lan, "Local network", if (localNetwork) "Allowed" else "Not allowed",
                            action = if (localNetwork) null else ({ TextButton(onClick = { askLocal.launch(LOCAL_NETWORK_PERMISSION) }) { Text("Allow") } }),
                        )
                    } else null,
                    Row(Icons.Rounded.DarkMode, "Theme", "Follows system"),
                    Row(Icons.Rounded.Info, "Version", BuildConfig.VERSION_NAME),
                ),
            )

            SectionHeader("Pairing")
            OutlinedButton(
                onClick = { confirmUnpair = true },
                colors = ButtonDefaults.outlinedButtonColors(contentColor = MaterialTheme.colorScheme.error),
                shapes = ButtonDefaults.shapes(),
                modifier = Modifier.padding(horizontal = 16.dp).fillMaxWidth().height(56.dp),
                contentPadding = PaddingValues(horizontal = 24.dp),
            ) {
                Icon(Icons.Rounded.LinkOff, null, Modifier.size(ButtonDefaults.IconSize))
                Spacer(Modifier.size(ButtonDefaults.IconSpacing))
                Text("Unpair")
            }
        }
    }
    if (confirmUnpair) {
        AlertDialog(
            onDismissRequest = { confirmUnpair = false },
            title = { Text("Unpair from ${pairing?.desktopName ?: "desktop"}?") },
            confirmButton = {
                TextButton(onClick = { confirmUnpair = false; repository.unpair() }, colors = ButtonDefaults.textButtonColors(contentColor = MaterialTheme.colorScheme.error)) { Text("Unpair") }
            },
            dismissButton = { TextButton(onClick = { confirmUnpair = false }) { Text("Cancel") } },
        )
    }
}
