package com.riders.rider.feature.delivery.domain

import com.riders.rider.feature.availability.domain.LOCATION_MAX_FIX_AGE_MS
import com.riders.rider.feature.availability.domain.SIMULATED_LOCATION_MESSAGE

data class GeoPoint(val latitude: Double, val longitude: Double)

const val ROUTE_REFRESH_METRES = 50.0
const val ROUTE_REFRESH_INTERVAL_MS = 20_000L

/** Matches the backend active-route age. On-route guidance is reused until then. */
const val ROUTE_FRESHNESS_MS = 15 * 60 * 1000L

/** Straight-line arrival at the active pickup or drop-off. */
const val ARRIVAL_METRES = 50.0
const val ARRIVAL_MAX_METRES = 100.0

/**
 * Confirmation radius is at least 50 metres and at most 100.
 * Reported accuracy widens it up to that cap. A reading worse than 100 metres,
 * or an invalid accuracy, cannot establish arrival on its own.
 * A missing accuracy keeps the 50-metre floor and does not widen it.
 */
fun confirmationRadiusMetres(accuracyMetres: Float?): Double? {
    if (accuracyMetres == null) return ARRIVAL_METRES
    if (!accuracyMetres.isFinite() || accuracyMetres < 0f) return null
    if (accuracyMetres > ARRIVAL_MAX_METRES) return null
    return maxOf(ARRIVAL_METRES, accuracyMetres.toDouble())
}

fun withinConfirmation(rider: GeoPoint, stop: GeoPoint, accuracyMetres: Float?): Boolean {
    val radius = confirmationRadiusMetres(accuracyMetres) ?: return false
    return haversineMetres(rider, stop) <= radius
}

/**
 * Leaving is stricter than entering. The exit line is 25 metres beyond the
 * entry radius and never further than 125 metres. It does not grant arrival.
 * Two consecutive fresh readings beyond that line clear arrival. One unusable
 * fix keeps the last decision; the second consecutive unusable fix clears it.
 */
const val ARRIVAL_EXIT_MARGIN_METRES = 25.0
const val ARRIVAL_EXIT_CAP_METRES = 125.0
const val ARRIVAL_EXIT_READINGS = 2
const val ARRIVAL_STALE_READINGS = 2

const val CONFIRM_LOCATION_REQUIRED =
    "A current location is required to confirm. Check your location settings and try again."
const val CONFIRM_OUTSIDE = "Move closer before confirming this stop."

data class ArrivalEligibility(
    val arrived: Boolean = false,
    val outsideStreak: Int = 0,
    val staleStreak: Int = 0,
)

data class ConfirmationSample(
    val rider: GeoPoint,
    val accuracyMetres: Float?,
    val ageMillis: Long,
    val capturedAtMillis: Long? = null,
)

fun arrivalExitMetres(accuracyMetres: Float?): Double? {
    val entry = confirmationRadiusMetres(accuracyMetres) ?: return null
    return minOf(entry + ARRIVAL_EXIT_MARGIN_METRES, ARRIVAL_EXIT_CAP_METRES)
}

fun nextArrivalEligibility(
    current: ArrivalEligibility,
    rider: GeoPoint?,
    stop: GeoPoint?,
    fixUsable: Boolean,
    accuracyMetres: Float?,
): ArrivalEligibility {
    if (!fixUsable || rider == null || stop == null) {
        val stale = current.staleStreak + 1
        return if (stale >= ARRIVAL_STALE_READINGS) {
            ArrivalEligibility()
        } else {
            current.copy(outsideStreak = 0, staleStreak = stale)
        }
    }
    if (withinConfirmation(rider, stop, accuracyMetres)) {
        return ArrivalEligibility(arrived = true)
    }
    val exit = arrivalExitMetres(accuracyMetres)
        ?: return current.copy(outsideStreak = 0, staleStreak = 0)
    if (!current.arrived || haversineMetres(rider, stop) <= exit) {
        return ArrivalEligibility(arrived = current.arrived)
    }
    val streak = current.outsideStreak + 1
    return if (streak >= ARRIVAL_EXIT_READINGS) {
        ArrivalEligibility()
    } else {
        current.copy(outsideStreak = streak, staleStreak = 0)
    }
}

