package com.riders.rider.feature.wallet.domain

import com.riders.rider.R
import com.riders.rider.core.money.moneyLabel
import kotlinx.coroutines.sync.Mutex
import java.math.BigDecimal
import java.math.RoundingMode
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale

const val WALLET_BALANCE_EXPLANATION = "This is the cash balance. A negative amount is owed to the platform."
const val WALLET_CAPACITY_EXPLANATION = "This is the amount available to cover platform fees."
const val WALLET_TOP_UP_REQUIRED = "Top up your wallet to take new deliveries."
const val INSUFFICIENT_WALLET_CAPACITY = "Insufficient wallet capacity"

data class DashboardWallet(
    val balance: String?,
    val currency: String?,
    val insufficient: Boolean,
    val showUsdDebt: Boolean,
    val usdBalance: String?,
)

fun dashboardWallet(activeWallet: String?, usdBalance: String?, zigBalance: String?): DashboardWallet {
    val debt = walletBalanceIsNegative(usdBalance ?: "0.00")
    return when (activeWallet) {
        "USD" -> DashboardWallet(usdBalance, "USD", insufficient = false, showUsdDebt = false, usdBalance = usdBalance)
        "ZWG" -> DashboardWallet(zigBalance, "ZWG", insufficient = false, showUsdDebt = debt, usdBalance = usdBalance)
        else -> DashboardWallet(null, null, insufficient = true, showUsdDebt = debt, usdBalance = usdBalance)
    }
}
const val WALLET_BORROWING_EXPLANATION = "Platform fees can be deducted while the balance is below zero."
const val WALLET_BORROWING_OVERRIDE = "This limit was set for your account."
const val WALLET_RESERVED_EXPLANATION = "These platform fees are held for accepted deliveries and are not yet deducted."
const val WALLET_CUSTOMER_PAYMENT = "Customers pay you directly. The wallet does not confirm that you have received that payment."

data class WalletEntry(
    val id: String,
    val type: String,
    val amount: String,
    val balanceAfter: String,
    val currency: String,
    val createdAt: String,
    val reason: String? = null,
    val receipt: String? = null,
    val method: String? = null,
)

fun walletPaymentMethodLabel(method: String?): String? = when (method) {
    "CASH" -> "Cash"
    "ECOCASH" -> "EcoCash"
    else -> null
}

enum class WalletTransactionFilter(val label: String, val icon: Int) {
    All("All", R.drawable.ic_view_grid_outline),
    TopUps("Top-ups", R.drawable.ic_cash),
    PlatformFees("Platform fees", R.drawable.ic_motorbike),
    PromotionalCredits("Promotional credits", R.drawable.ic_gift),
    Adjustments("Adjustments and reversals", R.drawable.ic_receipt),
}

fun walletEntryMatches(type: String, filter: WalletTransactionFilter): Boolean = when (filter) {
    WalletTransactionFilter.All -> true
    WalletTransactionFilter.TopUps -> type == "TOP_UP"
    WalletTransactionFilter.PlatformFees -> type == "PLATFORM_FEE" || type == "PLATFORM_FEE_HOLD"
    WalletTransactionFilter.PromotionalCredits -> type == "PROMOTIONAL_CREDIT" || type == "WELCOME_BONUS"
    WalletTransactionFilter.Adjustments -> type == "ADJUSTMENT" || type == "PLATFORM_FEE_RELEASE" || type == "PLATFORM_FEE_REFUND"
}

fun walletEntryLabel(type: String): String = when (type) {
    "PLATFORM_FEE" -> "Platform fee"
    "PLATFORM_FEE_RELEASE" -> "Platform fee released"
    "PLATFORM_FEE_REFUND" -> "Platform fee refund"
    "PLATFORM_FEE_HOLD" -> "Platform fee hold"
    "TOP_UP" -> "Top-up"
    "WELCOME_BONUS" -> "Welcome bonus"
    "PROMOTIONAL_CREDIT" -> "Promotional credit"
    "ADJUSTMENT" -> "Adjustment"
    else -> "Wallet entry"
}

