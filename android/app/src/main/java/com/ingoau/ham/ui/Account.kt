package com.ingoau.ham.ui

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.animateContentSize
import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material.icons.rounded.CalendarMonth
import androidx.compose.material.icons.rounded.Check
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material.icons.rounded.KeyboardArrowDown
import androidx.compose.material.icons.rounded.KeyboardArrowUp
import androidx.compose.material.icons.rounded.Lock
import androidx.compose.material.icons.rounded.PushPin
import androidx.compose.material.icons.outlined.PushPin
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.ButtonGroupDefaults
import androidx.compose.material3.DatePicker
import androidx.compose.material3.DatePickerDialog
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExposedDropdownMenuAnchorType
import androidx.compose.material3.ExposedDropdownMenuBox
import androidx.compose.material3.FilledIconToggleButton
import androidx.compose.material3.FilterChip
import androidx.compose.material3.FilterChipDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LargeFlexibleTopAppBar
import androidx.compose.material3.LoadingIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.SplitButtonDefaults
import androidx.compose.material3.SplitButtonLayout
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.ToggleButton
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.material3.rememberDatePickerState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.Saver
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.snapshots.SnapshotStateMap
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.ingoau.ham.data.AccountView
import com.ingoau.ham.data.HamRepository
import com.ingoau.ham.data.SaveState
import com.ingoau.ham.data.StoreData
import com.ingoau.ham.data.view
import com.ingoau.ham.hca.ProfileInput
import com.ingoau.ham.hca.ProfileOutcome
import com.ingoau.ham.hca.SaveOutcome
import com.ingoau.ham.slack.SlackOutcome
import com.ingoau.ham.sync.Conflict
import com.ingoau.ham.sync.OutboxField
import com.ingoau.ham.sync.RejectionReason
import com.ingoau.ham.sync.RemoteStatus
import com.ingoau.ham.sync.SlackFieldDef
import com.ingoau.ham.sync.SlackFieldKind
import com.ingoau.ham.sync.plain
import com.ingoau.ham.ui.theme.tagTone
import kotlinx.coroutines.launch
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle

@Composable
fun AccountScreen(repository: HamRepository, id: String, onBack: () -> Unit) {
    val data by repository.data.collectAsStateWithLifecycle()
    val d = data ?: return
    val raw = d.accounts.firstOrNull { it.id == id }
    if (raw == null) {
        LaunchedEffect(Unit) { onBack() }
        return
    }
    val v = remember(d, raw) { d.view(raw) }
    val snackbar = remember { SnackbarHostState() }
    var hcaLoading by remember { mutableStateOf(false) }
    var slackLoading by remember { mutableStateOf(false) }
    val scroll = TopAppBarDefaults.exitUntilCollapsedScrollBehavior()

    Scaffold(
        modifier = Modifier.nestedScroll(scroll.nestedScrollConnection),
        snackbarHost = { SnackbarHost(snackbar) },
        topBar = {
            LargeFlexibleTopAppBar(
                title = { Text(v.displayName, maxLines = 1, overflow = TextOverflow.Ellipsis) },
                subtitle = { Text(v.account.email, maxLines = 1, overflow = TextOverflow.Ellipsis) },
                navigationIcon = {
                    IconButton(onClick = onBack) { Icon(Icons.AutoMirrored.Rounded.ArrowBack, contentDescription = "Back") }
                },
                actions = {
                    FilledIconToggleButton(
                        checked = v.account.pinned,
                        onCheckedChange = { repository.setPinned(id, it) },
                        shapes = androidx.compose.material3.IconButtonDefaults.toggleableShapes(),
                    ) {
                        Icon(if (v.account.pinned) Icons.Rounded.PushPin else Icons.Outlined.PushPin, contentDescription = "Pin")
                    }
                },
                scrollBehavior = scroll,
            )
        },
    ) { padding ->
        Column(
            Modifier.padding(padding).fillMaxSize().imePadding().verticalScroll(rememberScrollState()).padding(bottom = 32.dp),
        ) {
            Header(v, loading = hcaLoading || slackLoading)
            v.conflicts.forEach { ConflictCard(it, d, onDismiss = { repository.dismissConflict(it) }) }
            HackClubSection(repository, v, snackbar) { hcaLoading = it }
            SlackSection(repository, v, d, snackbar) { slackLoading = it }
            HamSection(repository, v, d)
        }
    }
}