fun confirmationNeedsAnotherReading(sample: ConfirmationSample?, stop: GeoPoint): Boolean {
    if (sample == null || sample.ageMillis !in 0..LOCATION_MAX_FIX_AGE_MS) {
        return true
    }
    val accuracy = sample.accuracyMetres
    if (accuracy != null && (!accuracy.isFinite() || accuracy < 0f || accuracy > ARRIVAL_MAX_METRES)) {
        return true
    }
    return !withinConfirmation(sample.rider, stop, accuracy)
}

fun preferConfirmationSample(first: ConfirmationSample?, second: ConfirmationSample?): ConfirmationSample? {
    return listOfNotNull(first, second)
        .filter { it.ageMillis in 0..LOCATION_MAX_FIX_AGE_MS }
        .minWithOrNull(
            compareBy<ConfirmationSample> {
                it.accuracyMetres?.takeIf { accuracy -> accuracy.isFinite() && accuracy > 0f } ?: Float.MAX_VALUE
            }.thenBy { it.ageMillis },
        )
}

fun confirmationBlocked(
    exempt: Boolean,
    simulated: Boolean,
    rider: GeoPoint?,
    stop: GeoPoint?,
    fixUsable: Boolean,
    accuracyMetres: Float?,
): String? {
    if (exempt) return null
    if (simulated && (!fixUsable || rider == null)) {
        return SIMULATED_LOCATION_MESSAGE
    }
    if (!fixUsable || rider == null || stop == null) return CONFIRM_LOCATION_REQUIRED
    if (withinConfirmation(rider, stop, accuracyMetres)) return null
    if (confirmationRadiusMetres(accuracyMetres) == null) return CONFIRM_LOCATION_REQUIRED
    return CONFIRM_OUTSIDE
}

/** Two markers closer than this share one street-level camera instead of a bounds fit. */
const val SAME_PLACE_METRES = 40.0

/** Zoom used when the rider and pickup are effectively the same place. */
const val STREET_LEVEL_ZOOM = 17f

/** Inside this distance the camera leaves the whole route and shows the pickup street. */
const val NEAR_PLACE_METRES = 700.0

/** Closest frame. Wide enough for the pickup block and the place names around it. */
const val NEAR_PLACE_SPAN_METRES = 320.0

/**
 * Shortest ground the delivered-pin camera may show. A single point is expanded
 * to this span so the fit does not zoom into the street.
 */
const val MIN_FRAME_SPAN_METRES = 1_500.0

/** Shortest ground the collection and request route cameras may show. */
const val ROUTE_MIN_FRAME_SPAN_METRES = 1_000.0

/** Street-level zoom used when the rider is at the pickup. */
const val NEAR_PLACE_ZOOM = 17f

/** Widest zoom that still shows nearby places while the rider is approaching. */
const val APPROACH_PLACE_ZOOM = 15.5f

private const val METRES_PER_LATITUDE = 111_320.0

fun parseGeoPoint(latitude: String?, longitude: String?): GeoPoint? {
    val lat = latitude?.trim()?.toDoubleOrNull() ?: return null
    val lng = longitude?.trim()?.toDoubleOrNull() ?: return null
    if (!lat.isFinite() || !lng.isFinite() || lat !in -90.0..90.0 || lng !in -180.0..180.0) {
        return null
    }
    return GeoPoint(lat, lng)
}

fun riderReachedPickup(rider: GeoPoint, pickup: GeoPoint, radiusMetres: Double = ARRIVAL_METRES): Boolean {
    return haversineMetres(rider, pickup) <= radiusMetres
}

fun riderReachedDropoff(rider: GeoPoint, dropoff: GeoPoint, radiusMetres: Double = ARRIVAL_METRES): Boolean {
    return haversineMetres(rider, dropoff) <= radiusMetres
}

