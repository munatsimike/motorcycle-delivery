package com.riders.rider

import com.riders.rider.feature.home.ReminderSession
import com.riders.rider.feature.offers.domain.RiderNotificationAccess
import com.riders.rider.feature.offers.domain.riderNotificationSwitchOn
import org.junit.Assert.*
import org.junit.Test

class NotificationReminderTest {
    @Test fun dismissHidesTheReminderForThisOnlineSessionOnly() {
        var session = ReminderSession.Showing.dismiss()
        assertEquals(ReminderSession.Dismissed, session)
        for (status in listOf("AVAILABLE", null, "BUSY", "AVAILABLE")) {
            session = session.refresh(status, enabled = false)
            assertEquals(ReminderSession.Dismissed, session)
            assertFalse(session.visible(true, "one", false))
        }
        assertEquals(ReminderSession.Dismissed, session.refresh("AVAILABLE", enabled = true))
        session = session.refresh("OFFLINE", enabled = false)
        assertEquals(ReminderSession.Ready, session)
        assertTrue(session.visible(true, "one", false))
    }

    @Test fun enablingClearsAVisibleReminderAndDenialKeepsIt() {
        assertEquals(ReminderSession.Ready, ReminderSession.Showing.refresh("AVAILABLE", enabled = true))
        assertEquals(ReminderSession.Showing, ReminderSession.Showing.refresh("AVAILABLE", enabled = false))
        assertEquals(ReminderSession.Ready, ReminderSession.Showing.refresh("OFFLINE", false))
    }

    @Test fun dismissalDoesNotHideAnotherAccountOrTheNextOnlineSession() {
        val dismissed = ReminderSession.Showing.dismiss()
        assertFalse(dismissed.visible(true, "one", false))
        assertTrue(ReminderSession.Ready.visible(true, "two", false))
        assertTrue(dismissed.refresh("OFFLINE", false).visible(true, "one", false))
    }

    @Test fun visibilityRequiresOnlineAccountAndEitherSystemOrRiderNotificationsOff() {
        val session = ReminderSession.Ready
        assertFalse(session.visible(false, "one", false))
        assertFalse(session.visible(true, "", false))
        assertFalse(ReminderSession.Dismissed.visible(true, "one", false))
        for (access in RiderNotificationAccess.entries) {
            for (preference in listOf(true, false)) {
                assertEquals(!preference || access != RiderNotificationAccess.Granted,
                    session.visible(true, "one", riderNotificationSwitchOn(preference, access)))
            }
        }
    }
}
