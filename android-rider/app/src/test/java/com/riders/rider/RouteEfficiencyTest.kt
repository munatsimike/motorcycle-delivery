package com.riders.rider

import com.riders.rider.core.network.ApiError
import com.riders.rider.feature.availability.domain.accuracyForFix
import com.riders.rider.feature.availability.domain.horizontalAccuracyMetres
import com.riders.rider.feature.delivery.domain.GuidanceCue
import com.riders.rider.feature.delivery.domain.RouteCursor
import com.riders.rider.feature.delivery.domain.RouteManeuver
import com.riders.rider.feature.delivery.domain.acceptedRouteFetchedAt
import com.riders.rider.feature.delivery.domain.navigationVoiceCue
import com.riders.rider.feature.delivery.domain.presentedManeuver
import com.riders.rider.feature.delivery.domain.routeKeyChanged
import com.riders.rider.feature.delivery.domain.GeoPoint
import com.riders.rider.feature.delivery.domain.MAP_OFF_ROUTE_REFRESH_MS
import com.riders.rider.feature.delivery.domain.ROUTE_FRESHNESS_MS
import com.riders.rider.feature.delivery.domain.ROUTE_OUTAGE_ATTEMPT_LIMIT
import com.riders.rider.feature.delivery.domain.ROUTE_OUTAGE_WINDOW_MS
import com.riders.rider.feature.delivery.domain.ROUTE_REFRESH_INTERVAL_MS
import com.riders.rider.feature.delivery.domain.RouteFailureBudget
import com.riders.rider.feature.delivery.domain.RouteFailureKind
import com.riders.rider.feature.delivery.domain.HeldNavigationRoute
import com.riders.rider.feature.delivery.domain.isOffRoute
import com.riders.rider.feature.delivery.domain.navigationRouteKey
import com.riders.rider.feature.delivery.domain.offRouteLimitMetres
import com.riders.rider.feature.delivery.domain.parseRouteFetchedAt
import com.riders.rider.feature.delivery.domain.reusableHeldRoute
import com.riders.rider.feature.delivery.domain.routeFailureKind
import com.riders.rider.feature.delivery.domain.shouldRefreshLiveMapRoute
import com.riders.rider.feature.delivery.domain.shouldReplaceGuidance
import com.riders.rider.feature.delivery.domain.shouldRequestPickupRoute
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class RouteEfficiencyTest {
    private fun point(north: Double, east: Double = 0.0) = GeoPoint(north / 111_320.0, east / 111_320.0)
    private val origin = point(0.0)
    private val road = listOf(origin, point(2_000.0), point(4_000.0))

    @Test fun onRouteMovementReusesThePathUntilTheFreshnessWindow() {
        assertFalse(shouldRefreshLiveMapRoute(origin, point(80.0), 0, 20_000, road, 8f, routeFetchedAtMillis = 0))
        assertFalse(shouldRefreshLiveMapRoute(origin, point(400.0), 0, 60_000, road, 8f, routeFetchedAtMillis = 0))
        assertFalse(shouldReplaceGuidance(true, offRoute = false, nowMillis = 60_000, lastRequestAtMillis = 0, routeFetchedAtMillis = 0))
        assertTrue(shouldRefreshLiveMapRoute(origin, point(80.0), 0, ROUTE_FRESHNESS_MS, road, 8f, routeFetchedAtMillis = 0))
        assertTrue(shouldReplaceGuidance(true, offRoute = false, nowMillis = ROUTE_FRESHNESS_MS, lastRequestAtMillis = 0, routeFetchedAtMillis = 0))
    }

    @Test fun aWrongTurnRefreshesOnTheFirstReliableFixAfterTheCooldown() {
        val wrong = point(0.0, 40.0)
        assertTrue(isOffRoute(wrong, road, 10f))
        assertFalse(shouldRefreshLiveMapRoute(origin, wrong, 0, MAP_OFF_ROUTE_REFRESH_MS - 1, road, 10f, routeFetchedAtMillis = 0))
        assertTrue(shouldRefreshLiveMapRoute(origin, wrong, 0, MAP_OFF_ROUTE_REFRESH_MS, road, 10f, routeFetchedAtMillis = 0))
        assertFalse(shouldReplaceGuidance(true, offRoute = true, nowMillis = ROUTE_REFRESH_INTERVAL_MS - 1, lastRequestAtMillis = 0, routeFetchedAtMillis = 0))
        assertTrue(shouldReplaceGuidance(true, offRoute = true, nowMillis = ROUTE_REFRESH_INTERVAL_MS, lastRequestAtMillis = 0, routeFetchedAtMillis = 0))
    }

    @Test fun stationaryAndNoisyFixesStayOnTheStoredRoute() {
        assertFalse(shouldRefreshLiveMapRoute(origin, origin, 0, 120_000, road, 8f, routeFetchedAtMillis = 0))
        assertFalse(isOffRoute(point(0.0, 8.0), road, 10f))
        assertFalse(shouldRefreshLiveMapRoute(origin, point(0.0, 8.0), 0, 120_000, road, 10f, routeFetchedAtMillis = 0))
    }

    @Test fun inaccurateFixesUseTheLooseCorridorAndALongOnRouteGapDoesNotRefetch() {
        assertEquals(25.0, offRouteLimitMetres(10f), 0.0)
        assertEquals(45.0, offRouteLimitMetres(20f), 0.0)
        assertEquals(80.0, offRouteLimitMetres(50f), 0.0)
        assertEquals(80.0, offRouteLimitMetres(null), 0.0)
        assertFalse(isOffRoute(point(0.0, 30.0), road, 20f))
        assertTrue(isOffRoute(point(0.0, 50.0), road, 20f))
        assertFalse(isOffRoute(point(0.0, 70.0), road, 50f))
        assertTrue(isOffRoute(point(0.0, 90.0), road, 50f))
        assertFalse(shouldRefreshLiveMapRoute(origin, point(1_500.0), 0, 4 * 60_000, road, 12f, routeFetchedAtMillis = 0))
        assertTrue(shouldRefreshLiveMapRoute(origin, point(0.0, 90.0), 0, 4 * 60_000, road, 12f, routeFetchedAtMillis = 0))
    }

    @Test fun anEmptyPathStillRetriesAndANewLegIsNotReused() {
        assertTrue(shouldRequestPickupRoute(null, origin, null, 0))
        assertFalse(shouldRefreshLiveMapRoute(null, origin, 0, MAP_OFF_ROUTE_REFRESH_MS, emptyList(), 10f))
        assertTrue(shouldRefreshLiveMapRoute(null, origin, 0, ROUTE_REFRESH_INTERVAL_MS, emptyList(), 10f))
        val pickup = navigationRouteKey("assignment", false, origin)
        val dropoff = navigationRouteKey("assignment", true, point(100.0))
        val held = HeldNavigationRoute(pickup, road, road, 100.0, 20, 0)
        assertEquals(held, reusableHeldRoute(held, pickup, 1_000))
        assertNull(reusableHeldRoute(held, dropoff, 1_000))
        assertNull(reusableHeldRoute(held, pickup, ROUTE_FRESHNESS_MS))
        assertNull(reusableHeldRoute(held.copy(path = listOf(origin)), pickup, 1_000))
    }

    @Test fun providerFailuresStopInsideTheBackendBudgetAndConnectivityCanProbeAgain() {
        val budget = RouteFailureBudget()
        repeat(ROUTE_OUTAGE_ATTEMPT_LIMIT) { attempt ->
            assertTrue(budget.allow(attempt * 1_000L, connected = true))
            budget.record(attempt * 1_000L, RouteFailureKind.PROVIDER)
        }
        assertFalse(budget.allow(10_000, connected = true))
        assertFalse(budget.allow(10_000, connected = false))
        assertTrue(budget.allow(ROUTE_OUTAGE_WINDOW_MS, connected = true))
        budget.record(ROUTE_OUTAGE_WINDOW_MS, RouteFailureKind.CONNECTIVITY)
        assertFalse(budget.allow(ROUTE_OUTAGE_WINDOW_MS + 1_000, connected = false))
        assertTrue(budget.allow(ROUTE_OUTAGE_WINDOW_MS + 1_000, connected = true))
        val blocked = RouteFailureBudget()
        repeat(ROUTE_OUTAGE_ATTEMPT_LIMIT) { attempt ->
            assertTrue(blocked.begin(attempt * 1_000L, connected = true))
            blocked.finish()
            blocked.record(attempt * 1_000L, RouteFailureKind.PROVIDER)
        }
        blocked.record(4_000L, RouteFailureKind.CONNECTIVITY)
        assertFalse(blocked.allow(5_000L, connected = true))
        assertFalse(blocked.begin(5_000L, connected = true))
        assertTrue(blocked.allow(ROUTE_OUTAGE_WINDOW_MS, connected = true))
        val flight = RouteFailureBudget()
        assertTrue(flight.begin(0L, connected = true))
        assertFalse(flight.begin(1L, connected = true))
        flight.finish()
        assertTrue(flight.begin(2L, connected = true))
        budget.record(ROUTE_OUTAGE_WINDOW_MS + 2_000, RouteFailureKind.AUTH)
        assertFalse(budget.allow(ROUTE_OUTAGE_WINDOW_MS + 3_000, connected = true))
        budget.succeed()
        assertTrue(budget.allow(ROUTE_OUTAGE_WINDOW_MS + 4_000, connected = true))
        budget.record(ROUTE_OUTAGE_WINDOW_MS + 5_000, RouteFailureKind.DELIVERY_ENDED)
        assertFalse(budget.allow(ROUTE_OUTAGE_WINDOW_MS + 6_000, connected = true))
    }

    @Test fun failureKindsStayDistinctAndInvalidAccuracyIsOmitted() {
        assertEquals(RouteFailureKind.CONNECTIVITY, routeFailureKind(ApiError.Network))
        assertEquals(RouteFailureKind.CONNECTIVITY, routeFailureKind(ApiError.Timeout))
        assertEquals(RouteFailureKind.AUTH, routeFailureKind(ApiError.SessionEnded))
        assertEquals(RouteFailureKind.DELIVERY_ENDED, routeFailureKind(ApiError.Unexpected("Delivery not found")))
        assertEquals(RouteFailureKind.PROVIDER, routeFailureKind(ApiError.Unexpected("Internal server error")))
        assertNull(horizontalAccuracyMetres(null))
        assertNull(horizontalAccuracyMetres(Float.NaN))
        assertNull(horizontalAccuracyMetres(0f))
        assertNull(horizontalAccuracyMetres(-4f))
        assertNull(horizontalAccuracyMetres(1_001f))
        assertEquals(12.5, horizontalAccuracyMetres(12.5f)!!, 0.0)
        assertNull(accuracyForFix(12.5f, fixAtMillis = 2_000L, accuracyAtMillis = 1_000L))
        assertEquals(8.0, accuracyForFix(8f, fixAtMillis = 2_000L, accuracyAtMillis = 2_000L)!!, 0.0)
        val older = accuracyForFix(40f, fixAtMillis = 1_000L, accuracyAtMillis = 1_000L)
        val newer = accuracyForFix(9f, fixAtMillis = 2_000L, accuracyAtMillis = 2_000L)
        assertEquals(9.0, newer!!, 0.0)
        assertTrue(newer != older)
        assertEquals(1_700_000_000_000L, parseRouteFetchedAt("2023-11-14T22:13:20Z"))
        assertNull(parseRouteFetchedAt("not-a-time"))
    }

    @Test fun onRouteHttpFallsFromTheTwentySecondTimerToTheFifteenMinuteWindow() {
        var previous = 0
        var current = 0
        var lastPrevious = 0L
        var previousOrigin = origin
        var lastCurrent = 0L
        val cursor = RouteCursor()
        val identity = cursor.install(road)
        for (second in 1..15 * 60) {
            val now = second * 1_000L
            val moved = point((second * 2.0).coerceAtMost(3_500.0))
            if (shouldRequestPickupRoute(previousOrigin, moved, lastPrevious, now)) {
                previous += 1
                lastPrevious = now
                previousOrigin = moved
            }
            val along = cursor.prepare(identity)
            if (shouldRefreshLiveMapRoute(
                    origin, moved, lastCurrent, now, road, 8f, cursorMetres = along, routeFetchedAtMillis = 0L,
                )) {
                current += 1
                lastCurrent = now
            }
            cursor.observe(identity, now, moved, road, emptyList(), null, null, 8f)
        }
        println("route-requests previous=$previous current=$current")
        assertTrue("previous=$previous current=$current", previous >= 30 && current == 1)
    }

    @Test fun freshnessUsesTheProviderFetchTime() {
        val provider = acceptedRouteFetchedAt("2023-11-14T22:13:20Z", receivedAtMillis = 1_700_000_000_000L + 600_000L)
        assertEquals(1_700_000_000_000L, provider)
        val held = HeldNavigationRoute("same", road, road, 1_000.0, 200, provider)
        assertEquals(held, reusableHeldRoute(held, "same", provider + 10 * 60_000L))
        assertNull(reusableHeldRoute(held, "same", provider + ROUTE_FRESHNESS_MS))
        assertFalse(shouldRefreshLiveMapRoute(origin, point(40.0), provider, provider + 60_000L, road, 8f, routeFetchedAtMillis = provider))
        assertTrue(shouldRefreshLiveMapRoute(origin, point(40.0), provider, provider + ROUTE_FRESHNESS_MS, road, 8f, routeFetchedAtMillis = provider))
    }

    @Test fun aCustomerReplacementIsAdoptedOnTheFreshnessRequestWithoutPolling() {
        val fetched = 5_000L
        assertFalse(shouldRefreshLiveMapRoute(origin, point(80.0), fetched, fetched + ROUTE_FRESHNESS_MS - 1, road, 8f, routeFetchedAtMillis = fetched))
        assertTrue(shouldRefreshLiveMapRoute(origin, point(80.0), fetched, fetched + ROUTE_FRESHNESS_MS, road, 8f, routeFetchedAtMillis = fetched))
        val replacedAt = fetched + ROUTE_FRESHNESS_MS
        assertFalse(shouldRefreshLiveMapRoute(origin, point(100.0), replacedAt, replacedAt + 60_000L, road, 8f, routeFetchedAtMillis = replacedAt))
        assertFalse(routeKeyChanged("assignment:false:1.0:2.0", "assignment:false:1.0:2.0"))
        assertFalse(routeKeyChanged(null, "assignment:false:1.0:2.0"))
        assertTrue(routeKeyChanged("assignment:false:1.0:2.0", "assignment:true:1.0:2.0"))
    }

    @Test fun aFailedRerouteDoesNotKeepTheOldManeuverCurrent() {
        val cue = GuidanceCue(
            stepIndex = 1,
            instruction = "Turn left",
            type = "Left",
            street = "Second Road",
            metresToManeuver = 40.0,
            remainingMetres = 800.0,
            remainingSeconds = 90.0,
            departed = true,
        )
        val shown = presentedManeuver(cue, suspended = true)
        assertEquals("", shown?.instruction)
        assertEquals("", shown?.type)
        assertNull(navigationVoiceCue(cue, emptySet(), null))
        assertEquals("Turn left", presentedManeuver(cue, suspended = false)?.instruction)
        assertEquals("Turn left", presentedManeuver(cue.copy(departed = false), suspended = true)?.instruction)
    }

    @Test fun fifteenMinutesOfProgressDoesNotRequestWhileTheRouteIsFresh() {
        val cursor = RouteCursor()
        val identity = cursor.install(road)
        val steps = listOf(RouteManeuver("Head north", "Straight", "Main Road", 4_000.0, 800.0, 0, 2, origin))
        var refreshes = 0
        var last: GuidanceCue? = null
        for (second in 1 until 15 * 60) {
            val now = second * 1_000L
            val moved = point((second * 2.0).coerceAtMost(3_500.0))
            val along = cursor.prepare(identity)
            if (shouldRefreshLiveMapRoute(origin, moved, 0L, now, road, 8f, cursorMetres = along, routeFetchedAtMillis = 0L)) {
                refreshes += 1
            }
            last = cursor.observe(identity, now, moved, road, steps, 800, null, 8f)
        }
        assertEquals(0, refreshes)
        assertEquals("Head north", last?.instruction)
        assertFalse(last!!.departed)
        assertTrue(last.remainingMetres in 2_000.0..2_500.0)
        assertTrue(last.remainingSeconds!! < 800.0)
    }
}
