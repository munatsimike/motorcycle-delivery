package com.riders.rider.feature.delivery.presentation

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.riders.rider.feature.availability.RiderLocationHub
import com.riders.rider.feature.availability.domain.GpsFix
import com.riders.rider.feature.availability.domain.LOCATION_MAX_FIX_AGE_MS
import com.riders.rider.core.design.NetworkLink
import com.riders.rider.core.design.RiderNetwork
import com.riders.rider.feature.delivery.data.GuidedRoad
import com.riders.rider.feature.delivery.data.RouteLookup
import com.riders.rider.feature.delivery.data.NavigationLocationWatch
import com.riders.rider.feature.delivery.data.NavigationVoiceStore
import com.riders.rider.feature.delivery.data.PickupRouteRepository
import com.riders.rider.feature.delivery.domain.GeoPoint
import com.riders.rider.feature.delivery.domain.GuidanceCue
import com.riders.rider.feature.delivery.domain.GuidanceRequestGate
import com.riders.rider.feature.delivery.domain.RouteCursor
import com.riders.rider.feature.delivery.domain.isOffRoute
import com.riders.rider.feature.delivery.domain.navigationCrossTrackMetres
import com.riders.rider.feature.delivery.domain.progressContinuesDuringRequest
import com.riders.rider.feature.delivery.domain.reliableBearing
import com.riders.rider.feature.delivery.domain.routeCalculationFix
import com.riders.rider.feature.delivery.domain.HeldNavigationRoute
import com.riders.rider.feature.delivery.domain.NavigationRoutes
import com.riders.rider.feature.delivery.domain.RouteAttempts
import com.riders.rider.feature.delivery.domain.RouteFailureKind
import com.riders.rider.feature.delivery.domain.presentedManeuver
import com.riders.rider.feature.delivery.domain.shouldReplaceGuidance
import dagger.hilt.android.lifecycle.HiltViewModel
import javax.inject.Inject
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch

data class GuidanceTarget(
    val assignmentId: String,
    val destination: GeoPoint,
    val dropoff: Boolean,
)

