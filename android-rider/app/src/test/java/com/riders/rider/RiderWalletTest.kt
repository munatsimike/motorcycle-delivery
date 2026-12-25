package com.riders.rider

import com.riders.rider.core.network.ApiJson
import com.riders.rider.core.network.RiderEarningsResponse
import com.riders.rider.core.network.WalletSummaryResponse
import com.riders.rider.core.network.WalletTransactionsResponse
import com.riders.rider.feature.wallet.domain.WalletTransactionFilter
import com.riders.rider.feature.wallet.domain.earningsForCurrency
import com.riders.rider.feature.wallet.domain.earningsPeriodLabel
import com.riders.rider.feature.wallet.domain.showsPromotionalCredits
import com.riders.rider.feature.wallet.domain.walletEntryMatches
import com.riders.rider.feature.wallet.domain.WALLET_BALANCE_EXPLANATION
import com.riders.rider.feature.wallet.domain.WALLET_BORROWING_EXPLANATION
import com.riders.rider.feature.wallet.domain.WALLET_BORROWING_OVERRIDE
import com.riders.rider.feature.wallet.domain.WALLET_CAPACITY_EXPLANATION
import com.riders.rider.feature.wallet.domain.WALLET_CUSTOMER_PAYMENT
import com.riders.rider.feature.wallet.domain.WALLET_RESERVED_EXPLANATION
import com.riders.rider.feature.wallet.domain.WalletBoard
import com.riders.rider.feature.wallet.domain.WalletEntry
import com.riders.rider.feature.wallet.domain.WalletLoadGate
import com.riders.rider.feature.wallet.domain.WalletRefresh
import com.riders.rider.feature.wallet.domain.WalletSummary
import com.riders.rider.feature.wallet.domain.INSUFFICIENT_WALLET_CAPACITY
import com.riders.rider.feature.wallet.domain.dashboardWallet
import com.riders.rider.feature.wallet.domain.displayedBalance
import com.riders.rider.feature.wallet.domain.displayedBorrowingLimit
import com.riders.rider.feature.wallet.domain.displayedWalletCredit
import com.riders.rider.feature.wallet.domain.remainingWalletCredit
import com.riders.rider.feature.wallet.domain.displayedCapacity
import com.riders.rider.feature.wallet.domain.displayedReserved
import com.riders.rider.feature.wallet.domain.showsTopUpAction
import com.riders.rider.feature.wallet.domain.shouldLoadWalletPage
import com.riders.rider.feature.wallet.domain.walletAfterPage
import com.riders.rider.feature.wallet.domain.walletAfterRefresh
import com.riders.rider.feature.wallet.domain.walletBalanceIsNegative
import com.riders.rider.feature.wallet.domain.walletBorrowingSourceLabel
import com.riders.rider.feature.wallet.domain.walletLimitCaption
import com.riders.rider.feature.wallet.domain.walletEarningsTotal
import com.riders.rider.feature.wallet.domain.statementAmount
import com.riders.rider.feature.wallet.domain.statementReference
import com.riders.rider.feature.wallet.domain.walletEntryLabel
import com.riders.rider.feature.wallet.domain.WALLET_TOP_UP_REQUIRED
import com.riders.rider.feature.wallet.domain.signedWalletLabel
import com.riders.rider.feature.wallet.domain.walletMoneyLabel
import com.riders.rider.feature.wallet.domain.walletReceiptLabel
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class RiderWalletTest {
    @Test
    fun dashboardShowsTheWalletSelectedByTheServer() {
        val usd = dashboardWallet("USD", "-2.00", "20.00")
        assertEquals("USD", usd.currency)
        assertEquals("-2.00", usd.balance)
        assertFalse(usd.insufficient)
        val zig = dashboardWallet("ZWG", "-2.00", "20.00")
        assertEquals("ZWG", zig.currency)
        assertEquals("20.00", zig.balance)
        assertTrue(zig.showUsdDebt)
        val none = dashboardWallet(null, "-5.00", "0.00")
        assertTrue(none.insufficient)
        assertNull(none.currency)
        assertEquals(INSUFFICIENT_WALLET_CAPACITY, "Insufficient wallet capacity")
    }

    @Test
    fun creditAndDeductionLabelsStayWithTheServerType() {
        assertEquals("Platform fee", walletEntryLabel("PLATFORM_FEE"))
        assertEquals("Platform fee released", walletEntryLabel("PLATFORM_FEE_RELEASE"))
        assertEquals("Platform fee refund", walletEntryLabel("PLATFORM_FEE_REFUND"))
        assertEquals("Platform fee hold", walletEntryLabel("PLATFORM_FEE_HOLD"))
        assertEquals("Top-up", walletEntryLabel("TOP_UP"))
        assertEquals("Welcome bonus", walletEntryLabel("WELCOME_BONUS"))
        assertEquals("Promotional credit", walletEntryLabel("PROMOTIONAL_CREDIT"))
        assertEquals("Adjustment", walletEntryLabel("ADJUSTMENT"))
    }

    @Test
    fun signedAmountsAreShownAsTheServerSentThem() {
        val decoded = ApiJson.decodeFromString<WalletTransactionsResponse>(
            """{"transactions":[{"id":"fee","type":"PLATFORM_FEE","amount":"-0.30","balanceAfter":"-0.30","currency":"USD","createdAt":"2026-10-20T12:00:00.000Z","reason":null,"payment":null},{"id":"credit","type":"PROMOTIONAL_CREDIT","amount":"1.40","balanceAfter":"1.10","currency":"USD","createdAt":"2026-10-20T12:05:00.000Z","reason":"Launch credit","payment":null}],"nextCursor":"next"}""",
        )
        val fee = decoded.transactions[0]
        val credit = decoded.transactions[1]
        assertEquals("−$0.30", walletMoneyLabel(fee.currency, fee.amount))
        assertEquals("$1.40", walletMoneyLabel(credit.currency, credit.amount))
        assertTrue(fee.amount.startsWith("-"))
        assertFalse(credit.amount.startsWith("-"))
        assertEquals("Launch credit", credit.reason)
        assertEquals("next", decoded.nextCursor)
    }

    @Test
    fun walletBalanceShowsTheSignedBalanceAndCapacityStaysSeparate() {
        val negative = sampleSummary(balance = "-200.00", availableCapacity = "300.00", borrowingLimit = "500.00", reservedFees = "0.00", promotionalBalance = "1.00")
        assertTrue(walletBalanceIsNegative(negative.balance))
        assertEquals("−$200", displayedBalance(negative))
        assertEquals("−$200", signedWalletLabel("USD", "-200.00"))
        assertEquals("$0", signedWalletLabel("USD", "0.00"))
        assertEquals("$100", signedWalletLabel("USD", "100.00"))
        assertFalse(walletBalanceIsNegative("0.00"))
        assertFalse(walletBalanceIsNegative("100.00"))
        assertEquals("$300", displayedCapacity(negative))
        assertTrue(WALLET_BALANCE_EXPLANATION.contains("cash balance"))
        assertTrue(WALLET_TOP_UP_REQUIRED.contains("Top up"))
        val zero = sampleSummary(balance = "0.00", availableCapacity = "500.00")
        assertEquals("$0", displayedBalance(zero))
        assertEquals("$500", displayedCapacity(zero))
    }

    @Test
    fun displayedCreditUsesRemainingBorrowingCapacity() {
        assertEquals("5.00", remainingWalletCredit("5.00", "10.00", "USD"))
        assertEquals("5.00", remainingWalletCredit("5.00", "0.00", "USD"))
        assertEquals("4.60", remainingWalletCredit("5.00", "-0.40", "USD"))
        assertEquals("3.00", remainingWalletCredit("5.00", "-2.00", "USD"))
        assertEquals("0.00", remainingWalletCredit("5.00", "-5.00", "USD"))
        assertEquals("0.00", remainingWalletCredit("5.00", "-6.00", "USD"))
        assertEquals("$5", displayedWalletCredit(sampleSummary(balance = "10.00", borrowingLimit = "5.00")))
        assertEquals("$4.60", displayedWalletCredit(sampleSummary(balance = "-0.40", borrowingLimit = "5.00")))
        assertEquals("$0", displayedWalletCredit(sampleSummary(balance = "-6.00", borrowingLimit = "5.00")))
        val override = sampleSummary(balance = "-1.00", borrowingLimit = "8.00", borrowingLimitSource = "OVERRIDE")
        assertEquals("8.00", override.borrowingLimit)
        assertEquals("$7", displayedWalletCredit(override))
        val reserved = sampleSummary(balance = "-0.40", borrowingLimit = "5.00", reservedFees = "1.00", promotionalBalance = "2.00")
        assertEquals("$4.60", displayedWalletCredit(reserved))
        val usd = sampleSummary(balance = "-0.40", borrowingLimit = "5.00")
        val zig = usd.copy(currency = "ZWG", borrowingLimit = "0.00")
        assertEquals("$4.60", displayedWalletCredit(usd))
        assertEquals("0.00", remainingWalletCredit(zig.borrowingLimit, zig.balance, zig.currency))
        assertEquals("ZiG0", displayedWalletCredit(zig))
        listOf(
            remainingWalletCredit("5.00", "10.00", "USD") to "5.00",
            remainingWalletCredit("5.00", "0.00", "USD") to "5.00",
            remainingWalletCredit("5.00", "-0.40", "USD") to "5.00",
            remainingWalletCredit("5.00", "-2.00", "USD") to "5.00",
            remainingWalletCredit("5.00", "-5.00", "USD") to "5.00",
            remainingWalletCredit("5.00", "-6.00", "USD") to "5.00",
            remainingWalletCredit("8.00", "-1.00", "USD") to "8.00",
            remainingWalletCredit("5.00", "-2.00", "ZWG") to "5.00",
        ).forEach { (credit, limit) ->
            assertFalse(credit.startsWith("-"))
            assertTrue(credit.toBigDecimal() >= "0.00".toBigDecimal())
            assertTrue(credit.toBigDecimal() <= limit.toBigDecimal())
        }
    }

    @Test
    fun negativeWalletLimitShowsTheEffectiveAmountAndSource() {
        val standard = sampleSummary()
        assertEquals("$2", displayedBorrowingLimit(standard))
        assertEquals("Standard limit", walletBorrowingSourceLabel("DEFAULT"))
        assertEquals(
            "Standard limit. Platform fees can be deducted while the balance is below zero.",
            walletLimitCaption(standard),
        )
        assertFalse(WALLET_BORROWING_EXPLANATION.contains("borrow", ignoreCase = true))
        val account = sampleSummary(borrowingLimitSource = "OVERRIDE")
        assertEquals("Account-specific limit", walletBorrowingSourceLabel(account.borrowingLimitSource))
        assertTrue(walletLimitCaption(account).startsWith("Account-specific limit."))
    }

    @Test
    fun availableCapacityAndReservedFeesUseTheServerFigures() {
        val summary = sampleSummary(
            balance = "1.00",
            borrowingLimit = "2.00",
            reservedFees = "0.50",
            availableCapacity = "9.99",
        )
        assertEquals("$9.99", displayedCapacity(summary))
        assertEquals("$0.50", displayedReserved(summary))
        assertTrue(WALLET_CAPACITY_EXPLANATION.contains("platform fees"))
        assertTrue(WALLET_RESERVED_EXPLANATION.contains("not yet deducted"))
        assertTrue(WALLET_CUSTOMER_PAYMENT.contains("pay you directly"))
    }

    @Test
    fun anAccountOverrideHasItsOwnLimitLabel() {
        assertEquals("Account-specific limit", walletBorrowingSourceLabel("OVERRIDE"))
        assertEquals("This limit was set for your account.", WALLET_BORROWING_OVERRIDE)
    }

    @OptIn(ExperimentalCoroutinesApi::class)
    @Test
    fun theNextPageLoadsOnlyWhenACursorExistsAndRequestsDoNotOverlap() = runTest {
        assertFalse(shouldLoadWalletPage(nextCursor = null, busy = false))
        assertFalse(shouldLoadWalletPage(nextCursor = "cursor", busy = true))
        assertTrue(shouldLoadWalletPage(nextCursor = "cursor", busy = false))
        val gate = WalletLoadGate()
        val started = CompletableDeferred<Unit>()
        val release = CompletableDeferred<Unit>()
        var peak = 0
        var running = 0
        val first = launch {
            gate.run {
                running += 1
                peak = maxOf(peak, running)
                started.complete(Unit)
                release.await()
                running -= 1
            }
        }
        started.await()
        var secondEntered = false
        val second = launch {
            gate.run {
                secondEntered = true
            }
        }
        runCurrent()
        assertFalse(secondEntered)
        assertEquals(1, peak)
        release.complete(Unit)
        first.join()
        second.join()
    }

    @Test
    fun pagesAreAppendedWithoutDuplicates() {
        val first = entry("fee", "PLATFORM_FEE", "-0.30")
        val repeated = entry("fee", "PLATFORM_FEE", "-0.30")
        val second = entry("credit", "WELCOME_BONUS", "1.00")
        val loaded = walletAfterPage(
            current = WalletBoard(entries = listOf(first), nextCursor = "page-2"),
            entries = listOf(repeated, second),
            nextCursor = null,
            error = null,
        )
        assertEquals(listOf("fee", "credit"), loaded.entries.map { it.id })
        assertNull(loaded.nextCursor)
        assertEquals("−$0.30", walletMoneyLabel(loaded.entries[0].currency, loaded.entries[0].amount))
        assertEquals("$1", walletMoneyLabel(loaded.entries[1].currency, loaded.entries[1].amount))
    }

    @Test
    fun aFailedLaterPageKeepsTheHistoryAlreadyLoaded() {
        val current = WalletBoard(
            summary = sampleSummary(),
            entries = listOf(entry("fee", "PLATFORM_FEE", "-0.30")),
            nextCursor = "page-2",
        )
        val kept = walletAfterPage(current, entries = null, nextCursor = null, error = "Network request failed. Check your connection and try again.")
        assertEquals(current.entries, kept.entries)
        assertEquals("page-2", kept.nextCursor)
        assertEquals(current.summary, kept.summary)
        assertEquals("Network request failed. Check your connection and try again.", kept.error)
    }

    @Test
    fun aFailedRefreshKeepsTheSummaryAndHistory() {
        val current = WalletBoard(
            summary = sampleSummary(balance = "1.40"),
            entries = listOf(entry("bonus", "WELCOME_BONUS", "1.40")),
            nextCursor = "page-2",
        )
        val kept = walletAfterRefresh(current, WalletRefresh.Failed("Network request failed. Check your connection and try again."))
        assertEquals(current.summary, kept.summary)
        assertEquals(current.entries, kept.entries)
        assertEquals("page-2", kept.nextCursor)
        assertEquals("$1.40", displayedBalance(kept.summary!!))
    }

    @Test
    fun activityFiltersKeepWalletCategoriesAndEarningsPeriods() {
        assertEquals("All", WalletTransactionFilter.All.label)
        assertTrue(walletEntryMatches("TOP_UP", WalletTransactionFilter.TopUps))
        assertTrue(walletEntryMatches("PLATFORM_FEE", WalletTransactionFilter.PlatformFees))
        assertTrue(walletEntryMatches("PROMOTIONAL_CREDIT", WalletTransactionFilter.PromotionalCredits))
        assertTrue(walletEntryMatches("WELCOME_BONUS", WalletTransactionFilter.PromotionalCredits))
        assertTrue(walletEntryMatches("ADJUSTMENT", WalletTransactionFilter.Adjustments))
        assertTrue(walletEntryMatches("PLATFORM_FEE_REFUND", WalletTransactionFilter.Adjustments))
        assertFalse(walletEntryMatches("TOP_UP", WalletTransactionFilter.PlatformFees))
        assertEquals("Today", earningsPeriodLabel("today"))
        assertEquals("This week", earningsPeriodLabel("week"))
        assertEquals("This month", earningsPeriodLabel("month"))
    }

    @Test
    fun earningsFollowTheSelectedWalletCurrencyAndStayOffTheBalance() {
        val decoded = ApiJson.decodeFromString<RiderEarningsResponse>(
            """{"timezone":"Africa/Harare","period":"today","from":"2026-12-24T22:00:00.000Z","to":"2026-12-25T22:00:00.000Z","currencies":[{"currency":"USD","completedDeliveries":1,"gross":"10.00","platformFees":"1.00","promotionalCredits":"0.40","effectivePlatformCharges":"0.60","net":"9.40"},{"currency":"ZWG","completedDeliveries":2,"gross":"20.00","platformFees":"2.00","promotionalCredits":"0.00","effectivePlatformCharges":"2.00","net":"18.00"}],"paymentVerified":false,"paymentNote":"Customers pay riders directly. This total is not a confirmed receipt."}""",
        )
        val usd = earningsForCurrency(decoded, "USD")!!
        val zig = earningsForCurrency(decoded, "ZWG")!!
        assertEquals(1, usd.completedDeliveries)
        assertEquals("$9.40", walletMoneyLabel(usd.currency, usd.net))
        assertEquals("ZiG18", walletMoneyLabel(zig.currency, zig.net))
        assertTrue(showsPromotionalCredits(usd.promotionalCredits))
        assertFalse(showsPromotionalCredits(zig.promotionalCredits))
        assertFalse(decoded.paymentVerified)
        assertNull(walletEarningsTotal(emptyList()))
        assertEquals("$1.40", displayedBalance(sampleSummary(balance = "1.40")))
    }

    @Test
    fun thereIsNoTopUpActionAndNoEarningsTotal() {
        assertFalse(showsTopUpAction())
        val history = listOf(
            entry("bonus", "WELCOME_BONUS", "1.40"),
            entry("fee", "PLATFORM_FEE", "-0.30"),
            entry("promo", "PROMOTIONAL_CREDIT", "0.50"),
        )
        assertNull(walletEarningsTotal(history))
        assertEquals("EcoCash MP-1", walletReceiptLabel("MP-1", "EXT-1", "INT-1"))
        assertEquals("+$2", statementAmount("USD", "TOP_UP", "2.00"))
        assertEquals("+ZiG2", statementAmount("ZWG", "TOP_UP", "2.00"))
        assertEquals("+ZiG0", statementAmount("ZWG", "TOP_UP", "+0.00"))
        assertEquals("−ZiG100.50", statementAmount("ZWG", "PLATFORM_FEE", "-100.50"))
        assertEquals("−$0.30", statementAmount("USD", "PLATFORM_FEE", "-0.30"))
        assertEquals("+$0.30", statementAmount("USD", "PLATFORM_FEE_REFUND", "0.30"))
        assertEquals("Receipt 44", statementReference("Receipt 44", "Cash top-up"))
        assertNull(walletEarningsTotal(history + entry("topup", "TOP_UP", "2.00")))
    }

    @Test
    fun summaryJsonKeepsTheServerCapacity() {
        val summary = ApiJson.decodeFromString<WalletSummaryResponse>(
            """{"riderProfileId":"rider","balance":"-0.30","borrowingLimit":"2.00","borrowingLimitSource":"OVERRIDE","reservedFees":"0.30","availableCapacity":"1.40","currency":"USD"}""",
        )
        assertEquals("-0.30", summary.balance)
        assertEquals("1.40", summary.availableCapacity)
        assertEquals("OVERRIDE", summary.borrowingLimitSource)
        assertEquals("0.30", summary.reservedFees)
    }

    private fun sampleSummary(
        balance: String = "1.40",
        borrowingLimit: String = "2.00",
        borrowingLimitSource: String = "DEFAULT",
        reservedFees: String = "0.00",
        availableCapacity: String = "3.40",
        promotionalBalance: String = "0.00",
    ) = WalletSummary(
        balance = balance,
        borrowingLimit = borrowingLimit,
        borrowingLimitSource = borrowingLimitSource,
        reservedFees = reservedFees,
        availableCapacity = availableCapacity,
        currency = "USD",
        promotionalBalance = promotionalBalance,
    )

    private fun entry(id: String, type: String, amount: String) = WalletEntry(
        id = id,
        type = type,
        amount = amount,
        balanceAfter = amount,
        currency = "USD",
        createdAt = "2026-10-20T12:00:00.000Z",
    )
}