@Composable
private fun Header(v: AccountView, loading: Boolean) {
    Row(Modifier.padding(horizontal = 20.dp, vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
        Avatar(v.displayName, v.account.slack.id, v.id, 88.dp, morphing = loading)
        Spacer(Modifier.width(20.dp))
        Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
            FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                StatusBadge(v.status)
                if (v.status == RemoteStatus.SignedIn) Pill("Signed in", MaterialTheme.colorScheme.primaryContainer, MaterialTheme.colorScheme.onPrimaryContainer)
                v.group?.let { Pill(it.name, MaterialTheme.colorScheme.surfaceContainerHighest, MaterialTheme.colorScheme.onSurface) }
                v.tags.forEach { TagPill(it) }
            }
            v.account.expiresAt?.let { iso ->
                runCatching { Instant.parse(iso) }.getOrNull()?.let {
                    Text(
                        "Session until ${DateTimeFormatter.ofLocalizedDate(FormatStyle.MEDIUM).format(it.atZone(ZoneId.systemDefault()))}",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }
        }
    }
}

/** A rounded group of rows under a section heading. */
@Composable
private fun SectionCard(content: @Composable ColumnScope.() -> Unit) {
    Surface(
        color = MaterialTheme.colorScheme.surfaceContainerLow,
        shape = RoundedCornerShape(28.dp),
        modifier = Modifier.padding(horizontal = 16.dp).fillMaxWidth().animateContentSize(MaterialTheme.motionScheme.defaultSpatialSpec()),
    ) {
        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp), content = content)
    }
}

@Composable
private fun ConflictCard(c: Conflict, d: StoreData, onDismiss: () -> Unit) {
    val what = when (c.field) {
        OutboxField.LocalName -> "Local name"
        OutboxField.GroupId -> "Group"
        OutboxField.Pinned -> "Pin"
        null -> d.tags.firstOrNull { it.id == c.tagId }?.name?.let { "Tag $it" } ?: "Tag"
    }
    val value = when (val cur = c.current.plain()) {
        null -> if (c.field == OutboxField.GroupId) "No group" else "—"
        is Boolean -> if (cur) "On" else "Off"
        is String -> if (c.field == OutboxField.GroupId) d.groups.firstOrNull { it.id == cur }?.name ?: cur else cur.ifEmpty { "—" }
        else -> cur.toString()
    }
    Surface(
        color = MaterialTheme.colorScheme.tertiaryContainer,
        contentColor = MaterialTheme.colorScheme.onTertiaryContainer,
        shape = RoundedCornerShape(24.dp),
        modifier = Modifier.padding(horizontal = 16.dp, vertical = 6.dp).fillMaxWidth(),
    ) {
        Row(Modifier.padding(start = 20.dp, top = 8.dp, bottom = 8.dp, end = 8.dp), verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f)) {
                Text(if (c.reason == RejectionReason.Changed || c.reason == RejectionReason.NotFound) "Changed on desktop" else "Not saved", style = MaterialTheme.typography.titleSmall)
                Text(
                    when (c.reason) {
                        RejectionReason.Changed -> "$what · $value"
                        RejectionReason.NotFound -> "$what · gone"
                        RejectionReason.Malformed, RejectionReason.Other -> what
                    },
                    style = MaterialTheme.typography.bodyMedium,
                )
            }
            IconButton(onClick = onDismiss) { Icon(Icons.Rounded.Close, contentDescription = "Dismiss") }
        }
    }
}

