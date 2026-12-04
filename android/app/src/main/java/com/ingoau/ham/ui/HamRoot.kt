package com.ingoau.ham.ui

import android.content.pm.PackageManager
import android.os.Build
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.ContentTransform
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.scaleIn
import androidx.compose.animation.slideInHorizontally
import androidx.compose.animation.slideOutHorizontally
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.core.content.ContextCompat
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.ingoau.ham.data.HamRepository
import com.ingoau.ham.data.Phase
import com.ingoau.ham.demo.DemoOptions

const val LOCAL_NETWORK_PERMISSION = "android.permission.ACCESS_LOCAL_NETWORK"

/** Android 17 asks before an app reaches devices on the local network (the desktop on the LAN). */
fun needsLocalNetworkPermission(context: android.content.Context): Boolean =
    Build.VERSION.SDK_INT >= 37 &&
        ContextCompat.checkSelfPermission(context, LOCAL_NETWORK_PERMISSION) != PackageManager.PERMISSION_GRANTED

@Composable
fun HamRoot(repository: HamRepository, demo: DemoOptions?, authenticate: () -> Unit) {
    val phase by repository.phase.collectAsStateWithLifecycle()
    val effects = MaterialTheme.motionScheme.defaultEffectsSpec<Float>()
    Surface(color = MaterialTheme.colorScheme.surface, modifier = Modifier.fillMaxSize()) {
        // Above the phases, so it asks once per launch, not once per screen.
        LocalNetworkRequest(active = phase is Phase.Unpaired || phase is Phase.Ready)
        AnimatedContent(
            targetState = phase,
            contentKey = { it::class },
            transitionSpec = { (fadeIn(effects) + scaleIn(initialScale = 0.96f)) togetherWith fadeOut() },
            label = "phase",
        ) { p ->
            when (p) {
                Phase.NoScreenLock -> NoScreenLockScreen()
                is Phase.Locked -> UnlockScreen(p, onUnlock = authenticate, onReset = repository::reset, autoPrompt = repository.services.needsSystemAuth)
                Phase.Unpaired -> PairScreen(repository)
                Phase.Ready -> MainNav(repository, demo?.account)
            }
        }
    }
}

/** Ask once per launch for the local network permission where it exists, the first time [active]. */
@Composable
private fun LocalNetworkRequest(active: Boolean) {
    val context = LocalContext.current
    var asked by rememberSaveable { mutableStateOfFalse() }
    val launcher = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) {}
    LaunchedEffect(active) {
        if (active && !asked && needsLocalNetworkPermission(context)) {
            asked = true
            launcher.launch(LOCAL_NETWORK_PERMISSION)
        }
    }
}

private fun mutableStateOfFalse() = androidx.compose.runtime.mutableStateOf(false)

private sealed interface Route {
    data object Accounts : Route
    data class Account(val id: String) : Route
    data object Settings : Route
}

private fun Route.encode() = when (this) {
    Route.Accounts -> "accounts"
    is Route.Account -> "account:$id"
    Route.Settings -> "settings"
}

private fun decode(s: String): Route = when {
    s.startsWith("account:") -> Route.Account(s.removePrefix("account:"))
    s == "settings" -> Route.Settings
    else -> Route.Accounts
}

@Composable
private fun MainNav(repository: HamRepository, startAccount: String?) {
    var stack by rememberSaveable {
        androidx.compose.runtime.mutableStateOf(listOfNotNull("accounts", startAccount?.let { "account:$it" }))
    }
    // Each route keeps its saved state (search, filters, scroll) while it's on the stack.
    val saved = rememberSaveableStateHolder()
    val push = { r: Route -> stack = stack + r.encode() }
    val pop = {
        if (stack.size > 1) {
            val top = stack.last()
            stack = stack.dropLast(1)
            if (top !in stack) saved.removeState(top)
        }
    }
    BackHandler(enabled = stack.size > 1) { pop() }
    val spec = MaterialTheme.motionScheme.defaultSpatialSpec<androidx.compose.ui.unit.IntOffset>()
    AnimatedContent(
        targetState = stack,
        transitionSpec = {
            val forward = targetState.size >= initialState.size
            ContentTransform(
                slideInHorizontally(spec) { if (forward) it / 3 else -it / 3 } + fadeIn(),
                slideOutHorizontally(spec) { if (forward) -it / 4 else it / 4 } + fadeOut(),
            )
        },
        contentKey = { it.last() },
        label = "nav",
    ) { s ->
        saved.SaveableStateProvider(s.last()) {
            when (val r = decode(s.last())) {
                Route.Accounts -> AccountsScreen(repository, onOpen = { push(Route.Account(it)) }, onSettings = { push(Route.Settings) })
                is Route.Account -> AccountScreen(repository, r.id, onBack = pop)
                Route.Settings -> SettingsScreen(repository, onBack = pop)
            }
        }
    }
}