/** A missing, stale, or unusable fix is not arrival. */
fun dropoffArrivalReading(
    rider: GeoPoint?,
    dropoff: GeoPoint?,
    fixUsable: Boolean,
    accuracyMetres: Float? = 0f,
): Boolean {
    if (!fixUsable || rider == null || dropoff == null) {
        return false
    }
    return withinConfirmation(rider, dropoff, accuracyMetres)
}

/** A missing reading does not keep arrival. Departure uses [nextArrivalEligibility]. */
fun retainDropoffArrival(confirmed: Boolean, reading: Boolean): Boolean = confirmed && reading

enum class CollectedPrimaryAction {
    NavigateToDropoff,
    MarkAsDelivered,
}

/**
 * One primary action. A confirmed arrival replaces navigation.
 * Without a destination point, or without location permission, the geofence cannot run,
 * so the existing confirmation action stays available.
 */
fun collectedPrimaryAction(
    arrived: Boolean,
    dropoffKnown: Boolean,
    locationGranted: Boolean,
): CollectedPrimaryAction {
    if (arrived || !dropoffKnown || !locationGranted) {
        return CollectedPrimaryAction.MarkAsDelivered
    }
    return CollectedPrimaryAction.NavigateToDropoff
}

/** True when the camera should show the pickup and the places around it, not the whole route. */
fun framesNearbyPlace(rider: GeoPoint?, pickup: GeoPoint?): Boolean {
    if (pickup == null) {
        return false
    }
    if (rider == null) {
        return true
    }
    return metresBetween(rider, pickup) <= NEAR_PLACE_METRES
}

/**
 * Zoom for a rider who is near the pickup. A rider at the door stays at street level.
 * A rider still a few blocks out zooms out just enough to keep both of them in frame.
 */
fun nearPlaceZoom(distanceMetres: Double?): Float {
    val span = if (distanceMetres == null) {
        NEAR_PLACE_SPAN_METRES
    } else {
        (distanceMetres * 2.4).coerceAtLeast(NEAR_PLACE_SPAN_METRES)
    }
    val zoom = NEAR_PLACE_ZOOM - (Math.log(span / NEAR_PLACE_SPAN_METRES) / Math.log(2.0)).toFloat()
    return zoom.coerceIn(APPROACH_PLACE_ZOOM, NEAR_PLACE_ZOOM)
}

data class CollectionCameraFrame(
    val center: GeoPoint,
    val streetLevel: Boolean,
    val points: List<GeoPoint>,
)

/**
 * Frames the road line together with the rider and pickup. A bend that leaves the
 * straight line between the markers is included. A cluster inside [SAME_PLACE_METRES]
 * stays at street level so padding does not zoom the camera out across the city.
 */
fun collectionCameraFrame(
    rider: GeoPoint?,
    pickup: GeoPoint?,
    route: List<GeoPoint> = emptyList(),
): CollectionCameraFrame? {
    val points = ArrayList<GeoPoint>(route.size + 2)
    if (rider != null) {
        points.add(rider)
    }
    if (pickup != null) {
        points.add(pickup)
    }
    for (point in route) {
        if (point.latitude.isFinite() && point.longitude.isFinite()) {
            points.add(point)
        }
    }
    if (points.isEmpty()) {
        return null
    }
    var minLatitude = points[0].latitude
    var maxLatitude = minLatitude
    var minLongitude = points[0].longitude
    var maxLongitude = minLongitude
    for (point in points) {
        if (point.latitude < minLatitude) minLatitude = point.latitude
        if (point.latitude > maxLatitude) maxLatitude = point.latitude
        if (point.longitude < minLongitude) minLongitude = point.longitude
        if (point.longitude > maxLongitude) maxLongitude = point.longitude
    }
    val center = GeoPoint((minLatitude + maxLatitude) / 2.0, (minLongitude + maxLongitude) / 2.0)
    val span = metresBetween(GeoPoint(minLatitude, minLongitude), GeoPoint(maxLatitude, maxLongitude))
    return CollectionCameraFrame(center, span <= SAME_PLACE_METRES, points)
}