@Composable
private fun ReadOnlyRow(label: String, value: String, locked: Boolean = false) {
    Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.fillMaxWidth().padding(horizontal = 4.dp)) {
        Column(Modifier.weight(1f)) {
            Text(label, style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
            Text(value.ifEmpty { "—" }, style = MaterialTheme.typography.bodyLarge)
        }
        if (locked) Icon(Icons.Rounded.Lock, contentDescription = "Read only", tint = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.size(18.dp))
    }
}

@Composable
private fun Field(
    label: String,
    value: String,
    onChange: (String) -> Unit,
    modifier: Modifier = Modifier,
    keyboard: KeyboardType = KeyboardType.Text,
    supporting: String? = null,
    error: Boolean = false,
    trailing: @Composable (() -> Unit)? = null,
    readOnly: Boolean = false,
    onDone: (() -> Unit)? = null,
) {
    OutlinedTextField(
        value = value,
        onValueChange = onChange,
        label = { Text(label) },
        singleLine = true,
        readOnly = readOnly,
        isError = error,
        supportingText = supporting?.let { { Text(it) } },
        trailingIcon = trailing,
        keyboardOptions = KeyboardOptions(keyboardType = keyboard, imeAction = if (onDone != null) ImeAction.Done else ImeAction.Next),
        keyboardActions = if (onDone != null) KeyboardActions(onDone = { onDone() }) else KeyboardActions.Default,
        shape = RoundedCornerShape(16.dp),
        modifier = modifier.fillMaxWidth(),
    )
}

@Composable
private fun SectionStatus(loading: Boolean, label: String?) {
    if (loading) LoadingIndicator(Modifier.size(28.dp))
    else if (label != null) Pill(label, MaterialTheme.colorScheme.surfaceContainerHighest, MaterialTheme.colorScheme.onSurfaceVariant)
}

// --- Hack Club ---------------------------------------------------------------------------------

