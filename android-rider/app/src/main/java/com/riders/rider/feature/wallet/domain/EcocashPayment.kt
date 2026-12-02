package com.riders.rider.feature.wallet.domain

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.sync.Mutex

const val ECOCASH_LOOKUP_INTERVAL_MS = 15_000L
const val ECOCASH_AUTO_WINDOW_MS = 15 * 60 * 1000L

enum class EcocashPhase {
    IDLE,
    RESUME,
    WORKING,
    PENDING,
    RECOVERY,
    AWAITING_CREDIT,
    CREDITED,
    FAILED,
    CONFLICT,
    BLOCKED,
}

enum class EcocashFailureKind {
    SAME_KEY,
    NOT_FOUND,
    CONFLICT,
    VALIDATION,
    UNAVAILABLE,
}

data class EcocashDraft(
    val currency: String,
    val amount: String,
    val endUserId: String,
) {
    override fun toString(): String = "EcocashDraft(currency=$currency, amount=$amount)"
}

data class EcocashChargeRequest(
    val key: String,
    val amount: String,
    val currency: String,
    val endUserId: String,
) {
    override fun toString(): String = "EcocashChargeRequest(amount=$amount, currency=$currency)"
}

data class EcocashServerPayment(
    val paymentId: String,
    val status: String,
    val amount: String,
    val currency: String,
    val referenceCode: String,
    val replayed: Boolean,
) {
    override fun toString(): String {
        return "EcocashServerPayment(paymentId=$paymentId, status=$status, amount=$amount, currency=$currency, replayed=$replayed)"
    }
}

data class EcocashAttemptView(
    val paymentId: String,
    val state: String,
    val amount: String,
    val currency: String,
    val createdAt: String,
    val referenceCode: String?,
)

data class StoredEcocashAttempt(
    val accountId: String,
    val idempotencyKey: String,
    val amount: String,
    val currency: String,
    val endUserId: String,
    val paymentId: String? = null,
    val referenceCode: String? = null,
    val serverStatus: String? = null,
    val startedAtMs: Long,
    val dispatched: Boolean = false,
) {
    override fun toString(): String {
        return "StoredEcocashAttempt(paymentId=$paymentId, amount=$amount, currency=$currency, status=$serverStatus, dispatched=$dispatched)"
    }
}

data class EcocashPaymentUi(
    val phase: EcocashPhase = EcocashPhase.IDLE,
    val amount: String? = null,
    val maskedPhone: String? = null,
    val referenceCode: String? = null,
    val message: String = "",
    val manualCheck: Boolean = false,
    val canRetry: Boolean = false,
    val busy: Boolean = false,
) {
    override fun toString(): String {
        return "EcocashPaymentUi(phase=$phase, amount=$amount, referenceCode=$referenceCode, manualCheck=$manualCheck, busy=$busy)"
    }
}

sealed interface EcocashOutcome<out T> {
    data class Ok<T>(val value: T) : EcocashOutcome<T>
    data class Failed(val kind: EcocashFailureKind, val message: String) : EcocashOutcome<Nothing>
}

interface EcocashGateway {
    suspend fun charge(request: EcocashChargeRequest): EcocashOutcome<EcocashServerPayment>
    suspend fun recover(request: EcocashChargeRequest): EcocashOutcome<EcocashAttemptView>
    suspend fun lookup(paymentId: String): EcocashOutcome<EcocashServerPayment>
    suspend fun attempts(): EcocashOutcome<List<EcocashAttemptView>>
    suspend fun refreshWallet()
}

interface EcocashRecoveryStore {
    suspend fun currentAccount(): String?
    suspend fun read(): StoredEcocashAttempt?
    suspend fun save(record: StoredEcocashAttempt)
    suspend fun discardCurrent()
}

fun walletCreditConfirmed(historyState: String?): Boolean = historyState == "credited"

fun authoritativeBalance(balance: String, attempts: List<EcocashAttemptView>): String = balance

