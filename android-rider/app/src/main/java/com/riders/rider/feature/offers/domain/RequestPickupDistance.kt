package com.riders.rider.feature.offers.domain

import com.riders.rider.feature.delivery.domain.GeoPoint
import com.riders.rider.feature.delivery.domain.haversineMetres
import kotlin.math.ceil

// Assumed effective average speed for the rough pre-acceptance estimate.
// This is not a routed or traffic-aware ETA.
private const val ESTIMATED_PICKUP_SPEED_KMH = 25.0

/** Approximate pickup ETA from a fresh GPS fix, rounded up to whole minutes. */
fun requestPickupEtaLabel(rider: GeoPoint?, pickup: GeoPoint?): String? {
    if (rider == null || pickup == null) return null
    val metres = haversineMetres(rider, pickup)
    val minutes = ceil(metres / (ESTIMATED_PICKUP_SPEED_KMH * 1000.0 / 60.0))
        .toInt().coerceAtLeast(1)
    return "~$minutes min away"
}