@Composable
private fun HackClubSection(repository: HamRepository, v: AccountView, snackbar: SnackbarHostState, setLoading: (Boolean) -> Unit) {
    val a = v.account
    val editable = v.status == RemoteStatus.SignedIn && v.hcaSession
    var first by rememberSaveable(v.id) { mutableStateOf(a.firstName) }
    var last by rememberSaveable(v.id) { mutableStateOf(a.lastName) }
    var phone by rememberSaveable(v.id) { mutableStateOf(a.phone) }
    var dirty by rememberSaveable(v.id) { mutableStateOf(false) }
    var loading by remember { mutableStateOf(false) }
    val saves by repository.hcaSaves.collectAsStateWithLifecycle()
    val save = saves[v.id]
    val saving = save is SaveState.Running
    var errors by remember { mutableStateOf(emptyList<String>()) }
    var note by remember { mutableStateOf<String?>(null) }
    val scope = rememberCoroutineScope()

    fun describe(o: ProfileOutcome): String? = when (o) {
        is ProfileOutcome.Ok -> null
        ProfileOutcome.SignedOut -> "Signed out"
        is ProfileOutcome.RateLimited -> o.retryAfterSec?.let { "Rate limited · ${(it + 59) / 60} min" } ?: "Rate limited"
        is ProfileOutcome.Network -> "Offline"
        is ProfileOutcome.Unexpected -> o.message
    }

    LaunchedEffect(loading, saving) { setLoading(loading || saving) }
    // Read the profile fresh when the page opens.
    LaunchedEffect(v.id, editable) {
        if (!editable) return@LaunchedEffect
        loading = true
        val out = repository.readHca(v.id)
        if (out is ProfileOutcome.Ok && !dirty) {
            first = out.profile.firstName
            last = out.profile.lastName
            phone = out.profile.phone
        }
        note = describe(out)
        loading = false
    }
    // The save runs in the repository, so Back or rotating doesn't stop it.
    LaunchedEffect(save) {
        if (save !is SaveState.Done) return@LaunchedEffect
        when (val out = save.outcome) {
            is SaveOutcome.Ok -> {
                dirty = false
                first = out.profile.firstName; last = out.profile.lastName; phone = out.profile.phone
                note = null
                scope.launch { snackbar.showSnackbar("Saved") }
            }
            is SaveOutcome.Validation -> errors = out.messages
            is ProfileOutcome -> errors = listOfNotNull(describe(out))
        }
        repository.consumeHcaSave(v.id)
    }
    // Keep showing the synced values until the user types.
    LaunchedEffect(a.firstName, a.lastName, a.phone) {
        if (!dirty) {
            first = a.firstName
            last = a.lastName
            phone = a.phone
        }
    }

    SectionHeader("Hack Club") { SectionStatus(loading, note ?: if (!v.hcaSession && v.status == RemoteStatus.SignedIn) "No session" else null) }
    SectionCard {
        if (!editable) {
            ReadOnlyRow("First name", a.firstName)
            ReadOnlyRow("Last name", a.lastName)
            ReadOnlyRow("Phone", a.phone)
            return@SectionCard
        }
        val edit = { f: (String) -> Unit -> { s: String -> f(s); dirty = true; errors = emptyList() } }
        Field("First name", first, edit { first = it }, error = errors.any { it.startsWith("First") })
        Field("Last name", last, edit { last = it }, error = errors.any { it.startsWith("Last") })
        Field("Phone", phone, edit { phone = it }, keyboard = KeyboardType.Phone)
        if (a.hasLegalName) Pill("Legal name on file", MaterialTheme.colorScheme.secondaryContainer, MaterialTheme.colorScheme.onSecondaryContainer)
        AnimatedVisibility(errors.isNotEmpty()) {
            Column { errors.forEach { Text(it, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodyMedium) } }
        }
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
            Spacer(Modifier.weight(1f))
            AnimatedVisibility(dirty) {
                TextButton(onClick = {
                    first = a.firstName; last = a.lastName; phone = a.phone; dirty = false; errors = emptyList()
                }) { Text("Discard") }
            }
            Button(
                onClick = { repository.startSaveHca(v.id, ProfileInput(first, last, phone)) },
                enabled = dirty && !saving,
                shapes = ButtonDefaults.shapes(),
            ) {
                if (saving) LoadingIndicator(Modifier.size(20.dp), color = MaterialTheme.colorScheme.onPrimary) else Text("Save")
            }
        }
    }
}

// --- Slack ---------------------------------------------------------------------------------------

/** Unsaved Slack edits, kept across rotation. */
private val EditsSaver = Saver<SnapshotStateMap<String, String>, ArrayList<String>>(
    save = { m -> ArrayList(m.flatMap { (k, v) -> listOf(k, v) }) },
    restore = { l -> mutableStateMapOf<String, String>().apply { l.chunked(2).forEach { (k, v) -> put(k, v) } } },
)

private val STANDARD = listOf("real_name" to "Full name", "display_name" to "Display name", "title" to "Title", "pronouns" to "Pronouns")

