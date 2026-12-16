package com.riders.rider.core.text

import java.util.Locale

/** Brands written as acronyms. Ordinary words such as Ace and Black stay in title case. */
private val motorcycleAcronyms = setOf("BMW", "KYMCO", "KTM", "SYM", "TVS")
private val modelTokens = setOf("BM", "CB", "CBR", "CG", "XL", "XR", "YBR")
private val hintAcronyms = motorcycleAcronyms + setOf("CBD", "OK", "PO", "NW", "NE", "SW", "SE")
private val modelCode = Regex("^(?=.*\\d)(?=.*\\p{L})[\\p{L}\\d-]+$")
private val lettersOnly = Regex("^[\\p{L}]+$")
private val digitsOnly = Regex("^\\d+$")
private val affix = Regex("^([^\\p{L}\\p{N}]*)(.*?)([^\\p{L}\\p{N}]*)$")

/** Title case for a motorcycle make, model, or colour. Registration numbers are not passed here. */
fun formatMotorcycleText(value: String): String {
    return value.trim().replace(Regex("\\s+"), " ")
        .split(' ')
        .filter { it.isNotEmpty() }
        .joinToString(" ") { formatMotorcycleWord(it) }
}

/** Make and model as shown beside a registration number. */
fun motorcycleName(make: String, model: String): String {
    return listOf(formatMotorcycleText(make), formatMotorcycleText(model))
        .filter { it.isNotBlank() }
        .joinToString(" ")
}

/** Sentence case for a pickup or drop-off hint. Blank text stays blank. */
fun formatStopHint(value: String): String {
    val trimmed = value.trim()
    if (trimmed.isEmpty()) return ""
    var capitalised = false
    return Regex("\\S+").replace(trimmed) { match ->
        val word = match.value
        val formatted = formatHintWord(word)
        if (capitalised) return@replace formatted
        val core = hintCore(word)
        if (core.uppercase(Locale.ROOT) in hintAcronyms || modelCode.matches(core) || digitsOnly.matches(core)) {
            if (formatted.any { it.isLetter() }) capitalised = true
            return@replace formatted
        }
        if (formatted.none { it.isLetter() }) return@replace formatted
        capitalised = true
        capitaliseFirstLetter(formatted)
    }
}

private fun formatMotorcycleWord(word: String): String {
    val acronym = word.uppercase(Locale.ROOT)
    if (acronym in motorcycleAcronyms || acronym in modelTokens) return acronym
    if (modelCode.matches(word)) return acronym
    return titleWord(word)
}

private fun titleWord(word: String): String {
    if (word.length > 3 && word.startsWith("mc", ignoreCase = true) && word.drop(2).firstOrNull()?.isLetter() == true) {
        val rest = word.drop(2)
        return "Mc${rest.take(1).uppercase(Locale.ROOT)}${rest.drop(1).lowercase(Locale.ROOT)}"
    }
    val out = StringBuilder()
    val part = StringBuilder()
    fun flush() {
        if (part.isEmpty()) return
        val text = part.toString()
        out.append(text.take(1).uppercase(Locale.ROOT))
        out.append(text.drop(1).lowercase(Locale.ROOT))
        part.clear()
    }
    for (character in word) {
        if (character == '-' || character == '\'' || character == '’') {
            flush()
            out.append(character)
        } else {
            part.append(character)
        }
    }
    flush()
    return out.toString()
}

private fun formatHintWord(word: String): String {
    val (lead, core, tail) = splitAffix(word)
    if (core.isEmpty()) return word
    val acronym = core.uppercase(Locale.ROOT)
    if (acronym in hintAcronyms && lettersOnly.matches(core)) return "$lead$acronym$tail"
    if (modelCode.matches(core)) return "$lead$acronym$tail"
    if (digitsOnly.matches(core)) return "$lead$core$tail"
    return "$lead${core.lowercase(Locale.ROOT)}$tail"
}

private fun hintCore(word: String): String = splitAffix(word).second

private fun splitAffix(word: String): Triple<String, String, String> {
    val match = affix.matchEntire(word) ?: return Triple("", word, "")
    return Triple(match.groupValues[1], match.groupValues[2], match.groupValues[3])
}

private fun capitaliseFirstLetter(word: String): String {
    val characters = word.toMutableList()
    val index = characters.indexOfFirst { it.isLetter() }
    if (index < 0) return word
    characters[index] = characters[index].uppercase(Locale.ROOT).first()
    return characters.joinToString("")
}