@HiltViewModel
class TurnByTurnModel @Inject constructor(
    private val hub: RiderLocationHub,
    private val watch: NavigationLocationWatch,
    private val routes: PickupRouteRepository,
    private val voice: NavigationVoiceStore,
) : ViewModel() {
    private val riderState = MutableStateFlow<GpsFix?>(null)
    private val bearingState = MutableStateFlow<Float?>(null)
    private val roadState = MutableStateFlow<GuidedRoad?>(null)
    private val failedState = MutableStateFlow(false)
    private val followingState = MutableStateFlow(true)
    private val cueState = MutableStateFlow<GuidanceCue?>(null)

    val rider: StateFlow<GpsFix?> = riderState.asStateFlow()
    val bearing: StateFlow<Float?> = bearingState.asStateFlow()
    val road: StateFlow<GuidedRoad?> = roadState.asStateFlow()
    val routeFailed: StateFlow<Boolean> = failedState.asStateFlow()
    val following: StateFlow<Boolean> = followingState.asStateFlow()
    val cue: StateFlow<GuidanceCue?> = cueState.asStateFlow()
    private val routeIdentityState = MutableStateFlow("")
    val routeIdentity: StateFlow<String> = routeIdentityState.asStateFlow()
    val voiceEnabled: StateFlow<Boolean?> = voice.enabled.stateIn(viewModelScope, SharingStarted.Eagerly, null)

    fun setVoiceEnabled(enabled: Boolean) {
        viewModelScope.launch { voice.setEnabled(enabled) }
    }

    private var target: GuidanceTarget? = null
    private var listenJob: Job? = null
    private var routeJob: Job? = null
    private var guidanceSuspended = false
    private var appliedFixAtMillis = Long.MIN_VALUE
    private val cursor = RouteCursor()
    private val requests = GuidanceRequestGate()

    fun start(next: GuidanceTarget) {
        val continuing = target == next && listenJob?.isActive == true
        target = next
        if (!continuing) {
            RouteAttempts.bind(targetKey(next))
            roadState.value = null
            cueState.value = null
            routeIdentityState.value = ""
            cursor.prepare("")
            failedState.value = false
            guidanceSuspended = NavigationRoutes.guidanceSuspended
            appliedFixAtMillis = Long.MIN_VALUE
            requests.changeAssignment(targetKey(next))
            routeJob?.cancel()
            followingState.value = true
            riderState.value = hub.fresh(System.currentTimeMillis())
        }
        watch.start()
        if (listenJob?.isActive == true) {
            riderState.value?.let { considerRoute(it, appliedFixAtMillis) }
            return
        }
        listenJob = viewModelScope.launch {
            hub.fixes.collect { shared ->
                val saved = shared ?: return@collect
                if (System.currentTimeMillis() - saved.atMillis > LOCATION_MAX_FIX_AGE_MS) {
                    return@collect
                }
                if (saved.atMillis < appliedFixAtMillis) {
                    return@collect
                }
                appliedFixAtMillis = saved.atMillis
                riderState.value = saved.fix
                reliableBearing(
                    saved.fix.speedMetresPerSecond,
                    saved.fix.bearingDegrees,
                    saved.fix.bearingAccuracyDegrees,
                )?.let { bearingState.value = it }
                considerRoute(saved.fix, saved.atMillis)
            }
        }
    }

    fun stop() {
        listenJob?.cancel()
        routeJob?.cancel()
        listenJob = null
        routeJob = null
        requests.closeScreen()
        target = null
        watch.stop()
    }

    fun follow() {
        followingState.value = true
    }

    fun stopFollowing() {
        followingState.value = false
    }

    private fun considerRoute(fix: GpsFix, observedAtMillis: Long) {
        val active = target ?: return
        val routeFix = routeCalculationFix(fix, 0L) ?: run {
            logRouteRefresh("accuracy", null, fix.accuracyMetres, null)
            return
        }
        val origin = GeoPoint(routeFix.latitude, routeFix.longitude)
        adoptShared(active)
        val current = roadState.value
        val hasRoute = current != null && current.path.size > 1
        val heading = bearingState.value
        val identity = routeIdentityState.value
        val cursorBefore = if (hasRoute) cursor.prepare(identity) else 0.0
        val distance = if (current != null && hasRoute) {
            navigationCrossTrackMetres(origin, current.path, cursorBefore, routeFix.accuracyMetres, heading)
        } else {
            null
        }
        if (current != null && hasRoute && progressContinuesDuringRequest(requests.inFlight)) {
            val observed = cursor.observe(
                identity,
                observedAtMillis,
                origin,
                current.path,
                current.steps,
                current.seconds,
                heading,
                routeFix.accuracyMetres,
            )
            if (observed?.departed == false) {
                guidanceSuspended = false
                NavigationRoutes.resumeGuidance()
            }
            cueState.value = presentedManeuver(observed, guidanceSuspended)
        }
        if (requests.inFlight) {
            logRouteRefresh("wait", distance, routeFix.accuracyMetres, null)
            return
        }
        if (current != null && hasRoute) {
            val offRoute = isOffRoute(origin, current.path, routeFix.accuracyMetres, cursorBefore, heading)
            val now = System.currentTimeMillis()
            if (!shouldReplaceGuidance(hasRoute, offRoute, now, RouteAttempts.lastRequestAt(), current.fetchedAtMillis)) {
                logRouteRefresh("wait", distance, routeFix.accuracyMetres, null)
                return
            }
            requestReplacement(active, routeFix, distance, offRoute)
            return
        }
        val now = System.currentTimeMillis()
        if (!shouldReplaceGuidance(hasRoute, offRoute = false, now, RouteAttempts.lastRequestAt())) {
            logRouteRefresh("wait", distance, routeFix.accuracyMetres, null)
            return
        }
        requestReplacement(active, routeFix, distance, departed = false)
    }

    private fun requestReplacement(
        active: GuidanceTarget,
        routeFix: GpsFix,
        distance: Double?,
        departed: Boolean,
    ) {
        if (!RouteAttempts.begin(System.currentTimeMillis(), RiderNetwork.link.value != NetworkLink.Disconnected)) {
            logRouteRefresh("wait", distance, routeFix.accuracyMetres, null)
            return
        }
        logRouteRefresh("request", distance, routeFix.accuracyMetres, null)
        val token = requests.begin(targetKey(active))
        routeJob = viewModelScope.launch {
            try {
                val lookup = routes.guidance(active.assignmentId, routeFix, active.dropoff)
                if (!isActive || !requests.admit(token, targetKey(active))) {
                    return@launch
                }
                val next = (lookup as? RouteLookup.Ready)?.value
                val accepted = next != null && next.path.size > 1
                logRouteRefresh("response", distance, routeFix.accuracyMetres, accepted)
                if (lookup is RouteLookup.Failed) {
                    RouteAttempts.record(System.currentTimeMillis(), lookup.kind)
                    if (lookup.kind == RouteFailureKind.DELIVERY_ENDED) {
                        roadState.value = null
                        cueState.value = null
                        failedState.value = true
                        NavigationRoutes.clear()
                    } else if (departed && (roadState.value?.path?.size ?: 0) > 1) {
                        guidanceSuspended = true
                        NavigationRoutes.suspendGuidance()
                        cueState.value = presentedManeuver(cueState.value, true)
                    } else if ((roadState.value?.path?.size ?: 0) <= 1) {
                        failedState.value = true
                    }
                    return@launch
                }
                if (next != null && next.path.size > 1) {
                    RouteAttempts.succeed()
                    guidanceSuspended = false
                    NavigationRoutes.resumeGuidance()
                    roadState.value = next
                    failedState.value = false
                    NavigationRoutes.remember(
                        HeldNavigationRoute(
                            key = targetKey(active),
                            path = next.path,
                            display = next.display.ifEmpty { next.path },
                            metres = next.metres,
                            seconds = next.seconds,
                            fetchedAtMillis = next.fetchedAtMillis,
                            steps = next.steps,
                        ),
                    )
                    val identity = cursor.install(next.path)
                    routeIdentityState.value = identity
                    val fix = riderState.value
                    if (fix != null) {
                        cueState.value = cursor.observe(
                            identity,
                            appliedFixAtMillis,
                            GeoPoint(fix.latitude, fix.longitude),
                            next.path,
                            next.steps,
                            next.seconds,
                            bearingState.value,
                            fix.accuracyMetres,
                        )
                    }
                } else if ((roadState.value?.path?.size ?: 0) <= 1) {
                    failedState.value = true
                }
            } finally {
                requests.finish(token)
                RouteAttempts.finish()
            }
        }
    }

    private fun adoptShared(active: GuidanceTarget) {
        if ((roadState.value?.path?.size ?: 0) > 1) return
        val held = NavigationRoutes.take(targetKey(active), System.currentTimeMillis()) ?: return
        val road = GuidedRoad(
            held.path,
            held.metres,
            held.seconds,
            held.steps,
            held.display,
            held.fetchedAtMillis,
        )
        roadState.value = road
        failedState.value = false
        guidanceSuspended = NavigationRoutes.guidanceSuspended
        routeIdentityState.value = cursor.install(road.path)
    }

    private fun targetKey(target: GuidanceTarget): String {
        return "${target.assignmentId}:${target.dropoff}:${target.destination.latitude}:${target.destination.longitude}"
    }

    override fun onCleared() {
        stop()
    }
}
