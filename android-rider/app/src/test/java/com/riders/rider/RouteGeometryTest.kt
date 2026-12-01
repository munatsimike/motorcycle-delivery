package com.riders.rider

import com.riders.rider.feature.delivery.domain.DISPLAY_TOLERANCE_METRES
import com.riders.rider.feature.delivery.domain.GeoPoint
import com.riders.rider.feature.delivery.domain.RouteCursor
import com.riders.rider.feature.delivery.domain.displayRoute
import com.riders.rider.feature.delivery.domain.displayRouteOffMainThread
import com.riders.rider.feature.delivery.domain.isOffRoute
import com.riders.rider.feature.delivery.domain.maximumDeviationMetres
import com.riders.rider.feature.delivery.domain.navigationPath
import com.riders.rider.feature.delivery.domain.routeGeometry
import com.riders.rider.feature.delivery.domain.sameActiveRoute
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class RouteGeometryTest {
    @Test
    fun twoPointRoadStaysAndInvalidGeometryIsRejected() {
        val straight = routeGeometry(listOf(at(0.0, 0.0), at(800.0, 0.0)))
        assertEquals(2, straight?.path?.size)
        assertEquals(true, straight?.precise)
        assertEquals(straight?.path, straight?.display)
        assertEquals(at(800.0, 0.0), straight?.display?.last())
        assertNull(routeGeometry(emptyList()))
        assertNull(routeGeometry(listOf(at(0.0, 0.0))))
        assertNull(routeGeometry(listOf(at(0.0, 0.0), at(0.0, 0.0))))
        assertTrue(navigationPath(listOf(GeoPoint(Double.NaN, 0.0), at(10.0, 0.0))).isEmpty())
        assertTrue(navigationPath(listOf(GeoPoint(91.0, 0.0), at(10.0, 0.0))).isEmpty())
        assertNull(routeGeometry(emptyList(), emptyList()))
    }

    @Test
    fun sharpCornerRoundaboutAndUTurnStayWithinTwoMetres() {
        val corner = listOf(at(0.0, 0.0), at(200.0, 0.0), at(200.0, 200.0))
        assertEquals(corner, displayRoute(corner))
        val circle = circle(at(0.0, 0.0), 20.0, 36)
        val roundabout = displayRoute(circle)
        assertTrue(roundabout.size >= 8)
        assertTrue(maximumDeviationMetres(circle, roundabout) <= DISPLAY_TOLERANCE_METRES + 0.05)
        val uturn = line(0.0, 300.0, 0.0) + line(300.0, 0.0, 25.0).drop(1)
        val turned = displayRoute(uturn)
        assertTrue(turned.any { it.latitude * 111_320.0 > 290.0 })
        assertTrue(maximumDeviationMetres(uturn, turned) <= DISPLAY_TOLERANCE_METRES + 0.05)
    }

    @Test
    fun denseAndLongPathsKeepTheirShapeAndFinishQuickly() {
        val dense = ArrayList<GeoPoint>()
        var north = 0.0
        while (north <= 2_000.0) {
            val jog = if (north.toInt() % 40 == 0 && north > 0.0) 12.0 else 0.0
            dense.add(at(north, jog))
            north += 5.0
        }
        val denseDisplay = displayRoute(dense)
        assertTrue(denseDisplay.size < dense.size)
        assertTrue(maximumDeviationMetres(dense, denseDisplay) <= DISPLAY_TOLERANCE_METRES + 0.05)
        assertTrue(denseDisplay.any { it.longitude * 111_320.0 > 8.0 })
        val longRoad = ArrayList<GeoPoint>()
        north = 0.0
        while (north <= 20_000.0) {
            val bend = if (north.toInt() % 200 == 0 && north > 0.0) 15.0 else 0.0
            longRoad.add(at(north, bend))
            north += 8.0
        }
        val started = System.nanoTime()
        val display = displayRoute(longRoad)
        val elapsedMs = (System.nanoTime() - started) / 1_000_000.0
        val deviation = maximumDeviationMetres(longRoad, display)
        println(
            "route-geometry points=${longRoad.size} display=${display.size} " +
                "deviationM=${"%.2f".format(deviation)} elapsedMs=${"%.2f".format(elapsedMs)} " +
                "displayBytes~${display.size * 32}",
        )
        assertTrue(display.size < longRoad.size / 5)
        assertTrue(deviation <= DISPLAY_TOLERANCE_METRES + 0.05)
        assertTrue(elapsedMs < 200.0)
        assertEquals(display.first(), longRoad.first())
        assertEquals(display.last(), longRoad.last())
    }

    @Test
    fun fullPathDoesNotLookOffRouteWhereTheSamplerCutsACorner() {
        val road = ArrayList<GeoPoint>()
        for (step in 0..160) {
            road.add(at(step * 20.0, 0.0))
        }
        val cornerIndex = 73
        road[cornerIndex] = at(cornerIndex * 20.0, 40.0)
        val sampled = evenSample(road, 40)
        assertTrue(sampled.none { it.longitude * 111_320.0 > 20.0 })
        val rider = road[cornerIndex]
        assertTrue(isOffRoute(rider, sampled, 8f, 0.0))
        assertTrue(!isOffRoute(rider, road, 8f, cornerIndex * 20.0))
        val geometry = routeGeometry(road, sampled)
        assertEquals(true, geometry?.precise)
        assertEquals(road, geometry?.path)
        assertTrue((geometry?.display?.size ?: 0) < road.size)
        assertTrue(maximumDeviationMetres(road, geometry?.display.orEmpty()) <= DISPLAY_TOLERANCE_METRES + 0.05)
    }

    @Test
    fun finalSegmentAndATrimmedReplacementStayAvailable() {
        val road = line(0.0, 500.0, 0.0).toMutableList()
        road.add(road.lastIndex, at(470.0, 18.0))
        val display = displayRoute(road)
        assertTrue(display.any { it.longitude * 111_320.0 > 10.0 })
        assertEquals(road.last(), display.last())
        val geometry = routeGeometry(road)
        assertNotNull(geometry)
        val trimmed = road.drop(4)
        assertTrue(sameActiveRoute(road, trimmed))
        val cursor = RouteCursor()
        val identity = cursor.install(geometry!!.path)
        cursor.observe(identity, 1_000L, at(200.0, 0.0), geometry.path, emptyList(), 60, 0f, 8f)
        assertEquals(identity, cursor.install(trimmed))
        assertTrue(cursor.alongMetres > 40.0)
        val again = displayRoute(geometry.path)
        assertEquals(geometry.display, again)
        val staleSample = routeGeometry(emptyList(), evenSample(road, 40))
        assertEquals(identity, cursor.identity)
        assertTrue(cursor.alongMetres > 40.0)
        assertTrue(staleSample?.path.orEmpty().isEmpty())
    }

    @Test
    fun simplificationRunsOffTheCallingThreadAndAHugePathStaysBounded() {
        val caller = Thread.currentThread()
        val huge = List(40_000) { index ->
            at(index * 5.0, if (index % 500 == 0 && index > 0) 12.0 else 0.0)
        }
        var worker = caller
        val display = runBlocking {
            kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.Default) {
                worker = Thread.currentThread()
                displayRouteOffMainThread(huge)
            }
        }
        assertTrue(worker != caller)
        assertEquals(huge.first(), display.first())
        assertEquals(huge.last(), display.last())
        assertTrue(display.size < huge.size / 10)
        assertTrue(maximumDeviationMetres(huge, display) <= DISPLAY_TOLERANCE_METRES + 0.05)
        val started = System.nanoTime()
        val zigzag = List(8_000) { index -> at(index * 4.0, if (index % 2 == 0) 0.0 else 8.0) }
        val kept = displayRoute(zigzag)
        val elapsedMs = (System.nanoTime() - started) / 1_000_000.0
        assertTrue(kept.size > 100)
        assertTrue(elapsedMs < 1_000.0)
        println(
            "route-geometry huge=${huge.size} display=${display.size} zigzag=${zigzag.size} " +
                "kept=${kept.size} elapsedMs=${"%.1f".format(elapsedMs)}",
        )
    }

    @Test
    fun sampledLineIsDrawnButNotUsedForNavigation() {
        val road = ArrayList<GeoPoint>()
        for (step in 0..160) {
            road.add(at(step * 20.0, 0.0))
        }
        road[73] = at(73 * 20.0, 40.0)
        val sample = evenSample(road, 40)
        val geometry = routeGeometry(emptyList(), sample)
        assertNotNull(geometry)
        assertFalse(geometry!!.precise)
        assertTrue(geometry.path.isEmpty())
        assertEquals(sample, geometry.display)
        assertFalse(isOffRoute(road[73], geometry.path, 8f, 0.0))
        assertTrue(isOffRoute(road[73], geometry.display, 8f, 0.0))
        assertNull(routeGeometry(emptyList(), listOf(at(0.0, 0.0), at(0.0, 0.0))))
    }

    @Test
    fun twoPointRoadsRemainTheFinalApproach() {
        val pickup = listOf(at(0.0, 0.0), at(400.0, 0.0))
        val dropoff = listOf(at(400.0, 0.0), at(900.0, 30.0))
        val toPickup = routeGeometry(pickup)
        val toDropoff = routeGeometry(dropoff)
        assertEquals(pickup, toPickup?.display)
        assertEquals(dropoff, toDropoff?.display)
        assertEquals(pickup.last(), toPickup?.display?.last())
        assertEquals(dropoff.last(), toDropoff?.display?.last())
        assertTrue((toPickup?.display?.size ?: 0) > 1)
        assertTrue((toDropoff?.display?.size ?: 0) > 1)
        assertFalse(isOffRoute(at(350.0, 0.0), toPickup!!.path, 8f, 300.0))
        assertFalse(isOffRoute(at(850.0, 28.0), toDropoff!!.path, 8f, 400.0))
    }

    private fun evenSample(points: List<GeoPoint>, maximum: Int): List<GeoPoint> {
        if (points.size <= maximum) {
            return points
        }
        val step = (points.size - 1).toDouble() / (maximum - 1)
        return List(maximum) { index -> points[kotlin.math.round(index * step).toInt()] }
    }

    private fun circle(centre: GeoPoint, radius: Double, count: Int): List<GeoPoint> {
        val points = ArrayList<GeoPoint>()
        for (index in 0..count) {
            val angle = Math.PI * 2 * index / count
            points.add(at(centre.latitude * 111_320.0 + radius * Math.cos(angle), radius * Math.sin(angle)))
        }
        return points
    }

    private fun at(north: Double, east: Double) = GeoPoint(north / 111_320.0, east / 111_320.0)

    private fun line(fromNorth: Double, toNorth: Double, east: Double): List<GeoPoint> {
        val points = ArrayList<GeoPoint>()
        val step = if (toNorth >= fromNorth) 20.0 else -20.0
        var north = fromNorth
        while (if (step > 0) north < toNorth else north > toNorth) {
            points.add(at(north, east))
            north += step
        }
        points.add(at(toNorth, east))
        return points
    }
}
