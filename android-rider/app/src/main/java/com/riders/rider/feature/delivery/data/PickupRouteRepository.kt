package com.riders.rider.feature.delivery.data

import com.riders.rider.core.network.ApiResult
import com.riders.rider.core.network.RiderService
import com.riders.rider.core.network.apiCall
import com.riders.rider.feature.availability.domain.GpsFix
import com.riders.rider.feature.delivery.domain.GeoPoint
import com.riders.rider.feature.delivery.domain.RouteManeuver
import com.riders.rider.feature.delivery.domain.decodeEncodedPolyline
import com.riders.rider.feature.delivery.domain.decodeRouteLine
import com.riders.rider.feature.delivery.domain.deliveryRouteKey
import com.riders.rider.feature.delivery.domain.parseGeoPoint
import com.riders.rider.feature.delivery.domain.roadLine
import com.riders.rider.feature.delivery.domain.acceptedRouteFetchedAt
import com.riders.rider.feature.delivery.domain.routeFailureKind
import com.riders.rider.feature.delivery.domain.routeGeometry
import com.riders.rider.feature.delivery.domain.RouteFailureKind
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import javax.inject.Inject
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import javax.inject.Singleton

data class PickupRoad(
    val line: List<GeoPoint>,
    val metres: Double?,
    val seconds: Int?,
    val path: List<GeoPoint> = emptyList(),
    val fetchedAtMillis: Long = 0L,
    val steps: List<RouteManeuver> = emptyList(),
)

data class GuidedRoad(
    val path: List<GeoPoint>,
    val metres: Double?,
    val seconds: Int?,
    val steps: List<RouteManeuver>,
    val display: List<GeoPoint> = emptyList(),
    val fetchedAtMillis: Long = 0L,
)

sealed interface RouteLookup<out T> {
    data class Ready<T>(val value: T) : RouteLookup<T>
    data class Failed(val kind: RouteFailureKind) : RouteLookup<Nothing>
}

@Singleton
class PickupRouteRepository @Inject constructor(
    private val riders: RiderService,
) {
    private val deliveryRoads = LinkedHashMap<String, List<GeoPoint>>(16, 0.75f, true)

    suspend fun traceArrival(id: String, fix: GpsFix, time: Long, display: GeoPoint?, radius: Double?) {
        try {
            riders.traceArrival(id, buildJsonObject {
                put("latitude", fix.latitude)
                put("longitude", fix.longitude)
                put("accuracy", fix.accuracyMetres)
                put("timestamp", time)
                put("radius", radius)
                put("displayLatitude", display?.latitude)
                put("displayLongitude", display?.longitude)
                put("arrived", true)
            })
        } catch (cancelled: kotlinx.coroutines.CancellationException) {
            throw cancelled
        } catch (_: Exception) {
            // Diagnostics must never affect pickup or connectivity state.
        }
    }

    suspend fun road(assignmentId: String, origin: GpsFix): RouteLookup<PickupRoad> {
        return when (val result = apiCall {
            riders.pickupRoute(assignmentId, origin.latitude, origin.longitude, origin.accuracyMetres)
        }) {
            is ApiResult.Ok -> withContext(Dispatchers.Default) {
                val road = presentedRoad(result.value)
                if (road == null || road.line.size < 2) {
                    RouteLookup.Failed(RouteFailureKind.PROVIDER)
                } else {
                    RouteLookup.Ready(road)
                }
            }
            is ApiResult.Err -> RouteLookup.Failed(routeFailureKind(result.error))
        }
    }

    suspend fun deliveryRoad(assignmentId: String, pickup: GeoPoint, dropoff: GeoPoint): List<GeoPoint> {
        val key = deliveryRouteKey(pickup, dropoff)
        deliveryRoads[key]?.let { return it }
        val result = try {
            apiCall { riders.deliveryRoute(assignmentId) }
        } catch (cancelled: kotlinx.coroutines.CancellationException) {
            throw cancelled
        } catch (_: Exception) {
            return emptyList()
        }
        val road = when (result) {
            is ApiResult.Ok -> withContext(Dispatchers.Default) { presentedRoad(result.value)?.line ?: emptyList() }
            is ApiResult.Err -> emptyList()
        }
        if (road.size >= 2) {
            deliveryRoads[key] = road
            while (deliveryRoads.size > 20) {
                val oldest = deliveryRoads.entries.firstOrNull()?.key ?: break
                deliveryRoads.remove(oldest)
            }
        }
        return road
    }

    /**
     * Full guidance geometry. Indexes on [GuidedRoad.steps] refer to [GuidedRoad.path],
     * not the shorter line used by the delivery preview.
     */
    suspend fun guidance(assignmentId: String, origin: GpsFix, dropoff: Boolean): RouteLookup<GuidedRoad> {
        val result = try {
            apiCall {
                if (dropoff) {
                    riders.deliveryRoute(
                        assignmentId,
                        origin.latitude,
                        origin.longitude,
                        guidance = "1",
                        accuracy = origin.accuracyMetres,
                    )
                } else {
                    riders.pickupRoute(assignmentId, origin.latitude, origin.longitude, origin.accuracyMetres)
                }
            }
        } catch (cancelled: kotlinx.coroutines.CancellationException) {
            throw cancelled
        } catch (_: Exception) {
            return RouteLookup.Failed(RouteFailureKind.CONNECTIVITY)
        }
        return when (result) {
            is ApiResult.Ok -> withContext(Dispatchers.Default) {
                val road = guidedRoad(result.value)
                if (road == null || road.path.size < 2) {
                    RouteLookup.Failed(RouteFailureKind.PROVIDER)
                } else {
                    RouteLookup.Ready(road)
                }
            }
            is ApiResult.Err -> RouteLookup.Failed(routeFailureKind(result.error))
        }
    }

    /** Road from a fresh rider fix to the drop-off. Callers reject a line that does not start at the rider. */
    suspend fun approachDropoff(assignmentId: String, origin: GpsFix): RouteLookup<PickupRoad> {
        val result = try {
            apiCall {
                riders.deliveryRoute(
                    assignmentId,
                    origin.latitude,
                    origin.longitude,
                    guidance = "1",
                    accuracy = origin.accuracyMetres,
                )
            }
        } catch (cancelled: kotlinx.coroutines.CancellationException) {
            throw cancelled
        } catch (_: Exception) {
            return RouteLookup.Failed(RouteFailureKind.CONNECTIVITY)
        }
        return when (result) {
            is ApiResult.Ok -> withContext(Dispatchers.Default) {
                val road = presentedRoad(result.value)
                if (road == null || road.line.size < 2) {
                    RouteLookup.Failed(RouteFailureKind.PROVIDER)
                } else {
                    RouteLookup.Ready(road)
                }
            }
            is ApiResult.Err -> RouteLookup.Failed(routeFailureKind(result.error))
        }
    }
}

