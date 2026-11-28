package com.riders.rider

import com.riders.rider.core.design.SnackbarSeverity
import com.riders.rider.core.design.transientSnackbarSeverity
import org.junit.Assert.assertEquals
import org.junit.Test

class SnackbarSeverityTest {
    @Test
    fun failedActionsAreRed() {
        assertEquals(SnackbarSeverity.Error, transientSnackbarSeverity("Internal server error", false))
        assertEquals(SnackbarSeverity.Error, transientSnackbarSeverity("Could not save your profile", false))
        assertEquals(SnackbarSeverity.Error, transientSnackbarSeverity("Unable to load transactions", false))
    }

    @Test
    fun walletWarningsAreAmber() {
        assertEquals(SnackbarSeverity.Warning, transientSnackbarSeverity("Insufficient wallet capacity", false))
        assertEquals(SnackbarSeverity.Warning, transientSnackbarSeverity("Insufficient wallet balance.", false))
        assertEquals(SnackbarSeverity.Warning, transientSnackbarSeverity("Insufficient funds", false))
    }

    @Test
    fun expiredAndUnavailableRequestsAreInformational() {
        assertEquals(SnackbarSeverity.Information, transientSnackbarSeverity("Offer expired", false))
        assertEquals(SnackbarSeverity.Information, transientSnackbarSeverity("This offer is no longer available.", false))
        assertEquals(SnackbarSeverity.Information, transientSnackbarSeverity("This request has expired or is no longer available.", false))
    }

    @Test
    fun connectivityRemainsCharcoal() {
        assertEquals(SnackbarSeverity.Information, transientSnackbarSeverity("Network request failed. Check your connection and try again.", true))
    }
}
