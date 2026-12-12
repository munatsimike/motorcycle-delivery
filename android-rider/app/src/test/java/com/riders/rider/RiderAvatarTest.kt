package com.riders.rider

import com.riders.rider.feature.profile.domain.riderAccountId
import com.riders.rider.feature.profile.domain.riderAvatarPalette
import com.riders.rider.feature.profile.domain.riderAvatarPaletteCount
import java.util.Base64
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class RiderAvatarTest {
    @Test
    fun sameAccountKeepsItsColourAcrossReads() {
        val account = "01a26570-1908-726f-bb3f-3fdede2a3804"
        val first = riderAvatarPalette(account)
        assertEquals(first, riderAvatarPalette(account))
        assertEquals(first, riderAvatarPalette(" $account "))
        assertNotEquals(first.background, riderAvatarPalette("another-rider-account").background)
    }

    @Test
    fun differentAccountsCanUseDifferentColours() {
        val colours = (1..24).map { riderAvatarPalette("00000000-0000-7000-8000-${it.toString().padStart(12, '0')}") }.toSet()
        assertTrue(colours.size > 1)
        assertEquals(8, riderAvatarPaletteCount())
    }

    @Test
    fun initialsStayReadableOnEveryColour() {
        val seen = mutableSetOf<Long>()
        var index = 0
        while (seen.size < riderAvatarPaletteCount() && index < 200) {
            val palette = riderAvatarPalette("account-$index")
            seen += palette.background
            assertEquals(0xFFFFFFFF, palette.foreground)
            assertTrue(contrastAgainstWhite(palette.background) >= 4.5)
            index += 1
        }
        assertEquals(riderAvatarPaletteCount(), seen.size)
    }

    @Test
    fun missingAccountUsesTheFirstColour() {
        val fallback = riderAvatarPalette("")
        assertEquals(fallback, riderAvatarPalette("   "))
        assertEquals(fallback, riderAvatarPalette(riderAccountId(null)))
        assertEquals(fallback, riderAvatarPalette(riderAccountId("not-a-token")))
    }

    @Test
    fun accountIdComesFromTheAccessTokenSubject() {
        val token = unsignedToken("""{"sub":"user-42","role":"RIDER","sid":"session-1"}""")
        assertEquals("user-42", riderAccountId(token))
        assertEquals("", riderAccountId(unsignedToken("""{"role":"RIDER"}""")))
    }

    private fun unsignedToken(payload: String): String {
        val body = Base64.getUrlEncoder().withoutPadding().encodeToString(payload.toByteArray())
        return "header.$body.signature"
    }

    private fun contrastAgainstWhite(argb: Long): Double {
        val red = ((argb shr 16) and 0xFF) / 255.0
        val green = ((argb shr 8) and 0xFF) / 255.0
        val blue = (argb and 0xFF) / 255.0
        val luminance = 0.2126 * channel(red) + 0.7152 * channel(green) + 0.0722 * channel(blue)
        return 1.05 / (luminance + 0.05)
    }

    private fun channel(value: Double): Double {
        return if (value <= 0.03928) value / 12.92 else Math.pow((value + 0.055) / 1.055, 2.4)
    }
}
