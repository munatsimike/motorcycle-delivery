package com.riders.rider

import com.riders.rider.core.session.AuthSession
import com.riders.rider.core.session.MemorySessionStore
import com.riders.rider.feature.auth.domain.DeviceReplacementNotice
import com.riders.rider.feature.auth.domain.isSessionSignInNotice
import com.riders.rider.feature.auth.domain.recoverUncertainSession
import com.riders.rider.feature.auth.domain.showsSignedOutDialog
import com.riders.rider.feature.auth.domain.signedOutStart
import org.junit.After
import org.junit.Before
import org.junit.Test
import org.junit.Assert.*

class SessionReauthenticationTest {
    private val original = AuthSession("access", "refresh", "soon", "later")

    @Before fun resetNotice() = DeviceReplacementNotice.clear()
    @After fun clearNotice() = DeviceReplacementNotice.clear()

    @Test fun uncertainSessionIsClearedAndRedirectsToSignIn() {
        val store = MemorySessionStore(original)
        val owner = store.identity.value
        store.markRefreshUncertain()
        assertTrue(recoverUncertainSession(store))
        assertNull(store.read())
        assertFalse(store.refreshUncertain.value)
        assertNotEquals(owner, store.identity.value)
        val notice = DeviceReplacementNotice.peek()
        assertEquals(DeviceReplacementNotice.RECOVERY_MESSAGE, notice)
        assertEquals("sign-in", signedOutStart(notice))
        assertTrue(isSessionSignInNotice(notice))
        assertFalse(showsSignedOutDialog(notice))
    }

    @Test fun repeatedRecoveryDoesNotClearAnotherIdentity() {
        val store = MemorySessionStore(original)
        store.markRefreshUncertain()
        assertTrue(recoverUncertainSession(store))
        val identity = store.identity.value
        assertFalse(recoverUncertainSession(store))
        assertEquals(identity, store.identity.value)
    }

    @Test fun healthySessionIsNotCleared() {
        val store = MemorySessionStore(original)
        assertFalse(recoverUncertainSession(store))
        assertEquals(original, store.read())
        assertNull(DeviceReplacementNotice.peek())
    }

    @Test fun aNewLoginAfterAnUnsafeRefreshIsNotCleared() {
        val store = MemorySessionStore(original)
        store.markRefreshUncertain()
        val replacement = original.copy(accessToken = "new-access", refreshToken = "new-refresh")
        assertTrue(store.write(replacement))
        assertFalse(recoverUncertainSession(store))
        assertEquals(replacement, store.read())
        assertNull(DeviceReplacementNotice.peek())
    }

    @Test fun expiryRedirectAndDeviceReplacementStayDistinct() {
        DeviceReplacementNotice.rememberExpired()
        val expired = DeviceReplacementNotice.peek()
        assertEquals("sign-in", signedOutStart(expired))
        assertTrue(isSessionSignInNotice(expired))
        assertFalse(showsSignedOutDialog(expired))
        DeviceReplacementNotice.remember()
        val replaced = DeviceReplacementNotice.peek()
        assertTrue(showsSignedOutDialog(replaced))
        assertFalse(isSessionSignInNotice(replaced))
        assertFalse(isSessionSignInNotice("Sign in to your existing account"))
        assertEquals("welcome", signedOutStart(null))
    }
}
