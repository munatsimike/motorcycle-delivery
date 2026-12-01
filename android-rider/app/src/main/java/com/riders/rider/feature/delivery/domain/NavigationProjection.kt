package com.riders.rider.feature.delivery.domain

import kotlin.math.abs

/** Matches the active-leg window. Forty metres absorbs GPS jitter; four hundred covers a short gap. */
const val NAVIGATION_LOOKBEHIND_METRES = 40.0
const val NAVIGATION_LOOKAHEAD_METRES = 400.0
const val NAVIGATION_REVERSE_METRES = 40.0
private const val GAP_RESUME_METRES = 300.0
private const val HEADING_KEEP_DEGREES = 70f
private const val HEADING_SWITCH_DEGREES = 50f
private const val OPPOSITE_HEADING_DEGREES = 110f

enum class RouteMatch {
    ON,
    AHEAD,
    REVERSE,
    OFF,
}

data class NavigationProjection(
    val kind: RouteMatch,
    val alongMetres: Double,
    val distanceMetres: Double,
    val segmentIndex: Int,
)

private data class Candidate(
    val segmentIndex: Int,
    val alongMetres: Double,
    val distanceMetres: Double,
)

/**
 * Projects the rider inside the progress window. A later visit to the same
 * junction loses to the segment nearest the cursor, and a reliable heading
 * breaks a tie at an intersection. A long gap can resume only while it still
 * travels forward along the route.
 */
fun classifyNavigation(
    rider: GeoPoint,
    path: List<GeoPoint>,
    cursorMetres: Double,
    corridorMetres: Double,
    headingDegrees: Float?,
): NavigationProjection {
    if (path.size < 2) {
        return NavigationProjection(RouteMatch.OFF, cursorMetres, Double.POSITIVE_INFINITY, 0)
    }
    val cursor = cursorMetres.coerceAtLeast(0.0)
    val windowAll = candidates(path, rider, cursor - NAVIGATION_LOOKBEHIND_METRES, cursor + NAVIGATION_LOOKAHEAD_METRES)
    val nearestWindow = windowAll.minByOrNull { it.distanceMetres }
    val window = windowAll.filter { it.distanceMetres <= corridorMetres && !foldedBack(path, cursor, it.alongMetres) }
    val hit = chooseCandidate(path, window, cursor, headingDegrees)
    if (hit != null) {
        return NavigationProjection(RouteMatch.ON, hit.alongMetres, hit.distanceMetres, hit.segmentIndex)
    }
    val behind = candidates(path, rider, 0.0, (cursor - NAVIGATION_REVERSE_METRES).coerceAtLeast(0.0))
        .filter { it.distanceMetres <= corridorMetres && cursor - it.alongMetres > NAVIGATION_REVERSE_METRES }
        .minByOrNull { it.distanceMetres }
    if (behind != null) {
        return NavigationProjection(RouteMatch.REVERSE, behind.alongMetres, behind.distanceMetres, behind.segmentIndex)
    }
    val folded = windowAll.filter { it.distanceMetres <= corridorMetres }.minByOrNull { it.distanceMetres }
    if (folded != null) {
        return NavigationProjection(RouteMatch.REVERSE, cursor, folded.distanceMetres, segmentAt(path, cursor))
    }
    val ahead = candidates(path, rider, cursor + NAVIGATION_LOOKAHEAD_METRES, Double.POSITIVE_INFINITY)
        .filter { it.distanceMetres <= corridorMetres }
        .minByOrNull { it.alongMetres }
    if (ahead != null && continuedForward(path, cursor, ahead.alongMetres) && headingAllows(path, ahead.alongMetres, headingDegrees)) {
        return NavigationProjection(RouteMatch.AHEAD, ahead.alongMetres, ahead.distanceMetres, ahead.segmentIndex)
    }
    val offDistance = nearestWindow?.distanceMetres ?: ahead?.distanceMetres ?: Double.POSITIVE_INFINITY
    return NavigationProjection(RouteMatch.OFF, cursor, offDistance, segmentAt(path, cursor))
}

/**
 * Cross-track distance from the progress window. This is the distance off-route
 * decisions and route logs use. The global nearest point can sit on another visit.
 */