/**
 * Keeps every marker and route point, and grows a short frame to [minSpanMetres]
 * on both axes around the same center. A route that is already wider is unchanged.
 */
fun withMinimumCameraSpan(
    points: List<GeoPoint>,
    minSpanMetres: Double = MIN_FRAME_SPAN_METRES,
): List<GeoPoint> {
    if (points.isEmpty() || minSpanMetres <= 0.0 || !minSpanMetres.isFinite()) {
        return points
    }
    var minLatitude = points[0].latitude
    var maxLatitude = minLatitude
    var minLongitude = points[0].longitude
    var maxLongitude = minLongitude
    for (point in points) {
        if (point.latitude < minLatitude) minLatitude = point.latitude
        if (point.latitude > maxLatitude) maxLatitude = point.latitude
        if (point.longitude < minLongitude) minLongitude = point.longitude
        if (point.longitude > maxLongitude) maxLongitude = point.longitude
    }
    val midLatitude = (minLatitude + maxLatitude) / 2.0
    val midLongitude = (minLongitude + maxLongitude) / 2.0
    val latitudeSpan = (maxLatitude - minLatitude) * METRES_PER_LATITUDE
    val longitudeScale = METRES_PER_LATITUDE * Math.cos(Math.toRadians(midLatitude)).coerceAtLeast(0.2)
    val longitudeSpan = (maxLongitude - minLongitude) * longitudeScale
    if (latitudeSpan >= minSpanMetres && longitudeSpan >= minSpanMetres) {
        return points
    }
    val halfLatitude = maxOf(latitudeSpan, minSpanMetres) / 2.0 / METRES_PER_LATITUDE
    val halfLongitude = maxOf(longitudeSpan, minSpanMetres) / 2.0 / longitudeScale
    return points + listOf(
        GeoPoint(midLatitude - halfLatitude, midLongitude - halfLongitude),
        GeoPoint(midLatitude + halfLatitude, midLongitude + halfLongitude),
    )
}

/** Marker inset in pixels. A map that has not been laid out has no padding yet. */
fun collectionMarkerPaddingPx(clearanceDp: Float, density: Float): Int {
    if (clearanceDp <= 0f || !clearanceDp.isFinite() || density <= 0f || !density.isFinite()) {
        return 0
    }
    return (clearanceDp * density).toInt()
}

/** Space on each side of the route, enough for a centre-anchored pin. */
const val REQUEST_SIDE_PADDING_DP = 32f

/** Close control clearance under the status bar. */
const val REQUEST_TOP_CHROME_DP = 64f

/**
 * Distance tag above a 90dp motorcycle: the pill, the 8dp gap, and half the bike.
 * Applied only while that marker is on the map.
 */
const val REQUEST_TAG_CLEARANCE_DP = 88f

/** Lower half of a centre-anchored pin, so it sits above the measured card. */
const val REQUEST_PIN_CLEARANCE_DP = 12f

/** Lower half of the 90dp motorcycle, so the bike sits above the measured card. */
const val REQUEST_RIDER_CLEARANCE_DP = 45f

private const val REQUEST_MIN_VIEW_PX = 96

data class RequestCameraInsets(
    val startPx: Int,
    val topPx: Int,
    val endPx: Int,
    val bottomPx: Int,
)

/**
 * Insets the request camera to the map above the measured card.
 * The bottom inset is that card height plus the marker that hangs below its anchor.
 * Tag clearance is added for the motorcycle or request stop labels. No extra geographic margin.
 */
