package com.riders.rider.feature.offers.domain

import com.riders.rider.feature.availability.domain.isDispatchUsable
import com.riders.rider.feature.delivery.domain.GeoPoint
import com.riders.rider.feature.delivery.domain.haversineMetres
import kotlin.math.ceil

// Assumed effective average speed for the rough pre-acceptance estimate.
// This is not a routed or traffic-aware ETA.
private const val ESTIMATED_PICKUP_SPEED_KMH = 25.0

/**
 * Approximate pickup ETA from a fresh GPS fix, rounded up to whole minutes.
 * A missing radius keeps the previous behaviour for a backend that does not send one.
 * The radius is the search snapshot, never a fixed 10 km cap.
 */
fun requestPickupEtaLabel(
    rider: GeoPoint?,
    pickup: GeoPoint?,
    fixAgeMillis: Long? = 0L,
    dispatchRadiusMetres: Int? = null,
): String? {
    if (rider == null || pickup == null || fixAgeMillis == null || !isDispatchUsable(fixAgeMillis, null)) {
        return null
    }
    val metres = haversineMetres(rider, pickup)
    if (dispatchRadiusMetres != null && metres > dispatchRadiusMetres) {
        return null
    }
    val minutes = ceil(metres / (ESTIMATED_PICKUP_SPEED_KMH * 1000.0 / 60.0)).toInt()
    if (minutes < 1) {
        return null
    }
    return "~$minutes min away"
}
