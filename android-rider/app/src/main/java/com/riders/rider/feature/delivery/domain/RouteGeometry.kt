package com.riders.rider.feature.delivery.domain

import kotlin.math.abs
import kotlin.math.hypot
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/** Same tolerance the backend display line uses. Two metres keeps corners a rider has to turn. */
const val DISPLAY_TOLERANCE_METRES = 2.0

/** Each simplification window stays small enough for a low-end phone. */
private const val SIMPLIFY_WINDOW = 2_000

data class RouteGeometry(
    val path: List<GeoPoint>,
    val display: List<GeoPoint>,
    val precise: Boolean,
)

/**
 * Full provider geometry for projection, and one simplified copy for the map.
 * A legacy sampled line may be drawn, and is never treated as the navigation path.
 * Nothing is invented between two stops when both geometries are missing.
 */
fun routeGeometry(path: List<GeoPoint>, fallbackLine: List<GeoPoint> = emptyList()): RouteGeometry? {
    val full = navigationPath(path)
    if (full.size >= 2) {
        return RouteGeometry(full, displayRoute(full), precise = true)
    }
    val sample = navigationPath(fallbackLine)
    if (sample.size < 2) {
        return null
    }
    return RouteGeometry(emptyList(), sample, precise = false)
}

/** Simplifies away from the main thread. Call this when a route response arrives. */
suspend fun displayRouteOffMainThread(
    points: List<GeoPoint>,
    toleranceMetres: Double = DISPLAY_TOLERANCE_METRES,
): List<GeoPoint> = withContext(Dispatchers.Default) {
    displayRoute(points, toleranceMetres)
}

/**
 * Provider points in their original order, so maneuver indexes still match.
 * Invalid coordinates and a path that never moves are rejected.
 */
fun navigationPath(points: List<GeoPoint>): List<GeoPoint> {
    if (points.size < 2) {
        return emptyList()
    }
    if (points.any { !usableCoordinate(it) }) {
        return emptyList()
    }
    for (index in 0 until points.lastIndex) {
        if (metresBetween(points[index], points[index + 1]) >= 1.0) {
            return points
        }
    }
    return emptyList()
}

/**
 * Shape-preserving display line. Endpoints stay. A point more than [toleranceMetres]
 * off a chord stays. Long paths are simplified in bounded windows so the work cannot
 * grow without limit or recurse deeply enough to overflow the stack.
 */
fun displayRoute(points: List<GeoPoint>, toleranceMetres: Double = DISPLAY_TOLERANCE_METRES): List<GeoPoint> {
    val marked = collapseDuplicates(points)
    if (marked.size <= 2 || toleranceMetres <= 0.0) {
        return marked
    }
    if (marked.size <= SIMPLIFY_WINDOW) {
        return simplifyWindow(marked, toleranceMetres)
    }
    val kept = ArrayList<GeoPoint>()
    var start = 0
    while (start < marked.lastIndex) {
        val end = minOf(start + SIMPLIFY_WINDOW, marked.lastIndex)
        appendDisplay(kept, simplifyWindow(marked.subList(start, end + 1), toleranceMetres))
        if (end >= marked.lastIndex) {
            break
        }
        start = end
    }
    return kept
}

private fun simplifyWindow(marked: List<GeoPoint>, toleranceMetres: Double): List<GeoPoint> {
    val keep = BooleanArray(marked.size)
    keep[0] = true
    keep[marked.lastIndex] = true
    val stack = ArrayDeque<Pair<Int, Int>>()
    stack.add(0 to marked.lastIndex)
    while (stack.isNotEmpty()) {
        val (start, end) = stack.removeLast()
        if (end <= start + 1) {
            continue
        }
        var farthest = 0.0
        var index = -1
        val origin = marked[start]
        val finish = marked[end]
        for (cursor in start + 1 until end) {
            val distance = perpendicularMetres(marked[cursor], origin, finish)
            if (distance > farthest) {
                farthest = distance
                index = cursor
            }
        }
        if (index > start && farthest > toleranceMetres) {
            keep[index] = true
            stack.add(start to index)
            stack.add(index to end)
        }
    }
    return marked.filterIndexed { index, _ -> keep[index] }
}

private fun appendDisplay(kept: MutableList<GeoPoint>, piece: List<GeoPoint>) {
    for (point in piece) {
        val previous = kept.lastOrNull()
        if (previous == null || metresBetween(previous, point) >= 1.0) {
            kept.add(point)
        }
    }
}

fun maximumDeviationMetres(source: List<GeoPoint>, simplified: List<GeoPoint>): Double {
    val original = collapseDuplicates(source)
    if (original.isEmpty() || simplified.isEmpty()) {
        return 0.0
    }
    if (simplified.size == 1) {
        return original.maxOf { metresBetween(it, simplified.first()) }
    }
    var max = 0.0
    for (point in original) {
        var nearest = Double.POSITIVE_INFINITY
        for (index in 0 until simplified.lastIndex) {
            nearest = minOf(nearest, perpendicularMetres(point, simplified[index], simplified[index + 1]))
        }
        if (nearest > max) {
            max = nearest
        }
    }
    return max
}

private fun collapseDuplicates(points: List<GeoPoint>): List<GeoPoint> {
    val kept = ArrayList<GeoPoint>(points.size)
    for (point in points) {
        if (!usableCoordinate(point)) {
            continue
        }
        val previous = kept.lastOrNull()
        if (previous != null && metresBetween(previous, point) < 1.0) {
            continue
        }
        kept.add(point)
    }
    return if (kept.size >= 2) kept else emptyList()
}

private fun usableCoordinate(point: GeoPoint): Boolean {
    return point.latitude.isFinite() && point.longitude.isFinite() &&
        abs(point.latitude) <= 90.0 && abs(point.longitude) <= 180.0
}

private fun perpendicularMetres(point: GeoPoint, start: GeoPoint, end: GeoPoint): Double {
    val scale = Math.cos(Math.toRadians(start.latitude))
    val east = (end.longitude - start.longitude) * 111_320.0 * scale
    val north = (end.latitude - start.latitude) * 111_320.0
    val pointEast = (point.longitude - start.longitude) * 111_320.0 * scale
    val pointNorth = (point.latitude - start.latitude) * 111_320.0
    val length = east * east + north * north
    if (length < 0.25) {
        return hypot(pointEast, pointNorth)
    }
    val fraction = ((pointEast * east + pointNorth * north) / length).coerceIn(0.0, 1.0)
    return hypot(pointEast - east * fraction, pointNorth - north * fraction)
}
