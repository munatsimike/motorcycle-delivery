package com.riders.rider

import com.riders.rider.core.session.AuthSession
import com.riders.rider.core.session.MemorySessionStore
import com.riders.rider.feature.availability.SharedFix
import com.riders.rider.feature.availability.domain.GpsFix
import com.riders.rider.feature.delivery.domain.CommittedParcel
import com.riders.rider.feature.home.ReceivingAlignment
import com.riders.rider.feature.home.ReceivingRecovery
import com.riders.rider.feature.home.ReceivingTarget
import com.riders.rider.feature.home.RecoveryResult
import com.riders.rider.feature.home.QUIET_RETRY_MS
import com.riders.rider.feature.home.homeShift
import com.riders.rider.feature.home.presentsReceiving
import com.riders.rider.feature.home.reminderOnline
import com.riders.rider.feature.onboarding.domain.riderReadiness
import com.riders.rider.feature.home.recoveryTarget
import com.riders.rider.feature.onboarding.domain.RiderOnboarding
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class ReceivingRecoveryTest {
    @Test
    fun aGpsMissRetriesOnceAUsableFixArrives() = runTest {
        val harness = Harness(backgroundScope)
        harness.results.add(RecoveryResult.MissingLocation)
        harness.results.add(RecoveryResult.Updated)
        harness.recovery.reconcile(harness.target(ReceivingAlignment.Enable))
        runCurrent()
        assertEquals(1, harness.attempts)
        harness.publishFix(1_000L)
        runCurrent()
        assertEquals(2, harness.attempts)
        assertEquals(1, harness.updates)
    }

    @Test
    fun persistentGpsFailureStopsAfterTheBoundedWaits() = runTest {
        val harness = Harness(backgroundScope)
        repeat(5) { harness.results.add(RecoveryResult.MissingLocation) }
        harness.recovery.reconcile(harness.target(ReceivingAlignment.Enable))
        advanceTimeBy(5_000 + 15_000 + 30_000)
        runCurrent()
        assertEquals(4, harness.attempts)
        assertEquals(0, harness.updates)
        advanceTimeBy(QUIET_RETRY_MS - 1)
        runCurrent()
        assertEquals(4, harness.attempts)
        harness.publishFix(1_000L)
        runCurrent()
        assertEquals(5, harness.attempts)
        harness.publishFix(1_000L)
        runCurrent()
        assertEquals(5, harness.attempts)
    }

    @Test
    fun quietRetryRunsOnceThenWaitsForANewerFix() = runTest {
        val harness = Harness(backgroundScope)
        repeat(6) { harness.results.add(RecoveryResult.MissingLocation) }
        harness.recovery.reconcile(harness.target(ReceivingAlignment.Enable))
        advanceTimeBy(5_000 + 15_000 + 30_000 + QUIET_RETRY_MS)
        runCurrent()
        assertEquals(5, harness.attempts)
        advanceTimeBy(QUIET_RETRY_MS)
        runCurrent()
        assertEquals(5, harness.attempts)
        harness.publishFix(1_000L)
        runCurrent()
        assertEquals(6, harness.attempts)
    }

    @Test
    fun retriesFollowTheFiveFifteenAndThirtySecondDelays() = runTest {
        val harness = Harness(backgroundScope)
        repeat(4) { harness.results.add(RecoveryResult.MissingLocation) }
        harness.recovery.reconcile(harness.target(ReceivingAlignment.Enable))
        runCurrent()
        assertEquals(1, harness.attempts)
        advanceTimeBy(4_999)
        runCurrent()
        assertEquals(1, harness.attempts)
        advanceTimeBy(1)
        runCurrent()
        assertEquals(2, harness.attempts)
        advanceTimeBy(15_000)
        runCurrent()
        assertEquals(3, harness.attempts)
        advanceTimeBy(29_999)
        runCurrent()
        assertEquals(3, harness.attempts)
        advanceTimeBy(1)
        runCurrent()
        assertEquals(4, harness.attempts)
    }

    @Test
    fun aTerminalFailureRetriesOnTheNextDashboardLoadOnly() = runTest {
        val harness = Harness(backgroundScope)
        harness.results.add(RecoveryResult.Stop)
        harness.results.add(RecoveryResult.Stop)
        val target = harness.target(ReceivingAlignment.Enable)
        harness.recovery.reconcile(target)
        runCurrent()
        assertEquals(1, harness.attempts)
        harness.recovery.reconcile(target)
        runCurrent()
        assertEquals(2, harness.attempts)
        advanceTimeBy(QUIET_RETRY_MS)
        runCurrent()
        assertEquals(2, harness.attempts)
    }

    @Test
    fun manualOfflineDuringRecoveryDropsALateSuccess() = runTest {
        val harness = Harness(backgroundScope)
        val gate = CompletableDeferred<RecoveryResult>()
        harness.attempt = { gate.await() }
        harness.recovery.reconcile(harness.target(ReceivingAlignment.Enable))
        runCurrent()
        harness.offline.value = harness.owner
        runCurrent()
        gate.complete(RecoveryResult.Updated)
        runCurrent()
        assertEquals(0, harness.updates)
        harness.attempt = { harness.results.removeFirst() }
        harness.results.add(RecoveryResult.Updated)
        harness.recovery.reconcile(harness.target(ReceivingAlignment.Enable))
        runCurrent()
        assertEquals(0, harness.updates)
    }

    @Test
    fun accountSwitchCancelsThePendingAttempt() = runTest {
        val harness = Harness(backgroundScope)
        val gate = CompletableDeferred<RecoveryResult>()
        harness.attempt = { gate.await() }
        harness.recovery.reconcile(harness.target(ReceivingAlignment.ReleaseBusy))
        runCurrent()
        harness.sessions.clear()
        runCurrent()
        gate.complete(RecoveryResult.Updated)
        runCurrent()
        assertEquals(0, harness.updates)
        val next = Harness(backgroundScope)
        next.results.add(RecoveryResult.Updated)
        next.recovery.reconcile(ReceivingTarget(harness.owner, ReceivingAlignment.Enable))
        runCurrent()
        assertEquals(0, next.attempts)
    }

    @Test
    fun aSecondReconcileDoesNotStartAnotherAttempt() = runTest {
        val harness = Harness(backgroundScope)
        val gate = CompletableDeferred<RecoveryResult>()
        harness.attempt = { gate.await() }
        val target = harness.target(ReceivingAlignment.Enable)
        harness.recovery.reconcile(target)
        runCurrent()
        harness.recovery.reconcile(target)
        runCurrent()
        assertEquals(1, harness.attempts)
        gate.complete(RecoveryResult.Stop)
        runCurrent()
        assertEquals(0, harness.updates)
    }

    @Test
    fun aSuccessfulAttemptIsNotRepeatedForTheSameTarget() = runTest {
        val harness = Harness(backgroundScope)
        harness.results.add(RecoveryResult.Updated)
        harness.results.add(RecoveryResult.Updated)
        val target = harness.target(ReceivingAlignment.Enable)
        harness.recovery.reconcile(target)
        runCurrent()
        harness.recovery.reconcile(target)
        runCurrent()
        assertEquals(1, harness.attempts)
        assertEquals(1, harness.updates)
    }

    @Test
    fun severalPricedDeliveriesCanRecoverButAGenuineBusyAssignmentCannot() {
        val owner = "rider"
        val ready = approved("BUSY", receiving = false)
        assertEquals(
            ReceivingTarget(owner, ReceivingAlignment.ReleaseBusy),
            recoveryTarget(owner, ready, listOf(parcel("a", "FLEXIBLE", "3.00"), parcel("b", "EXPRESS", "4.00"))),
        )
        assertNull(recoveryTarget(owner, ready, listOf(parcel("a", "FLEXIBLE", "3.00"), parcel("b", "LEGACY", "4.00"))))
        assertNull(recoveryTarget(owner, ready, listOf(parcel("a", "FLEXIBLE", "  "))))
        assertNull(recoveryTarget(owner, ready, null))
        assertNull(recoveryTarget(owner, approved("OFFLINE", receiving = false), emptyList()))
        assertEquals(
            ReceivingTarget(owner, ReceivingAlignment.Enable),
            recoveryTarget(owner, approved("AVAILABLE", receiving = false), emptyList()),
        )
    }

    @Test
    fun disabledReceivingIsNotShownAsOnlineAndReceiving() {
        val paused = riderReadiness(approved("AVAILABLE", receiving = false))
        assertEquals("Offline", paused.availabilityLabel)
        assertEquals("Delivery requests are paused.", paused.message)
        assertFalse(presentsReceiving(paused.availabilityLabel, false))
        val shift = homeShift("AVAILABLE", canAcceptDeliveries = false, active = null)
        assertTrue(shift.showGoOffline)
        assertFalse(shift.showGoOnline)
        assertFalse(reminderOnline(shift.showGoOffline, receiving = false))
        assertTrue(reminderOnline(shift.showGoOffline, receiving = true))
        assertTrue(reminderOnline(shift.showGoOffline, receiving = null))
    }

    private fun approved(availability: String, receiving: Boolean) = RiderOnboarding(
        licenceVerificationStatus = "VERIFIED",
        approvalStatus = "APPROVED",
        availability = availability,
        licenceNumber = null,
        licenceClass = null,
        rejectionReason = null,
        verifiedMotorcycleCount = 1,
        activeVerifiedMotorcycle = true,
        receiving = receiving,
    )

    private fun parcel(id: String, serviceClass: String, price: String) = CommittedParcel(
        deliveryId = id,
        assignmentId = id,
        status = "RIDER_ASSIGNED",
        serviceClass = serviceClass,
        agreedPrice = price,
    )

    private class Harness(scope: CoroutineScope) {
        val sessions = MemorySessionStore(AuthSession("access", "refresh", "soon", "later"))
        val owner = sessions.identity.value
        val offline = MutableStateFlow<String?>(null)
        val fixes = MutableStateFlow<SharedFix?>(null)
        val results = ArrayDeque<RecoveryResult>()
        var attempts = 0
        var updates = 0
        var body: suspend (ReceivingTarget) -> RecoveryResult = { results.removeFirst() }
        var attempt: suspend (ReceivingTarget) -> RecoveryResult
            get() = body
            set(value) { body = value }
        val recovery = ReceivingRecovery(
            scope = scope,
            sessions = sessions,
            offlineOwner = offline,
            fixes = fixes,
            attempt = {
                attempts += 1
                body(it)
            },
            onLocationFailure = {},
            onUpdated = { updates += 1 },
            now = { 1_000L },
        )

        fun target(action: ReceivingAlignment) = ReceivingTarget(owner, action)

        fun publishFix(atMillis: Long) {
            fixes.value = SharedFix(GpsFix(latitude = -17.8, longitude = 31.05, accuracyMetres = 12f), atMillis)
        }
    }
}