@Composable
private fun SlackSection(repository: HamRepository, v: AccountView, d: StoreData, snackbar: SnackbarHostState, setLoading: (Boolean) -> Unit) {
    val a = v.account
    val profile = a.slack.profile
    val edits = rememberSaveable(v.id, saver = EditsSaver) { mutableStateMapOf() }
    var loading by remember { mutableStateOf(false) }
    val saves by repository.slackSaves.collectAsStateWithLifecycle()
    val save = saves[v.id]
    val saving = save is SaveState.Running
    var note by remember { mutableStateOf<String?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    var menu by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    val editable = v.slackSession && a.slack.linked != false
    fun value(key: String) = edits[key] ?: profile[key].orEmpty()
    fun set(key: String, value: String) {
        if (value == profile[key].orEmpty()) edits.remove(key) else edits[key] = value
        error = null
    }
    fun describe(o: SlackOutcome) = when (o) {
        is SlackOutcome.Ok -> null
        SlackOutcome.SignedOut -> "Signed out of Slack"
        is SlackOutcome.Rejected -> o.message
        is SlackOutcome.Network -> "Offline"
    }
    suspend fun reload() {
        loading = true
        val out = repository.readSlack(v.id)
        note = if (out is SlackOutcome.Network) "Offline" else describe(out)
        loading = false
    }
    LaunchedEffect(loading, saving) { setLoading(loading || saving) }
    LaunchedEffect(v.id, editable) { if (editable) reload() }
    // The save runs in the repository, so Back or rotating doesn't stop it.
    LaunchedEffect(save) {
        if (save !is SaveState.Done) return@LaunchedEffect
        val out = save.outcome
        if (out is SlackOutcome.Ok) {
            edits.clear()
            note = null
            scope.launch { snackbar.showSnackbar("Saved") }
        } else error = describe(out)
        repository.consumeSlackSave(v.id)
    }

    SectionHeader("Slack") {
        SectionStatus(
            loading,
            note ?: when {
                a.slack.linked == false -> "Not on Slack"
                !v.slackSession -> "No Slack session"
                else -> null
            },
        )
    }
    SectionCard {
        if (!editable) {
            STANDARD.forEach { (k, label) -> ReadOnlyRow(label, profile[k].orEmpty()) }
            ReadOnlyRow("Status", listOf(emojiFor(profile["status_emoji"].orEmpty()), profile["status_text"].orEmpty()).filter { it.isNotEmpty() }.joinToString(" "))
            ReadOnlyRow("Timezone", profile["tz"].orEmpty())
            d.slackFields.forEach { f -> CustomReadOnly(f, profile, a.slack.users) }
            return@SectionCard
        }
        // Name pronunciation and the like sit with the name.
        val header = d.slackFields.filter { it.sectionType == "HEADER" }
        val invalid = value("real_name").isBlank() ||
            d.slackFields.any { f -> f.editable && f.kind == SlackFieldKind.Link && value("${f.id}.text").isNotBlank() && value("${f.id}.url").isBlank() }
        STANDARD.forEach { (k, label) -> Field(label, value(k), { set(k, it) }, error = k == "real_name" && value(k).isBlank()) }
        header.forEach { CustomField(it, ::value, ::set, a.slack.users) }

        Text("Status", style = MaterialTheme.typography.titleSmall, modifier = Modifier.padding(top = 8.dp))
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Field("Emoji", value("status_emoji"), { set("status_emoji", it) }, Modifier.weight(0.38f),
                trailing = emojiFor(value("status_emoji")).takeIf { it.isNotEmpty() }?.let { e -> { Text(e) } })
            Field("Text", value("status_text"), { set("status_text", it) }, Modifier.weight(0.62f))
        }
        ExpiryChooser(value("status_expiration")) { set("status_expiration", it) }
        TimezoneField(value("tz")) { set("tz", it) }

        d.slackFields.filter { it.sectionType != "HEADER" }.groupBy { it.sectionLabel }.forEach { (label, fields) ->
            Text(label, style = MaterialTheme.typography.titleSmall, modifier = Modifier.padding(top = 8.dp))
            fields.forEach { CustomField(it, ::value, ::set, a.slack.users) }
        }
        AnimatedVisibility(error != null) { Text(error.orEmpty(), color = MaterialTheme.colorScheme.error) }
        Row(verticalAlignment = Alignment.CenterVertically) {
            Spacer(Modifier.weight(1f))
            Box {
                SplitButtonLayout(
                    leadingButton = {
                        SplitButtonDefaults.LeadingButton(
                            onClick = { repository.startSaveSlack(v.id, edits.toMap()) },
                            enabled = edits.isNotEmpty() && !saving && !invalid,
                        ) {
                            if (saving) LoadingIndicator(Modifier.size(20.dp), color = MaterialTheme.colorScheme.onPrimary)
                            else Text("Save")
                        }
                    },
                    trailingButton = {
                        SplitButtonDefaults.TrailingButton(checked = menu, onCheckedChange = { menu = it }, enabled = !saving) {
                            Icon(if (menu) Icons.Rounded.KeyboardArrowUp else Icons.Rounded.KeyboardArrowDown, contentDescription = "More")
                        }
                    },
                )
                DropdownMenu(expanded = menu, onDismissRequest = { menu = false }) {
                    DropdownMenuItem(text = { Text("Reload from Slack") }, onClick = {
                        menu = false
                        scope.launch { reload() }
                    })
                    DropdownMenuItem(text = { Text("Discard changes") }, enabled = edits.isNotEmpty(), onClick = {
                        menu = false
                        edits.clear()
                        error = null
                    })
                }
            }
        }
    }
}

