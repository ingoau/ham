package com.ingoau.ham.ui

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.scaleIn
import androidx.compose.animation.scaleOut
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.CloudOff
import androidx.compose.material.icons.rounded.CloudDone
import androidx.compose.material.icons.rounded.Lock
import androidx.compose.material.icons.rounded.LinkOff
import androidx.compose.material.icons.rounded.ErrorOutline
import androidx.compose.material3.AssistChip
import androidx.compose.material3.AssistChipDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.LoadingIndicator
import androidx.compose.material3.MaterialShapes
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Matrix
import androidx.compose.ui.graphics.Outline
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.graphics.asComposePath
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.graphics.shapes.Morph
import androidx.graphics.shapes.RoundedPolygon
import androidx.graphics.shapes.toPath
import coil3.compose.SubcomposeAsyncImage
import com.ingoau.ham.data.SyncProblem
import com.ingoau.ham.data.SyncState
import com.ingoau.ham.data.initials
import com.ingoau.ham.sync.AccountTag
import com.ingoau.ham.sync.RemoteStatus
import com.ingoau.ham.ui.theme.tagTone
import kotlinx.coroutines.delay
import kotlin.math.abs

/** A shape partway between two Material shapes. */
class MorphShape(private val morph: Morph, private val progress: Float, private val rotation: Float = 0f) : Shape {
    override fun createOutline(size: Size, layoutDirection: LayoutDirection, density: Density): Outline {
        val path = morph.toPath(progress).asComposePath()
        path.transform(Matrix().apply {
            scale(size.width, size.height)
            if (rotation != 0f) {
                translate(0.5f, 0.5f)
                rotateZ(rotation)
                translate(-0.5f, -0.5f)
            }
        })
        return Outline.Generic(path)
    }
}

/** A polygon as a plain shape. */
class PolygonShape(private val polygon: RoundedPolygon) : Shape {
    override fun createOutline(size: Size, layoutDirection: LayoutDirection, density: Density): Outline {
        val path = polygon.toPath().asComposePath()
        path.transform(Matrix().apply { scale(size.width, size.height) })
        return Outline.Generic(path)
    }
}

private val avatarShapes = listOf(
    MaterialShapes.Cookie9Sided, MaterialShapes.Cookie7Sided, MaterialShapes.Clover4Leaf,
    MaterialShapes.Sunny, MaterialShapes.Cookie6Sided, MaterialShapes.SoftBurst,
)

/** Each account keeps the same shape and colour. */
private fun pick(seed: String, n: Int) = abs(seed.hashCode()) % n

@Composable
private fun avatarColors(seed: String): Pair<Color, Color> {
    val c = MaterialTheme.colorScheme
    return listOf(
        c.primaryContainer to c.onPrimaryContainer,
        c.secondaryContainer to c.onSecondaryContainer,
        c.tertiaryContainer to c.onTertiaryContainer,
    )[pick(seed + "c", 3)]
}

/**
 * An account's Slack photo from Cachet, with initials while it loads or when there isn't one. With
 * [morphing], the shape eases to a circle (while a profile loads, say).
 */
@Composable
fun Avatar(name: String, slackId: String?, seed: String, size: Dp, modifier: Modifier = Modifier, morphing: Boolean = false) {
    val polygon = avatarShapes[pick(seed, avatarShapes.size)]
    val morph = remember(polygon) { Morph(polygon, MaterialShapes.Circle) }
    val progress by animateFloatAsState(if (morphing) 1f else 0f, MaterialTheme.motionScheme.slowSpatialSpec(), label = "avatar")
    val shape = remember(progress, morph) { MorphShape(morph, progress, rotation = progress * 90f) }
    val (bg, fg) = avatarColors(seed)
    Box(modifier.size(size).clip(shape).background(bg), contentAlignment = Alignment.Center) {
        val fallback: @Composable () -> Unit = {
            Text(
                initials(name),
                color = fg,
                style = MaterialTheme.typography.titleMedium.copy(fontSize = (size.value * 0.38f).sp, fontWeight = FontWeight.SemiBold),
            )
        }
        if (slackId.isNullOrBlank()) {
            fallback()
        } else {
            SubcomposeAsyncImage(
                model = "https://cachet.hackclub.com/users/$slackId/r",
                contentDescription = null,
                contentScale = ContentScale.Crop,
                modifier = Modifier.size(size),
                loading = { Box(Modifier.size(size), contentAlignment = Alignment.Center) { fallback() } },
                error = { Box(Modifier.size(size), contentAlignment = Alignment.Center) { fallback() } },
            )
        }
    }
}

/** Signed out / Signing in, or nothing for a signed-in account. */
@Composable
fun StatusBadge(status: RemoteStatus, modifier: Modifier = Modifier) {
    val (label, bg, fg) = when (status) {
        RemoteStatus.SignedIn -> return
        RemoteStatus.SignedOut -> Triple("Signed out", MaterialTheme.colorScheme.errorContainer, MaterialTheme.colorScheme.onErrorContainer)
        RemoteStatus.SigningIn -> Triple("Signing in", MaterialTheme.colorScheme.tertiaryContainer, MaterialTheme.colorScheme.onTertiaryContainer)
    }
    Pill(label, bg, fg, modifier)
}