fun walletMoneyLabel(currency: String, amount: String): String = moneyLabel(currency, amount)

fun signedWalletLabel(currency: String, amount: String): String = moneyLabel(currency, amount)

fun walletBalanceIsNegative(amount: String): Boolean = amount.trim().startsWith("-")

fun walletBorrowingSourceLabel(source: String): String = when (source) {
    "OVERRIDE" -> "Account-specific limit"
    else -> "Standard limit"
}

fun walletLimitCaption(summary: WalletSummary): String {
    return "${walletBorrowingSourceLabel(summary.borrowingLimitSource)}. $WALLET_BORROWING_EXPLANATION"
}

fun walletActivityLabel(createdAt: String): String = formatWalletInstant(createdAt, ACTIVITY)

private fun formatWalletInstant(createdAt: String, formatter: DateTimeFormatter): String {
    return try {
        Instant.parse(createdAt).atZone(ZoneId.systemDefault()).format(formatter)
    } catch (_: Exception) {
        createdAt
    }
}

fun walletReceiptLabel(ecocashReference: String?, externalReceiptNumber: String?, internalReceiptId: String?): String? {
    ecocashReference?.takeIf { it.isNotBlank() }?.let { return "EcoCash $it" }
    externalReceiptNumber?.takeIf { it.isNotBlank() }?.let { return "Receipt $it" }
    internalReceiptId?.takeIf { it.isNotBlank() }?.let { return "Receipt $it" }
    return null
}

fun mergeWalletEntries(existing: List<WalletEntry>, incoming: List<WalletEntry>): List<WalletEntry> {
    val seen = existing.map { it.id }.toMutableSet()
    return existing + incoming.filter { seen.add(it.id) }
}

fun showsTopUpAction(): Boolean = false

fun walletEarningsTotal(entries: List<WalletEntry>): String? = null

data class WalletSummary(
    val balance: String,
    val borrowingLimit: String,
    val borrowingLimitSource: String,
    val reservedFees: String,
    val availableCapacity: String,
    val currency: String,
    val promotionalBalance: String = "0.00",
    val availablePromotionalCredit: String = "0.00",
    val newDeliveriesRestricted: Boolean = false,
)

data class WalletBoard(
    val summary: WalletSummary? = null,
    val entries: List<WalletEntry> = emptyList(),
    val nextCursor: String? = null,
    val error: String? = null,
)

sealed interface WalletRefresh {
    data class Ready(
        val summary: WalletSummary,
        val entries: List<WalletEntry>,
        val nextCursor: String?,
    ) : WalletRefresh

    data class SummaryOnly(val summary: WalletSummary, val error: String) : WalletRefresh

    data class Failed(val error: String) : WalletRefresh
}

fun walletAfterRefresh(current: WalletBoard, refresh: WalletRefresh): WalletBoard = when (refresh) {
    is WalletRefresh.Ready -> current.copy(
        summary = refresh.summary,
        entries = refresh.entries,
        nextCursor = refresh.nextCursor,
        error = null,
    )
    is WalletRefresh.SummaryOnly -> current.copy(summary = refresh.summary, error = refresh.error)
    is WalletRefresh.Failed -> current.copy(error = refresh.error)
}

fun walletAfterPage(
    current: WalletBoard,
    entries: List<WalletEntry>?,
    nextCursor: String?,
    error: String?,
): WalletBoard {
    if (entries == null) {
        return current.copy(error = error)
    }
    return current.copy(
        entries = mergeWalletEntries(current.entries, entries),
        nextCursor = nextCursor,
        error = null,
    )
}

fun shouldLoadWalletPage(nextCursor: String?, busy: Boolean): Boolean {
    return !nextCursor.isNullOrBlank() && !busy
}

fun displayedBalance(summary: WalletSummary): String = signedWalletLabel(summary.currency, summary.balance)

