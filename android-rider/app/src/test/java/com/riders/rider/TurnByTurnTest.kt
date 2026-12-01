package com.riders.rider

import com.riders.rider.feature.delivery.domain.GeoPoint
import com.riders.rider.feature.delivery.domain.GuidanceRequestGate
import com.riders.rider.feature.delivery.domain.ROUTE_REFRESH_INTERVAL_MS
import com.riders.rider.feature.delivery.domain.RouteManeuver
import com.riders.rider.feature.delivery.domain.NAVIGATION_LOOKAHEAD_METRES
import com.riders.rider.feature.delivery.domain.RouteCursor
import com.riders.rider.feature.delivery.domain.RouteMatch
import com.riders.rider.feature.delivery.domain.classifyNavigation
import com.riders.rider.feature.delivery.domain.isOffRoute
import com.riders.rider.feature.delivery.domain.cameraHeading
import com.riders.rider.feature.delivery.domain.geographicBearing
import com.riders.rider.feature.delivery.domain.navigationCrossTrackMetres
import com.riders.rider.feature.delivery.domain.navigationVoiceCue
import com.riders.rider.feature.delivery.domain.progressContinuesDuringRequest
import com.riders.rider.feature.delivery.domain.projectOntoPath
import com.riders.rider.feature.delivery.domain.reliableBearing
import com.riders.rider.feature.delivery.domain.retainedHeading
import com.riders.rider.feature.delivery.domain.routeDepartureBearing
import com.riders.rider.feature.delivery.domain.routeIdentity
import com.riders.rider.feature.delivery.domain.shortestBearingDelta
import com.riders.rider.feature.delivery.domain.routeProgress
import com.riders.rider.feature.delivery.domain.sameActiveRoute
import com.riders.rider.feature.delivery.domain.shouldReplaceGuidance
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class TurnByTurnTest {
    private val path = listOf(
        GeoPoint(0.0, 0.0),
        GeoPoint(0.001, 0.0),
        GeoPoint(0.002, 0.0),
    )
    private val steps = listOf(
        maneuver("Head north", "Straight", "First Road", 0, 1),
        maneuver("Turn left", "Left", "Second Road", 1, 2),
    )

    @Test
    fun movingAlongTheRouteDoesNotCountAsOffRoute() {
        val along = GeoPoint(50.0 / 111_320.0, 0.0)
        assertFalse(isOffRoute(along, path, accuracyMetres = 10f))
        assertFalse(
            shouldReplaceGuidance(
                hasRoute = true,
                offRoute = false,
                nowMillis = 20_000L,
                lastRequestAtMillis = 0L,
            ),
        )
    }

    @Test
    fun replacementWaitsForTheCorridorAndTheInterval() {
        val east = GeoPoint(0.0, 60.0 / 111_320.0)
        assertTrue(isOffRoute(east, path, accuracyMetres = 10f))
        assertFalse(isOffRoute(east, path, accuracyMetres = 60f))
        assertFalse(isOffRoute(east, path, accuracyMetres = null))
        assertTrue(isOffRoute(GeoPoint(0.0, 100.0 / 111_320.0), path, accuracyMetres = 60f))
        assertTrue(isOffRoute(GeoPoint(0.0, 30.0 / 111_320.0), path, accuracyMetres = 10f))
        assertFalse(isOffRoute(GeoPoint(0.0, 20.0 / 111_320.0), path, accuracyMetres = 10f))
        assertFalse(isOffRoute(GeoPoint(0.0, 10.0 / 111_320.0), path, accuracyMetres = 8f))
        assertFalse(isOffRoute(GeoPoint(0.0, 30.0 / 111_320.0), path, accuracyMetres = 20f))
        assertTrue(isOffRoute(GeoPoint(0.0, 50.0 / 111_320.0), path, accuracyMetres = 20f))
        assertFalse(isOffRoute(GeoPoint(0.0, 50.0 / 111_320.0), path, accuracyMetres = 50f))
        assertFalse(
            shouldReplaceGuidance(
                hasRoute = true,
                offRoute = true,
                nowMillis = ROUTE_REFRESH_INTERVAL_MS - 1,
                lastRequestAtMillis = 0L,
            ),
        )
        assertTrue(
            shouldReplaceGuidance(
                hasRoute = true,
                offRoute = true,
                nowMillis = ROUTE_REFRESH_INTERVAL_MS,
                lastRequestAtMillis = 0L,
            ),
        )
        assertTrue(shouldReplaceGuidance(hasRoute = false, offRoute = false, nowMillis = 0L, lastRequestAtMillis = null))
    }

    @Test
    fun progressFollowsTheReturnedManeuver() {
        val start = routeProgress(GeoPoint(0.0, 0.0), path, steps, totalSeconds = 40)
        assertEquals("Head north", start?.instruction)
        assertEquals("First Road", start?.street)
        assertEquals(0, start?.stepIndex)
        val later = routeProgress(GeoPoint(0.0015, 0.0), path, steps, totalSeconds = 40)
        assertEquals("Turn left", later?.instruction)
        assertEquals("Second Road", later?.street)
        assertEquals(1, later?.stepIndex)
        assertTrue((later?.metresToManeuver ?: 0.0) > 40.0)
        assertTrue((later?.remainingMetres ?: 0.0) < (start?.remainingMetres ?: 0.0))
    }

    @Test
    fun bearingIgnoresASlowOrInaccurateFix() {
        assertNull(reliableBearing(speedMetresPerSecond = 1f, bearingDegrees = 90f, bearingAccuracyDegrees = 5f))
        assertNull(reliableBearing(speedMetresPerSecond = 3f, bearingDegrees = 90f, bearingAccuracyDegrees = 50f))
        assertEquals(90f, reliableBearing(speedMetresPerSecond = 3f, bearingDegrees = 90f, bearingAccuracyDegrees = 10f))
        assertEquals(90f, reliableBearing(speedMetresPerSecond = 3f, bearingDegrees = 90f, bearingAccuracyDegrees = null))
    }

    @Test
    fun headingFollowsTheShortArcAndStaysPutWhenStationary() {
        assertEquals(-20f, shortestBearingDelta(10f, 350f), 0.01f)
        assertEquals(20f, shortestBearingDelta(350f, 10f), 0.01f)
        assertEquals(90f, shortestBearingDelta(10f, 100f), 0.01f)
        assertEquals(90f, retainedHeading(held = null, reading = 90f))
        assertEquals(90f, retainedHeading(held = 90f, reading = null))
        assertEquals(350f, retainedHeading(held = 10f, reading = 350f))
        assertNull(retainedHeading(held = null, reading = null))
    }

    @Test
    fun openingCameraUsesTheRouteThenTheStopAndKeepsTravelBearing() {
        val rider = GeoPoint(0.0, 0.0)
        val east = GeoPoint(0.0, 0.01)
        val north = GeoPoint(0.01, 0.0)
        val south = GeoPoint(-0.01, 0.0)
        assertEquals(90f, geographicBearing(rider, east)!!, 1f)
        assertEquals(0f, geographicBearing(rider, north)!!, 1f)
        assertEquals(180f, geographicBearing(rider, south)!!, 1f)
        assertNull(geographicBearing(rider, rider))
        val route = listOf(rider, east, north)
        assertEquals(90f, routeDepartureBearing(route)!!, 1f)
        assertEquals(90f, cameraHeading(travelHeading = null, route = route, rider = rider, stop = south)!!, 1f)
        assertEquals(180f, cameraHeading(travelHeading = null, route = emptyList(), rider = rider, stop = south)!!, 1f)
        assertEquals(35f, cameraHeading(travelHeading = 35f, route = route, rider = rider, stop = south))
        assertNull(cameraHeading(travelHeading = null, route = emptyList(), rider = null, stop = south))
    }

    @Test
    fun straightRoadStaysOnCourseAndIgnoresNoise() {
        val road = line(0.0, 1_000.0, 0.0)
        val cursor = RouteCursor()
        val moved = cursor.observe("road", 2_000L, at(500.0, 0.0), road, emptyList(), 100, null, 10f)
        assertFalse(moved?.departed ?: true)
        assertEquals(500.0, moved?.alongMetres ?: 0.0, 5.0)
        val noisy = cursor.observe("road", 3_000L, at(500.0, 8.0), road, emptyList(), 100, null, 10f)
        assertFalse(noisy?.departed ?: true)
        assertEquals(moved?.alongMetres ?: 0.0, noisy?.alongMetres ?: 0.0, 15.0)
        val still = cursor.observe("road", 4_000L, at(500.0, 8.0), road, emptyList(), 100, null, 10f)
        assertEquals(noisy?.alongMetres ?: 0.0, still?.alongMetres ?: -1.0, 1.0)
        assertFalse(isOffRoute(at(500.0, 8.0), road, 10f, cursor.alongMetres))
    }

    @Test
    fun sharpTurnChangesManeuverOnlyAfterTheCorner() {
        val northbound = line(0.0, 200.0, 0.0)
        val road = northbound + east(50.0, 200.0, 200.0)
        val corner = northbound.lastIndex
        val steps = listOf(
            step("Continue north", road, 0, corner),
            step("Turn east", road, corner, road.lastIndex),
        )
        val before = routeProgress(at(150.0, 0.0), road, steps, 80, cursorMetres = 0.0, accuracyMetres = 8f)
        assertEquals("Continue north", before?.instruction)
        val after = routeProgress(at(200.0, 80.0), road, steps, 80, cursorMetres = before?.alongMetres ?: 0.0, headingDegrees = 90f, accuracyMetres = 8f)
        assertEquals("Turn east", after?.instruction)
        assertTrue((after?.alongMetres ?: 0.0) > (before?.alongMetres ?: 0.0))
    }

    @Test
    fun uTurnAndLoopDoNotJumpToTheReturnVisit() {
        val outbound = line(0.0, 400.0, 0.0)
        val back = line(400.0, 0.0, 30.0).drop(1)
        val uturn = outbound + back
        val onTheWayOut = classifyNavigation(at(200.0, 0.0), uturn, 200.0, 25.0, 0f)
        assertEquals(RouteMatch.ON, onTheWayOut.kind)
        assertEquals(200.0, onTheWayOut.alongMetres, 20.0)
        val loop = outbound + listOf(at(400.0, 40.0), at(0.0, 40.0), at(0.0, 0.0))
        val revisited = classifyNavigation(at(20.0, 0.0), loop, 800.0, 25.0, 180f)
        assertTrue(revisited.kind == RouteMatch.OFF || revisited.kind == RouteMatch.REVERSE || revisited.alongMetres > 700.0)
        assertTrue(revisited.alongMetres > 400.0)
    }

    @Test
    fun parallelRoadIsOffOnTheFirstPreciseFix() {
        val road = line(0.0, 800.0, 0.0)
        val parallel = at(300.0, 35.0)
        assertEquals(RouteMatch.OFF, classifyNavigation(parallel, road, 300.0, 25.0, 0f).kind)
        assertTrue(isOffRoute(parallel, road, 10f, 300.0, 0f))
        assertFalse(isOffRoute(at(300.0, 15.0), road, 10f, 300.0, 0f))
    }

    @Test
    fun wrongTurnDoesNotWaitForASecondFixAndBackwardMovementIsDetected() {
        val road = line(0.0, 1_000.0, 0.0)
        assertTrue(isOffRoute(at(400.0, 40.0), road, 10f, 400.0))
        assertEquals(RouteMatch.REVERSE, classifyNavigation(at(100.0, 0.0), road, 500.0, 25.0, 180f).kind)
        assertTrue(isOffRoute(at(100.0, 0.0), road, 8f, 500.0, 180f))
        assertFalse(isOffRoute(at(480.0, 0.0), road, 8f, 500.0, 0f))
    }

    @Test
    fun largeForwardGapResumesWithoutLeavingTheRoute() {
        val road = line(0.0, 2_000.0, 0.0)
        val resumed = classifyNavigation(at(900.0, 0.0), road, 0.0, 25.0, 0f)
        assertEquals(RouteMatch.AHEAD, resumed.kind)
        assertEquals(900.0, resumed.alongMetres, 20.0)
        assertTrue(NAVIGATION_LOOKAHEAD_METRES < 900.0)
        assertFalse(isOffRoute(at(900.0, 0.0), road, 10f, 0.0, 0f))
    }

    @Test
    fun replacementRouteResetsTheCursorAndAStaleFixCannotRewindIt() {
        val first = line(0.0, 1_000.0, 0.0)
        val second = line(0.0, 400.0, 40.0)
        val cursor = RouteCursor()
        val steps = listOf(step("First", first, 0, first.lastIndex))
        cursor.observe("first", 5_000L, at(600.0, 0.0), first, steps, 100, 0f, 8f)
        assertEquals(600.0, cursor.alongMetres, 20.0)
        val replaced = cursor.observe("second", 6_000L, at(40.0, 40.0), second, listOf(step("Second", second, 0, second.lastIndex)), 40, 0f, 8f)
        assertEquals("Second", replaced?.instruction)
        assertTrue(cursor.alongMetres < 80.0)
        val stale = cursor.observe("second", 5_500L, at(300.0, 40.0), second, listOf(step("Second", second, 0, second.lastIndex)), 40, 0f, 8f)
        assertEquals(replaced?.alongMetres ?: -1.0, stale?.alongMetres ?: -2.0, 1.0)
        assertEquals(replaced?.instruction, stale?.instruction)
    }

    @Test
    fun trimmedRouteKeepsTheCurrentManeuverUntilTheRiderPassesIt() {
        val road = line(0.0, 300.0, 0.0)
        val steps = listOf(
            step("Continue", road, 0, 2),
            step("Arrive", road, 2, road.lastIndex),
        )
        val cursor = RouteCursor()
        val current = cursor.observe("trim", 1_000L, at(20.0, 0.0), road, steps, 60, 0f, 8f)
        assertEquals("Continue", current?.instruction)
        assertFalse(current?.departed ?: true)
        val next = cursor.observe("trim", 2_000L, at(220.0, 0.0), road, steps, 60, 0f, 8f)
        assertEquals("Arrive", next?.instruction)
        assertTrue((next?.metresToManeuver ?: 0.0) > 40.0)
        assertTrue((next?.remainingMetres ?: 0.0) < (current?.remainingMetres ?: 0.0))
    }

    @Test
    fun differentRoadsWithTheSameEndsDoNotShareACursor() {
        val straight = line(0.0, 400.0, 0.0)
        val bulge = straight.mapIndexed { index, point ->
            if (index == 0 || index == straight.lastIndex) point else at(index * 50.0, 80.0)
        }
        assertEquals(straight.size, bulge.size)
        assertNotEquals(routeIdentity(straight), routeIdentity(bulge))
        val cursor = RouteCursor()
        val first = cursor.install(straight)
        cursor.observe(first, 1_000L, at(300.0, 0.0), straight, emptyList(), 80, 0f, 8f)
        assertTrue(cursor.alongMetres > 250.0)
        val second = cursor.install(bulge)
        assertNotEquals(first, second)
        assertEquals(0.0, cursor.alongMetres, 0.1)
        val again = cursor.install(bulge)
        assertEquals(second, again)
        cursor.observe(second, 2_000L, bulge.first(), bulge, emptyList(), 80, 0f, 8f)
        assertTrue(cursor.alongMetres < 40.0)
    }

    @Test
    fun trimmedRemainderKeepsProgressSpeechAndTheCurrentManeuver() {
        val full = line(0.0, 400.0, 0.0)
        val corner = full.indexOfFirst { it.latitude * 111_320.0 > 190.0 }
        val steps = listOf(
            step("Continue", full, 0, corner),
            step("Arrive", full, corner, full.lastIndex),
        )
        val cursor = RouteCursor()
        val identity = cursor.install(full)
        val before = cursor.observe(identity, 1_000L, at(300.0, 0.0), full, steps, 80, 0f, 8f)
        assertEquals("Arrive", before?.instruction)
        val spoken = navigationVoiceCue(before!!, emptySet(), null)
        assertNotNull(spoken)
        assertNotNull(spoken!!.text)
        val trimmed = full.drop(2)
        val trimmedCorner = trimmed.indexOfFirst { it.latitude * 111_320.0 > 190.0 }
        val trimmedSteps = listOf(
            step("Continue", trimmed, 0, trimmedCorner),
            step("Arrive", trimmed, trimmedCorner, trimmed.lastIndex),
        )
        assertTrue(sameActiveRoute(full, trimmed))
        assertEquals(identity, cursor.install(trimmed))
        val after = cursor.observe(identity, 2_000L, at(300.0, 0.0), trimmed, trimmedSteps, 50, 0f, 8f)
        assertEquals("Arrive", after?.instruction)
        assertEquals(before.maneuverKey, after?.maneuverKey)
        assertEquals(before.remainingMetres, after?.remainingMetres ?: -1.0, 25.0)
        assertTrue((after?.remainingMetres ?: 0.0) > 50.0)
        assertNull(navigationVoiceCue(after!!, setOf(spoken.id), spoken.text))
    }

    @Test
    fun loggedDistanceUsesTheProgressWindowNotTheNearestVisit() {
        val outbound = line(0.0, 1_000.0, 0.0)
        val back = line(1_000.0, 0.0, 12.0).drop(1)
        val loop = outbound + back
        val rider = at(100.0, 12.0)
        val window = classifyNavigation(rider, loop, 800.0, 25.0, 0f)
        val global = projectOntoPath(rider, loop)
        assertTrue((global?.distanceMetres ?: 99.0) < 5.0)
        assertTrue(window.distanceMetres > (global?.distanceMetres ?: 0.0) + 5.0)
        assertEquals(window.distanceMetres, navigationCrossTrackMetres(rider, loop, 800.0, 8f, 0f)!!, 1.0)
    }

    @Test
    fun lookBehindDoesNotRepeatTheManeuverOrStretchTheRemainingDistance() {
        val road = line(0.0, 400.0, 0.0)
        val corner = road.indexOfFirst { it.latitude * 111_320.0 > 190.0 }
        val steps = listOf(
            step("Continue", road, 0, corner),
            step("Turn", road, corner, road.lastIndex),
        )
        val cursor = RouteCursor()
        val identity = cursor.install(road)
        val passed = cursor.observe(identity, 1_000L, at(210.0, 0.0), road, steps, 80, 0f, 8f)
        assertEquals("Turn", passed?.instruction)
        val spoken = navigationVoiceCue(passed!!, emptySet(), null)
        assertNotNull(spoken)
        val back = cursor.observe(identity, 2_000L, at(180.0, 0.0), road, steps, 80, 0f, 8f)
        assertEquals("Turn", back?.instruction)
        assertEquals(passed.alongMetres, back?.alongMetres ?: -1.0, 1.0)
        assertTrue((back?.remainingMetres ?: Double.MAX_VALUE) <= passed.remainingMetres + 1.0)
        assertNull(navigationVoiceCue(back!!, setOf(spoken!!.id), spoken.text))
    }

    @Test
    fun lateResponsesAndFailedRequestsDoNotFreezeOrRewindProgress() {
        val road = line(0.0, 800.0, 0.0)
        val cursor = RouteCursor()
        val identity = cursor.install(road)
        val gate = GuidanceRequestGate()
        val token = gate.begin("assignment-a")
        assertTrue(gate.inFlight)
        assertTrue(progressContinuesDuringRequest(gate.inFlight))
        val moved = cursor.observe(identity, 5_000L, at(200.0, 0.0), road, emptyList(), 80, 0f, 8f)
        val further = cursor.observe(identity, 6_000L, at(350.0, 0.0), road, emptyList(), 80, 0f, 8f)
        assertTrue((further?.alongMetres ?: 0.0) > (moved?.alongMetres ?: 0.0))
        val stale = cursor.observe(identity, 5_500L, at(50.0, 0.0), road, emptyList(), 80, 0f, 8f)
        assertEquals(further?.alongMetres ?: -1.0, stale?.alongMetres ?: -2.0, 1.0)
        gate.finish(token)
        assertFalse(gate.inFlight)
        val resumed = cursor.observe(identity, 7_000L, at(420.0, 0.0), road, emptyList(), 80, 0f, 8f)
        assertTrue((resumed?.alongMetres ?: 0.0) > (further?.alongMetres ?: 0.0))

        val abandoned = gate.begin("assignment-a")
        gate.changeAssignment("assignment-b")
        assertFalse(gate.admit(abandoned, "assignment-a"))
        assertFalse(gate.inFlight)
        val current = gate.begin("assignment-b")
        assertTrue(gate.admit(current, "assignment-b"))
        assertFalse(gate.admit(abandoned, "assignment-b"))

        val closed = gate.begin("assignment-b")
        gate.closeScreen()
        assertFalse(gate.admit(closed, "assignment-b"))
        val delivered = GuidanceRequestGate()
        val open = delivered.begin("assignment-b")
        delivered.completeDelivery()
        assertFalse(delivered.admit(open, "assignment-b"))
        assertFalse(delivered.inFlight)
    }

    private fun at(north: Double, east: Double) = GeoPoint(north / 111_320.0, east / 111_320.0)

    private fun east(fromEast: Double, toEast: Double, north: Double): List<GeoPoint> {
        val points = ArrayList<GeoPoint>()
        var east = fromEast
        while (east < toEast) {
            points.add(at(north, east))
            east += 50.0
        }
        points.add(at(north, toEast))
        return points
    }

    private fun line(fromNorth: Double, toNorth: Double, east: Double): List<GeoPoint> {
        val points = ArrayList<GeoPoint>()
        val step = if (toNorth >= fromNorth) 50.0 else -50.0
        var north = fromNorth
        while (if (step > 0) north < toNorth else north > toNorth) {
            points.add(at(north, east))
            north += step
        }
        points.add(at(toNorth, east))
        return points
    }

    private fun step(text: String, road: List<GeoPoint>, fromIndex: Int, toIndex: Int): RouteManeuver {
        return RouteManeuver(text, "Straight", "Road", 100.0, 20.0, fromIndex, toIndex, road[fromIndex])
    }

    private fun maneuver(text: String, type: String, street: String, fromIndex: Int, toIndex: Int): RouteManeuver {
        return RouteManeuver(
            text = text,
            type = type,
            street = street,
            metres = 111.0,
            seconds = 20.0,
            fromIndex = fromIndex,
            toIndex = toIndex,
            point = path[fromIndex],
        )
    }
}
