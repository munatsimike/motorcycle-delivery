package com.riders.rider.feature.auth.domain

import com.riders.rider.core.session.SessionStore

object DeviceReplacementNotice {
    const val MESSAGE = "Your account was signed in on another device. Please sign in again to continue."

    const val EXPIRED_MESSAGE = "Your session has expired. Please sign in again."
    const val RECOVERY_MESSAGE = "Your session could not be restored. Please sign in again."

    @Volatile
    private var pending: String? = null

    fun remember() {
        pending = MESSAGE
    }

    fun rememberExpired() { pending = EXPIRED_MESSAGE }

    fun rememberRecovery() { pending = RECOVERY_MESSAGE }

    fun peek(): String? = pending

    fun clear() {
        pending = null
    }
}

fun signedOutStart(notice: String?): String {
    return if (notice.isNullOrBlank()) "welcome" else "sign-in"
}

fun showsSignedOutDialog(notice: String?): Boolean {
    return notice == DeviceReplacementNotice.MESSAGE
}

fun resumedAssignmentId(assignmentIds: List<String>): String? = assignmentIds.firstOrNull()

/** Only an unsafe refresh outcome requires this local sign-out. Do not retry its token. */
internal fun recoverUncertainSession(sessions: SessionStore): Boolean = synchronized(sessions) {
    val current = sessions.snapshot()
    if (current.session == null || !sessions.refreshUncertain.value) return@synchronized false
    DeviceReplacementNotice.rememberRecovery()
    sessions.clearIfCurrent(current.identity)
}

internal fun isSessionSignInNotice(notice: String?): Boolean =
    notice == DeviceReplacementNotice.EXPIRED_MESSAGE || notice == DeviceReplacementNotice.RECOVERY_MESSAGE