fun navigationCrossTrackMetres(
    rider: GeoPoint,
    path: List<GeoPoint>,
    cursorMetres: Double,
    accuracyMetres: Float?,
    headingDegrees: Float?,
): Double? {
    if (path.size < 2) {
        return null
    }
    val distance = classifyNavigation(
        rider,
        path,
        cursorMetres,
        offRouteLimitMetres(accuracyMetres),
        headingDegrees,
    ).distanceMetres
    return distance.takeIf { it.isFinite() }
}

/**
 * Identity of one geometry. Computed when a route arrives and then reused;
 * a GPS fix must not walk the path again to rediscover it.
 * Endpoints and point count alone are not enough: the middle of the road is included.
 */
fun routeIdentity(path: List<GeoPoint>): String {
    if (path.size < 2) {
        return ""
    }
    var hash = -3750763034362895579L
    fun mix(value: Long) {
        hash = hash xor value
        hash *= 1099511628211L
    }
    mix(path.size.toLong())
    for (point in path) {
        mix((point.latitude * 100_000.0).toLong())
        mix((point.longitude * 100_000.0).toLong())
    }
    return java.lang.Long.toHexString(hash)
}

/** A trimmed remainder of the same road, ending at the same destination. */
internal fun sameActiveRoute(previous: List<GeoPoint>, next: List<GeoPoint>): Boolean {
    if (previous.size < 2 || next.size < 2) {
        return false
    }
    if (previous === next) {
        return true
    }
    if (metresBetween(previous.last(), next.last()) > 25.0) {
        return false
    }
    val start = firstAlongNear(previous, next.first(), 40.0) ?: return false
    val nextLength = lengthOf(next)
    if (start + nextLength > lengthOf(previous) + 40.0) {
        return false
    }
    var travelled = 0.0
    var guard = 0
    while (guard++ < next.size + 4) {
        val onNext = pointAlong(next, travelled) ?: return false
        val onPrevious = pointAlong(previous, start + travelled) ?: return false
        if (metresBetween(onNext, onPrevious) > 35.0) {
            return false
        }
        if (travelled >= nextLength) {
            break
        }
        val sample = (travelled + 50.0).coerceAtMost(nextLength)
        if (sample <= travelled) {
            break
        }
        travelled = sample
    }
    return true
}

/** Where the previous progress point sits on a trimmed remainder. */
internal fun rebaseProgress(previous: List<GeoPoint>, next: List<GeoPoint>, alongMetres: Double): Double {
    val marker = pointAlong(previous, alongMetres) ?: return 0.0
    return firstAlongNear(next, marker, 40.0) ?: 0.0
}

class RouteCursor {
    var alongMetres: Double = 0.0
        private set
    val identity: String
        get() = routeKey
    private var routeKey: String = ""
    private var boundPath: List<GeoPoint> = emptyList()
    private var appliedAtMillis: Long = Long.MIN_VALUE
    private var cue: GuidanceCue? = null

    /**
     * Adopts a route response. The same list is free. A trimmed remainder keeps
     * its identity and the equivalent progress. Any other geometry starts again.
     */
    fun install(path: List<GeoPoint>): String {
        if (path === boundPath) {
            return routeKey
        }
        if (boundPath.size >= 2 && sameActiveRoute(boundPath, path)) {
            alongMetres = rebaseProgress(boundPath, path, alongMetres)
            boundPath = path
            return routeKey
        }
        routeKey = routeIdentity(path)
        alongMetres = 0.0
        appliedAtMillis = Long.MIN_VALUE
        cue = null
        boundPath = path
        return routeKey
    }

    fun prepare(routeKey: String): Double {
        if (routeKey != this.routeKey) {
            this.routeKey = routeKey
            alongMetres = 0.0
            appliedAtMillis = Long.MIN_VALUE
            cue = null
            boundPath = emptyList()
        }
        return alongMetres
    }

    fun observe(
        routeKey: String,
        observedAtMillis: Long,
        rider: GeoPoint,
        path: List<GeoPoint>,
        steps: List<RouteManeuver>,
        totalSeconds: Int?,
        headingDegrees: Float?,
        accuracyMetres: Float?,
    ): GuidanceCue? {
        prepare(routeKey)
        if (observedAtMillis < appliedAtMillis) {
            return cue
        }
        val next = routeProgress(
            rider,
            path,
            steps,
            totalSeconds,
            alongMetres,
            headingDegrees,
            accuracyMetres,
        )
        if (next != null) {
            alongMetres = next.alongMetres
            appliedAtMillis = observedAtMillis
            cue = next
        }
        return next
    }
}

