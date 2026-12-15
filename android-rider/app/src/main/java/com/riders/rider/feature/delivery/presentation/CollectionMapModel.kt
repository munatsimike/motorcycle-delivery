package com.riders.rider.feature.delivery.presentation

import com.riders.rider.BuildConfig
import com.riders.rider.feature.delivery.domain.ARRIVAL_METRES
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.riders.rider.feature.availability.RiderLocationHub
import com.riders.rider.feature.availability.domain.LOCATION_MAX_FIX_AGE_MS
import com.riders.rider.feature.availability.domain.GpsFix
import com.riders.rider.feature.delivery.data.CollectionLocationWatch
import com.riders.rider.core.design.NetworkLink
import com.riders.rider.core.design.RiderNetwork
import com.riders.rider.feature.delivery.data.PickupRoad
import com.riders.rider.feature.delivery.data.PickupRouteRepository
import com.riders.rider.feature.delivery.data.RouteLookup
import com.riders.rider.feature.delivery.domain.GeoPoint
import com.riders.rider.feature.delivery.domain.RouteCursor
import com.riders.rider.feature.delivery.domain.navigationCrossTrackMetres
import com.riders.rider.feature.delivery.domain.riderReachedPickup
import com.riders.rider.feature.delivery.domain.routeCalculationFix
import com.riders.rider.feature.delivery.domain.HeldNavigationRoute
import com.riders.rider.feature.delivery.domain.NavigationRoutes
import com.riders.rider.feature.delivery.domain.RouteAttempts
import com.riders.rider.feature.delivery.domain.RouteFailureKind
import com.riders.rider.feature.delivery.domain.navigationRouteKey
import com.riders.rider.feature.delivery.domain.shouldRefreshLiveMapRoute
import com.riders.rider.feature.delivery.domain.LiveMapLegKey
import com.riders.rider.feature.delivery.domain.LiveMapLegState
import com.riders.rider.feature.delivery.data.LiveMapLegStore
import dagger.hilt.android.lifecycle.HiltViewModel
import javax.inject.Inject
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.collect
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch

data class CollectionTarget(val assignmentId: String, val pickup: GeoPoint)

