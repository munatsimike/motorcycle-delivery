package com.riders.rider.feature.delivery.domain

import com.riders.rider.core.network.ApiError

/** Rolling provider-failure window, matching the backend active-route budget. */
const val ROUTE_OUTAGE_WINDOW_MS = 10 * 60 * 1000L
const val ROUTE_OUTAGE_ATTEMPT_LIMIT = 3

enum class RouteFailureKind {
    PROVIDER,
    CONNECTIVITY,
    AUTH,
    DELIVERY_ENDED,
}

class RouteFailureBudget {
    private val providerFailures = ArrayDeque<Long>()
    private var authBlocked = false
    private var ended = false
    private var inFlight = false

    fun allow(nowMillis: Long, connected: Boolean): Boolean {
        if (ended || authBlocked || !connected || inFlight) {
            return false
        }
        return recentProviderFailures(nowMillis) < ROUTE_OUTAGE_ATTEMPT_LIMIT
    }

    fun begin(nowMillis: Long, connected: Boolean): Boolean {
        if (!allow(nowMillis, connected)) {
            return false
        }
        inFlight = true
        return true
    }

    fun finish() {
        inFlight = false
    }

    fun record(nowMillis: Long, kind: RouteFailureKind) {
        when (kind) {
            RouteFailureKind.CONNECTIVITY -> Unit
            RouteFailureKind.AUTH -> authBlocked = true
            RouteFailureKind.DELIVERY_ENDED -> ended = true
            RouteFailureKind.PROVIDER -> providerFailures.addLast(nowMillis)
        }
    }

    fun succeed() {
        authBlocked = false
        ended = false
        providerFailures.clear()
    }

    fun reset() {
        providerFailures.clear()
        authBlocked = false
        ended = false
        inFlight = false
    }

    private fun recentProviderFailures(nowMillis: Long): Int {
        while (providerFailures.isNotEmpty() && nowMillis - providerFailures.first() >= ROUTE_OUTAGE_WINDOW_MS) {
            providerFailures.removeFirst()
        }
        return providerFailures.size
    }
}

fun routeFailureKind(error: ApiError): RouteFailureKind {
    return when (error) {
        ApiError.Network,
        ApiError.Timeout,
        ApiError.SessionUncertain,
        -> RouteFailureKind.CONNECTIVITY
        ApiError.SessionEnded,
        ApiError.Forbidden,
        ApiError.SignedInElsewhere,
        -> RouteFailureKind.AUTH
        is ApiError.Unexpected -> if (error.message.contains("not found", ignoreCase = true)) {
            RouteFailureKind.DELIVERY_ENDED
        } else {
            RouteFailureKind.PROVIDER
        }
        else -> RouteFailureKind.PROVIDER
    }
}

data class HeldNavigationRoute(
    val key: String,
    val path: List<GeoPoint>,
    val display: List<GeoPoint>,
    val metres: Double?,
    val seconds: Int?,
    val fetchedAtMillis: Long,
    val steps: List<RouteManeuver> = emptyList(),
)

fun navigationRouteKey(assignmentId: String, dropoff: Boolean, destination: GeoPoint): String {
    return "$assignmentId:$dropoff:${destination.latitude}:${destination.longitude}"
}

fun reusableHeldRoute(held: HeldNavigationRoute?, key: String, nowMillis: Long): HeldNavigationRoute? {
    if (held == null || held.key != key || held.path.size < 2) {
        return null
    }
    if (nowMillis - held.fetchedAtMillis >= ROUTE_FRESHNESS_MS) {
        return null
    }
    return held
}

object NavigationRoutes {
    var held: HeldNavigationRoute? = null
        private set
    var guidanceSuspended: Boolean = false
        private set

    fun remember(route: HeldNavigationRoute) {
        if (route.path.size >= 2) {
            held = route
        }
    }

    fun take(key: String, nowMillis: Long): HeldNavigationRoute? = reusableHeldRoute(held, key, nowMillis)

    fun suspendGuidance() {
        guidanceSuspended = true
    }

    fun resumeGuidance() {
        guidanceSuspended = false
    }

    fun clear() {
        held = null
        guidanceSuspended = false
    }
}

object RouteAttempts {
    private val budget = RouteFailureBudget()
    private var lastRequestAtMillis: Long? = null
    private var boundKey: String? = null

    fun lastRequestAt(): Long? = lastRequestAtMillis

    fun bind(key: String) {
        if (routeKeyChanged(boundKey, key)) {
            budget.reset()
            lastRequestAtMillis = null
            NavigationRoutes.clear()
        }
        boundKey = key
    }

    fun allow(nowMillis: Long, connected: Boolean): Boolean = budget.allow(nowMillis, connected)

    fun begin(nowMillis: Long, connected: Boolean): Boolean {
        if (!budget.begin(nowMillis, connected)) {
            return false
        }
        lastRequestAtMillis = nowMillis
        return true
    }

    fun finish() {
        budget.finish()
    }

    fun record(nowMillis: Long, kind: RouteFailureKind) {
        budget.record(nowMillis, kind)
    }

    fun succeed() {
        budget.succeed()
    }

    fun reset() {
        budget.reset()
        lastRequestAtMillis = null
    }

    fun clearSession() {
        reset()
        boundKey = null
        NavigationRoutes.clear()
    }
}

/** Provider fetch time wins. A missing field falls back to when this device accepted the response. */
fun acceptedRouteFetchedAt(routeFetchedAt: String?, receivedAtMillis: Long): Long {
    return parseRouteFetchedAt(routeFetchedAt) ?: receivedAtMillis
}

/** A different assignment, leg, or destination. Opening another screen for the same key does not. */
fun routeKeyChanged(previous: String?, next: String): Boolean {
    return previous != null && previous != next
}

fun parseRouteFetchedAt(value: String?): Long? {
    if (value.isNullOrBlank()) {
        return null
    }
    return try {
        java.time.Instant.parse(value).toEpochMilli()
    } catch (_: Exception) {
        null
    }
}
