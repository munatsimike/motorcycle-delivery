package com.riders.rider

import com.riders.rider.feature.wallet.domain.ECOCASH_MAX_CENTS
import com.riders.rider.feature.wallet.domain.EcocashFormPhase
import com.riders.rider.feature.wallet.domain.canContinueEcocash
import com.riders.rider.feature.wallet.domain.continueEcocash
import com.riders.rider.feature.wallet.domain.ecocashAmountLabel
import com.riders.rider.feature.wallet.domain.ecocashDraft
import com.riders.rider.feature.wallet.domain.ecocashIdle
import com.riders.rider.feature.wallet.domain.editCustomAmount
import com.riders.rider.feature.wallet.domain.editEcocashPhone
import com.riders.rider.feature.wallet.domain.formatEcocashCents
import com.riders.rider.feature.wallet.domain.maskEcocashNumber
import com.riders.rider.feature.wallet.domain.normalizeEcocashMsisdn
import com.riders.rider.feature.wallet.domain.parseEcocashAmount
import com.riders.rider.feature.wallet.domain.returnToEcocashForm
import com.riders.rider.feature.wallet.domain.selectQuickAmount
import com.riders.rider.feature.wallet.presentation.ecocashTopUpPresets
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class EcocashTopUpTest {
    @Test
    fun quickSelectAmountsUseIntegerCents() {
        var state = ecocashIdle("$4.00")
        assertEquals(listOf(500L, 1_000L, 2_000L), ecocashTopUpPresets)
        state = selectQuickAmount(state, ecocashTopUpPresets[1])
        assertEquals(1_000L, state.amountCents)
        assertEquals("$10", ecocashAmountLabel(state.amountCents!!))
        assertEquals("10.00", formatEcocashCents(state.amountCents!!))
        assertFalse(state.customSelected)
    }

    @Test
    fun customAmountAcceptsDollarsAndCentsWithoutFloatingPoint() {
        val state = editCustomAmount(ecocashIdle("$0.00"), "10.50")
        assertEquals(1_050L, state.amountCents)
        assertEquals("$10.50", ecocashAmountLabel(1_050L))
        assertEquals(1L, parseEcocashAmount("0.01").cents)
        assertEquals(ECOCASH_MAX_CENTS, parseEcocashAmount("9999999999.99").cents)
    }

    @Test
    fun presetsReplaceCustomInputAndRemovedPresetsCanStillBeEntered() {
        val defaultAmount = selectQuickAmount(ecocashIdle("$4.00"), ecocashTopUpPresets.first())
        val ready = editEcocashPhone(defaultAmount, "0771234567")
        assertEquals("5.00", ecocashDraft(continueEcocash(ready))?.amount)

        listOf("50", "100").forEach { amount ->
            val custom = editCustomAmount(ready, amount)
            assertNull(custom.quickCents)
            assertEquals("$amount.00", ecocashDraft(continueEcocash(custom))?.amount)

            val preset = selectQuickAmount(custom, ecocashTopUpPresets.last())
            assertFalse(preset.customSelected)
            assertEquals("20.00", ecocashDraft(continueEcocash(preset))?.amount)
        }
    }

    @Test
    fun customTopUpPreservesInputAndNormalizesAtSubmission() {
        val ready = editEcocashPhone(ecocashIdle("$0.00"), "0771234567")
        listOf("4", "4.0", "4.00", "4.5", "4.50").forEach { input ->
            val custom = editCustomAmount(ready, input)
            assertEquals(input, custom.customText)
            assertEquals(if (input.startsWith("4.5")) "4.50" else "4.00", ecocashDraft(continueEcocash(custom))?.amount)
        }
    }

    @Test
    fun invalidAmountsAreRejected() {
        listOf("0", "0.00", "4.", "-5", "abc", "10.999", "05", "10000000000.00", "", "1e2", "10.5.0").forEach { raw ->
            val parsed = parseEcocashAmount(raw)
            assertNull(raw, parsed.cents)
            assertEquals("Enter a top-up amount", parsed.error)
        }
        val edited = editCustomAmount(ecocashIdle("$1.00"), "0")
        assertNull(edited.amountCents)
        assertEquals("Enter a top-up amount", edited.amountError)
    }

    @Test
    fun ecocashNumbersNormalizeToTheSameSubscriber() {
        assertEquals("771234567", normalizeEcocashMsisdn("0771234567"))
        assertEquals("771234567", normalizeEcocashMsisdn("+263771234567"))
        assertEquals("771234567", normalizeEcocashMsisdn("263771234567"))
        assertEquals("771234567", normalizeEcocashMsisdn("771234567"))
        assertEquals("771234567", normalizeEcocashMsisdn("+263 77 123 4567"))
        assertEquals("077 ••• 4567", maskEcocashNumber("771234567"))
        assertFalse(normalizeEcocashMsisdn("0779999999") == "771234567")
    }

    @Test
    fun invalidEcocashNumbersStayRejected() {
        listOf("", "123", "0612345678", "+31612345678", "077123456", "phone", "+2637712345678").forEach { raw ->
            var rejected = false
            try {
                normalizeEcocashMsisdn(raw)
            } catch (error: IllegalArgumentException) {
                rejected = true
                assertEquals("Enter an EcoCash number", error.message)
            }
            assertTrue(raw, rejected)
        }
        val edited = editEcocashPhone(ecocashIdle("$1.00"), "123")
        assertEquals("Enter an EcoCash number", edited.phoneError)
        assertNull(edited.msisdn)
        assertNull(editEcocashPhone(ecocashIdle("$1.00"), "").phoneError)
    }

    @Test
    fun continueStaysDisabledUntilAmountAndNumberAreValid() {
        val idle = ecocashIdle("$1.40")
        assertFalse(canContinueEcocash(idle))
        val amountOnly = selectQuickAmount(idle, 500L)
        assertFalse(canContinueEcocash(amountOnly))
        val ready = editEcocashPhone(amountOnly, "0771234567")
        assertTrue(canContinueEcocash(ready))
        val custom = editCustomAmount(ready, "0")
        assertFalse(canContinueEcocash(custom))
    }

    @Test
    fun continueOpensReviewAndASecondTapDoesNotStartAnotherReview() {
        val ready = editEcocashPhone(selectQuickAmount(ecocashIdle("−$2.00"), 2_000L), "0771234567")
        val review = continueEcocash(ready)
        val again = continueEcocash(review)
        assertEquals(EcocashFormPhase.REVIEW, review.phase)
        assertEquals(review, again)
        assertEquals("771234567", review.msisdn)
        assertEquals(2_000L, review.amountCents)
        assertEquals("20.00", ecocashDraft(review)?.amount)
        assertFalse(review.toString().contains("771234567"))
        assertEquals(EcocashFormPhase.IDLE, returnToEcocashForm(review).phase)
    }

    @Test
    fun anUntouchedInvalidContinueShowsInlineErrorsAndStaysIdle() {
        val rejected = continueEcocash(ecocashIdle("$1.00"))
        assertEquals(EcocashFormPhase.IDLE, rejected.phase)
        assertEquals("Enter a top-up amount", rejected.amountError)
        assertEquals("Enter an EcoCash number", rejected.phoneError)
        assertEquals(null, ecocashDraft(rejected))
    }
}
