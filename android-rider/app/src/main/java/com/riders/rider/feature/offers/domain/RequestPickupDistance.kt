package com.riders.rider.feature.offers.domain

import com.riders.rider.feature.delivery.domain.GeoPoint
import com.riders.rider.feature.delivery.domain.haversineMetres
import java.util.Locale

/** Direct distance only. Never present it as road distance or travel time. */
fun requestPickupDistanceLabel(rider: GeoPoint?, pickup: GeoPoint?): String? {
    if (rider == null || pickup == null) return null
    val metres = haversineMetres(rider, pickup)
    return if (metres < 1000) "$metres m direct"
    else String.format(Locale.US, "%.1f km direct", metres / 1000.0)
}
