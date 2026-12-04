package com.ingoau.ham.ui

import androidx.compose.animation.animateContentSize
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Clear
import androidx.compose.material.icons.rounded.PushPin
import androidx.compose.material.icons.rounded.Search
import androidx.compose.material.icons.rounded.Settings
import androidx.compose.material.icons.rounded.Sync
import androidx.compose.material3.FilterChip
import androidx.compose.material3.FilterChipDefaults
import androidx.compose.material3.HorizontalFloatingToolbar
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LargeFlexibleTopAppBar
import androidx.compose.material3.ListItemDefaults
import androidx.compose.material3.LoadingIndicator
import androidx.compose.material3.MaterialShapes
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SegmentedListItem
import androidx.compose.material3.Text
import androidx.compose.material3.TextField
import androidx.compose.material3.TextFieldDefaults
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.material3.pulltorefresh.PullToRefreshDefaults
import androidx.compose.material3.pulltorefresh.rememberPullToRefreshState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.Saver
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.ingoau.ham.data.AccountFilter
import com.ingoau.ham.data.AccountView
import com.ingoau.ham.data.HamRepository
import com.ingoau.ham.data.decodeAccountFilter
import com.ingoau.ham.data.encode
import com.ingoau.ham.data.filtered
import com.ingoau.ham.data.views
import com.ingoau.ham.sync.RemoteStatus
import com.ingoau.ham.ui.theme.tagTone
import kotlinx.coroutines.launch

private val FilterSaver = Saver<Set<AccountFilter>, ArrayList<String>>(
    save = { f -> ArrayList(f.map { it.encode() }) },
    restore = { l -> l.mapNotNull(::decodeAccountFilter).toSet() },
)

private data class Section(val key: String, val title: String, val items: List<AccountView>)

