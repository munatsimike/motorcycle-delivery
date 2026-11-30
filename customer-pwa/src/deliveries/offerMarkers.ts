import { closestNearbyMarkers, filterValidNearbyRiderPoints, nearbyMetres, NEARBY_MARKER_LIMIT, type NearbyMarker } from '../home/nearby.ts';
import type { RiderMapMarker } from '../home/homeMarkers.ts';
import type { MapPoint } from '../home/camera.ts';
import type { CustomerBid } from './tracking.ts';

/** The two API feeds do not share an exposed rider identity. Use the nearby
 * feed as the primary source so cluster counts cannot double-count bidders.
 * If it is empty, retain the server's currently visible open-offer points.
 */
export function offerRiderMarkers(
  nearby: readonly NearbyMarker[], bids: readonly Pick<CustomerBid, 'id' | 'status' | 'mapPoint' | 'pickupEtaSeconds'>[], pickup: MapPoint, now = new Date(),
): RiderMapMarker[] {
  const valid = filterValidNearbyRiderPoints([...nearby], now);
  const unique = [...new Map(valid.map(point => [point.id, point])).values()];
  if (unique.length) return closestNearbyMarkers(unique, pickup);
  return bids.flatMap(bid => bid.status === 'OPEN' && bid.mapPoint ? [{
    ...bid.mapPoint, id: `bid:${bid.id}`, expiresAt: null, pickupEtaSeconds: bid.pickupEtaSeconds,
  }] : []).sort((a, b) => nearbyMetres(pickup, a) - nearbyMetres(pickup, b) || a.id.localeCompare(b.id))
    .slice(0, NEARBY_MARKER_LIMIT);
}