fun ecocashAttemptTitle(state: String): String = when (state) {
    "pending" -> "Pending"
    "failed" -> "Failed"
    "verified_awaiting_credit" -> "Awaiting credit"
    "credited" -> "Credited"
    "credited_conflict" -> "Needs support"
    else -> "Top-up"
}

fun manualAttemptCheck(state: String): Boolean = state == "pending"

fun topUpsFollowCurrency(currency: String): Boolean = currency == "USD"

fun mergeAttempts(existing: List<EcocashAttemptView>, incoming: List<EcocashAttemptView>): List<EcocashAttemptView> {
    val seen = existing.map { it.paymentId }.toMutableSet()
    return existing + incoming.filter { seen.add(it.paymentId) }
}

fun visibleAttempts(currency: String, attempts: List<EcocashAttemptView>): List<EcocashAttemptView> {
    if (!topUpsFollowCurrency(currency)) return emptyList()
    return attempts.filter { it.currency == currency }
}

fun automaticLookupEligible(record: StoredEcocashAttempt, nowMs: Long): Boolean {
    if (record.paymentId == null) return false
    if (nowMs - record.startedAtMs >= ECOCASH_AUTO_WINDOW_MS) return false
    val status = record.serverStatus
    return status == null || status == "PENDING" || status == "UNRESOLVED"
}

fun manualLookupEligible(record: StoredEcocashAttempt): Boolean {
    if (record.paymentId == null) return record.dispatched
    return when (record.serverStatus) {
        "FAILED", "VERIFIED", "REFUNDED", "REVERSED" -> false
        else -> true
    }
}

fun phaseFor(status: String, historyState: String?): EcocashPhase {
    when (historyState) {
        null -> Unit
        "credited" -> return EcocashPhase.CREDITED
        "credited_conflict" -> return EcocashPhase.CONFLICT
        "verified_awaiting_credit" -> return EcocashPhase.AWAITING_CREDIT
        "failed" -> return EcocashPhase.FAILED
        "pending" -> return EcocashPhase.PENDING
        else -> return EcocashPhase.RECOVERY
    }
    return when (status) {
        "FAILED" -> EcocashPhase.FAILED
        "VERIFIED" -> EcocashPhase.AWAITING_CREDIT
        "PENDING", "UNRESOLVED", "EXPIRED" -> EcocashPhase.PENDING
        else -> EcocashPhase.RECOVERY
    }
}