fun requestCameraInsets(
    mapWidthPx: Int,
    mapHeightPx: Int,
    density: Float,
    statusTopPx: Int,
    sheetOverlapPx: Int,
    includeRider: Boolean,
    includeRequestTags: Boolean = false,
): RequestCameraInsets {
    val scale = if (density.isFinite() && density > 0f) density else 1f
    val side = ((if (includeRequestTags) 76f else REQUEST_SIDE_PADDING_DP) * scale).toInt()
    val markerTop = when {
        includeRider -> REQUEST_TAG_CLEARANCE_DP
        includeRequestTags -> 54f
        else -> 0f
    }
    val markerBottom = if (includeRider) REQUEST_RIDER_CLEARANCE_DP else REQUEST_PIN_CLEARANCE_DP
    val topDesired = statusTopPx.coerceAtLeast(0) + ((REQUEST_TOP_CHROME_DP + markerTop) * scale).toInt()
    val bottomDesired = sheetOverlapPx.coerceAtLeast(0) + (markerBottom * scale).toInt()
    val height = mapHeightPx.coerceAtLeast(0)
    val available = (height - REQUEST_MIN_VIEW_PX).coerceAtLeast(0)
    val bottomFloor = sheetOverlapPx.coerceIn(0, available)
    val top = topDesired.coerceAtMost((available - bottomFloor).coerceAtLeast(0))
    val bottomRoom = (available - top).coerceAtLeast(bottomFloor)
    val bottom = bottomDesired.coerceAtMost(bottomRoom).coerceAtLeast(bottomFloor)
    val sideCap = (mapWidthPx.coerceAtLeast(0) - REQUEST_MIN_VIEW_PX).coerceAtLeast(0) / 2
    val sideInset = side.coerceAtMost(sideCap)
    return RequestCameraInsets(sideInset, top, sideInset, bottom)
}

/**
 * Road distance and travel time from the routing service. Missing or invalid
 * values stay hidden rather than being estimated from a straight line.
 */
const val PICKUP_ARRIVED_TAG = "Arrived"

/** Same Haversine rounding the customer site uses for the arrival check. */
fun haversineMetres(from: GeoPoint, to: GeoPoint): Int {
    val earth = 6_371_000.0
    val latitudeA = Math.toRadians(from.latitude)
    val latitudeB = Math.toRadians(to.latitude)
    val deltaLatitude = latitudeB - latitudeA
    val deltaLongitude = Math.toRadians(to.longitude - from.longitude)
    val haversine = Math.sin(deltaLatitude / 2).let { it * it } +
        Math.cos(latitudeA) * Math.cos(latitudeB) * Math.sin(deltaLongitude / 2).let { it * it }
    val arc = 2 * Math.atan2(Math.sqrt(haversine), Math.sqrt(1 - haversine))
    return Math.floor(earth * arc + 0.5).toInt()
}

/**
 * Distance tag for the active stop. Within [ARRIVAL_METRES] straight-line metres the tag says arrived.
 * A missing fix keeps the driving distance. This does not change the stored route.
 */
fun pickupTagLabel(rider: GeoPoint?, stop: GeoPoint?, roadMetres: Double?, roadSeconds: Int?): String? {
    if (rider != null && stop != null) {
        val straight = haversineMetres(rider, stop)
        if (straight in 0..ARRIVAL_METRES.toInt()) {
            return PICKUP_ARRIVED_TAG
        }
    }
    return approachSummary(roadMetres, roadSeconds)
}

fun approachSummary(metres: Double?, seconds: Int?): String? {
    if (metres == null || seconds == null || !metres.isFinite() || metres <= 0.0 || seconds < 0) {
        return null
    }
    val distance = if (metres < 1_000.0) {
        "${metres.toInt()} m"
    } else {
        val kilometres = metres / 1_000.0
        if (kilometres >= 10.0) "${kilometres.toInt()} km" else String.format(java.util.Locale.US, "%.1f km", kilometres)
    }
    val time = if (seconds < 60) "< 1 min" else "${(seconds + 30) / 60} min"
    return "$distance · $time"
}

/** Moves the map target south so the pickup sits in the open map above a bottom sheet. */
fun placeCameraTarget(pickup: GeoPoint, zoom: Float, liftPixels: Float): GeoPoint {
    if (liftPixels <= 0f || !zoom.isFinite()) {
        return pickup
    }
    val degreesPerPixel = 360.0 / (256.0 * Math.pow(2.0, zoom.toDouble()))
    return GeoPoint(pickup.latitude - liftPixels * degreesPerPixel, pickup.longitude)
}

