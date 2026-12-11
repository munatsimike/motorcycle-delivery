package com.riders.rider

import com.riders.rider.feature.offers.domain.RiderNotificationAccess
import com.riders.rider.feature.offers.domain.RiderPushToggleResult
import com.riders.rider.feature.offers.domain.applyRiderPushToggle
import com.riders.rider.feature.offers.domain.riderAccountIdFromPayloadJson
import com.riders.rider.feature.offers.domain.riderNotificationAccess
import com.riders.rider.feature.offers.domain.riderNotificationStatus
import com.riders.rider.feature.offers.domain.riderNotificationSwitchOn
import com.riders.rider.feature.offers.domain.riderNotificationsEnabled
import com.riders.rider.feature.offers.domain.riderPushPreferenceAfter
import com.riders.rider.feature.offers.domain.riderPushRegistrationAllowed
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class RiderNotificationPreferenceTest {
    private val rider = "11111111-1111-4111-8111-111111111111"
    private val other = "22222222-2222-4222-8222-222222222222"

    @Test
    fun preferenceStaysWithTheRiderAccount() {
        val payload = """{"sub":"$rider","role":"RIDER","sid":"session-1"}"""
        assertEquals(rider, riderAccountIdFromPayloadJson(payload))
        assertEquals(null, riderAccountIdFromPayloadJson("""{"role":"RIDER"}"""))
        val disabled = riderPushPreferenceAfter(emptySet(), rider, enabled = false)
        assertFalse(riderNotificationsEnabled(disabled, rider))
        assertTrue(riderNotificationsEnabled(disabled, other))
        assertEquals(emptySet<String>(), riderPushPreferenceAfter(disabled, rider, enabled = true))
        assertFalse(riderPushRegistrationAllowed(signedIn = true, notificationsEnabled = false))
        assertTrue(riderPushRegistrationAllowed(signedIn = true, notificationsEnabled = true))
        assertFalse(riderPushRegistrationAllowed(signedIn = false, notificationsEnabled = true))
    }

    @Test
    fun permissionIsRequestedOnlyWhileUndecidedAndOffDoesNotUseIt() {
        assertEquals(RiderNotificationAccess.CanAsk, riderNotificationAccess(33, permissionGranted = false, systemNotificationsEnabled = false, alreadyAsked = false))
        assertEquals(RiderNotificationAccess.Blocked, riderNotificationAccess(33, permissionGranted = false, systemNotificationsEnabled = false, alreadyAsked = true))
        assertEquals(RiderNotificationAccess.Granted, riderNotificationAccess(33, permissionGranted = true, systemNotificationsEnabled = true, alreadyAsked = true))
        assertEquals(RiderNotificationAccess.Blocked, riderNotificationAccess(28, permissionGranted = true, systemNotificationsEnabled = false, alreadyAsked = false))
        assertEquals("On", riderNotificationStatus(preferenceOn = true, RiderNotificationAccess.Granted))
        assertEquals("Off", riderNotificationStatus(preferenceOn = false, RiderNotificationAccess.Granted))
        assertEquals("Blocked in system settings", riderNotificationStatus(preferenceOn = true, RiderNotificationAccess.Blocked))
        assertTrue(riderNotificationSwitchOn(preferenceOn = true, RiderNotificationAccess.Granted))
        assertFalse(riderNotificationSwitchOn(preferenceOn = false, RiderNotificationAccess.Granted))
        assertFalse(riderNotificationSwitchOn(preferenceOn = true, RiderNotificationAccess.Blocked))
    }

    @Test
    fun aFailedOrStaleToggleDoesNotSaveTheOppositePreference() = runBlocking {
        var saved: Boolean? = null
        val failed = applyRiderPushToggle(
            enabled = false,
            token = "device-1",
            stillCurrent = { true },
            resolveToken = { "device-live" },
            unregister = { false },
            register = { true },
            persistEnabled = { saved = it },
        )
        assertEquals(RiderPushToggleResult.Failed, failed)
        assertEquals(null, saved)
        var current = true
        val stale = applyRiderPushToggle(
            enabled = false,
            token = "device-1",
            stillCurrent = { current },
            resolveToken = { null },
            unregister = {
                current = false
                true
            },
            register = { true },
            persistEnabled = { saved = it },
        )
        assertEquals(RiderPushToggleResult.Stale, stale)
        assertEquals(null, saved)
        val enabled = applyRiderPushToggle(
            enabled = true,
            token = "device-1",
            stillCurrent = { true },
            resolveToken = { null },
            unregister = { false },
            register = { false },
            persistEnabled = { saved = it },
        )
        assertEquals(RiderPushToggleResult.Failed, enabled)
        assertEquals(null, saved)
    }
}