class EcocashPaymentSession(
    private val store: EcocashRecoveryStore,
    private val gateway: EcocashGateway,
    private val now: () -> Long,
    private val newKey: () -> String,
    private val initiationEnabled: () -> Boolean,
) {
    private val lock = Mutex()
    private var lookupRunning = false
    private var nextLookupAt = 0L
    private var latest: StoredEcocashAttempt? = null
    private var epoch = 0
    var foreground = false
        private set
    var ui = EcocashPaymentUi()
        private set

    fun watch(visible: Boolean) {
        foreground = visible
    }

    fun clearMemory() {
        epoch += 1
        foreground = false
        lookupRunning = false
        latest = null
        ui = EcocashPaymentUi()
    }

    fun delayUntilNextPoll(): Long? {
        if (!foreground) return null
        val record = latest ?: return null
        if (!automaticLookupEligible(record, now())) return null
        return (nextLookupAt - now()).coerceAtLeast(0L)
    }

    suspend fun open(currency: String): EcocashPaymentUi {
        val captured = epoch
        if (currency != "USD") {
            return assign(captured, blocked(zigTopUpNotice("0.00")))
        }
        val record = store.read()
        if (captured != epoch) return ui
        latest = record
        if (record == null) return assign(captured, EcocashPaymentUi())
        if (record.paymentId == null && record.dispatched) {
            if (!lock.tryLock()) return ui
            try {
                if (captured != epoch) return ui
                return recoverSaved(captured, record)
            } finally {
                lock.unlock()
            }
        }
        return assign(captured, present(record, classifyWithoutNetwork(record)))
    }

    suspend fun confirm(draft: EcocashDraft): EcocashPaymentUi {
        if (!lock.tryLock()) return ui
        val captured = epoch
        try {
            if (!initiationEnabled()) return assign(captured, blocked("EcoCash top-up is not available yet."))
            if (draft.currency != "USD") return assign(captured, blocked("ZiG EcoCash is not available yet."))
            val account = store.currentAccount() ?: return assign(captured, blocked("Sign in again before topping up."))
            val existing = store.read()
            if (existing != null && existing.accountId != account) {
                return assign(captured, recoveryUi("This payment could not be matched to this account. No new payment was sent."))
            }
            if (existing != null && !sameBody(existing, draft)) {
                return assign(captured, recoveryUi("A different top-up is already saved. No new payment was sent."))
            }
            val record = existing ?: remember(captured, account, draft) ?: return assign(captured, recoveryUi("The payment could not be saved. No payment was sent."))
            if (record.paymentId != null) return lookup(captured, record)
            val dispatched = record.copy(dispatched = true)
            if (!persist(captured, dispatched)) return assign(captured, recoveryUi("The payment could not be saved. No payment was sent."))
            return post(captured, dispatched)
        } finally {
            lock.unlock()
        }
    }

    suspend fun check(): EcocashPaymentUi {
        if (!lock.tryLock()) return ui
        val captured = epoch
        try {
            val record = store.read() ?: return ui
            if (record.paymentId != null) {
                if (!manualLookupEligible(record)) return ui
                return lookup(captured, record)
            }
            if (record.dispatched) return recoverSaved(captured, record)
            if (!initiationEnabled()) return ui
            return post(captured, record)
        } finally {
            lock.unlock()
        }
    }

    suspend fun retry(): EcocashPaymentUi {
        if (!initiationEnabled()) return ui
        if (!lock.tryLock()) return ui
        val captured = epoch
        try {
            val record = store.read() ?: return ui
            if (record.paymentId != null) {
                if (!manualLookupEligible(record)) return ui
                return lookup(captured, record)
            }
            val dispatched = record.copy(dispatched = true)
            if (!persist(captured, dispatched)) {
                return assign(captured, recoveryUi("The payment could not be saved. No payment was sent."))
            }
            return post(captured, dispatched)
        } finally {
            lock.unlock()
        }
    }

    suspend fun poll() {
        if (!foreground || lookupRunning) return
        val captured = epoch
        val record = store.read() ?: return
        if (!automaticLookupEligible(record, now())) return
        if (now() < nextLookupAt) return
        if (!lock.tryLock()) return
        try {
            if (captured != epoch) return
            lookup(captured, record)
        } finally {
            lock.unlock()
        }
    }

    private suspend fun post(captured: Int, record: StoredEcocashAttempt): EcocashPaymentUi {
        if (!initiationEnabled()) return assign(captured, blocked("EcoCash top-up is not available yet."))
        assign(captured, present(record, EcocashPhase.WORKING).copy(busy = true, message = "Sending the EcoCash request."))
        val outcome = gateway.charge(
            EcocashChargeRequest(record.idempotencyKey, record.amount, record.currency, record.endUserId),
        )
        if (captured != epoch) return ui
        return applyCharge(captured, record, outcome)
    }

    private suspend fun applyCharge(
        captured: Int,
        record: StoredEcocashAttempt,
        outcome: EcocashOutcome<EcocashServerPayment>,
    ): EcocashPaymentUi {
        if (captured != epoch) return ui
        return when (outcome) {
            is EcocashOutcome.Ok -> {
                val saved = record.copy(
                    paymentId = outcome.value.paymentId,
                    referenceCode = outcome.value.referenceCode,
                    serverStatus = outcome.value.status,
                    dispatched = true,
                )
                persist(captured, saved)
                classify(captured, saved, outcome.value.status)
            }
            is EcocashOutcome.Failed -> when (outcome.kind) {
                EcocashFailureKind.VALIDATION -> {
                    if (captured == epoch) {
                        store.discardCurrent()
                        latest = null
                    }
                    assign(captured, blocked(outcome.message))
                }
                EcocashFailureKind.CONFLICT -> assign(
                    captured,
                    recoveryUi("A top-up is already in progress. It could not be matched safely, so no new payment was sent."),
                )
                EcocashFailureKind.NOT_FOUND -> assign(
                    captured,
                    recoveryUi("No payment was found for this request. No new payment was sent."),
                )
                EcocashFailureKind.UNAVAILABLE -> assign(captured, blocked(outcome.message).copy(amount = record.amount))
                EcocashFailureKind.SAME_KEY -> assign(captured, recoveryUi("The payment request did not finish. The same request will be checked. No new payment was sent."))
            }
        }
    }

    private suspend fun recoverSaved(captured: Int, record: StoredEcocashAttempt): EcocashPaymentUi {
        if (captured != epoch) return ui
        val outcome = gateway.recover(
            EcocashChargeRequest(record.idempotencyKey, record.amount, record.currency, record.endUserId),
        )
        if (captured != epoch) return ui
        return when (outcome) {
            is EcocashOutcome.Ok -> {
                val saved = record.copy(
                    paymentId = outcome.value.paymentId,
                    referenceCode = outcome.value.referenceCode,
                    serverStatus = statusForAttempt(outcome.value.state),
                    dispatched = true,
                )
                persist(captured, saved)
                classify(captured, saved, saved.serverStatus ?: "UNKNOWN")
            }
            is EcocashOutcome.Failed -> assign(
                captured,
                present(record, EcocashPhase.RECOVERY).copy(message = recoveryMessage(outcome.kind)),
            )
        }
    }

    private suspend fun lookup(captured: Int, record: StoredEcocashAttempt): EcocashPaymentUi {
        val paymentId = record.paymentId ?: return ui
        if (lookupRunning || captured != epoch) return ui
        lookupRunning = true
        nextLookupAt = now() + ECOCASH_LOOKUP_INTERVAL_MS
        try {
            val outcome = gateway.lookup(paymentId)
            if (captured != epoch) return ui
            return when (outcome) {
                is EcocashOutcome.Ok -> {
                    val saved = record.copy(
                        serverStatus = outcome.value.status,
                        referenceCode = outcome.value.referenceCode.ifBlank { record.referenceCode },
                    )
                    persist(captured, saved)
                    classify(captured, saved, outcome.value.status)
                }
                is EcocashOutcome.Failed -> assign(
                    captured,
                    present(record, EcocashPhase.PENDING).copy(
                        message = "The payment status could not be checked. Your wallet was not changed.",
                    ),
                )
            }
        } finally {
            if (captured == epoch) lookupRunning = false
        }
    }

    private suspend fun classify(captured: Int, record: StoredEcocashAttempt, status: String): EcocashPaymentUi {
        if (captured != epoch) return ui
        val history = when (val outcome = gateway.attempts()) {
            is EcocashOutcome.Ok -> outcome.value.firstOrNull { it.paymentId == record.paymentId }?.state
            is EcocashOutcome.Failed -> null
        }
        if (captured != epoch) return ui
        val phase = phaseFor(status, history)
        if (phase == EcocashPhase.CREDITED) {
            gateway.refreshWallet()
        }
        return assign(captured, present(record.copy(serverStatus = status), phase))
    }

    private suspend fun remember(captured: Int, account: String, draft: EcocashDraft): StoredEcocashAttempt? {
        val record = StoredEcocashAttempt(
            accountId = account,
            idempotencyKey = newKey(),
            amount = draft.amount,
            currency = "USD",
            endUserId = draft.endUserId,
            startedAtMs = now(),
            dispatched = false,
        )
        if (!persist(captured, record)) return null
        return record
    }

    private suspend fun persist(captured: Int, record: StoredEcocashAttempt): Boolean {
        if (captured != epoch) return false
        return try {
            store.save(record)
            if (captured != epoch) {
                latest = null
                false
            } else {
                latest = record
                true
            }
        } catch (error: CancellationException) {
            throw error
        } catch (_: Exception) {
            false
        }
    }

    private fun assign(captured: Int, next: EcocashPaymentUi): EcocashPaymentUi {
        if (captured != epoch) return ui
        ui = next
        return next
    }

    private fun classifyWithoutNetwork(record: StoredEcocashAttempt): EcocashPhase {
        if (!record.dispatched && record.paymentId == null) return EcocashPhase.RESUME
        if (record.paymentId == null) return EcocashPhase.RECOVERY
        return phaseFor(record.serverStatus ?: "PENDING", null)
    }

    private fun present(record: StoredEcocashAttempt, phase: EcocashPhase): EcocashPaymentUi {
        val manual = when (phase) {
            EcocashPhase.PENDING, EcocashPhase.RECOVERY -> true
            EcocashPhase.RESUME -> initiationEnabled()
            else -> false
        }
        return EcocashPaymentUi(
            phase = phase,
            amount = record.amount,
            maskedPhone = runCatching { maskEcocashNumber(record.endUserId) }.getOrNull(),
            referenceCode = record.referenceCode,
            message = messageFor(phase),
            manualCheck = manual,
            canRetry = initiationEnabled() && phase == EcocashPhase.RECOVERY && record.paymentId == null,
        )
    }

    private fun recoveryUi(message: String): EcocashPaymentUi {
        return EcocashPaymentUi(
            phase = EcocashPhase.RECOVERY,
            message = message,
            manualCheck = true,
            canRetry = initiationEnabled(),
        )
    }

    private fun sameBody(record: StoredEcocashAttempt, draft: EcocashDraft): Boolean {
        return record.currency == "USD" && draft.currency == "USD" && record.amount == draft.amount && record.endUserId == draft.endUserId
    }
}

