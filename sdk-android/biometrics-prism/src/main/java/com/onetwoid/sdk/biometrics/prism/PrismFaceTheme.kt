package com.onetwoid.sdk.biometrics.prism

import androidx.annotation.ColorInt
import androidx.annotation.FontRes
import com.prismid.sdk.PrismIdTheme

/**
 * Your app's look on Prism's scan screens (Prism 0.8.0 onward), passed to Prism's `PrismIdTheme`.
 * Colours are ARGB ints, as `ContextCompat.getColor` or Compose's `Color.toArgb()` give them. Every
 * value is optional: one left null keeps Prism's own (its `prismid_*` colour resources).
 *
 * ```
 * OneTwoId.registerCapture(PrismFaceCapture(PrismFaceTheme(primary = 0xFF0A8A78.toInt(), onPrimary = Color.WHITE)))
 * ```
 */
public class PrismFaceTheme @JvmOverloads constructor(
    @ColorInt public val primary: Int? = null,
    /** Text and icons on [primary]. */
    @ColorInt public val onPrimary: Int? = null,
    @ColorInt public val background: Int? = null,
    @ColorInt public val surface: Int? = null,
    @ColorInt public val text: Int? = null,
    @ColorInt public val textSecondary: Int? = null,
    @ColorInt public val success: Int? = null,
    @ColorInt public val warning: Int? = null,
    @ColorInt public val error: Int? = null,
    /** Corner radius, in dp. */
    public val cornerRadiusDp: Float? = null,
    /** A font resource of your app (`R.font.…`). */
    @FontRes public val font: Int? = null,
) {
    internal fun toPrism(): PrismIdTheme = PrismIdTheme(
        primary = primary,
        onPrimary = onPrimary,
        background = background,
        surface = surface,
        textPrimary = text,
        textSecondary = textSecondary,
        success = success,
        warning = warning,
        error = error,
        cornerRadiusDp = cornerRadiusDp,
        fontRes = font,
    )

    override fun toString(): String = "PrismFaceTheme(primary=${primary?.let { "#%08X".format(it) }})"
}