fun metresBetween(from: GeoPoint, to: GeoPoint): Double {
    val latitude = (to.latitude - from.latitude) * METRES_PER_LATITUDE
    val longitude = (to.longitude - from.longitude) * METRES_PER_LATITUDE * Math.cos(Math.toRadians(from.latitude))
    return Math.hypot(latitude, longitude)
}

/**
 * The first request is immediate. Later requests wait for both a meaningful
 * move and a quiet interval so a moving rider does not refetch on every fix.
 */
fun shouldRequestPickupRoute(
    lastOrigin: GeoPoint?,
    nextOrigin: GeoPoint,
    lastRequestAtMillis: Long?,
    nowMillis: Long,
): Boolean {
    if (lastRequestAtMillis != null && nowMillis - lastRequestAtMillis < ROUTE_REFRESH_INTERVAL_MS) {
        return false
    }
    if (lastOrigin == null) {
        return true
    }
    return metresBetween(lastOrigin, nextOrigin) >= ROUTE_REFRESH_METRES
}

fun decodeEncodedPolyline(encoded: String): List<GeoPoint> {
    val points = ArrayList<GeoPoint>()
    var index = 0
    var latitude = 0
    var longitude = 0
    while (index < encoded.length) {
        val latitudeDelta = decodeSigned(encoded, index) ?: return emptyList()
        index = latitudeDelta.next
        latitude += latitudeDelta.value
        val longitudeDelta = decodeSigned(encoded, index) ?: return emptyList()
        index = longitudeDelta.next
        longitude += longitudeDelta.value
        points.add(GeoPoint(latitude / 1e5, longitude / 1e5))
    }
    return roadLine(points)
}

fun decodeRouteLine(points: List<GeoPoint>): List<GeoPoint> = roadLine(points)

fun roadLine(points: List<GeoPoint>): List<GeoPoint> {
    val usable = points.filter { it.latitude.isFinite() && it.longitude.isFinite() }
    return if (usable.size > 1) usable else emptyList()
}

/** A provider road, including a straight road of two distinct points. Duplicate and invalid paths are empty. */
fun drivingRouteLine(points: List<GeoPoint>): List<GeoPoint> = navigationPath(points)

/** A snapped road may start a short distance from the GPS fix. Farther than this, it is not the rider's route. */
const val LIVE_ROUTE_ORIGIN_METRES = 150.0

/** Drop-off roads can end on the nearest driveable point rather than the exact pin. */
const val LIVE_ROUTE_DESTINATION_METRES = 250.0

/**
 * A road that starts near the rider and ends near the drop-off.
 * Two distinct provider points are enough. A duplicate-point path is not.
 */
fun isRiderDropoffRoad(line: List<GeoPoint>, rider: GeoPoint, dropoff: GeoPoint): Boolean {
    val road = drivingRouteLine(line)
    if (road.size < 2) {
        return false
    }
    return metresBetween(road.first(), rider) <= LIVE_ROUTE_ORIGIN_METRES &&
        metresBetween(road.last(), dropoff) <= LIVE_ROUTE_DESTINATION_METRES
}

fun deliveryRouteKey(pickup: GeoPoint, dropoff: GeoPoint): String {
    return listOf(pickup.latitude, pickup.longitude, dropoff.latitude, dropoff.longitude)
        .joinToString("|") { String.format(java.util.Locale.US, "%.5f", it) }
}

private data class Decoded(val value: Int, val next: Int)

private fun decodeSigned(encoded: String, start: Int): Decoded? {
    var index = start
    var shift = 0
    var result = 0
    while (index < encoded.length && shift <= 30) {
        val chunk = encoded[index].code - 63
        index += 1
        if (chunk < 0) {
            return null
        }
        result = result or ((chunk and 0x1f) shl shift)
        shift += 5
        if (chunk < 0x20) {
            val value = if (result and 1 == 1) (result shr 1).inv() else result shr 1
            return Decoded(value, index)
        }
    }
    return null
}