@Composable
private fun CustomReadOnly(f: SlackFieldDef, profile: Map<String, String>, users: Map<String, String>) {
    val value = when (f.kind) {
        SlackFieldKind.Link -> profile["${f.id}.text"].orEmpty().ifEmpty { profile["${f.id}.url"].orEmpty() }
        SlackFieldKind.Person -> profile[f.id].orEmpty().split(',').filter { it.isNotEmpty() }.joinToString { users[it] ?: it }
        else -> profile[f.id].orEmpty()
    }
    ReadOnlyRow(f.label, value, locked = !f.editable)
}

@Composable
private fun CustomField(f: SlackFieldDef, value: (String) -> String, set: (String, String) -> Unit, users: Map<String, String>) {
    // People fields need a user picker; they're shown, not edited.
    if (!f.editable || f.kind == SlackFieldKind.Person) {
        val shown = when (f.kind) {
            SlackFieldKind.Person -> value(f.id).split(',').filter { it.isNotEmpty() }.joinToString { users[it] ?: it }
            SlackFieldKind.Link -> value("${f.id}.text").ifEmpty { value("${f.id}.url") }
            else -> value(f.id)
        }
        ReadOnlyRow(f.label, shown, locked = true)
        return
    }
    val hint = f.hint.ifBlank { null }
    when (f.kind) {
        SlackFieldKind.Text -> Field(f.label, value(f.id), { set(f.id, it) }, supporting = hint)
        SlackFieldKind.Date -> DateField(f.label, value(f.id), hint) { set(f.id, it) }
        SlackFieldKind.Link -> {
            val text = value("${f.id}.text")
            val url = value("${f.id}.url")
            Field("${f.label} · text", text, { set("${f.id}.text", it) }, supporting = hint)
            Field("${f.label} · URL", url, { set("${f.id}.url", it) }, keyboard = KeyboardType.Uri, error = text.isNotBlank() && url.isBlank())
        }
        SlackFieldKind.Person -> Unit
    }
}

@Composable
private fun DateField(label: String, value: String, hint: String?, onChange: (String) -> Unit) {
    var open by remember { mutableStateOf(false) }
    Field(
        label, value, onChange, supporting = hint,
        trailing = { IconButton(onClick = { open = true }) { Icon(Icons.Rounded.CalendarMonth, contentDescription = "Pick date") } },
    )
    if (open) {
        val initial = runCatching { LocalDate.parse(value).atStartOfDay(ZoneOffset.UTC).toInstant().toEpochMilli() }.getOrNull()
        val state = rememberDatePickerState(initialSelectedDateMillis = initial)
        DatePickerDialog(
            onDismissRequest = { open = false },
            confirmButton = {
                TextButton(onClick = {
                    state.selectedDateMillis?.let { onChange(Instant.ofEpochMilli(it).atZone(ZoneOffset.UTC).toLocalDate().toString()) }
                    open = false
                }) { Text("OK") }
            },
            dismissButton = {
                TextButton(onClick = { onChange(""); open = false }) { Text("Clear") }
            },
        ) { DatePicker(state) }
    }
}

