package com.riders.rider.feature.offers.domain

enum class RiderNotificationAccess { Granted, CanAsk, Blocked }

enum class RiderPushToggleResult { On, Off, Failed, Stale }

fun riderAccountIdFromPayloadJson(json: String): String? {
    val match = Regex("\"sub\"\\s*:\\s*\"([^\"]+)\"").find(json) ?: return null
    val accountId = match.groupValues[1].trim()
    return accountId.takeIf { it.isNotEmpty() }
}

fun riderNotificationsEnabled(disabledAccountIds: Set<String>, accountId: String?): Boolean {
    if (accountId.isNullOrBlank()) return true
    return accountId !in disabledAccountIds
}

fun riderPushPreferenceAfter(disabledAccountIds: Set<String>, accountId: String, enabled: Boolean): Set<String> {
    return if (enabled) disabledAccountIds - accountId else disabledAccountIds + accountId
}

fun riderPushRegistrationAllowed(signedIn: Boolean, notificationsEnabled: Boolean): Boolean {
    return signedIn && notificationsEnabled
}

/** System notification permission. Turning the preference off does not change this. */
fun riderNotificationAccess(
    sdkInt: Int,
    permissionGranted: Boolean,
    systemNotificationsEnabled: Boolean,
    alreadyAsked: Boolean,
): RiderNotificationAccess {
    if (sdkInt < 33) {
        return if (systemNotificationsEnabled) RiderNotificationAccess.Granted else RiderNotificationAccess.Blocked
    }
    if (permissionGranted && systemNotificationsEnabled) return RiderNotificationAccess.Granted
    if (!permissionGranted && !alreadyAsked) return RiderNotificationAccess.CanAsk
    return RiderNotificationAccess.Blocked
}

fun riderNotificationStatus(preferenceOn: Boolean, access: RiderNotificationAccess): String {
    if (access == RiderNotificationAccess.Blocked && preferenceOn) return "Blocked in system settings"
    return if (preferenceOn && access == RiderNotificationAccess.Granted) "On" else "Off"
}

fun riderNotificationSwitchOn(preferenceOn: Boolean, access: RiderNotificationAccess): Boolean {
    return preferenceOn && access == RiderNotificationAccess.Granted
}

suspend fun applyRiderPushToggle(
    enabled: Boolean,
    token: String?,
    stillCurrent: () -> Boolean,
    resolveToken: suspend () -> String?,
    unregister: suspend (String) -> Boolean,
    register: suspend (String) -> Boolean,
    persistEnabled: (Boolean) -> Unit,
): RiderPushToggleResult {
    if (!stillCurrent()) return RiderPushToggleResult.Stale
    val deviceToken = token?.takeIf { it.isNotBlank() } ?: resolveToken()
    if (!stillCurrent()) return RiderPushToggleResult.Stale
    if (deviceToken.isNullOrBlank()) return RiderPushToggleResult.Failed
    if (enabled) {
        if (!register(deviceToken)) return if (stillCurrent()) RiderPushToggleResult.Failed else RiderPushToggleResult.Stale
        if (!stillCurrent()) {
            unregister(deviceToken)
            return RiderPushToggleResult.Stale
        }
        persistEnabled(true)
        return RiderPushToggleResult.On
    }
    if (!unregister(deviceToken)) return if (stillCurrent()) RiderPushToggleResult.Failed else RiderPushToggleResult.Stale
    if (!stillCurrent()) return RiderPushToggleResult.Stale
    persistEnabled(false)
    return RiderPushToggleResult.Off
}
