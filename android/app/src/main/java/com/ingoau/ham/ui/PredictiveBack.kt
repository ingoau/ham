package com.ingoau.ham.ui

import androidx.activity.BackEventCompat
import androidx.compose.animation.core.CubicBezierEasing
import androidx.compose.ui.util.lerp
import kotlin.math.abs
import kotlin.math.min

/**
 * Official Material 3 predictive-back decelerate curve (matches Android's
 * `PathInterpolator(0.1f, 0.1f, 0f, 1f)`).
 */
internal val PredictiveBackEasing = CubicBezierEasing(0.1f, 0.1f, 0f, 1f)

internal const val PREDICTIVE_BACK_MIN_SCALE = 0.88f
internal const val PREDICTIVE_BACK_UNDERLAY_START_SCALE = 0.95f
internal const val PREDICTIVE_BACK_MAX_CORNER_DP = 28f
internal const val PREDICTIVE_BACK_MAX_SHADOW_DP = 12f
internal const val PREDICTIVE_BACK_MIN_EDGE_GAP_DP = 8f
internal const val PREDICTIVE_BACK_MAX_VERTICAL_SHIFT_DP = 24f
internal const val PREDICTIVE_BACK_SCRIM_START = 0.24f
internal const val PREDICTIVE_BACK_SCRIM_END = 0.04f
internal const val PREDICTIVE_BACK_COMMIT_EXIT_FRACTION = 0.28f

internal data class PredictiveBackFrame(
    val foregroundScale: Float,
    val foregroundTranslationX: Float,
    val foregroundTranslationY: Float,
    val foregroundCornerRadiusDp: Float,
    val foregroundShadowDp: Float,
    val foregroundAlpha: Float,
    val backgroundScale: Float,
    val backgroundScrimAlpha: Float,
)

internal fun predictiveBackEase(progress: Float): Float =
    PredictiveBackEasing.transform(progress.coerceIn(0f, 1f))

internal fun swipeDirection(swipeEdge: Int): Float =
    if (swipeEdge == BackEventCompat.EDGE_RIGHT) -1f else 1f

/**
 * Computes the Material 3 predictive-back layer transforms during an active edge swipe.
 *
 * The foreground screen detaches into a rounded, elevated surface that scales down and shifts
 * away from the swiped edge while respecting an 8dp gap on the far edge; the destination screen
 * underneath gently scales up as its scrim lifts.
 */
internal fun computePredictiveBackDrag(
    progress: Float,
    swipeEdge: Int,
    verticalDeltaPx: Float,
    widthPx: Float,
    heightPx: Float,
    density: Float,
): PredictiveBackFrame {
    val clamped = progress.coerceIn(0f, 1f)
    if (clamped == 0f) {
        return PredictiveBackFrame(
            foregroundScale = 1f,
            foregroundTranslationX = 0f,
            foregroundTranslationY = 0f,
            foregroundCornerRadiusDp = 0f,
            foregroundShadowDp = 0f,
            foregroundAlpha = 1f,
            backgroundScale = PREDICTIVE_BACK_UNDERLAY_START_SCALE,
            backgroundScrimAlpha = PREDICTIVE_BACK_SCRIM_START,
        )
    }

    val eased = predictiveBackEase(clamped)
    val scale = lerp(1f, PREDICTIVE_BACK_MIN_SCALE, eased)
    val minGapPx = PREDICTIVE_BACK_MIN_EDGE_GAP_DP * density

    // Keep at least 8dp of margin on the edge opposite the swipe.
    val maxShiftX = (widthPx * (1f - PREDICTIVE_BACK_MIN_SCALE) / 2f - minGapPx).coerceAtLeast(0f)
    val translationX = swipeDirection(swipeEdge) * maxShiftX * eased

    val maxShiftY = min(
        (heightPx * (1f - PREDICTIVE_BACK_MIN_SCALE) / 2f - minGapPx).coerceAtLeast(0f),
        PREDICTIVE_BACK_MAX_VERTICAL_SHIFT_DP * density,
    )
    val verticalRatio = if (heightPx > 0f) (verticalDeltaPx / (heightPx * 0.5f)).coerceIn(-1f, 1f) else 0f
    val verticalEased = predictiveBackEase(abs(verticalRatio)) * if (verticalRatio < 0f) -1f else 1f
    val translationY = verticalEased * maxShiftY * eased

    val cornerFraction = (eased * 1.4f).coerceIn(0f, 1f)
    return PredictiveBackFrame(
        foregroundScale = scale,
        foregroundTranslationX = translationX,
        foregroundTranslationY = translationY,
        foregroundCornerRadiusDp = PREDICTIVE_BACK_MAX_CORNER_DP * cornerFraction,
        foregroundShadowDp = PREDICTIVE_BACK_MAX_SHADOW_DP * eased,
        foregroundAlpha = 1f,
        backgroundScale = lerp(PREDICTIVE_BACK_UNDERLAY_START_SCALE, 1f, eased),
        backgroundScrimAlpha = lerp(PREDICTIVE_BACK_SCRIM_START, PREDICTIVE_BACK_SCRIM_END, eased),
    )
}

/**
 * Smoothly finishes exiting the foreground screen from its last drag frame [from] once the
 * user commits the predictive back gesture.
 */
internal fun computePredictiveBackCommit(
    from: PredictiveBackFrame,
    commitFraction: Float,
    swipeEdge: Int,
    widthPx: Float,
): PredictiveBackFrame {
    val t = commitFraction.coerceIn(0f, 1f)
    val extraSlide = swipeDirection(swipeEdge) * widthPx * PREDICTIVE_BACK_COMMIT_EXIT_FRACTION * t
    return PredictiveBackFrame(
        foregroundScale = lerp(from.foregroundScale, from.foregroundScale * 0.94f, t),
        foregroundTranslationX = from.foregroundTranslationX + extraSlide,
        foregroundTranslationY = from.foregroundTranslationY,
        foregroundCornerRadiusDp = from.foregroundCornerRadiusDp,
        foregroundShadowDp = lerp(from.foregroundShadowDp, 0f, t),
        foregroundAlpha = 1f - t,
        backgroundScale = lerp(from.backgroundScale, 1f, t),
        backgroundScrimAlpha = lerp(from.backgroundScrimAlpha, 0f, t),
    )
}
