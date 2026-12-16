package com.riders.rider

import com.riders.rider.feature.home.ReminderSession
import com.riders.rider.feature.home.reminderPermissionsSatisfied
import com.riders.rider.feature.home.reminderSuppressedBySystemDenial
import com.riders.rider.feature.offers.domain.RiderNotificationAccess
import com.riders.rider.feature.offers.domain.riderNotificationSwitchOn
import org.junit.Assert.*
import org.junit.Test

class NotificationReminderTest {
    @Test fun dismissHidesTheReminderUntilTheNextAppLaunch() {
        var session = ReminderSession.Showing.dismiss()
        assertEquals(ReminderSession.Dismissed, session)
        for (status in listOf("AVAILABLE", null, "BUSY", "OFFLINE", "AVAILABLE")) {
            session = session.refresh(status, enabled = false)
            assertEquals(ReminderSession.Dismissed, session)
            assertFalse(session.visible(true, "one", false))
        }
        assertEquals(ReminderSession.Dismissed, session.refresh("AVAILABLE", enabled = true))
        assertTrue(ReminderSession.Ready.visible(true, "one", false))
    }

    @Test fun enablingClearsAVisibleReminderAndDenialKeepsIt() {
        assertEquals(ReminderSession.Ready, ReminderSession.Showing.refresh("AVAILABLE", enabled = true))
        assertEquals(ReminderSession.Showing, ReminderSession.Showing.refresh("AVAILABLE", enabled = false))
        val hiddenByOffline = ReminderSession.Showing.refresh("OFFLINE", false)
        assertEquals(ReminderSession.Dismissed, hiddenByOffline)
        assertFalse(hiddenByOffline.refresh("AVAILABLE", false).visible(true, "one", false))
        assertTrue(ReminderSession.Ready.visible(true, "one", false))
    }

    @Test fun dismissalDoesNotHideAnotherAccountAndOnlineOfflineDoesNotRestoreIt() {
        val dismissed = ReminderSession.Showing.dismiss()
        assertFalse(dismissed.visible(true, "one", false))
        assertTrue(ReminderSession.Ready.visible(true, "two", false))
        assertFalse(dismissed.refresh("OFFLINE", false).visible(true, "one", false))
        assertFalse(dismissed.refresh("OFFLINE", false).refresh("AVAILABLE", false).visible(true, "one", false))
    }

    @Test fun visibilityRequiresOnlineAccountAndEitherSystemOrRiderNotificationsOff() {
        val session = ReminderSession.Ready
        assertFalse(session.visible(false, "one", false))
        assertFalse(session.visible(true, "", false))
        assertFalse(ReminderSession.Dismissed.visible(true, "one", false))
        assertFalse(ReminderSession.ConfirmedOffline.visible(true, "one", false))
        for (access in RiderNotificationAccess.entries) {
            for (preference in listOf(true, false)) {
                val enabled = riderNotificationSwitchOn(preference, access)
                assertEquals(access != RiderNotificationAccess.CanAsk && !enabled,
                    session.visible(true, "one", enabled, permissionsSatisfied = true, access = access))
            }
        }
    }

    @Test fun systemDenialSuppressesTheReminderUntilTheNextAppLaunch() {
        assertFalse(reminderSuppressedBySystemDenial(null, RiderNotificationAccess.Blocked))
        assertFalse(reminderSuppressedBySystemDenial(RiderNotificationAccess.Blocked, RiderNotificationAccess.Blocked))
        assertTrue(reminderSuppressedBySystemDenial(RiderNotificationAccess.CanAsk, RiderNotificationAccess.Blocked))
        assertFalse(reminderSuppressedBySystemDenial(RiderNotificationAccess.CanAsk, RiderNotificationAccess.Granted))

        var session = ReminderSession.Ready.suppressAfterSystemDenial()
        assertEquals(ReminderSession.Dismissed, session)
        assertFalse(session.visible(true, "one", false, permissionsSatisfied = true, access = RiderNotificationAccess.Blocked))
        assertEquals(ReminderSession.ConfirmedOffline, ReminderSession.ConfirmedOffline.suppressAfterSystemDenial())
        session = session.refresh("OFFLINE", false).refresh("AVAILABLE", false)
        assertEquals(ReminderSession.Dismissed, session)
        assertFalse(session.visible(true, "one", false, permissionsSatisfied = true, access = RiderNotificationAccess.Blocked))
    }

    @Test fun firstLaunchDenialStaysHiddenAfterLocationApprovalUntilAFreshLaunch() {
        assertTrue(reminderSuppressedBySystemDenial(RiderNotificationAccess.CanAsk, RiderNotificationAccess.Blocked))
        assertFalse(reminderPermissionsSatisfied(locationReady = false, permissionRequestIdle = true))

        var session = ReminderSession.Ready.suppressAfterSystemDenial()
        session = session.refresh("OFFLINE", enabled = false)
        assertEquals(ReminderSession.Dismissed, session)
        assertFalse(session.visible(false, "one", false, permissionsSatisfied = false, access = RiderNotificationAccess.Blocked))

        assertTrue(reminderPermissionsSatisfied(locationReady = true, permissionRequestIdle = true))
        session = session.refresh("OFFLINE", enabled = false)
        assertEquals(ReminderSession.Dismissed, session)
        assertFalse(session.visible(false, "one", false, permissionsSatisfied = true, access = RiderNotificationAccess.Blocked))
        session = session.refresh("AVAILABLE", enabled = false)
        assertEquals(ReminderSession.Dismissed, session)
        assertFalse(session.visible(true, "one", false, permissionsSatisfied = true, access = RiderNotificationAccess.Blocked))
        assertTrue(ReminderSession.Ready.visible(true, "one", false, permissionsSatisfied = true, access = RiderNotificationAccess.Blocked))
    }

    @Test fun reminderWaitsForRequiredPermissionsAndAReceivingRider() {
        val session = ReminderSession.Ready
        assertFalse(reminderPermissionsSatisfied(locationReady = false, permissionRequestIdle = true))
        assertFalse(reminderPermissionsSatisfied(locationReady = true, permissionRequestIdle = false))
        assertTrue(reminderPermissionsSatisfied(locationReady = true, permissionRequestIdle = true))
        assertFalse(session.visible(true, "one", false, permissionsSatisfied = false, access = RiderNotificationAccess.Blocked))
        assertFalse(session.visible(false, "one", false, permissionsSatisfied = true, access = RiderNotificationAccess.Blocked))
        assertTrue(session.visible(true, "one", false, permissionsSatisfied = true, access = RiderNotificationAccess.Blocked))
    }

    @Test fun enableHidesTheReminderBeforeTheSystemPromptOrSettings() {
        val hidden = ReminderSession.Showing.hideBeforeSystemPermission()
        assertEquals(ReminderSession.Dismissed, hidden)
        assertFalse(hidden.visible(true, "one", false, permissionsSatisfied = true, access = RiderNotificationAccess.CanAsk))
        assertFalse(hidden.visible(true, "one", false, permissionsSatisfied = true, access = RiderNotificationAccess.Blocked))
        assertEquals(ReminderSession.Dismissed, hidden.refresh("OFFLINE", false).refresh("AVAILABLE", false))
        assertFalse(hidden.refresh("OFFLINE", false).refresh("AVAILABLE", false).visible(true, "one", false))
    }
}
