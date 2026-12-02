package com.riders.rider

import com.riders.rider.core.network.ApiError
import com.riders.rider.core.network.ApiJson
import com.riders.rider.core.network.EcocashChargeResponse
import com.riders.rider.feature.wallet.domain.ECOCASH_AUTO_WINDOW_MS
import com.riders.rider.feature.wallet.domain.ECOCASH_LOOKUP_INTERVAL_MS
import com.riders.rider.feature.wallet.domain.EcocashAttemptView
import com.riders.rider.feature.wallet.domain.EcocashChargeRequest
import com.riders.rider.feature.wallet.domain.EcocashDraft
import com.riders.rider.feature.wallet.domain.EcocashFailureKind
import com.riders.rider.feature.wallet.domain.EcocashGateway
import com.riders.rider.feature.wallet.domain.EcocashOutcome
import com.riders.rider.feature.wallet.domain.EcocashPaymentSession
import com.riders.rider.feature.wallet.domain.EcocashPhase
import com.riders.rider.feature.wallet.domain.EcocashRecoveryStore
import com.riders.rider.feature.wallet.domain.EcocashServerPayment
import com.riders.rider.feature.wallet.domain.StoredEcocashAttempt
import com.riders.rider.feature.wallet.domain.authoritativeBalance
import com.riders.rider.feature.wallet.domain.mergeAttempts
import com.riders.rider.feature.wallet.domain.phaseFor
import com.riders.rider.feature.wallet.domain.visibleAttempts
import com.riders.rider.feature.wallet.domain.walletCreditConfirmed
import com.riders.rider.feature.wallet.presentation.ecocashCallFailure
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.async
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class EcocashPaymentTest {
    private val draft = EcocashDraft(currency = "USD", amount = "10.00", endUserId = "771234567")
    private val other = draft.copy(amount = "20.00")

    @Test
    fun repeatedConfirmationSendsOneChargeAndReusesTheKey() = runTest {
        val gate = CompletableDeferred<Unit>()
        val script = script()
        var entered = 0
        script.onCharge = {
            entered += 1
            gate.await()
            pending(it.key)
        }
        val session = session(script)
        val first = async { session.confirm(draft) }
        while (entered == 0) kotlinx.coroutines.yield()
        session.confirm(draft)
        assertEquals(1, entered)
        gate.complete(Unit)
        first.await()
        assertEquals(listOf("key-1"), script.charges)
        assertEquals(1, script.minted)
        assertEquals("4.00", authoritativeBalance("4.00", listOf(attempt("pay-1", "10.00", state = "credited"))))
    }

    @Test
    fun aLostChargeResponseKeepsTheOriginalKeyAndDoesNotChargeOnReopen() = runTest {
        val script = script()
        var accepted = false
        script.onCharge = {
            if (!accepted) {
                accepted = true
                script.providerCharges += it.key
                fail(EcocashFailureKind.SAME_KEY)
            } else {
                pending(it.key, replayed = true)
            }
        }
        val store = MemoryRecovery()
        val session = session(script, store)
        val lost = session.confirm(draft)
        assertEquals(EcocashPhase.RECOVERY, lost.phase)
        assertEquals("key-1", store.read()?.idempotencyKey)
        assertTrue(store.read()?.dispatched == true)
        assertNull(store.read()?.paymentId)
        val reopened = session(script, store)
        assertEquals(EcocashPhase.RECOVERY, reopened.open("USD").phase)
        reopened.check()
        assertEquals(listOf("key-1"), script.charges)
        assertEquals("key-1", store.read()?.idempotencyKey)
        assertNull(store.read()?.paymentId)
        reopened.retry()
        reopened.retry()
        assertEquals(listOf("key-1", "key-1"), script.charges)
        assertEquals(listOf("key-1"), script.providerCharges)
        assertEquals(1, script.minted)
        assertFalse(reopened.ui.toString().contains("771234567"))
    }

    @Test
    fun recoveryAttachesOnlyTheConfirmedPaymentAndKeepsTheKeyWhenItIsMissing() = runTest {
        val store = MemoryRecovery()
        val script = script { fail(EcocashFailureKind.SAME_KEY) }
        val session = session(script, store)
        session.confirm(draft)
        script.onRecover = { EcocashOutcome.Failed(EcocashFailureKind.NOT_FOUND, "Wallet top-up not found") }
        val missing = session(script, store).open("USD")
        assertEquals(EcocashPhase.RECOVERY, missing.phase)
        assertNull(store.read()?.paymentId)
        assertEquals("key-1", store.read()?.idempotencyKey)
        assertEquals(listOf("key-1"), script.charges)
        script.history = listOf(attempt("pay-1", "10.00", state = "pending"))
        script.onRecover = {
            EcocashOutcome.Ok(attempt("pay-1", "10.00"))
        }
        val found = session(script, store).open("USD")
        assertEquals(EcocashPhase.PENDING, found.phase)
        assertEquals("pay-1", store.read()?.paymentId)
        assertEquals(listOf("key-1"), script.charges)
        assertEquals(0, script.lookups)
    }

    @Test
    fun recoveryDoesNotAttachADifferentRequestOrChargeWhenInitiationIsDisabled() = runTest {
        val store = MemoryRecovery()
        val script = script { fail(EcocashFailureKind.SAME_KEY) }
        session(script, store).confirm(draft)
        script.onRecover = { EcocashOutcome.Failed(EcocashFailureKind.CONFLICT, "This idempotency key was already used") }
        val reopened = session(script, store, enabled = { false })
        val conflict = reopened.open("USD")
        assertEquals(EcocashPhase.RECOVERY, conflict.phase)
        assertNull(store.read()?.paymentId)
        assertFalse(conflict.canRetry)
        reopened.retry()
        reopened.confirm(draft)
        assertEquals(listOf("key-1"), script.charges)
        assertEquals(1, script.recoveries)
        assertEquals("key-1", store.read()?.idempotencyKey)
    }

    @Test
    fun aChangedPayloadDoesNotMintOrChargeAgain() = runTest {
        val script = script { pending(it.key) }
        val session = session(script)
        session.confirm(draft)
        val changed = session.confirm(other)
        assertEquals(EcocashPhase.RECOVERY, changed.phase)
        assertEquals(listOf("key-1"), script.charges)
        assertEquals(1, script.minted)
        assertEquals("10.00", session.open("USD").amount)
    }

    @Test
    fun anExistingPaymentIsNotTakenFromTheFirstHistoryRow() = runTest {
        val script = script { fail(EcocashFailureKind.CONFLICT) }
        script.history = listOf(
            attempt("01936b6a-7c8d-7000-8000-000000000002", "20.00"),
            attempt("01936b6a-7c8d-7000-8000-000000000003", "10.00"),
        )
        val session = session(script)
        val result = session.confirm(draft)
        assertEquals(EcocashPhase.RECOVERY, result.phase)
        assertEquals(0, script.lookups)
        assertEquals(listOf("key-1"), script.charges)
    }

    @Test
    fun aConflictDoesNotAdoptAPaymentWithTheSameAmount() = runTest {
        val store = MemoryRecovery()
        val script = script { fail(EcocashFailureKind.CONFLICT) }
        script.history = listOf(attempt("01936b6a-7c8d-7000-8000-000000000004", "10.00"))
        val session = session(script, store)
        val result = session.confirm(draft)
        assertEquals(EcocashPhase.RECOVERY, result.phase)
        assertEquals(0, script.lookups)
        assertEquals(listOf("key-1"), script.charges)
        assertNull(store.read()?.paymentId)
        assertEquals(0, script.refreshes)
    }

    @Test
    fun phoneApprovalAndVerifiedUncreditedPaymentsDoNotChangeTheWallet() = runTest {
        val script = script { pending(it.key, status = "PENDING") }
        val session = session(script)
        assertEquals(EcocashPhase.PENDING, session.confirm(draft).phase)
        assertEquals(0, script.refreshes)
        script.onLookup = { payment("VERIFIED") }
        script.history = listOf(attempt("pay-1", "10.00", state = "verified_awaiting_credit"))
        assertEquals(EcocashPhase.AWAITING_CREDIT, session.check().phase)
        assertEquals(0, script.refreshes)
        assertEquals("4.00", authoritativeBalance("4.00", script.history))
        assertFalse(walletCreditConfirmed("verified_awaiting_credit"))
    }

    @Test
    fun aCreditedHistoryRowRefreshesTheWalletAndAConflictDoesNot() = runTest {
        val script = script { payment("VERIFIED") }
        script.history = listOf(attempt("pay-1", "10.00", state = "credited"))
        val session = session(script)
        assertEquals(EcocashPhase.CREDITED, session.confirm(draft).phase)
        assertEquals(1, script.refreshes)
        val conflict = script()
        conflict.onCharge = { payment("REFUNDED") }
        conflict.history = listOf(attempt("pay-1", "10.00", state = "credited_conflict"))
        val conflicted = session(conflict)
        val conflictedResult = conflicted.confirm(draft)
        assertEquals(EcocashPhase.CONFLICT, conflictedResult.phase)
        assertTrue(conflictedResult.message.contains("support"))
        assertEquals(0, conflict.refreshes)
        assertTrue(walletCreditConfirmed("credited"))
        assertFalse(walletCreditConfirmed("pending"))
        assertFalse(walletCreditConfirmed("failed"))
        assertFalse(walletCreditConfirmed("verified_awaiting_credit"))
        assertFalse(walletCreditConfirmed("credited_conflict"))
    }

    @Test
    fun aFailedPaymentDoesNotCreditOrMintAnotherKey() = runTest {
        val script = script { payment("FAILED") }
        script.history = listOf(attempt("pay-1", "10.00", state = "failed"))
        val session = session(script)
        assertEquals(EcocashPhase.FAILED, session.confirm(draft).phase)
        session.confirm(draft)
        assertEquals(listOf("key-1"), script.charges)
        assertEquals(0, script.refreshes)
    }

    @Test
    fun zigAndADisabledGateNeverCharge() = runTest {
        val script = script { pending(it.key) }
        val enabled = session(script)
        assertEquals(EcocashPhase.BLOCKED, enabled.confirm(draft.copy(currency = "ZWG")).phase)
        val disabled = session(script, enabled = { false })
        assertEquals(EcocashPhase.IDLE, disabled.open("USD").phase)
        assertEquals(EcocashPhase.BLOCKED, disabled.confirm(draft).phase)
        assertTrue(script.charges.isEmpty())
        assertEquals(0, script.minted)
    }

    @Test
    fun logoutAndAccountSwitchKeepTheOriginalRecoveryRecord() = runTest {
        val script = script { pending(it.key) }
        val store = MemoryRecovery()
        val session = session(script, store)
        session.confirm(draft)
        val saved = store.read()
        store.account = null
        assertNull(store.read())
        assertEquals(saved, store.retained["account:a"])
        store.account = "account:b"
        val otherSession = session(script(), store)
        assertEquals(EcocashPhase.IDLE, otherSession.open("USD").phase)
        assertEquals(saved, store.retained["account:a"])
        assertNull(store.read())
        store.account = "account:a"
        assertEquals("key-1", store.read()?.idempotencyKey)
    }

    @Test
    fun automaticLookupStopsInTheBackgroundAfterFifteenMinutesAndWhenDefinitive() = runTest {
        var clock = 1_000L
        val script = script { pending(it.key) }
        val session = session(script, now = { clock })
        session.confirm(draft)
        session.watch(false)
        session.poll()
        assertEquals(0, script.lookups)
        session.watch(true)
        session.poll()
        assertEquals(1, script.lookups)
        session.poll()
        assertEquals(1, script.lookups)
        clock += ECOCASH_LOOKUP_INTERVAL_MS
        session.poll()
        assertEquals(2, script.lookups)
        clock = 1_000L + ECOCASH_AUTO_WINDOW_MS
        session.poll()
        assertEquals(2, script.lookups)
        session.check()
        assertEquals(3, script.lookups)
        script.onLookup = { payment("EXPIRED") }
        session.check()
        assertEquals(EcocashPhase.PENDING, session.ui.phase)
        clock += ECOCASH_LOOKUP_INTERVAL_MS
        session.poll()
        assertEquals(4, script.lookups)
        session.check()
        assertEquals(5, script.lookups)
    }

    @Test
    fun overlappingLookupsDoNotRunTogether() = runTest {
        val gate = CompletableDeferred<Unit>()
        val script = script { pending(it.key) }
        val session = session(script)
        session.confirm(draft)
        session.watch(true)
        script.onLookup = {
            gate.await()
            pending("key-1")
        }
        val first = async { session.poll() }
        while (script.lookups == 0) kotlinx.coroutines.yield()
        session.poll()
        assertEquals(1, script.lookups)
        gate.complete(Unit)
        first.await()
    }

    @Test
    fun aNetworkFailureThenRecoveryUsesTheSamePayment() = runTest {
        val script = script { pending(it.key) }
        val session = session(script)
        session.confirm(draft)
        val paymentId = script.charges.single()
        script.onLookup = { fail(EcocashFailureKind.SAME_KEY) }
        assertEquals(EcocashPhase.PENDING, session.check().phase)
        script.onLookup = { pending(paymentId) }
        assertEquals(EcocashPhase.PENDING, session.check().phase)
        assertEquals(listOf("key-1"), script.charges)
    }

    @Test
    fun unknownStatesStayUnresolvedAndAttemptsStayOutOfTheOtherCurrency() {
        assertEquals(EcocashFailureKind.SAME_KEY, ecocashCallFailure(ApiError.Timeout).kind)
        assertEquals(EcocashFailureKind.SAME_KEY, ecocashCallFailure(ApiError.Network).kind)
        assertEquals(EcocashFailureKind.CONFLICT, ecocashCallFailure(ApiError.Conflict("A wallet top-up is already in progress")).kind)
        assertEquals(EcocashPhase.AWAITING_CREDIT, phaseFor("VERIFIED", null))
        assertEquals(EcocashPhase.PENDING, phaseFor("PENDING", null))
        assertEquals(EcocashPhase.RECOVERY, phaseFor("PROCESSING", null))
        assertEquals(EcocashPhase.RECOVERY, phaseFor("VERIFIED", "settled"))
        assertEquals(EcocashPhase.RECOVERY, phaseFor("PENDING", "processing"))
        val usd = attempt("usd", "10.00")
        val zig = attempt("zig", "10.00").copy(currency = "ZWG")
        assertEquals(listOf(usd), visibleAttempts("USD", listOf(zig, usd)))
        assertEquals(emptyList<EcocashAttemptView>(), visibleAttempts("ZWG", listOf(zig, usd)))
        assertEquals(listOf(usd), mergeAttempts(emptyList(), visibleAttempts("USD", listOf(usd, usd))))
        assertFalse(draft.toString().contains("771234567"))
        assertFalse(EcocashChargeRequest("key-1", "10.00", "USD", "771234567").toString().contains("771234567"))
        assertFalse(EcocashChargeRequest("key-1", "10.00", "USD", "771234567").toString().contains("key-1"))
        val decoded = ApiJson.decodeFromString<EcocashChargeResponse>(
            """{"paymentId":"pay-1","status":"PENDING","amount":"10.00","currency":"USD","payerMsisdn":"771000999","clientCorrelator":"secretcorrelator","referenceCode":"RDR1","providerReference":"providersecret","replayed":false,"credited":true}""",
        )
        val public = decoded.toString()
        assertFalse(public.contains("771000999"))
        assertFalse(public.contains("secretcorrelator"))
        assertFalse(public.contains("providersecret"))
        assertEquals("PENDING", decoded.status)
    }

    @Test
    fun anUnknownProviderStatusDoesNotRefreshTheWallet() = runTest {
        val script = script { payment("PROCESSING") }
        val session = session(script)
        assertEquals(EcocashPhase.RECOVERY, session.confirm(draft).phase)
        assertEquals(0, script.refreshes)
        assertEquals("4.00", authoritativeBalance("4.00", script.history))
    }

    @Test
    fun anAccountChangeDuringTheChargeHidesThePreviousPayment() = runTest {
        val gate = CompletableDeferred<Unit>()
        val script = script()
        script.onCharge = {
            gate.await()
            pending(it.key)
        }
        val store = MemoryRecovery()
        val session = session(script, store)
        val running = async { session.confirm(draft) }
        while (script.charges.isEmpty()) kotlinx.coroutines.yield()
        store.account = "account:b"
        session.clearMemory()
        gate.complete(Unit)
        running.await()
        assertNull(session.ui.referenceCode)
        assertNull(session.ui.maskedPhone)
        assertFalse(session.ui.toString().contains("RDR"))
        assertFalse(session.ui.toString().contains("771234567"))
        assertNull(store.read())
        assertEquals("key-1", store.retained["account:a"]?.idempotencyKey)
        assertNull(store.retained["account:a"]?.paymentId)
    }

    @Test
    fun aDisabledGateDoesNotSendASavedChargeAgain() = runTest {
        val script = script { fail(EcocashFailureKind.SAME_KEY) }
        val store = MemoryRecovery()
        session(script, store).confirm(draft)
        val disabled = session(script, store, enabled = { false })
        disabled.check()
        disabled.confirm(draft)
        disabled.poll()
        assertEquals(listOf("key-1"), script.charges)
        assertEquals(0, script.lookups)
    }

    private fun session(
        script: Script,
        store: MemoryRecovery = MemoryRecovery(),
        now: () -> Long = { 1_000L },
        enabled: () -> Boolean = { true },
    ): EcocashPaymentSession {
        return EcocashPaymentSession(store, script, now, { script.minted += 1; "key-${script.minted}" }, enabled)
    }

    private fun script(charge: suspend (EcocashChargeRequest) -> EcocashOutcome<EcocashServerPayment> = { pending(it.key) }): Script {
        val script = Script()
        script.onCharge = charge
        return script
    }

    private fun pending(key: String, status: String = "PENDING", replayed: Boolean = false) = payment(status, replayed)

    private fun payment(status: String, replayed: Boolean = false) = EcocashOutcome.Ok(
        EcocashServerPayment("pay-1", status, "10.00", "USD", "RDR1", replayed),
    )

    private fun fail(kind: EcocashFailureKind) = EcocashOutcome.Failed(kind, "unavailable")

    private fun attempt(id: String, amount: String, state: String = "pending") = EcocashAttemptView(
        paymentId = id,
        state = state,
        amount = amount,
        currency = "USD",
        createdAt = "2026-12-02T12:00:00.000000Z",
        referenceCode = "RDR1",
    )

    private class MemoryRecovery : EcocashRecoveryStore {
        var account: String? = "account:a"
        val retained = linkedMapOf<String, StoredEcocashAttempt>()
        override suspend fun currentAccount(): String? = account
        override suspend fun read(): StoredEcocashAttempt? = account?.let { retained[it] }
        override suspend fun save(record: StoredEcocashAttempt) {
            val current = account ?: error("signed out")
            check(record.accountId == current)
            retained[current] = record
        }
        override suspend fun discardCurrent() {
            account?.let { retained.remove(it) }
        }
    }

    private class Script : EcocashGateway {
        val charges = mutableListOf<String>()
        val providerCharges = mutableListOf<String>()
        var lookups = 0
        var recoveries = 0
        var refreshes = 0
        var minted = 0
        var history: List<EcocashAttemptView> = emptyList()
        var onCharge: suspend (EcocashChargeRequest) -> EcocashOutcome<EcocashServerPayment> = { pendingOutcome() }
        var onRecover: suspend (EcocashChargeRequest) -> EcocashOutcome<EcocashAttemptView> = {
            EcocashOutcome.Failed(EcocashFailureKind.NOT_FOUND, "Wallet top-up not found")
        }
        var onLookup: suspend () -> EcocashOutcome<EcocashServerPayment> = { pendingOutcome() }
        override suspend fun charge(request: EcocashChargeRequest): EcocashOutcome<EcocashServerPayment> {
            charges += request.key
            return onCharge(request)
        }
        override suspend fun recover(request: EcocashChargeRequest): EcocashOutcome<EcocashAttemptView> {
            recoveries += 1
            return onRecover(request)
        }
        override suspend fun lookup(paymentId: String): EcocashOutcome<EcocashServerPayment> {
            lookups += 1
            return onLookup()
        }
        override suspend fun attempts(): EcocashOutcome<List<EcocashAttemptView>> = EcocashOutcome.Ok(history)
        override suspend fun refreshWallet() {
            refreshes += 1
        }
        private fun pendingOutcome() = EcocashOutcome.Ok(EcocashServerPayment("pay-1", "PENDING", "10.00", "USD", "RDR1", false))
    }
}