private fun chooseCandidate(
    path: List<GeoPoint>,
    candidates: List<Candidate>,
    cursorMetres: Double,
    headingDegrees: Float?,
): Candidate? {
    if (candidates.isEmpty()) {
        return null
    }
    val nearestCross = candidates.minOf { it.distanceMetres }
    val nearest = candidates
        .filter { it.distanceMetres <= nearestCross + 8.0 }
        .minBy { abs(it.alongMetres - cursorMetres) }
    val heading = headingDegrees ?: return nearest
    val bearing = segmentBearing(path, nearest.segmentIndex) ?: return nearest
    if (abs(shortestBearingDelta(heading, bearing)) <= HEADING_KEEP_DEGREES) {
        return nearest
    }
    return candidates
        .filter { candidate ->
            val candidateBearing = segmentBearing(path, candidate.segmentIndex) ?: return@filter false
            abs(shortestBearingDelta(heading, candidateBearing)) <= HEADING_SWITCH_DEGREES
        }
        .minByOrNull { abs(it.alongMetres - cursorMetres) }
        ?: nearest
}

private fun candidates(path: List<GeoPoint>, rider: GeoPoint, fromMetres: Double, toMetres: Double): List<Candidate> {
    val found = ArrayList<Candidate>()
    var travelled = 0.0
    for (index in 0 until path.lastIndex) {
        val start = path[index]
        val end = path[index + 1]
        val length = metresBetween(start, end)
        val segmentStart = travelled
        travelled += length
        if (travelled < fromMetres || segmentStart > toMetres) {
            continue
        }
        val fraction = if (length < 0.5) 0.0 else projectionFraction(start, end, rider).coerceIn(0.0, 1.0)
        val along = segmentStart + length * fraction
        if (along < fromMetres || along > toMetres) {
            continue
        }
        found.add(Candidate(index, along, metresBetween(rider, interpolate(start, end, fraction))))
    }
    return found
}

private fun foldedBack(path: List<GeoPoint>, cursorMetres: Double, alongMetres: Double): Boolean {
    if (alongMetres <= cursorMetres) {
        return false
    }
    val advance = alongMetres - cursorMetres
    return geographicMetres(path, cursorMetres, alongMetres) * 2 < advance
}

private fun continuedForward(path: List<GeoPoint>, cursorMetres: Double, alongMetres: Double): Boolean {
    if (foldedBack(path, cursorMetres, alongMetres)) {
        return false
    }
    return travelComponent(path, cursorMetres, alongMetres) >= GAP_RESUME_METRES
}

private fun headingAllows(path: List<GeoPoint>, alongMetres: Double, headingDegrees: Float?): Boolean {
    val heading = headingDegrees ?: return true
    val bearing = segmentBearing(path, segmentAt(path, alongMetres)) ?: return true
    return abs(shortestBearingDelta(heading, bearing)) <= OPPOSITE_HEADING_DEGREES
}

private fun travelComponent(path: List<GeoPoint>, cursorMetres: Double, alongMetres: Double): Double {
    val origin = pointAlong(path, cursorMetres) ?: return 0.0
    val probe = pointAlong(path, cursorMetres + 20.0) ?: return 0.0
    val target = pointAlong(path, alongMetres) ?: return 0.0
    val direction = offset(origin, probe)
    val movement = offset(origin, target)
    val length = Math.hypot(direction.first, direction.second)
    if (length < 1.0) {
        return Math.hypot(movement.first, movement.second)
    }
    return (movement.first * direction.first + movement.second * direction.second) / length
}

private fun geographicMetres(path: List<GeoPoint>, fromMetres: Double, toMetres: Double): Double {
    val from = pointAlong(path, fromMetres) ?: return 0.0
    val to = pointAlong(path, toMetres) ?: return 0.0
    return metresBetween(from, to)
}

private fun pointAlong(path: List<GeoPoint>, alongMetres: Double): GeoPoint? {
    if (path.isEmpty()) {
        return null
    }
    if (alongMetres <= 0.0) {
        return path.first()
    }
    var travelled = 0.0
    for (index in 0 until path.lastIndex) {
        val start = path[index]
        val end = path[index + 1]
        val length = metresBetween(start, end)
        if (travelled + length >= alongMetres) {
            val fraction = if (length < 0.5) 0.0 else ((alongMetres - travelled) / length).coerceIn(0.0, 1.0)
            return interpolate(start, end, fraction)
        }
        travelled += length
    }
    return path.last()
}

