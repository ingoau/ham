package com.ingoau.ham.ui

import androidx.activity.BackEventCompat
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class PredictiveBackTest {
    @Test
    fun dragAtZeroIsFullScreenIdentity() {
        val frame = computePredictiveBackDrag(
            progress = 0f,
            swipeEdge = BackEventCompat.EDGE_LEFT,
            verticalDeltaPx = 120f,
            widthPx = 1080f,
            heightPx = 2400f,
            density = 2.625f,
        )
        assertEquals(1f, frame.foregroundScale, 0.0001f)
        assertEquals(0f, frame.foregroundTranslationX, 0.0001f)
        assertEquals(0f, frame.foregroundTranslationY, 0.0001f)
        assertEquals(0f, frame.foregroundCornerRadiusDp, 0.0001f)
        assertEquals(0f, frame.foregroundShadowDp, 0.0001f)
        assertEquals(1f, frame.foregroundAlpha, 0.0001f)
        assertEquals(PREDICTIVE_BACK_UNDERLAY_START_SCALE, frame.backgroundScale, 0.0001f)
        assertEquals(PREDICTIVE_BACK_SCRIM_START, frame.backgroundScrimAlpha, 0.0001f)
    }

    @Test
    fun dragDirectionMatchesSwipedEdgeAndPreservesFarEdgeGap() {
        val widthPx = 1080f
        val density = 2.625f
        val left = computePredictiveBackDrag(
            progress = 1f,
            swipeEdge = BackEventCompat.EDGE_LEFT,
            verticalDeltaPx = 0f,
            widthPx = widthPx,
            heightPx = 2400f,
            density = density,
        )
        val right = computePredictiveBackDrag(
            progress = 1f,
            swipeEdge = BackEventCompat.EDGE_RIGHT,
            verticalDeltaPx = 0f,
            widthPx = widthPx,
            heightPx = 2400f,
            density = density,
        )

        assertEquals(PREDICTIVE_BACK_MIN_SCALE, left.foregroundScale, 0.0001f)
        assertEquals(PREDICTIVE_BACK_MAX_CORNER_DP, left.foregroundCornerRadiusDp, 0.0001f)
        assertEquals(PREDICTIVE_BACK_MAX_SHADOW_DP, left.foregroundShadowDp, 0.0001f)
        assertEquals(1f, left.foregroundAlpha, 0.0001f)
        assertEquals(1f, left.backgroundScale, 0.0001f)
        assertEquals(PREDICTIVE_BACK_SCRIM_END, left.backgroundScrimAlpha, 0.0001f)

        assertTrue("Left edge swipe should shift foreground right", left.foregroundTranslationX > 0f)
        assertEquals(-left.foregroundTranslationX, right.foregroundTranslationX, 0.0001f)

        // Far edge gap = half-shrink - translationX must be >= 8dp.
        val halfShrink = widthPx * (1f - left.foregroundScale) / 2f
        val farEdgeGapPx = halfShrink - left.foregroundTranslationX
        assertEquals(PREDICTIVE_BACK_MIN_EDGE_GAP_DP * density, farEdgeGapPx, 0.01f)
    }

    @Test
    fun dragVerticalShiftTracksDirectionAndClamps() {
        val density = 3f
        val down = computePredictiveBackDrag(
            progress = 1f,
            swipeEdge = BackEventCompat.EDGE_LEFT,
            verticalDeltaPx = 2000f,
            widthPx = 1080f,
            heightPx = 2400f,
            density = density,
        )
        val up = computePredictiveBackDrag(
            progress = 1f,
            swipeEdge = BackEventCompat.EDGE_LEFT,
            verticalDeltaPx = -2000f,
            widthPx = 1080f,
            heightPx = 2400f,
            density = density,
        )

        assertEquals(PREDICTIVE_BACK_MAX_VERTICAL_SHIFT_DP * density, down.foregroundTranslationY, 0.01f)
        assertEquals(-PREDICTIVE_BACK_MAX_VERTICAL_SHIFT_DP * density, up.foregroundTranslationY, 0.01f)
    }

    @Test
    fun dragClampsOutOfRangeProgress() {
        val negative = computePredictiveBackDrag(-0.5f, BackEventCompat.EDGE_LEFT, 0f, 1080f, 2400f, 2.625f)
        val zero = computePredictiveBackDrag(0f, BackEventCompat.EDGE_LEFT, 0f, 1080f, 2400f, 2.625f)
        val over = computePredictiveBackDrag(1.8f, BackEventCompat.EDGE_LEFT, 0f, 1080f, 2400f, 2.625f)
        val one = computePredictiveBackDrag(1f, BackEventCompat.EDGE_LEFT, 0f, 1080f, 2400f, 2.625f)
        assertEquals(zero, negative)
        assertEquals(one, over)
    }

    @Test
    fun commitStartsSeamlesslyFromDragFrameAndFadesOutCleanly() {
        val widthPx = 1080f
        val drag = computePredictiveBackDrag(
            progress = 0.5f,
            swipeEdge = BackEventCompat.EDGE_LEFT,
            verticalDeltaPx = 40f,
            widthPx = widthPx,
            heightPx = 2400f,
            density = 2.625f,
        )
        val start = computePredictiveBackCommit(drag, commitFraction = 0f, swipeEdge = BackEventCompat.EDGE_LEFT, widthPx = widthPx)
        assertEquals(drag, start)

        val end = computePredictiveBackCommit(drag, commitFraction = 1f, swipeEdge = BackEventCompat.EDGE_LEFT, widthPx = widthPx)
        assertEquals(0f, end.foregroundAlpha, 0.0001f)
        assertEquals(0f, end.foregroundShadowDp, 0.0001f)
        assertEquals(1f, end.backgroundScale, 0.0001f)
        assertEquals(0f, end.backgroundScrimAlpha, 0.0001f)
        assertTrue(end.foregroundTranslationX > drag.foregroundTranslationX)
        assertTrue(end.foregroundScale < drag.foregroundScale)
    }

    @Test
    fun decelerateCurveRespondsQuicklyEarly() {
        val early = predictiveBackEase(0.1f)
        val mid = predictiveBackEase(0.5f)
        assertTrue("Expected early progress > 0.25, was $early", early > 0.25f)
        assertTrue("Expected mid progress > 0.7, was $mid", mid > 0.7f)
        assertEquals(0f, predictiveBackEase(0f), 0.0001f)
        assertEquals(1f, predictiveBackEase(1f), 0.0001f)
    }

    @Test
    fun dragHandlesZeroSizeAndNarrowContainersSafely() {
        val zero = computePredictiveBackDrag(0.5f, BackEventCompat.EDGE_LEFT, 100f, widthPx = 0f, heightPx = 0f, density = 3f)
        assertTrue(zero.foregroundScale.isFinite())
        assertTrue(zero.foregroundTranslationX.isFinite())
        assertTrue(zero.foregroundTranslationY.isFinite())
        assertEquals(0f, zero.foregroundTranslationX, 0.0001f)
        assertEquals(0f, zero.foregroundTranslationY, 0.0001f)

        // Width where half-shrink (width * 0.06 = 12px) < 8dp * 3 = 24px -> translationX clamps to 0.
        val narrow = computePredictiveBackDrag(1f, BackEventCompat.EDGE_RIGHT, 100f, widthPx = 200f, heightPx = 200f, density = 3f)
        assertEquals(0f, narrow.foregroundTranslationX, 0.0001f)
        assertEquals(0f, narrow.foregroundTranslationY, 0.0001f)
    }

    @Test
    fun commitRightEdgeExitsLeftwardAndClampsFraction() {
        val widthPx = 1080f
        val drag = computePredictiveBackDrag(0.5f, BackEventCompat.EDGE_RIGHT, 0f, widthPx, 2400f, 2.625f)
        val under = computePredictiveBackCommit(drag, commitFraction = -0.3f, swipeEdge = BackEventCompat.EDGE_RIGHT, widthPx = widthPx)
        assertEquals(drag, under)

        val end = computePredictiveBackCommit(drag, commitFraction = 1f, swipeEdge = BackEventCompat.EDGE_RIGHT, widthPx = widthPx)
        val over = computePredictiveBackCommit(drag, commitFraction = 1.5f, swipeEdge = BackEventCompat.EDGE_RIGHT, widthPx = widthPx)
        assertEquals(end, over)
        assertTrue("Right edge commit should continue sliding left", end.foregroundTranslationX < drag.foregroundTranslationX)
        assertEquals(0f, end.foregroundAlpha, 0.0001f)
    }

    @Test
    fun dragIsContinuousNearZero() {
        val atZero = computePredictiveBackDrag(0f, BackEventCompat.EDGE_LEFT, 0f, 1080f, 2400f, 2.625f)
        val tiny = computePredictiveBackDrag(0.0001f, BackEventCompat.EDGE_LEFT, 0f, 1080f, 2400f, 2.625f)
        assertEquals(atZero.foregroundScale, tiny.foregroundScale, 0.005f)
        assertEquals(atZero.foregroundTranslationX, tiny.foregroundTranslationX, 2f)
        assertEquals(atZero.backgroundScale, tiny.backgroundScale, 0.005f)
        assertEquals(atZero.backgroundScrimAlpha, tiny.backgroundScrimAlpha, 0.01f)
    }
}
