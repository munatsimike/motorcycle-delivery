package com.riders.rider.feature.wallet.domain

import com.riders.rider.R
import com.riders.rider.core.network.RiderEarningsCurrencyTotal
import com.riders.rider.core.network.RiderEarningsResponse

val EARNINGS_PERIODS = listOf("today" to "Today", "week" to "This week", "month" to "This month")

fun earningsPeriodLabel(period: String): String =
    EARNINGS_PERIODS.firstOrNull { it.first == period }?.second ?: "Today"

fun earningsPeriodIcon(period: String): Int = when (period) {
    "week" -> R.drawable.ic_calendar
    "month" -> R.drawable.ic_calendar
    else -> R.drawable.ic_clock
}

const val EARNINGS_PAYMENT_NOTE = "Customers pay you directly. This total is not a confirmed receipt."

data class RiderEarningsView(
    val currency: String,
    val completedDeliveries: Int,
    val gross: String,
    val platformFees: String,
    val promotionalCredits: String,
    val net: String,
    val paymentNote: String,
)

fun earningsForCurrency(report: RiderEarningsResponse, currency: String): RiderEarningsView? {
    val row = report.currencies.firstOrNull { it.currency.equals(currency, ignoreCase = true) } ?: return null
    return row.toView(report.paymentNote.ifBlank { EARNINGS_PAYMENT_NOTE })
}

fun showsPromotionalCredits(credits: String): Boolean {
    val amount = credits.trim().removePrefix("+")
    return amount.isNotEmpty() && amount != "0" && amount != "0.00" && !amount.startsWith("-")
}

private fun RiderEarningsCurrencyTotal.toView(paymentNote: String) = RiderEarningsView(
    currency = currency,
    completedDeliveries = completedDeliveries,
    gross = gross,
    platformFees = platformFees,
    promotionalCredits = promotionalCredits,
    net = net,
    paymentNote = paymentNote,
)
