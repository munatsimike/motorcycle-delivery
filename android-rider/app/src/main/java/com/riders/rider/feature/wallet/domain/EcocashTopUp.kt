package com.riders.rider.feature.wallet.domain

import com.riders.rider.core.money.moneyLabel
import com.riders.rider.feature.auth.domain.normalizeRiderPhone

/**
 * Amount and EcoCash number entry for a USD top-up.
 * The backend accepts an amount matching `^\d{1,10}\.\d{2}$` and rejects zero.
 */
const val ECOCASH_CURRENCY = "USD"
const val ECOCASH_AMOUNT_WHOLE_DIGITS = 10
const val ECOCASH_MAX_CENTS = 999_999_999_999L
const val ECOCASH_INITIATE_PATH = "riders/me/wallet/ecocash-top-ups"
const val ECOCASH_LOOKUP_PATH = "riders/me/wallet/ecocash-top-ups/{paymentId}/lookup"

val ECOCASH_QUICK_AMOUNTS_CENTS: List<Long> = listOf(500L, 1_000L, 2_000L, 5_000L, 10_000L)

enum class EcocashFormPhase {
    IDLE,
    REVIEW,
}

data class EcocashAmount(
    val cents: Long?,
    val error: String?,
)

data class EcocashTopUpState(
    val phase: EcocashFormPhase = EcocashFormPhase.IDLE,
    val observedBalance: String,
    val quickCents: Long? = null,
    val customSelected: Boolean = false,
    val customText: String = "",
    val phone: String = "",
    val amountCents: Long? = null,
    val msisdn: String? = null,
    val amountError: String? = null,
    val phoneError: String? = null,
    val amountTouched: Boolean = false,
    val phoneTouched: Boolean = false,
) {
    override fun toString(): String {
        return "EcocashTopUpState(phase=$phase, amountCents=$amountCents, phone=redacted)"
    }
}

fun ecocashIdle(balance: String): EcocashTopUpState = EcocashTopUpState(observedBalance = balance)

fun selectQuickAmount(state: EcocashTopUpState, cents: Long): EcocashTopUpState {
    if (state.phase != EcocashFormPhase.IDLE || cents !in ECOCASH_QUICK_AMOUNTS_CENTS) {
        return state
    }
    return state.copy(
        quickCents = cents,
        customSelected = false,
        customText = "",
        amountCents = cents,
        amountError = null,
    )
}

fun selectCustomAmount(state: EcocashTopUpState): EcocashTopUpState {
    if (state.phase != EcocashFormPhase.IDLE) {
        return state
    }
    val parsed = parseEcocashAmount(state.customText)
    return state.copy(
        quickCents = null,
        customSelected = true,
        amountCents = parsed.cents,
        amountError = if (state.customText.isBlank()) null else parsed.error,
    )
}

fun editCustomAmount(state: EcocashTopUpState, text: String): EcocashTopUpState {
    if (state.phase != EcocashFormPhase.IDLE) {
        return state
    }
    val parsed = parseEcocashAmount(text)
    return state.copy(
        quickCents = null,
        customSelected = true,
        customText = text,
        amountCents = parsed.cents,
        amountError = if (text.isBlank() && !state.amountTouched) null else parsed.error,
        amountTouched = state.amountTouched || text.isNotEmpty(),
    )
}

fun editEcocashPhone(state: EcocashTopUpState, text: String): EcocashTopUpState {
    if (state.phase != EcocashFormPhase.IDLE) {
        return state
    }
    return state.copy(
        phone = text,
        msisdn = null,
        phoneError = if (text.isNotBlank() || state.phoneTouched) ecocashPhoneError(text) else null,
    )
}

fun canContinueEcocash(state: EcocashTopUpState): Boolean {
    if (state.phase != EcocashFormPhase.IDLE) {
        return false
    }
    return selectedEcocashAmount(state).cents != null && ecocashPhoneError(state.phone) == null
}

fun continueEcocash(state: EcocashTopUpState): EcocashTopUpState {
    if (state.phase != EcocashFormPhase.IDLE) {
        return state
    }
    val amount = selectedEcocashAmount(state)
    val msisdn = runCatching { normalizeEcocashMsisdn(state.phone) }.getOrNull()
    if (amount.cents == null || msisdn == null) {
        return state.copy(
            phase = EcocashFormPhase.IDLE,
            amountCents = amount.cents,
            msisdn = null,
            amountError = amount.error,
            phoneError = ecocashPhoneError(state.phone),
            amountTouched = true,
            phoneTouched = true,
        )
    }
    return state.copy(
        phase = EcocashFormPhase.REVIEW,
        amountCents = amount.cents,
        msisdn = msisdn,
        amountError = null,
        phoneError = null,
        amountTouched = true,
        phoneTouched = true,
    )
}