internal fun segmentAt(path: List<GeoPoint>, alongMetres: Double): Int {
    if (path.size < 2) {
        return 0
    }
    var travelled = 0.0
    for (index in 0 until path.lastIndex) {
        val length = metresBetween(path[index], path[index + 1])
        if (travelled + length >= alongMetres) {
            return index
        }
        travelled += length
    }
    return path.lastIndex - 1
}

private fun segmentBearing(path: List<GeoPoint>, segmentIndex: Int): Float? {
    val start = path.getOrNull(segmentIndex) ?: return null
    val end = path.getOrNull(segmentIndex + 1) ?: return null
    return geographicBearing(start, end)
}

/**
 * An off-route fetch must not stop progress, and a late response is applied only
 * while this navigation is still the one that asked for it.
 */
class GuidanceRequestGate {
    var token: Int = 0
        private set
    var inFlight: Boolean = false
        private set
    var targetKey: String? = null
        private set
    var accepting: Boolean = true
        private set

    fun begin(targetKey: String): Int {
        this.targetKey = targetKey
        accepting = true
        inFlight = true
        return ++token
    }

    fun finish(requestToken: Int) {
        if (requestToken == token) {
            inFlight = false
        }
    }

    fun changeAssignment(targetKey: String) {
        this.targetKey = targetKey
        accepting = true
        inFlight = false
        token += 1
    }

    fun completeDelivery() {
        closeScreen()
    }

    fun closeScreen() {
        accepting = false
        inFlight = false
        targetKey = null
        token += 1
    }

    fun admit(requestToken: Int, requestTarget: String): Boolean {
        return accepting && requestToken == token && requestTarget == targetKey
    }
}

/** GPS fixes keep moving the cursor while a replacement is in flight. */
fun progressContinuesDuringRequest(requestInFlight: Boolean): Boolean = requestInFlight || !requestInFlight

private fun lengthOf(path: List<GeoPoint>): Double {
    var total = 0.0
    for (index in 0 until path.lastIndex) {
        total += metresBetween(path[index], path[index + 1])
    }
    return total
}

private fun firstAlongNear(path: List<GeoPoint>, point: GeoPoint, limit: Double): Double? {
    var travelled = 0.0
    var bestAlong = 0.0
    var bestDistance = Double.POSITIVE_INFINITY
    var entered = false
    for (index in 0 until path.lastIndex) {
        val start = path[index]
        val end = path[index + 1]
        val length = metresBetween(start, end)
        val fraction = if (length < 0.5) 0.0 else projectionFraction(start, end, point).coerceIn(0.0, 1.0)
        val along = travelled + length * fraction
        val distance = metresBetween(point, interpolate(start, end, fraction))
        if (distance < bestDistance) {
            bestDistance = distance
            bestAlong = along
        }
        if (distance <= limit) {
            entered = true
        }
        if (entered && distance > limit && distance > bestDistance + 15.0) {
            break
        }
        travelled += length
    }
    return bestAlong.takeIf { bestDistance <= limit }
}

private fun offset(from: GeoPoint, to: GeoPoint): Pair<Double, Double> {
    val east = (to.longitude - from.longitude) * 111_320.0 * Math.cos(Math.toRadians(from.latitude))
    val north = (to.latitude - from.latitude) * 111_320.0
    return east to north
}

private fun projectionFraction(start: GeoPoint, end: GeoPoint, point: GeoPoint): Double {
    val scale = Math.cos(Math.toRadians(start.latitude))
    val east = (end.longitude - start.longitude) * scale
    val north = end.latitude - start.latitude
    val pointEast = (point.longitude - start.longitude) * scale
    val pointNorth = point.latitude - start.latitude
    val length = east * east + north * north
    if (length == 0.0) {
        return 0.0
    }
    return (east * pointEast + north * pointNorth) / length
}

private fun interpolate(start: GeoPoint, end: GeoPoint, fraction: Double): GeoPoint {
    return GeoPoint(
        latitude = start.latitude + (end.latitude - start.latitude) * fraction,
        longitude = start.longitude + (end.longitude - start.longitude) * fraction,
    )
}
