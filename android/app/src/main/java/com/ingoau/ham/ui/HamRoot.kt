package com.ingoau.ham.ui

import android.content.pm.PackageManager
import android.os.Build
import androidx.activity.BackEventCompat
import androidx.activity.compose.PredictiveBackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.scaleIn
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.RectangleShape
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.core.content.ContextCompat
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.ingoau.ham.data.HamRepository
import com.ingoau.ham.data.Phase
import com.ingoau.ham.demo.DemoOptions
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch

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

private sealed interface NavTransition {
    data object Idle : NavTransition
    data class Standard(val from: String, val to: String, val forward: Boolean) : NavTransition
    data class PredictiveDrag(val from: String, val to: String, val swipeEdge: Int, val verticalDeltaPx: Float) : NavTransition
    data class PredictiveCommit(val from: String, val to: String, val swipeEdge: Int, val fromFrame: PredictiveBackFrame) : NavTransition
}

private fun Modifier.blockInteraction(): Modifier =
    clearAndSetSemantics {}.pointerInput(Unit) {
        awaitPointerEventScope {
            while (true) {
                awaitPointerEvent(PointerEventPass.Initial).changes.forEach { it.consume() }
            }
        }
    }

@Composable
private fun MainNav(repository: HamRepository, startAccount: String?) {
    var stack by rememberSaveable {
        mutableStateOf(listOfNotNull("accounts", startAccount?.let { "account:$it" }))
    }
    // Each route keeps its saved state (search, filters, scroll) while it's on the stack.
    val saved = rememberSaveableStateHolder()
    val scope = rememberCoroutineScope()
    val density = LocalDensity.current
    val layoutDir = if (LocalLayoutDirection.current == LayoutDirection.Rtl) -1f else 1f
    val spatialSpec = MaterialTheme.motionScheme.defaultSpatialSpec<Float>()
    val commitSpec = remember { tween<Float>(durationMillis = 220, easing = FastOutSlowInEasing) }

    var containerSize by remember { mutableStateOf(IntSize.Zero) }
    var transition by remember { mutableStateOf<NavTransition>(NavTransition.Idle) }
    var animJob by remember { mutableStateOf<Job?>(null) }
    val transitionProgress = remember { Animatable(0f) }
    val dragProgress = remember { Animatable(0f) }

    fun cleanupAbandonedTransition() {
        animJob?.cancel()
        animJob = null
        val removed = when (val t = transition) {
            is NavTransition.PredictiveCommit -> t.from
            is NavTransition.Standard -> if (!t.forward) t.from else null
            else -> null
        }
        if (removed != null && removed !in stack) saved.removeState(removed)
        transition = NavTransition.Idle
    }

    val push: (Route) -> Unit = { r ->
        val encoded = r.encode()
        if (stack.lastOrNull() != encoded) {
            cleanupAbandonedTransition()
            val from = stack.last()
            stack = stack + encoded
            transition = NavTransition.Standard(from = from, to = encoded, forward = true)
            animJob = scope.launch {
                transitionProgress.snapTo(0f)
                transitionProgress.animateTo(1f, spatialSpec)
                transition = NavTransition.Idle
            }
        }
    }

    val pop: () -> Unit = {
        if (stack.size > 1) {
            cleanupAbandonedTransition()
            val from = stack.last()
            val to = stack[stack.lastIndex - 1]
            stack = stack.dropLast(1)
            transition = NavTransition.Standard(from = from, to = to, forward = false)
            animJob = scope.launch {
                transitionProgress.snapTo(0f)
                transitionProgress.animateTo(1f, spatialSpec)
                transition = NavTransition.Idle
                if (from !in stack) saved.removeState(from)
            }
        }
    }

    PredictiveBackHandler(enabled = stack.size > 1) { progressFlow ->
        if (stack.size <= 1) return@PredictiveBackHandler
        val from = stack.last()
        val to = stack[stack.lastIndex - 1]
        cleanupAbandonedTransition()

        var sawEvent = false
        var initialTouchY: Float? = null
        var lastEdge = BackEventCompat.EDGE_LEFT
        var lastVerticalDelta = 0f

        try {
            progressFlow.collect { event ->
                if (!sawEvent) {
                    sawEvent = true
                    initialTouchY = event.touchY
                }
                lastEdge = event.swipeEdge
                lastVerticalDelta = event.touchY - (initialTouchY ?: event.touchY)
                transition = NavTransition.PredictiveDrag(
                    from = from,
                    to = to,
                    swipeEdge = lastEdge,
                    verticalDeltaPx = lastVerticalDelta,
                )
                dragProgress.snapTo(event.progress.coerceIn(0f, 1f))
            }

            if (sawEvent && dragProgress.value > 0f) {
                val snapshot = computePredictiveBackDrag(
                    progress = dragProgress.value,
                    swipeEdge = lastEdge,
                    verticalDeltaPx = lastVerticalDelta,
                    widthPx = containerSize.width.toFloat(),
                    heightPx = containerSize.height.toFloat(),
                    density = density.density,
                )
                stack = stack.dropLast(1)
                transition = NavTransition.PredictiveCommit(
                    from = from,
                    to = to,
                    swipeEdge = lastEdge,
                    fromFrame = snapshot,
                )
                animJob = scope.launch {
                    transitionProgress.snapTo(0f)
                    transitionProgress.animateTo(1f, commitSpec)
                    transition = NavTransition.Idle
                    if (from !in stack) saved.removeState(from)
                }
            } else {
                pop()
            }
        } catch (e: CancellationException) {
            if (sawEvent && transition is NavTransition.PredictiveDrag) {
                val edge = lastEdge
                val startDelta = lastVerticalDelta
                val startProgress = dragProgress.value
                animJob = scope.launch {
                    dragProgress.animateTo(0f, spatialSpec) {
                        val ratio = if (startProgress > 0f) (value / startProgress).coerceIn(0f, 1f) else 0f
                        transition = NavTransition.PredictiveDrag(
                            from = from,
                            to = to,
                            swipeEdge = edge,
                            verticalDeltaPx = startDelta * ratio,
                        )
                    }
                    transition = NavTransition.Idle
                }
            }
            throw e
        }
    }

    val currentTransition = transition
    // Render bottom-to-top, keeping each route in a stable key() slot so transitions never flicker.
    val visibleEntries: List<String> = when (currentTransition) {
        NavTransition.Idle -> listOf(stack.last())
        is NavTransition.Standard -> if (currentTransition.forward) {
            listOf(currentTransition.from, currentTransition.to)
        } else {
            listOf(currentTransition.to, currentTransition.from)
        }
        is NavTransition.PredictiveDrag -> listOf(currentTransition.to, currentTransition.from)
        is NavTransition.PredictiveCommit -> listOf(currentTransition.to, currentTransition.from)
    }.distinct()

    val widthPx = containerSize.width.toFloat()
    val heightPx = containerSize.height.toFloat()
    val predictiveFrame: PredictiveBackFrame? = when (currentTransition) {
        is NavTransition.PredictiveDrag -> computePredictiveBackDrag(
            progress = dragProgress.value,
            swipeEdge = currentTransition.swipeEdge,
            verticalDeltaPx = currentTransition.verticalDeltaPx,
            widthPx = widthPx,
            heightPx = heightPx,
            density = density.density,
        )
        is NavTransition.PredictiveCommit -> computePredictiveBackCommit(
            from = currentTransition.fromFrame,
            commitFraction = transitionProgress.value,
            swipeEdge = currentTransition.swipeEdge,
            widthPx = widthPx,
        )
        else -> null
    }

    Box(
        Modifier
            .fillMaxSize()
            .onSizeChanged { containerSize = it },
    ) {
        visibleEntries.forEach { entry ->
            key(entry) {
                val isForeground = visibleEntries.size == 1 || entry == visibleEntries.last()
                val interactive = when (currentTransition) {
                    NavTransition.Idle -> true
                    is NavTransition.Standard -> entry == currentTransition.to
                    is NavTransition.PredictiveDrag -> false
                    is NavTransition.PredictiveCommit -> false
                }
                val scrimAlpha = when (currentTransition) {
                    NavTransition.Idle -> 0f
                    is NavTransition.Standard -> if (isForeground) 0f else {
                        val p = transitionProgress.value.coerceIn(0f, 1f)
                        if (currentTransition.forward) 0.12f * p else 0.12f * (1f - p)
                    }
                    is NavTransition.PredictiveDrag,
                    is NavTransition.PredictiveCommit -> if (isForeground) 0f else predictiveFrame?.backgroundScrimAlpha ?: 0f
                }.coerceIn(0f, 1f)

                Box(
                    Modifier
                        .fillMaxSize()
                        .graphicsLayer {
                            when (currentTransition) {
                                NavTransition.Idle -> {
                                    scaleX = 1f
                                    scaleY = 1f
                                    translationX = 0f
                                    translationY = 0f
                                    alpha = 1f
                                    shape = RectangleShape
                                    clip = false
                                    shadowElevation = 0f
                                }
                                is NavTransition.Standard -> {
                                    val p = transitionProgress.value
                                    shape = RectangleShape
                                    clip = false
                                    shadowElevation = 0f
                                    scaleX = 1f
                                    scaleY = 1f
                                    translationY = 0f
                                    if (currentTransition.forward) {
                                        if (isForeground) {
                                            translationX = layoutDir * widthPx * 0.28f * (1f - p)
                                            alpha = (p * 2.5f).coerceIn(0f, 1f)
                                        } else {
                                            translationX = -layoutDir * widthPx * 0.12f * p
                                            alpha = 1f
                                        }
                                    } else {
                                        if (isForeground) {
                                            translationX = layoutDir * widthPx * 0.28f * p
                                            alpha = (1f - p).coerceIn(0f, 1f)
                                        } else {
                                            translationX = -layoutDir * widthPx * 0.12f * (1f - p)
                                            alpha = 1f
                                        }
                                    }
                                }
                                is NavTransition.PredictiveDrag,
                                is NavTransition.PredictiveCommit -> {
                                    val frame = predictiveFrame
                                    if (frame != null) {
                                        if (isForeground) {
                                            scaleX = frame.foregroundScale
                                            scaleY = frame.foregroundScale
                                            translationX = frame.foregroundTranslationX
                                            translationY = frame.foregroundTranslationY
                                            alpha = frame.foregroundAlpha.coerceIn(0f, 1f)
                                            val radius = frame.foregroundCornerRadiusDp.coerceAtLeast(0f)
                                            if (radius > 0f) {
                                                shape = RoundedCornerShape(radius.dp)
                                                clip = true
                                            } else {
                                                shape = RectangleShape
                                                clip = false
                                            }
                                            shadowElevation = frame.foregroundShadowDp.coerceAtLeast(0f).dp.toPx()
                                        } else {
                                            scaleX = frame.backgroundScale
                                            scaleY = frame.backgroundScale
                                            translationX = 0f
                                            translationY = 0f
                                            alpha = 1f
                                            shape = RectangleShape
                                            clip = false
                                            shadowElevation = 0f
                                        }
                                    }
                                }
                            }
                        }
                        .then(if (interactive) Modifier else Modifier.blockInteraction()),
                ) {
                    Surface(color = MaterialTheme.colorScheme.surface, modifier = Modifier.fillMaxSize()) {
                        saved.SaveableStateProvider(entry) {
                            when (val r = decode(entry)) {
                                Route.Accounts -> AccountsScreen(repository, onOpen = { push(Route.Account(it)) }, onSettings = { push(Route.Settings) })
                                is Route.Account -> AccountScreen(repository, r.id, onBack = pop)
                                Route.Settings -> SettingsScreen(repository, onBack = pop)
                            }
                        }
                    }
                    if (scrimAlpha > 0f) {
                        Box(Modifier.fillMaxSize().background(Color.Black.copy(alpha = scrimAlpha)))
                    }
                }
            }
        }
    }
}