private fun presentedRoad(response: com.riders.rider.core.network.PickupRouteResponse): PickupRoad? {
    val geometry = routeGeometry(routePoints(response.path), decodedLine(response)) ?: return null
    val path = if (geometry.precise) geometry.path else emptyList()
    return PickupRoad(
        geometry.display,
        response.metres,
        response.seconds,
        path,
        fetchedAt(response),
        maneuvers(response, path),
    )
}

private fun decodedLine(response: com.riders.rider.core.network.PickupRouteResponse): List<GeoPoint> {
    val decoded = decodeEncodedPolyline(response.geometry)
    if (decoded.size >= 2) {
        return decoded
    }
    return routePoints(response.line)
}

private fun guidedRoad(response: com.riders.rider.core.network.PickupRouteResponse): GuidedRoad? {
    val geometry = routeGeometry(routePoints(response.path), decodedLine(response)) ?: return null
    if (!geometry.precise) {
        return null
    }
    val path = geometry.path
    return GuidedRoad(path, response.metres, response.seconds, maneuvers(response, path), geometry.display, fetchedAt(response))
}

private fun maneuvers(
    response: com.riders.rider.core.network.PickupRouteResponse,
    path: List<GeoPoint>,
): List<RouteManeuver> {
    if (response.path.size != path.size) {
        return emptyList()
    }
    return response.steps.mapNotNull { step ->
        if (step.text.isBlank() || step.fromIndex !in path.indices) {
            return@mapNotNull null
        }
        RouteManeuver(
            text = step.text,
            type = step.type.ifBlank { "None" },
            street = step.streets.firstOrNull { it.isNotBlank() },
            metres = step.metres.coerceAtLeast(0.0),
            seconds = step.seconds.coerceAtLeast(0.0),
            fromIndex = step.fromIndex,
            toIndex = step.toIndex.coerceIn(step.fromIndex, path.lastIndex),
            point = path[step.fromIndex],
        )
    }
}

private fun fetchedAt(response: com.riders.rider.core.network.PickupRouteResponse): Long {
    return acceptedRouteFetchedAt(response.routeFetchedAt, System.currentTimeMillis())
}

private fun routePoints(points: List<com.riders.rider.core.network.RoutePointResponse>): List<GeoPoint> {
    return roadLine(points.mapNotNull { point ->
        if (!point.latitude.isFinite() || !point.longitude.isFinite()) {
            null
        } else {
            GeoPoint(point.latitude, point.longitude)
        }
    })
}