@HiltViewModel
class CollectionMapModel @Inject constructor(
    private val hub: RiderLocationHub,
    private val watch: CollectionLocationWatch,
    private val routes: PickupRouteRepository,
    private val legStore: LiveMapLegStore,
) : ViewModel() {
    private val riderState = MutableStateFlow<GpsFix?>(null)
    private val routeState = MutableStateFlow(PickupRoad(emptyList(), null, null))
    private val arrivedState = MutableStateFlow(false)
    private val owner = legStore.identity()
    private var leg: LiveMapLegState? = null
    private var routeFix: GpsFix? = null
    private val routeCursor = RouteCursor()
    private var routedLine: List<GeoPoint> = emptyList()
    private var routeIdentity = ""
    private val displayPointState = MutableStateFlow<GeoPoint?>(null)
    val displayPoint: StateFlow<GeoPoint?> = displayPointState.asStateFlow()
    private val headingState = MutableStateFlow<Float?>(null)
    val travelHeading: StateFlow<Float?> = headingState.asStateFlow()
    val rider: StateFlow<GpsFix?> = riderState.asStateFlow()
    val route: StateFlow<PickupRoad> = routeState.asStateFlow()
    val arrived: StateFlow<Boolean> = arrivedState.asStateFlow()

    private var target: CollectionTarget? = null
    private var listening: Job? = null
    private var clock: Job? = null
    private var routeJob: Job? = null
    private var routedPickup: GeoPoint? = null
    private var lastOrigin: GeoPoint? = null
    private var routeFetchedAtMillis: Long? = null
    private var routedAssignment: String? = null

    fun activate(next: CollectionTarget) {
        val retained = legStore.get(owner, LiveMapLegKey(next.assignmentId, false, next.pickup)) ?: return
        if (routedAssignment != next.assignmentId || routedPickup != next.pickup || leg !== retained) {
            routeJob?.cancel()
            routeJob = null
            routedAssignment = next.assignmentId
            routedPickup = next.pickup
            lastOrigin = null
            routeFetchedAtMillis = null
            RouteAttempts.bind(navigationRouteKey(next.assignmentId, false, next.pickup))
            routeState.value = PickupRoad(emptyList(), null, null)
            leg = retained
            arrivedState.value = retained.arrived
            displayPointState.value = retained.point
            routeFix = null
            headingState.value = retained.heading
        }
        target = next
        if (listening == null) {
            listening = viewModelScope.launch {
                hub.fixes.collect {
                    publishRider()
                    considerRoute()
                }
            }
            clock = viewModelScope.launch {
                while (isActive) {
                    publishRider()
                    considerRoute()
                    delay(5_000)
                }
            }
        }
        watch.sync()
        watch.prompt()
        publishRider()
        considerRoute()
    }

    fun deactivate() {
        listening?.cancel()
        listening = null
        clock?.cancel()
        clock = null
        routeJob?.cancel()
        routeJob = null
        watch.stop()
    }

    override fun onCleared() {
        deactivate()
    }

    private fun publishRider() {
        if (!legStore.isCurrent(owner)) return
        val tracking = leg ?: return
        val shared = hub.fixes.value
        val fix = shared?.takeIf { System.currentTimeMillis() - it.atMillis in 0..LOCATION_MAX_FIX_AGE_MS }?.fix
        riderState.value = fix
        val pickup = target?.pickup
        if (shared != null && fix != null) {
            val point = GeoPoint(fix.latitude, fix.longitude)
            val wasArrived = tracking.arrived
            val atPickup = wasArrived || (pickup != null && riderReachedPickup(point, pickup))
            tracking.update(point, shared.atMillis, fix.accuracyMetres, fix.speedMetresPerSecond,
                fix.bearingDegrees, fix.bearingAccuracyDegrees, atPickup, trackedPath())
            headingState.value = tracking.heading
            displayPointState.value = tracking.point
            routeFix = routeCalculationFix(fix, System.currentTimeMillis() - shared.atMillis)
            arrivedState.value = tracking.arrived
            if (!wasArrived && tracking.arrived) routeJob?.cancel()
            if (BuildConfig.BUILD_TYPE == "development" && System.currentTimeMillis() < BuildConfig.GPS_TRACE_UNTIL &&
                !wasArrived && tracking.arrived
            ) {
                val id = target?.assignmentId
                val display = tracking.point
                if (id != null) viewModelScope.launch {
                    routes.traceArrival(id, fix, shared.atMillis, display, ARRIVAL_METRES)
                }
            }
        } else {
            routeFix = null
        }
    }

    private fun considerRoute() {
        val current = target ?: return
        val fix = routeFix ?: return
        if (riderState.value == null) return
        requestRoute(current, fix)
    }

    private fun trackedPath(road: PickupRoad = routeState.value): List<GeoPoint> {
        return road.path
    }

    private fun identityFor(line: List<GeoPoint>): String {
        if (line !== routedLine) {
            routedLine = line
            routeIdentity = routeCursor.install(line)
        }
        return routeIdentity
    }

    private fun requestRoute(current: CollectionTarget, fix: GpsFix) {
        if (arrivedState.value || routeJob?.isActive == true) return
        val origin = GeoPoint(fix.latitude, fix.longitude)
        val now = System.currentTimeMillis()
        adoptShared(current, now)
        val line = trackedPath()
        val identity = identityFor(line)
        val cursor = routeCursor.prepare(identity)
        val distance = navigationCrossTrackMetres(origin, line, cursor, fix.accuracyMetres, headingState.value)
        if (!shouldRefreshLiveMapRoute(
                lastOrigin, origin, RouteAttempts.lastRequestAt(), now, line, fix.accuracyMetres,
                cursor, headingState.value, routeFetchedAtMillis,
            )) {
            routeCursor.observe(
                identity, now, origin, line, emptyList(), null, headingState.value, fix.accuracyMetres,
            )
            logRouteRefresh("wait", distance, fix.accuracyMetres, null)
            return
        }
        if (!RouteAttempts.begin(now, RiderNetwork.link.value != NetworkLink.Disconnected)) {
            logRouteRefresh("wait", distance, fix.accuracyMetres, null)
            return
        }
        logRouteRefresh("request", distance, fix.accuracyMetres, null)
        routeJob = viewModelScope.launch {
            try {
            val lookup = routes.road(current.assignmentId, fix)
            if (!legStore.isCurrent(owner) || target != current || arrivedState.value || listening == null) {
                return@launch
            }
            when (lookup) {
                is RouteLookup.Ready -> {
                    val road = lookup.value
                    RouteAttempts.succeed()
                    logRouteRefresh("response", distance, fix.accuracyMetres, true)
                    lastOrigin = origin
                    routeFetchedAtMillis = road.fetchedAtMillis
                    routeState.value = road
                    NavigationRoutes.remember(heldFrom(current, road))
                    leg?.chooseHeading(if (road.path.size >= 2) road.path else road.line)
                    headingState.value = leg?.heading
                }
                is RouteLookup.Failed -> {
                    logRouteRefresh("response", distance, fix.accuracyMetres, false)
                    RouteAttempts.record(System.currentTimeMillis(), lookup.kind)
                    if (lookup.kind == RouteFailureKind.DELIVERY_ENDED) {
                        routeFetchedAtMillis = null
                        routeState.value = PickupRoad(emptyList(), null, null)
                        NavigationRoutes.clear()
                    }
                }
            }
            } finally {
                RouteAttempts.finish()
            }
        }
    }

    private fun adoptShared(current: CollectionTarget, now: Long) {
        if (trackedPath().size >= 2) return
        val held = NavigationRoutes.take(navigationRouteKey(current.assignmentId, false, current.pickup), now) ?: return
        routeFetchedAtMillis = held.fetchedAtMillis
        routeState.value = PickupRoad(held.display, held.metres, held.seconds, held.path, held.fetchedAtMillis, held.steps)
    }

    private fun heldFrom(current: CollectionTarget, road: PickupRoad): HeldNavigationRoute {
        return HeldNavigationRoute(
            key = navigationRouteKey(current.assignmentId, false, current.pickup),
            path = road.path,
            display = road.line,
            metres = road.metres,
            seconds = road.seconds,
            fetchedAtMillis = road.fetchedAtMillis,
            steps = road.steps,
        )
    }
}
