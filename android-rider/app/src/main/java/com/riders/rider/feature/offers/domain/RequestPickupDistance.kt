package com.riders.rider.feature.offers.domain

import com.riders.rider.feature.availability.domain.isDispatchUsable
import com.riders.rider.feature.delivery.domain.GeoPoint
import com.riders.rider.feature.delivery.domain.haversineMetres
import kotlin.math.ceil

// Assumed effective average speed for the rough pre-acceptance estimate.
// This is not a routed or traffic-aware ETA.
private const val ESTIMATED_PICKUP_SPEED_KMH = 25.0

/**
 * Approximate pickup ETA from a fresh GPS fix and the exact pickup point,
 * rounded up to whole minutes. This is not a routed or traffic-aware ETA.
 *
 * A missing pickup, or a GPS fix that is too old to dispatch on, cannot be
 * estimated. The search radius stays a dispatch rule and does not hide an
 * estimate that can be calculated. A confirmed dispatch area is not an exact
 * pickup and must not be passed in here.
 */
fun requestPickupEtaLabel(
    rider: GeoPoint?,
    pickup: GeoPoint?,
    fixAgeMillis: Long? = 0L,
): String? {
    if (rider == null || pickup == null || fixAgeMillis == null || !isDispatchUsable(fixAgeMillis, null)) {
        return null
    }
    val metres = haversineMetres(rider, pickup)
    val minutes = ceil(metres / (ESTIMATED_PICKUP_SPEED_KMH * 1000.0 / 60.0)).toInt().coerceAtLeast(1)
    return "~$minutes min away"
}