private fun messageFor(phase: EcocashPhase): String = when (phase) {
    EcocashPhase.PENDING -> "Approve the prompt on your phone if it is still waiting. That approval does not add money to the wallet."
    EcocashPhase.RECOVERY -> "The original payment could not be finished safely. No new payment was sent."
    EcocashPhase.AWAITING_CREDIT -> "EcoCash verified this payment. The wallet has not been credited yet."
    EcocashPhase.CREDITED -> "The payment is in the wallet ledger. The balance is refreshing from the server."
    EcocashPhase.FAILED -> "The payment failed. The wallet was not changed."
    EcocashPhase.CONFLICT -> "This payment needs support. The app has not changed the wallet balance."
    EcocashPhase.RESUME -> "This top-up was saved and has not been sent again."
    EcocashPhase.BLOCKED -> "EcoCash top-up is not available yet."
    EcocashPhase.WORKING -> "Sending the EcoCash request."
    EcocashPhase.IDLE -> ""
}

private fun blocked(message: String): EcocashPaymentUi = EcocashPaymentUi(phase = EcocashPhase.BLOCKED, message = message)

private fun statusForAttempt(state: String): String = when (state) {
    "pending" -> "PENDING"
    "failed" -> "FAILED"
    "verified_awaiting_credit", "credited" -> "VERIFIED"
    "credited_conflict" -> "REFUNDED"
    else -> "UNKNOWN"
}

private fun recoveryMessage(kind: EcocashFailureKind): String = when (kind) {
    EcocashFailureKind.NOT_FOUND -> "No payment was found for this request. No new payment was sent."
    EcocashFailureKind.CONFLICT -> "This request does not match the saved payment. No new payment was sent."
    else -> "The payment could not be checked. No new payment was sent."
}