/** When the status clears: never, or a preset from now. */
@Composable
private fun ExpiryChooser(value: String, onChange: (String) -> Unit) {
    val now = rememberNow()
    val presets = listOf<Pair<String, Long?>>("Never" to null, "30 min" to 30L, "1 h" to 60L, "4 h" to 240L, "Today" to -1L)
    fun at(minutes: Long?): String = when (minutes) {
        null -> ""
        -1L -> LocalDate.now().plusDays(1).atStartOfDay(ZoneId.systemDefault()).toInstant().toString()
        else -> Instant.ofEpochMilli(now).plusSeconds(minutes * 60).let { Instant.ofEpochSecond(it.epochSecond) }.toString()
    }
    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Text("Clear after", style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
        Row(
            Modifier.horizontalScroll(rememberScrollState()),
            horizontalArrangement = Arrangement.spacedBy(ButtonGroupDefaults.ConnectedSpaceBetween),
        ) {
            presets.forEachIndexed { i, (label, minutes) ->
                val checked = if (minutes == null) value.isBlank() else false
                ToggleButton(
                    checked = checked,
                    onCheckedChange = { onChange(at(minutes)) },
                    shapes = when (i) {
                        0 -> ButtonGroupDefaults.connectedLeadingButtonShapes()
                        presets.lastIndex -> ButtonGroupDefaults.connectedTrailingButtonShapes()
                        else -> ButtonGroupDefaults.connectedMiddleButtonShapes()
                    },
                    modifier = Modifier.semantics { role = Role.RadioButton },
                ) { Text(label) }
            }
        }
        if (value.isNotBlank()) {
            val shown = runCatching {
                DateTimeFormatter.ofLocalizedDateTime(FormatStyle.MEDIUM, FormatStyle.SHORT).format(Instant.parse(value).atZone(ZoneId.systemDefault()))
            }.getOrDefault(value)
            Text("Clears $shown", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
    }
}

private val ZONES: List<String> by lazy { ZoneId.getAvailableZoneIds().filter { '/' in it && !it.startsWith("Etc/") && !it.startsWith("SystemV/") }.sorted() }

@Composable
private fun TimezoneField(value: String, onChange: (String) -> Unit) {
    var expanded by remember { mutableStateOf(false) }
    var typed by remember(value) { mutableStateOf(value) }
    val matches = remember(typed) {
        val q = typed.trim().lowercase().replace(' ', '_')
        if (q.isEmpty()) ZONES.take(40) else ZONES.filter { it.lowercase().contains(q) }.take(40)
    }
    val menuOpen = expanded && matches.isNotEmpty()
    androidx.activity.compose.BackHandler(enabled = menuOpen) { expanded = false }
    ExposedDropdownMenuBox(expanded = menuOpen, onExpandedChange = { expanded = it }) {
        OutlinedTextField(
            value = typed,
            onValueChange = {
                typed = it
                expanded = true
            },
            label = { Text("Timezone") },
            singleLine = true,
            isError = typed.isNotBlank() && typed !in ZONES,
            keyboardOptions = KeyboardOptions(imeAction = ImeAction.Done),
            keyboardActions = KeyboardActions(onDone = { if (typed in ZONES) onChange(typed); expanded = false }),
            shape = RoundedCornerShape(16.dp),
            modifier = Modifier
                .fillMaxWidth()
                .menuAnchor(ExposedDropdownMenuAnchorType.PrimaryEditable)
                .onFocusChanged { if (!it.isFocused && typed != value) { if (typed in ZONES) onChange(typed) else typed = value } },
        )
        DropdownMenu(
            expanded = expanded && matches.isNotEmpty(),
            onDismissRequest = { expanded = false },
            properties = androidx.compose.ui.window.PopupProperties(focusable = false),
            modifier = Modifier.heightIn(max = 320.dp),
        ) {
            matches.forEach { z ->
                DropdownMenuItem(text = { Text(z.replace('_', ' ')) }, onClick = {
                    typed = z
                    onChange(z)
                    expanded = false
                })
            }
        }
    }
}

// --- HAM -----------------------------------------------------------------------------------------

@Composable
private fun HamSection(repository: HamRepository, v: AccountView, d: StoreData) {
    val a = v.account
    var local by rememberSaveable(v.id) { mutableStateOf(a.localName) }
    var localDirty by rememberSaveable(v.id) { mutableStateOf(false) }
    val focus = LocalFocusManager.current
    // Follow the synced value until the user types (and again once they save).
    LaunchedEffect(a.localName) { if (!localDirty) local = a.localName }
    fun saveLocal() {
        if (local.trim() != a.localName) repository.setLocalName(v.id, local)
        localDirty = false
    }
    SectionHeader("HAM") { if (v.pending) PendingBadge() }
    SectionCard {
        Field(
            "Local name", local, { local = it; localDirty = true },
            supporting = if (OutboxField.LocalName in v.pendingFields) "Pending" else null,
            onDone = {
                saveLocal()
                focus.clearFocus()
            },
            trailing = {
                AnimatedVisibility(local.trim() != a.localName) {
                    IconButton(onClick = ::saveLocal) { Icon(Icons.Rounded.Check, contentDescription = "Save local name") }
                }
            },
        )
        Text("Group", style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
        val options = listOf<Pair<String?, String>>(null to "None") + d.groups.map { it.id to it.name }
        Row(
            Modifier.horizontalScroll(rememberScrollState()),
            horizontalArrangement = Arrangement.spacedBy(ButtonGroupDefaults.ConnectedSpaceBetween),
        ) {
            options.forEachIndexed { i, (gid, name) ->
                ToggleButton(
                    checked = a.groupId == gid,
                    onCheckedChange = { repository.setGroup(v.id, gid) },
                    shapes = when {
                        options.size == 1 -> ButtonGroupDefaults.connectedLeadingButtonShapes()
                        i == 0 -> ButtonGroupDefaults.connectedLeadingButtonShapes()
                        i == options.lastIndex -> ButtonGroupDefaults.connectedTrailingButtonShapes()
                        else -> ButtonGroupDefaults.connectedMiddleButtonShapes()
                    },
                    modifier = Modifier.semantics { role = Role.RadioButton },
                ) {
                    if (a.groupId == gid) {
                        Icon(Icons.Rounded.Check, null, Modifier.size(ButtonDefaults.IconSize))
                        Spacer(Modifier.size(ButtonDefaults.IconSpacing))
                    }
                    Text(name)
                }
            }
        }
        if (OutboxField.GroupId in v.pendingFields) PendingBadge()
        if (d.tags.isNotEmpty()) {
            Text("Tags", style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
            FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                d.tags.forEach { t ->
                    val on = t.id in a.tagIds
                    val tone = tagTone(t.color)
                    FilterChip(
                        selected = on,
                        onClick = { repository.setTag(v.id, t.id, !on) },
                        label = { Text(t.name) },
                        leadingIcon = {
                            if (on) Icon(Icons.Rounded.Check, null, Modifier.size(FilterChipDefaults.IconSize))
                            else Box(Modifier.size(8.dp).clip(CircleShape).background(tone.dot))
                        },
                        shape = CircleShape,
                        colors = FilterChipDefaults.filterChipColors(selectedContainerColor = tone.container, selectedLabelColor = tone.content, selectedLeadingIconColor = tone.content),
                    )
                }
            }
            if (v.pendingTags) PendingBadge()
        }
        Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.fillMaxWidth().padding(horizontal = 4.dp)) {
            Column(Modifier.weight(1f)) {
                Text("Pinned", style = MaterialTheme.typography.bodyLarge)
                if (OutboxField.Pinned in v.pendingFields) Text("Pending", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            Switch(checked = a.pinned, onCheckedChange = { repository.setPinned(v.id, it) })
        }
    }
}
