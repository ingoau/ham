package com.ingoau.ham.ui.theme

import android.os.Build
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.ColorScheme
import androidx.compose.material3.MaterialExpressiveTheme
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.MotionScheme
import androidx.compose.material3.Shapes
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.dynamicDarkColorScheme
import androidx.compose.material3.dynamicLightColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.remember
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.Font
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontVariation
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.ingoau.ham.R
import com.materialkolor.dynamiccolor.ColorSpec
import com.materialkolor.hct.Hct
import com.materialkolor.scheme.DynamicScheme
import com.materialkolor.scheme.SchemeTonalSpot
import com.materialkolor.scheme.SchemeVibrant

/** HAM's brand red, from the desktop app. */
val HamRed = Color(0xFFCC2A43)

private fun outfit(weight: Int) = Font(
    R.font.outfit,
    weight = FontWeight(weight),
    variationSettings = FontVariation.Settings(FontVariation.weight(weight)),
)

/** Outfit (OFL), bundled as a variable font. */
val Outfit = FontFamily(outfit(400), outfit(500), outfit(600), outfit(650), outfit(700), outfit(800))

private fun TextStyle.outfit(weight: Int) = copy(fontFamily = Outfit, fontWeight = FontWeight(weight))

private val base = Typography()
val HamTypography = base.copy(
    displayLarge = base.displayLarge.outfit(700),
    displayMedium = base.displayMedium.outfit(700),
    displaySmall = base.displaySmall.outfit(700),
    headlineLarge = base.headlineLarge.outfit(650),
    headlineMedium = base.headlineMedium.outfit(650),
    headlineSmall = base.headlineSmall.outfit(600),
    titleLarge = base.titleLarge.outfit(600),
    titleMedium = base.titleMedium.outfit(600),
    labelLarge = base.labelLarge.copy(fontWeight = FontWeight.SemiBold),
)

val HamShapes = Shapes(
    extraSmall = RoundedCornerShape(6.dp),
    small = RoundedCornerShape(10.dp),
    medium = RoundedCornerShape(16.dp),
    large = RoundedCornerShape(24.dp),
    extraLarge = RoundedCornerShape(32.dp),
)

private fun DynamicScheme.toColorScheme(): ColorScheme {
    fun c(argb: Int) = Color(argb)
    val start = if (isDark) darkColorScheme() else lightColorScheme()
    return start.copy(
        primary = c(primary), onPrimary = c(onPrimary),
        primaryContainer = c(primaryContainer), onPrimaryContainer = c(onPrimaryContainer),
        inversePrimary = c(inversePrimary),
        secondary = c(secondary), onSecondary = c(onSecondary),
        secondaryContainer = c(secondaryContainer), onSecondaryContainer = c(onSecondaryContainer),
        tertiary = c(tertiary), onTertiary = c(onTertiary),
        tertiaryContainer = c(tertiaryContainer), onTertiaryContainer = c(onTertiaryContainer),
        background = c(background), onBackground = c(onBackground),
        surface = c(surface), onSurface = c(onSurface),
        surfaceVariant = c(surfaceVariant), onSurfaceVariant = c(onSurfaceVariant),
        surfaceTint = c(surfaceTint),
        inverseSurface = c(inverseSurface), inverseOnSurface = c(inverseOnSurface),
        error = c(error), onError = c(onError), errorContainer = c(errorContainer), onErrorContainer = c(onErrorContainer),
        outline = c(outline), outlineVariant = c(outlineVariant), scrim = c(scrim),
        surfaceBright = c(surfaceBright), surfaceDim = c(surfaceDim),
        surfaceContainer = c(surfaceContainer), surfaceContainerHigh = c(surfaceContainerHigh),
        surfaceContainerHighest = c(surfaceContainerHighest), surfaceContainerLow = c(surfaceContainerLow),
        surfaceContainerLowest = c(surfaceContainerLowest),
    )
}

/** The fallback before Android 12: vibrant accents from HAM's red over calm, warm surfaces. */
fun brandScheme(dark: Boolean): ColorScheme {
    val seed = Hct.fromInt(HamRed.toArgb())
    val accents = SchemeVibrant(seed, dark, 0.0, ColorSpec.SpecVersion.SPEC_2025, DynamicScheme.Platform.PHONE).toColorScheme()
    val neutral = SchemeTonalSpot(seed, dark, 0.0, ColorSpec.SpecVersion.SPEC_2025, DynamicScheme.Platform.PHONE).toColorScheme()
    return accents.copy(
        background = neutral.background, onBackground = neutral.onBackground,
        surface = neutral.surface, onSurface = neutral.onSurface,
        surfaceVariant = neutral.surfaceVariant, onSurfaceVariant = neutral.onSurfaceVariant,
        surfaceBright = neutral.surfaceBright, surfaceDim = neutral.surfaceDim,
        surfaceContainer = neutral.surfaceContainer, surfaceContainerHigh = neutral.surfaceContainerHigh,
        surfaceContainerHighest = neutral.surfaceContainerHighest, surfaceContainerLow = neutral.surfaceContainerLow,
        surfaceContainerLowest = neutral.surfaceContainerLowest,
        outline = neutral.outline, outlineVariant = neutral.outlineVariant,
    )
}

@Composable
fun HamTheme(dark: Boolean = isSystemInDarkTheme(), dynamic: Boolean = true, content: @Composable () -> Unit) {
    val context = LocalContext.current
    val scheme = remember(dark, dynamic) {
        when {
            dynamic && Build.VERSION.SDK_INT >= Build.VERSION_CODES.S -> if (dark) dynamicDarkColorScheme(context) else dynamicLightColorScheme(context)
            else -> brandScheme(dark)
        }
    }
    MaterialExpressiveTheme(
        colorScheme = scheme,
        motionScheme = MotionScheme.expressive(),
        shapes = HamShapes,
        typography = HamTypography,
        content = content,
    )
}

/** A tag's colour (the desktop's TAG_COLORS) as a chip's container and content. */
@Immutable
data class TagTone(val container: Color, val content: Color, val dot: Color)

@Composable
fun tagTone(color: String): TagTone {
    val dark = MaterialTheme.colorScheme.surface.luminance() < 0.5f
    val hue = when (color) {
        "red" -> 0xFFE5484D
        "orange" -> 0xFFF76B15
        "yellow" -> 0xFFE2A336
        "green" -> 0xFF30A46C
        "teal" -> 0xFF12A594
        "blue" -> 0xFF0090FF
        "purple" -> 0xFF8E4EC6
        "pink" -> 0xFFD6409F
        else -> 0xFF8B8D98
    }.let(::Color)
    return if (dark) TagTone(hue.copy(alpha = 0.24f), lighten(hue), hue)
    else TagTone(hue.copy(alpha = 0.14f), darken(hue), hue)
}

private fun Color.luminance(): Float = 0.2126f * red + 0.7152f * green + 0.0722f * blue
private fun lighten(c: Color) = Color(red = c.red + (1 - c.red) * 0.45f, green = c.green + (1 - c.green) * 0.45f, blue = c.blue + (1 - c.blue) * 0.45f)
private fun darken(c: Color) = Color(red = c.red * 0.62f, green = c.green * 0.62f, blue = c.blue * 0.62f)
