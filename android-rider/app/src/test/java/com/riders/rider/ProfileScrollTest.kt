package com.riders.rider

import com.riders.rider.feature.profile.presentation.PROFILE_ABOVE_AVATAR_DP
import com.riders.rider.feature.profile.presentation.PROFILE_AVATAR_DP
import com.riders.rider.feature.profile.presentation.PROFILE_SHEET_OFFSET_DP
import com.riders.rider.feature.profile.presentation.profileNeedsScroll
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ProfileScrollTest {
    @Test
    fun moreHeaderUsesTheCustomerSpacing() {
        assertEquals(20, PROFILE_ABOVE_AVATAR_DP)
        assertEquals(60, PROFILE_SHEET_OFFSET_DP)
        assertEquals(PROFILE_AVATAR_DP / 2, PROFILE_SHEET_OFFSET_DP - PROFILE_ABOVE_AVATAR_DP)
    }

    @Test
    fun aFittingProfileDoesNotScrollOnCommonScreenHeights() {
        val screens = listOf(
            640 to 24,
            800 to 48,
            912 to 63,
            480 to 24,
        )
        screens.forEach { (height, status) ->
            assertFalse(profileNeedsScroll(height, status, topGap = 24, contentHeight = 200))
        }
    }

    @Test
    fun extraBottomPaddingMakesAFittingProfileScroll() {
        assertTrue(profileNeedsScroll(800, 48, topGap = 24, contentHeight = 200, bottomPadding = 32))
    }

    @Test
    fun aSmallScreenOrLargeContentScrolls() {
        assertTrue(profileNeedsScroll(480, 24, topGap = 24, contentHeight = 520))
        assertTrue(profileNeedsScroll(800, 48, topGap = 24, contentHeight = 900))
    }
}
