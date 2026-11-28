package com.riders.rider.core.design

/** Severity is independent of snackbar timing and dismissal. */
enum class SnackbarSeverity(val backgroundArgb: Long) {
    Information(0xFF2C3330),
    Warning(0xFF925B12),
    Error(0xFFB42318),
}

/** Existing transient notices are errors unless they describe a known non-error condition.
 * Notification events use Information directly; they do not pass through this classifier.
 */
internal fun transientSnackbarSeverity(text: String, connectionFailure: Boolean): SnackbarSeverity {
    val message = text.trim().lowercase()
    return when {
        connectionFailure -> SnackbarSeverity.Information
        "insufficient wallet capacity" in message ||
            "insufficient wallet balance" in message ||
            "insufficient funds" in message ||
            "not enough wallet" in message -> SnackbarSeverity.Warning
        "no longer available" in message ||
            message.trimEnd('.', '!') in setOf("offer expired", "request expired", "this offer has expired", "this request has expired") ->
            SnackbarSeverity.Information
        else -> SnackbarSeverity.Error
    }
}
