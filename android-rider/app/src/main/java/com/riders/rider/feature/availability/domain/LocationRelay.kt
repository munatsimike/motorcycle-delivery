package com.riders.rider.feature.availability.domain

import android.location.Location
import android.os.Build

data class GpsFix(
    val latitude: Double,
    val longitude: Double,
    val bearingDegrees: Float? = null,
    val speedMetresPerSecond: Float? = null,
    val bearingAccuracyDegrees: Float? = null,
    val accuracyMetres: Float? = null,
    val capturedAtMillis: Long? = null,
)

fun Location.isSimulatedLocation(): Boolean {
    return if (Build.VERSION.SDK_INT >= SIMULATED_LOCATION_API) {
        isMock
    } else {
        @Suppress("DEPRECATION")
        isFromMockProvider
    }
}

fun gpsFix(point: Location): GpsFix {
    val bearing = if (point.hasBearing()) point.bearing else null
    val speed = if (point.hasSpeed()) point.speed else null
    val bearingAccuracy = if (android.os.Build.VERSION.SDK_INT >= 26 && point.hasBearingAccuracy()) {
        point.bearingAccuracyDegrees
    } else {
        null
    }
    val accuracy = if (point.hasAccuracy()) point.accuracy else null
    return GpsFix(
        point.latitude,
        point.longitude,
        bearing,
        speed,
        bearingAccuracy,
        accuracy,
        capturedAtMillis = point.time.takeIf { it > 0L },
    )
}

/**
 * Accuracy from this fix only. A reading taken at a different time is not
 * attached to a newer coordinate.
 */
fun accuracyForFix(reading: Float?, fixAtMillis: Long, accuracyAtMillis: Long): Double? {
    if (fixAtMillis != accuracyAtMillis) {
        return null
    }
    return horizontalAccuracyMetres(reading)
}

/** Horizontal accuracy in metres. Invalid or missing readings are omitted, not fatal. */
fun horizontalAccuracyMetres(reading: Float?): Double? {
    val metres = reading?.toDouble() ?: return null
    if (!metres.isFinite() || metres <= 0.0 || metres > 1_000.0) {
        return null
    }
    return metres
}

class LocationRelay(
    @Suppress("unused") private val persist: (GpsFix) -> Unit = {},
    private val clock: () -> Long = { System.currentTimeMillis() },
) {
    private var lastConfirmedAtMillis: Long? = null
    private var lastAttemptAtMillis: Long? = null
    private var lastAttemptSucceeded = false

    suspend fun handle(active: Boolean, fix: GpsFix, upload: suspend (GpsFix) -> Boolean): Boolean {
        return handle(active, fix, ageMillis = 0L, accuracyMeters = null, upload = upload)
    }

    suspend fun handle(
        active: Boolean,
        fix: GpsFix,
        ageMillis: Long,
        accuracyMeters: Float?,
        simulated: Boolean = false,
        upload: suspend (GpsFix) -> Boolean,
    ): Boolean {
        if (!active || evaluateDispatchFix(simulated, ageMillis, accuracyMeters) != FixVerdict.Accept) {
            return false
        }
        val now = clock()
        if (!shouldSendUpload(now, lastConfirmedAtMillis, lastAttemptAtMillis, lastAttemptSucceeded)) {
            return false
        }
        lastAttemptAtMillis = now
        val confirmed = upload(fix)
        lastAttemptSucceeded = confirmed
        if (confirmed) {
            lastConfirmedAtMillis = now
        }
        return confirmed
    }
}
