package com.riders.rider

import androidx.compose.ui.unit.dp
import com.riders.rider.core.design.RidersSpacing
import com.riders.rider.feature.delivery.presentation.stopHintSpacing
import com.riders.rider.feature.offers.presentation.requestDistanceGap
import com.riders.rider.feature.offers.presentation.requestModalDistanceSpacer
import org.junit.Assert.assertEquals
import org.junit.Test

class RequestModalSpacingTest {
    @Test
    fun addressHintsUseTwoDpSpacing() {
        assertEquals(2.dp, stopHintSpacing)
    }

    @Test
    fun theRequestModalLeavesAboutTwentyDpBeforeDistanceAndPrice() {
        assertEquals(20.dp, requestDistanceGap(requestModalDistanceSpacer))
        assertEquals(28.dp, requestDistanceGap(RidersSpacing.md))
    }
}