@Composable
fun PendingBadge(modifier: Modifier = Modifier, label: String = "Pending") =
    Pill(label, MaterialTheme.colorScheme.secondaryContainer, MaterialTheme.colorScheme.onSecondaryContainer, modifier)

@Composable
fun Pill(label: String, container: Color, content: Color, modifier: Modifier = Modifier) {
    Surface(color = container, contentColor = content, shape = CircleShape, modifier = modifier) {
        Text(label, style = MaterialTheme.typography.labelMedium, maxLines = 1, modifier = Modifier.padding(horizontal = 10.dp, vertical = 3.dp))
    }
}

@Composable
fun TagPill(tag: AccountTag, modifier: Modifier = Modifier) {
    val tone = tagTone(tag.color)
    Surface(color = tone.container, contentColor = tone.content, shape = CircleShape, modifier = modifier) {
        Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.padding(start = 8.dp, end = 10.dp, top = 3.dp, bottom = 3.dp)) {
            Box(Modifier.size(6.dp).clip(CircleShape).background(tone.dot))
            Spacer(Modifier.width(6.dp))
            Text(tag.name, style = MaterialTheme.typography.labelMedium, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
    }
}

/** "3 min ago", "2 h ago", "Yesterday"… */
fun ago(thenMs: Long?, nowMs: Long): String {
    if (thenMs == null) return "never"
    val s = (nowMs - thenMs) / 1000
    return when {
        s < 45 -> "just now"
        s < 3600 -> "${(s + 30) / 60} min ago"
        s < 86_400 -> "${s / 3600} h ago"
        s < 172_800 -> "yesterday"
        else -> "${s / 86_400} days ago"
    }
}

/** A clock that ticks every 30 seconds, for "… ago" labels. */
@Composable
fun rememberNow(): Long {
    var now by remember { mutableLongStateOf(System.currentTimeMillis()) }
    LaunchedEffect(Unit) {
        while (true) {
            delay(30_000)
            now = System.currentTimeMillis()
        }
    }
    return now
}

/** The desktop's state, quietly: "Synced 2 min ago", "Desktop offline · synced 2 h ago". */
@Composable
fun SyncChip(state: SyncState, lastSyncAt: Long?, onClick: () -> Unit, modifier: Modifier = Modifier) {
    val now = rememberNow()
    val synced = "synced ${ago(lastSyncAt, now)}"
    val (label, icon) = when (val p = state.problem) {
        null -> "Synced ${ago(lastSyncAt, now)}" to Icons.Rounded.CloudDone
        SyncProblem.Offline -> "Desktop offline · $synced" to Icons.Rounded.CloudOff
        SyncProblem.DesktopLocked -> "Desktop locked · $synced" to Icons.Rounded.Lock
        SyncProblem.Unpaired -> "Unpaired on desktop" to Icons.Rounded.LinkOff
        is SyncProblem.Failed -> "Sync failed · $synced" to Icons.Rounded.ErrorOutline
    }
    var shown by remember { mutableStateOf(false) }
    LaunchedEffect(Unit) { shown = true }
    AnimatedVisibility(shown, enter = fadeIn() + scaleIn(initialScale = 0.9f), exit = fadeOut() + scaleOut()) {
        AssistChip(
            onClick = onClick,
            label = { Text(if (state.running) "Syncing" else label, maxLines = 1, overflow = TextOverflow.Ellipsis) },
            leadingIcon = {
                if (state.running) LoadingIndicator(Modifier.size(18.dp))
                else Icon(icon, null, Modifier.size(AssistChipDefaults.IconSize))
            },
            shape = CircleShape,
            modifier = modifier,
        )
    }
}

/** A section heading over a group of list items. */
@Composable
fun SectionHeader(text: String, modifier: Modifier = Modifier, trailing: @Composable (() -> Unit)? = null) {
    Row(
        modifier.padding(start = 28.dp, end = 20.dp, top = 20.dp, bottom = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Text(text, style = MaterialTheme.typography.titleSmall, color = MaterialTheme.colorScheme.primary, modifier = Modifier.weight(1f))
        trailing?.invoke()
    }
}

/** A slowly turning Material shape, for the lock and pairing screens. */
@Composable
fun SpinningShape(polygon: RoundedPolygon, color: Color, size: Dp, modifier: Modifier = Modifier, content: @Composable () -> Unit = {}) {
    val transition = androidx.compose.animation.core.rememberInfiniteTransition(label = "spin")
    val angle by transition.animateFloat(
        initialValue = 0f,
        targetValue = 360f,
        animationSpec =
        androidx.compose.animation.core.infiniteRepeatable(androidx.compose.animation.core.tween(24_000, easing = androidx.compose.animation.core.LinearEasing)),
        label = "angle",
    )
    val shape = remember(polygon) { PolygonShape(polygon) }
    Box(modifier.size(size), contentAlignment = Alignment.Center) {
        Box(Modifier.size(size).graphicsLayer { rotationZ = angle }.clip(shape).background(color))
        content()
    }
}