@Composable
fun AccountsScreen(repository: HamRepository, onOpen: (String) -> Unit, onSettings: () -> Unit) {
    val data by repository.data.collectAsStateWithLifecycle()
    val sync by repository.sync.collectAsStateWithLifecycle()
    val d = data ?: return
    var query by rememberSaveable { mutableStateOf("") }
    var filters by rememberSaveable(stateSaver = FilterSaver) { mutableStateOf(emptySet<AccountFilter>()) }
    val now = rememberNow()
    val all = remember(d, now) { d.views(now) }
    val shown = remember(all, query, filters) { all.filtered(query, filters) }
    val sections = remember(shown, d.groups) {
        buildList {
            shown.filter { it.account.pinned }.takeIf { it.isNotEmpty() }?.let { add(Section("pinned", "Pinned", it)) }
            val rest = shown.filterNot { it.account.pinned }
            for (g in d.groups) rest.filter { it.account.groupId == g.id }.takeIf { it.isNotEmpty() }?.let { add(Section("g:${g.id}", g.name, it)) }
            rest.filter { v -> d.groups.none { it.id == v.account.groupId } }.takeIf { it.isNotEmpty() }
                ?.let { add(Section("none", if (size == 0) "Accounts" else "No group", it)) }
        }
    }
    val scroll = TopAppBarDefaults.exitUntilCollapsedScrollBehavior()
    val list = rememberLazyListState()
    val scope = rememberCoroutineScope()
    val search = remember { FocusRequester() }
    val refresh = rememberPullToRefreshState()

    Scaffold(
        modifier = Modifier.nestedScroll(scroll.nestedScrollConnection),
        topBar = {
            LargeFlexibleTopAppBar(
                title = { Text("Accounts") },
                subtitle = { Text(d.pairing?.desktopName ?: "") },
                actions = {
                    IconButton(onClick = onSettings) { Icon(Icons.Rounded.Settings, contentDescription = "Settings") }
                },
                scrollBehavior = scroll,
            )
        },
        floatingActionButton = {
            HorizontalFloatingToolbar(expanded = true, modifier = Modifier.offset(y = (-8).dp)) {
                IconButton(onClick = {
                    scope.launch {
                        list.animateScrollToItem(0)
                        // Only once the search field is back on screen (it may have scrolled out of composition).
                        search.requestFocus()
                    }
                }) { Icon(Icons.Rounded.Search, contentDescription = "Search") }
                IconButton(
                    onClick = { filters = if (AccountFilter.Pinned in filters) filters - AccountFilter.Pinned else filters + AccountFilter.Pinned },
                ) {
                    Icon(
                        Icons.Rounded.PushPin,
                        contentDescription = "Pinned",
                        tint = if (AccountFilter.Pinned in filters) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
                IconButton(onClick = { repository.syncSoon() }, enabled = !sync.running) {
                    if (sync.running) LoadingIndicator(Modifier.size(24.dp)) else Icon(Icons.Rounded.Sync, contentDescription = "Sync now")
                }
                IconButton(onClick = onSettings) { Icon(Icons.Rounded.Settings, contentDescription = "Settings") }
            }
        },
        floatingActionButtonPosition = androidx.compose.material3.FabPosition.Center,
    ) { padding ->
        PullToRefreshBox(
            isRefreshing = sync.running,
            onRefresh = { repository.syncSoon() },
            state = refresh,
            modifier = Modifier.padding(padding).fillMaxSize(),
            indicator = {
                PullToRefreshDefaults.LoadingIndicator(state = refresh, isRefreshing = sync.running, modifier = Modifier.align(Alignment.TopCenter))
            },
        ) {
            LazyColumn(state = list, contentPadding = PaddingValues(bottom = 120.dp), modifier = Modifier.fillMaxSize()) {
                item(key = "top") {
                    Column(Modifier.padding(horizontal = 16.dp)) {
                        SyncChip(sync, d.lastSyncAt, onClick = { repository.syncSoon() })
                        Spacer(Modifier.height(8.dp))
                        TextField(
                            value = query,
                            onValueChange = { query = it },
                            placeholder = { Text("Search") },
                            leadingIcon = { Icon(Icons.Rounded.Search, null) },
                            trailingIcon = {
                                if (query.isNotEmpty()) IconButton(onClick = { query = "" }) { Icon(Icons.Rounded.Clear, contentDescription = "Clear") }
                            },
                            singleLine = true,
                            shape = CircleShape,
                            keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
                            colors = TextFieldDefaults.colors(
                                focusedIndicatorColor = androidx.compose.ui.graphics.Color.Transparent,
                                unfocusedIndicatorColor = androidx.compose.ui.graphics.Color.Transparent,
                                focusedContainerColor = MaterialTheme.colorScheme.surfaceContainerHigh,
                                unfocusedContainerColor = MaterialTheme.colorScheme.surfaceContainerHigh,
                            ),
                            modifier = Modifier.fillMaxWidth().focusRequester(search),
                        )
                    }
                }
                item(key = "filters") {
                    FilterRow(repository, filters) { filters = it }
                }
                if (sections.isEmpty()) {
                    item(key = "empty") {
                        Box(Modifier.fillMaxWidth().padding(top = 64.dp), contentAlignment = Alignment.Center) {
                            Column(horizontalAlignment = Alignment.CenterHorizontally) {
                                SpinningShape(MaterialShapes.Ghostish, MaterialTheme.colorScheme.surfaceContainerHighest, 96.dp)
                                Spacer(Modifier.height(16.dp))
                                Text(if (all.isEmpty()) "No accounts" else "No matches", style = MaterialTheme.typography.titleMedium)
                            }
                        }
                    }
                }
                for (section in sections) {
                    item(key = "h:${section.key}") {
                        SectionHeader(section.title, Modifier.animateItem()) {
                            Text("${section.items.size}", style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        }
                    }
                    itemsIndexed(section.items, key = { _, v -> "${section.key}:${v.id}" }) { index, v ->
                        AccountRow(v, index, section.items.size, onClick = { onOpen(v.id) }, modifier = Modifier.animateItem())
                    }
                }
            }
        }
    }
}

@Composable
private fun FilterRow(repository: HamRepository, filters: Set<AccountFilter>, onChange: (Set<AccountFilter>) -> Unit) {
    val data by repository.data.collectAsStateWithLifecycle()
    val d = data ?: return
    data class Chip(val filter: AccountFilter, val label: String, val color: String? = null)
    val chips = buildList {
        add(Chip(AccountFilter.Pending, "Pending"))
        add(Chip(AccountFilter.Status(RemoteStatus.SignedOut), "Signed out"))
        add(Chip(AccountFilter.Status(RemoteStatus.SigningIn), "Signing in"))
        d.groups.forEach { add(Chip(AccountFilter.Group(it.id), it.name)) }
        d.tags.forEach { add(Chip(AccountFilter.Tag(it.id), it.name, it.color)) }
    }
    LazyRow(
        contentPadding = PaddingValues(horizontal = 16.dp, vertical = 8.dp),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        modifier = Modifier.animateContentSize(),
    ) {
        items(chips, key = { it.label + it.filter.hashCode() }) { chip ->
            val selected = chip.filter in filters
            FilterChip(
                selected = selected,
                onClick = { onChange(if (selected) filters - chip.filter else filters + chip.filter) },
                label = { Text(chip.label) },
                leadingIcon = chip.color?.let { c ->
                    { Box(Modifier.size(8.dp).clip(CircleShape).background(tagTone(c).dot)) }
                },
                shape = CircleShape,
                colors = FilterChipDefaults.filterChipColors(),
            )
        }
    }
}

@Composable
private fun AccountRow(v: AccountView, index: Int, count: Int, onClick: () -> Unit, modifier: Modifier = Modifier) {
    val a = v.account
    SegmentedListItem(
        onClick = onClick,
        shapes = ListItemDefaults.segmentedShapes(index, count),
        modifier = modifier.padding(horizontal = 16.dp, vertical = ListItemDefaults.SegmentedGap / 2),
        leadingContent = { Avatar(v.displayName, a.slack.id, a.id, 48.dp) },
        supportingContent = {
            Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                Text(a.email, maxLines = 1, overflow = TextOverflow.Ellipsis)
                if (v.tags.isNotEmpty()) {
                    Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) { v.tags.take(3).forEach { TagPill(it) } }
                }
            }
        },
        trailingContent = {
            Column(horizontalAlignment = Alignment.End, verticalArrangement = Arrangement.spacedBy(4.dp)) {
                StatusBadge(v.status)
                if (v.pending) PendingBadge()
                if (v.conflicts.isNotEmpty()) Pill("Changed", MaterialTheme.colorScheme.tertiaryContainer, MaterialTheme.colorScheme.onTertiaryContainer)
            }
        },
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(v.displayName, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f, fill = false))
            if (a.slack.profile["status_emoji"].orEmpty().isNotEmpty()) {
                Spacer(Modifier.size(6.dp))
                Text(emojiFor(a.slack.profile["status_emoji"].orEmpty()), style = MaterialTheme.typography.bodyMedium)
            }
        }
    }
}
