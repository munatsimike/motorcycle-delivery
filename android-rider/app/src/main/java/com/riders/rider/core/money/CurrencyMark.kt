package com.riders.rider.core.money

private val moneyAmountPattern = Regex("""^(\d+)(?:\.(\d+))?$""")

private fun currencyMark(currency: String): String {
    return when (currency.trim().uppercase()) {
        "USD" -> "$"
        "ZWG" -> "ZiG"
        else -> currency.trim()
    }
}

fun moneyAmountLabel(amount: String): String {
    val trimmed = amount.trim()
    val sign = when (trimmed.firstOrNull()) {
        '-', '−' -> "−"
        '+' -> "+"
        else -> ""
    }
    return "$sign${displayMoneyAmount(trimmed.drop(sign.length))}"
}

fun moneyLabel(currency: String, amount: String): String {
    val mark = currencyMark(currency)
    val gap = if (mark == "$" || mark == "ZiG") "" else " "
    val trimmed = amount.trim()
    val sign = when (trimmed.firstOrNull()) {
        '-', '−' -> "−"
        '+' -> "+"
        else -> ""
    }
    return "$sign$mark$gap${displayMoneyAmount(trimmed.drop(sign.length))}"
}

private fun displayMoneyAmount(amount: String): String {
    val match = moneyAmountPattern.matchEntire(amount) ?: return amount
    val whole = match.groupValues[1].trimStart('0').ifEmpty { "0" }
    val fraction = match.groupValues[2].trimEnd('0')
    return if (fraction.isEmpty()) whole else "$whole.${fraction.padEnd(2, '0')}"
}