fun statementAmount(currency: String, type: String, amount: String): String {
    val digits = amount.trim().removePrefix("-").removePrefix("+")
    val credit = when (type) {
        "PLATFORM_FEE" -> false
        "TOP_UP", "WELCOME_BONUS", "PROMOTIONAL_CREDIT", "PLATFORM_FEE_REFUND", "PLATFORM_FEE_RELEASE" -> true
        else -> !amount.trim().startsWith("-")
    }
    return moneyLabel(currency, if (credit) "+$digits" else "-$digits")
}

fun statementReference(receipt: String?, reason: String?): String? {
    receipt?.takeIf { it.isNotBlank() }?.let { return it }
    return reason?.takeIf { it.isNotBlank() }
}

fun displayedCapacity(summary: WalletSummary): String = walletMoneyLabel(summary.currency, summary.availableCapacity)

fun displayedReserved(summary: WalletSummary): String = walletMoneyLabel(summary.currency, summary.reservedFees)

fun displayedBorrowingLimit(summary: WalletSummary): String = walletMoneyLabel(summary.currency, summary.borrowingLimit)

fun remainingWalletCredit(
    borrowingLimit: String,
    balance: String,
    currency: String,
    reservedCashFees: String = "0.00",
): String {
    if (currency.equals("ZWG", ignoreCase = true)) {
        return "0.00"
    }
    val limit = unsignedMoney(borrowingLimit) ?: return "0.00"
    val walletBalance = signedMoney(balance) ?: return "0.00"
    val cashHold = unsignedMoney(reservedCashFees) ?: BigDecimal.ZERO
    val positiveFunds = walletBalance.max(BigDecimal.ZERO)
    val debt = if (walletBalance.signum() < 0) walletBalance.negate() else BigDecimal.ZERO
    val uncoveredHold = cashHold.subtract(positiveFunds).max(BigDecimal.ZERO)
    val credit = limit.subtract(debt).subtract(uncoveredHold).max(BigDecimal.ZERO).min(limit)
    return credit.setScale(2, RoundingMode.HALF_UP).toPlainString()
}

fun reservedCashFees(summary: WalletSummary): String {
    val total = unsignedMoney(summary.reservedFees) ?: return "0.00"
    val promotionalBalance = unsignedMoney(summary.promotionalBalance) ?: BigDecimal.ZERO
    val promotionalAvailable = unsignedMoney(summary.availablePromotionalCredit) ?: BigDecimal.ZERO
    val reservedPromotional = promotionalBalance.subtract(promotionalAvailable).max(BigDecimal.ZERO)
    return total.subtract(reservedPromotional).max(BigDecimal.ZERO).setScale(2, RoundingMode.HALF_UP).toPlainString()
}

fun displayedWalletCredit(summary: WalletSummary): String =
    walletMoneyLabel(
        summary.currency,
        remainingWalletCredit(summary.borrowingLimit, summary.balance, summary.currency, reservedCashFees(summary)),
    )

fun showsBorrowingLimit(currency: String): Boolean = !currency.equals("ZWG", ignoreCase = true)

private fun unsignedMoney(value: String): BigDecimal? {
    val amount = value.trim().toBigDecimalOrNull() ?: return null
    return if (amount.signum() < 0) BigDecimal.ZERO else amount
}

private fun signedMoney(value: String): BigDecimal? {
    val trimmed = value.trim().replace('−', '-')
    return trimmed.toBigDecimalOrNull()
}

fun zigTopUpNotice(usdBalance: String): String {
    return if (walletBalanceIsNegative(usdBalance)) {
        "Repay the USD wallet before adding ZiG. The USD balance is ${signedWalletLabel("USD", usdBalance)}."
    } else {
        "ZiG EcoCash is not available yet."
    }
}

fun zigTopUpEnabled(): Boolean = false

class WalletLoadGate {
    private val lock = Mutex()

    suspend fun run(block: suspend () -> Unit) {
        if (!lock.tryLock()) {
            return
        }
        try {
            block()
        } finally {
            lock.unlock()
        }
    }
}

private val ACTIVITY: DateTimeFormatter = DateTimeFormatter.ofPattern("d MMM yyyy '·' HH:mm", Locale.US)
