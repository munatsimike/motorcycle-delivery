package com.riders.rider.feature.wallet.domain

import com.riders.rider.R
import com.riders.rider.core.money.moneyAmountLabel
import com.riders.rider.core.network.RiderEarningsCurrencyTotal
import com.riders.rider.core.network.RiderEarningsResponse
import com.riders.rider.core.network.RiderEarningsSeriesPoint
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale

val EARNINGS_PERIODS = listOf(
    "today" to "Today",
    "week" to "This week",
    "month" to "This month",
    "year" to "This year",
    "custom" to "Custom range",
)

const val EARNINGS_TIMEZONE = "Africa/Harare"

fun earningsPeriodLabel(period: String): String =
    EARNINGS_PERIODS.firstOrNull { it.first == period }?.second ?: "This week"

fun earningsHarareToday(): String = LocalDate.now(ZoneId.of(EARNINGS_TIMEZONE)).toString()

fun earningsPointDate(start: String): String? = runCatching {
    Instant.parse(start).atZone(ZoneId.of(EARNINGS_TIMEZONE)).toLocalDate().toString()
}.getOrNull()

fun earningsSelectedDayLabel(day: String): String = runCatching {
    LocalDate.parse(day).format(DateTimeFormatter.ofPattern("EEE, d MMM yyyy", Locale.ENGLISH))
}.getOrDefault(day)

fun earningsChartAmountLabel(amount: String): String = moneyAmountLabel(amount)

fun earningsDaySelectable(point: RiderEarningsPoint, grain: String): Boolean {
    return point.plotted && grain == "day" && earningsPointDate(point.start) != null
}

fun earningsDaySelected(point: RiderEarningsPoint, selectedDay: String?): Boolean {
    if (selectedDay == null || !point.plotted) {
        return false
    }
    return earningsPointDate(point.start) == selectedDay
}

fun earningsSelectorLabel(
    period: String,
    from: String?,
    to: String?,
    selectedDay: String?,
    chart: RiderEarningsView?,
): String {
    if (selectedDay != null) {
        return earningsSelectedDayLabel(selectedDay)
    }
    if (period == "custom" && from != null && to != null) {
        return "$from – $to"
    }
    return earningsPeriodLabel(period)
}

fun earningsDayBreakdownReconciles(day: RiderEarningsView, pointNet: String): Boolean {
    val gross = moneyCents(day.gross) ?: return false
    val fees = moneyCents(day.platformFees) ?: return false
    val promo = moneyCents(day.promotionalCredits) ?: return false
    val net = moneyCents(day.net) ?: return false
    val point = moneyCents(pointNet) ?: return false
    val expected = gross - maxOf(0, fees - promo)
    return net == expected && net == point
}

fun earningsPeriodIcon(period: String): Int = when (period) {
    "week", "month", "year", "custom" -> R.drawable.ic_calendar
    else -> R.drawable.ic_clock
}

const val EARNINGS_PAYMENT_NOTE = "Customers pay you directly. This total is not a confirmed receipt."

data class RiderEarningsPoint(
    val start: String,
    val label: String,
    val net: String,
    val plotted: Boolean = true,
)

data class RiderEarningsView(
    val currency: String,
    val completedDeliveries: Int,
    val gross: String,
    val platformFees: String,
    val promotionalCredits: String,
    val net: String,
    val paymentNote: String,
    val period: String = "today",
    val grain: String = "day",
    val from: String = "",
    val series: List<RiderEarningsPoint> = emptyList(),
)

fun earningsForCurrency(report: RiderEarningsResponse, currency: String): RiderEarningsView? {
    val row = report.currencies.firstOrNull { it.currency.equals(currency, ignoreCase = true) } ?: return null
    return row.toView(
        paymentNote = report.paymentNote.ifBlank { EARNINGS_PAYMENT_NOTE },
        period = report.period,
        grain = report.grain,
        from = report.from,
    )
}

fun showsPromotionalCredits(credits: String): Boolean {
    val amount = credits.trim().removePrefix("+")
    return amount.isNotEmpty() && amount != "0" && amount != "0.00" && !amount.startsWith("-")
}

fun earningsChartPoints(earnings: RiderEarningsView): List<RiderEarningsPoint> {
    if (!earningsChartReady(earnings)) {
        return emptyList()
    }
    if (earnings.period != "week") {
        return earnings.series
    }
    val plotted = earnings.series.associateBy { it.label }
    return listOf("Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun").map { label ->
        plotted[label] ?: RiderEarningsPoint(start = label, label = label, net = "0.00", plotted = false)
    }
}

fun earningsChartReady(earnings: RiderEarningsView): Boolean {
    if (earnings.completedDeliveries == 0 || earnings.series.isEmpty() || !earningsSeriesReconciles(earnings)) {
        return false
    }
    return earnings.series.any { it.plotted }
}

fun earningsGraphVisible(earnings: RiderEarningsView): Boolean {
    return earningsChartReady(earnings)
}

fun earningsPeriodEmpty(earnings: RiderEarningsView): Boolean {
    return earnings.completedDeliveries == 0
}

fun earningsGraphDaySelected(period: String, selectedDay: String?): Boolean {
    if (selectedDay == null) {
        return false
    }
    return period != "today" || selectedDay != earningsHarareToday()
}

fun earningsShowsEmptyState(
    period: String,
    selectedDay: String?,
    summary: RiderEarningsView?,
    chart: RiderEarningsView?,
): Boolean {
    if (summary == null) {
        return false
    }
    if (earningsGraphDaySelected(period, selectedDay)) {
        return earningsPeriodEmpty(chart ?: summary)
    }
    return earningsPeriodEmpty(summary)
}

fun earningsUsesWeekChart(period: String): Boolean {
    return period == "today" || period == "week"
}

fun earningsSeriesReconciles(earnings: RiderEarningsView): Boolean {
    val seriesCents = earnings.series.sumOf { moneyCents(it.net) ?: return false }
    val totalCents = moneyCents(earnings.net) ?: return false
    return seriesCents == totalCents
}

private fun RiderEarningsCurrencyTotal.toView(
    paymentNote: String,
    period: String,
    grain: String,
    from: String,
) = RiderEarningsView(
    currency = currency,
    completedDeliveries = completedDeliveries,
    gross = gross,
    platformFees = platformFees,
    promotionalCredits = promotionalCredits,
    net = net,
    paymentNote = paymentNote,
    period = period,
    grain = grain,
    from = from,
    series = series.map { it.toPoint() },
)

private fun RiderEarningsSeriesPoint.toPoint() = RiderEarningsPoint(
    start = start,
    label = label,
    net = net,
)

private fun moneyCents(value: String): Int? {
    val amount = value.trim().toBigDecimalOrNull() ?: return null
    return amount.movePointRight(2).intValueExact()
}