fun returnToEcocashForm(state: EcocashTopUpState): EcocashTopUpState {
    if (state.phase != EcocashFormPhase.REVIEW) {
        return state
    }
    return state.copy(phase = EcocashFormPhase.IDLE, msisdn = null)
}

fun ecocashDraft(state: EcocashTopUpState): EcocashDraft? {
    val cents = state.amountCents ?: return null
    val msisdn = state.msisdn ?: return null
    if (state.phase != EcocashFormPhase.REVIEW) return null
    return EcocashDraft(currency = ECOCASH_CURRENCY, amount = formatEcocashCents(cents), endUserId = msisdn)
}

fun ecocashAmountLabel(cents: Long): String = moneyLabel(ECOCASH_CURRENCY, formatEcocashCents(cents))

fun maskEcocashNumber(msisdn: String): String {
    require(msisdn.length == 9 && msisdn.all { it.isDigit() })
    val local = "0$msisdn"
    return "${local.take(3)} ••• ${local.takeLast(4)}"
}

fun formatEcocashCents(cents: Long): String {
    val negative = cents < 0
    var remaining = cents
    if (negative) {
        remaining = -cents
    }
    val whole = remaining / 100
    val fraction = (remaining % 100).toString().padStart(2, '0')
    val body = "$whole.$fraction"
    return if (negative) "-$body" else body
}

fun parseEcocashAmount(raw: String): EcocashAmount {
    val text = raw.trim()
    if (text.isEmpty()) {
        return invalidAmount()
    }
    if (text.any { it == '-' || it == '+' || it.isWhitespace() }) {
        return invalidAmount()
    }
    if (!text.all { it.isDigit() || it == '.' } || text.count { it == '.' } > 1) {
        return invalidAmount()
    }
    val whole = text.substringBefore('.')
    val fraction = if (text.contains('.')) text.substringAfter('.') else ""
    if (whole.isEmpty() || whole.length > ECOCASH_AMOUNT_WHOLE_DIGITS) {
        return invalidAmount()
    }
    if (whole.length > 1 && whole.startsWith('0')) {
        return invalidAmount()
    }
    if (text.endsWith('.') || fraction.length > 2) {
        return invalidAmount()
    }
    val wholeCents = whole.toLong() * 100
    val fractionCents = when (fraction.length) {
        0 -> 0L
        1 -> fraction.toLong() * 10
        else -> fraction.toLong()
    }
    val cents = wholeCents + fractionCents
    if (cents <= 0L || cents > ECOCASH_MAX_CENTS) {
        return invalidAmount()
    }
    return EcocashAmount(cents = cents, error = null)
}

fun normalizeEcocashMsisdn(input: String): String {
    val e164 = try {
        normalizeRiderPhone(input, allowDutchTestNumbers = false)
    } catch (_: IllegalArgumentException) {
        throw IllegalArgumentException("Enter an EcoCash number")
    }
    val national = e164.removePrefix("+263")
    if (national.length != 9 || !national.all { it.isDigit() } || !national.startsWith("7")) {
        throw IllegalArgumentException("Enter an EcoCash number")
    }
    val again = normalizeRiderPhone(national, allowDutchTestNumbers = false)
    if (again != e164) {
        throw IllegalArgumentException("Enter an EcoCash number")
    }
    return national
}

fun selectedEcocashAmount(state: EcocashTopUpState): EcocashAmount {
    if (state.customSelected) {
        return parseEcocashAmount(state.customText)
    }
    val quick = state.quickCents
    if (quick != null && quick in ECOCASH_QUICK_AMOUNTS_CENTS) {
        return EcocashAmount(cents = quick, error = null)
    }
    return invalidAmount()
}

private fun ecocashPhoneError(phone: String): String? {
    return try {
        normalizeEcocashMsisdn(phone)
        null
    } catch (_: IllegalArgumentException) {
        "Enter an EcoCash number"
    }
}

private fun invalidAmount(): EcocashAmount = EcocashAmount(cents = null, error = "Enter a top-up amount")
