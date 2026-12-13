import { readDeliveryEstimate, type DeliveryEstimate } from './estimate.ts';
import { zoomForSpan, cameraFor, nearbyVerticalPadding, homeSpanForPoints, mercatorNorthing } from '../home/camera.ts';
import { deliveryCardStatusLabel, deliveryCanSearchAgain, deliveryGroup, isKnownDeliveryStatus, type CustomerDelivery, type DeliveryCancellation, type DeliveryStatus } from './rules.ts';

export const TRACKING_POLL_MS = 8_000;
export const LIVE_LOCATION_MAX_AGE_MS = 60_000;
export const TRACKING_ZOOM_DELTA = 0.01;
export const TRACKING_MAP_HEIGHT = 480;
export const TRACKING_SHEET_OVERLAP = 72;
export const TRACKING_MARKER_CLEARANCE = 36;
/** Horizontal inset so the route is not flush with the map edge. */
export const TRACKING_SIDE_PADDING = 32;
/** Back button and its offset, kept clear of the route. */
export const TRACKING_TOP_CHROME = 56;
/**
 * Top of the distance/ETA pill above the rider point.
 * The pill is anchored 94px above that point.
 */
export const TRACKING_TAG_CLEARANCE = 94;
/** Lower half of the 90px motorcycle, below its centre anchor. */
export const TRACKING_RIDER_CLEARANCE = 45;
/** Tip of a destination pin below its anchor. */
export const TRACKING_PIN_CLEARANCE = 12;
/** Shortest ground a fitted route may cover, so a point does not collapse the frame. */
export const TRACKING_MIN_SPAN_METRES = 40;
/**
 * Street-level ceiling after arrival. Fitting only the rider and stop is about
 * 40 metres and zooms past the surrounding streets.
 */
export const ARRIVAL_MAX_ZOOM = 16;

export type RiderPoint = {
  latitude: number;
  longitude: number;
  updatedAt: string | null;
  bearingDegrees?: number | null;
};
export type RoutePoint = { latitude: number; longitude: number };
export type PickupApproach = {
  metres: number;
  seconds: number | null;
  line: RoutePoint[];
  /** When the stored route was fetched. The minute label is that route's duration, not a live traffic update. */
  routeFetchedAt?: string;
  /** Absent on an older backend, which still sends the trimmed line on every poll. */
  geometry?: 'new' | 'unchanged' | 'unavailable';
  geometryVersion?: string;
  /** Metres along the full provider path. Not the length of the simplified line. */
  cursorMetres?: number;
  progress?: RoutePoint;
  /** Full-path distance of each reusable display vertex. Present with new geometry. */
  along?: number[];
  /** Open-segment join when it contains more than the progress point. */
  join?: RoutePoint[];
};
export type ServiceClass = 'EXPRESS' | 'FLEXIBLE';

export type AssignedRider = {
  acceptedBidId?: string;
  name: string;
  verified: boolean;
  motorcycle: string | null;
  registrationNumber: string | null;
  colour: string | null;
  phone: string | null;
  hasProfilePhoto: boolean;
};

export type CustomerDeliveryRating = { eligible: boolean; submitted: boolean; stars: number | null };

type ConfirmedMapArea = RoutePoint & { label: string; availableUntil: string };

export type CustomerDeliveryDetail = {
  id: string;
  status: DeliveryStatus;
  currency: string;
  offeredPrice: string | null;
  suggestedPrice: string | null;
  customerOffer: string | null;
  serviceClass: ServiceClass | null;
  deliverBy: string | null;
  offerResponseExpiresAt?: string | null;
  searchExpiresAt?: string | null;
  offerResponseExpired?: boolean;
  distanceMeters: number | null;
  pricingVersion: number | null;
  estimate?: DeliveryEstimate;
  pickupAddress: string;
  senderName: string | null;
  pickupLatitude: number | null;
  pickupLongitude: number | null;
  dropoffAddress: string;
  recipientName: string | null;
  dropoffLatitude: number | null;
  dropoffLongitude: number | null;
  hasUnresolvedStops?: true;
  pickupArea?: ConfirmedMapArea;
  dropoffArea?: ConfirmedMapArea;
  parcelDescription: string;
  pickupContactPhone: string | null;
  pickupLandmark: string | null;
  pickupInstructions: string | null;
  recipientPhone: string | null;
  dropoffLandmark: string | null;
  dropoffInstructions: string | null;
  parcelSize: 'SMALL' | 'MEDIUM' | 'LARGE' | null;
  parcelInstructions: string | null;
  paymentMethod: 'CASH' | 'ECOCASH' | 'ONEMONEY' | 'INNBUCKS' | 'ZIPIT' | null;
  cancellation: DeliveryCancellation | null;
  createdAt: string | null;
  completedAt: string | null;
  riderLocation: RiderPoint | null;
  pickupApproach: PickupApproach | null;
  rider: AssignedRider | null;
  rating: CustomerDeliveryRating;
};

export type RiderClassName = 'SILVER' | 'GOLD' | 'PLATINUM';
export type OfferSort = 'price' | 'price-high' | 'rides-low' | 'rides-high';

export type CustomerBid = {
  id: string;
  deliveryId: string;
  amount: string;
  currency: 'USD' | 'ZWG';
  status: 'OPEN' | 'WITHDRAWN' | 'ACCEPTED' | 'SUPERSEDED' | 'EXPIRED';
  riderName: string;
  completedDeliveries: number;
  averageRating: number | null;
  ratingCount: number;
  riderClass: RiderClassName;
  pickupEtaSeconds: number | null;
  motorcycle: string | null;
  registrationNumber: string | null;
  hasProfilePhoto: boolean;
  mapPoint: RoutePoint | null;
};

const LIVE_LOCATION = new Set<DeliveryStatus>(['RIDER_ASSIGNED', 'COLLECTING', 'COLLECTED', 'OUT_FOR_DELIVERY']);
const LIVE_POLL = new Set(['CREATED', 'RIDER_ASSIGNED', 'COLLECTING', 'COLLECTED', 'OUT_FOR_DELIVERY']);
const V1_PROGRESS = new Set(['SEARCHING', 'ASSIGNED', 'ARRIVED_AT_PICKUP', 'PICKED_UP', 'IN_TRANSIT', 'ARRIVED_AT_DROPOFF']);
const CANCEL_BEFORE_PICKUP = new Set<DeliveryStatus>(['RIDER_ASSIGNED', 'COLLECTING']);

export function keepsRiderLocation(status: DeliveryStatus): boolean {
  return LIVE_LOCATION.has(status);
}

export function isMarketplaceDelivery(delivery: { serviceClass: ServiceClass | null; status?: string } | null): boolean {
  if (delivery?.serviceClass !== 'EXPRESS' && delivery?.serviceClass !== 'FLEXIBLE') return false;
  return !delivery.status || !V1_PROGRESS.has(delivery.status);
}

export function shouldPollDelivery(delivery: CustomerDeliveryDetail | null): boolean {
  return isMarketplaceDelivery(delivery) && delivery !== null && LIVE_POLL.has(delivery.status);
}

export function showsRiderOffers(delivery: { status: string; serviceClass: string | null } | null): boolean {
  return delivery?.status === 'CREATED' && (delivery.serviceClass === 'FLEXIBLE' || delivery.serviceClass === 'EXPRESS');
}

export function showsLiveTrackingMap(delivery: CustomerDeliveryDetail | null): boolean {
  if (!delivery || !keepsRiderLocation(delivery.status)) return false;
  if (delivery.status === 'COLLECTED' || delivery.status === 'OUT_FOR_DELIVERY') return true;
  return isMarketplaceDelivery(delivery);
}

export type TrackingMapView =
  | { kind: 'hidden' }
  | { kind: 'awaiting'; deliveryId: string; stop: RoutePoint | null; headingToDropoff: boolean }
  | { kind: 'live'; deliveryId: string; rider: RoutePoint & { bearingDegrees?: number }; stop: RoutePoint | null; headingToDropoff: boolean };

/** Pickup and drop-off pins are different artwork. Repeating one does not need a new icon. */
export function stopMarkerIconKey(headingToDropoff: boolean): 'pickup' | 'dropoff' {
  return headingToDropoff ? 'dropoff' : 'pickup';
}

/** Awaiting a fresh fix must not reuse the last stored rider coordinate. */
export function riderMarkerForMap(view: TrackingMapView): RoutePoint | null {
  return view.kind === 'live' ? view.rider : null;
}

export function unresolvedStopMap(delivery: CustomerDeliveryDetail, now: number) {
  if (!delivery.hasUnresolvedStops || delivery.status === 'NO_RIDER_FOUND'
    || (delivery.status !== 'DELIVERED' && deliveryGroup(delivery.status) === 'history')) return null;
  const exactPickup = coordinate(delivery.pickupLatitude, delivery.pickupLongitude);
  const exactDropoff = coordinate(delivery.dropoffLatitude, delivery.dropoffLongitude);
  const pickupArea = !exactPickup && delivery.pickupArea && now < Date.parse(delivery.pickupArea.availableUntil)
    ? delivery.pickupArea : null;
  const dropoffArea = !exactDropoff && delivery.dropoffArea && now < Date.parse(delivery.dropoffArea.availableUntil)
    ? delivery.dropoffArea : null;
  const pickup = exactPickup ?? pickupArea;
  const dropoff = exactDropoff ?? dropoffArea;
  if (!pickup && !dropoff) return null;
  const routeKey = (pickupArea || dropoffArea) && pickup && dropoff
    && (pickup.latitude !== dropoff.latitude || pickup.longitude !== dropoff.longitude)
    ? JSON.stringify([delivery.id, pickup, dropoff]) : null;
  return { pickup, dropoff, pickupAreaLabel: pickupArea?.label ?? null, dropoffAreaLabel: dropoffArea?.label ?? null, routeKey };
}

export function offerMapMarkers(
  bids: readonly { mapPoint: RoutePoint | null; riderName: string }[],
): Array<RoutePoint & { title: string }> {
  return bids.flatMap((bid) => (bid.mapPoint ? [{ ...bid.mapPoint, title: bid.riderName }] : []));
}

export function withoutBidMapPoints<T extends { mapPoint: RoutePoint | null }>(bids: readonly T[]): T[] {
  return bids.map((bid) => (bid.mapPoint ? { ...bid, mapPoint: null } : bid));
}

export function trackingMapView(delivery: CustomerDeliveryDetail, now: number): TrackingMapView {
  if (!keepsRiderLocation(delivery.status)) return { kind: 'hidden' };
  const headingToDropoff = delivery.status === 'COLLECTED' || delivery.status === 'OUT_FOR_DELIVERY';
  const stop = headingToDropoff
    ? coordinate(delivery.dropoffLatitude, delivery.dropoffLongitude)
    : coordinate(delivery.pickupLatitude, delivery.pickupLongitude);
  const point = delivery.riderLocation;
  if (point && riderFixIsFresh(point.updatedAt, now)) {
    const rider = point.bearingDegrees == null
      ? { latitude: point.latitude, longitude: point.longitude }
      : { latitude: point.latitude, longitude: point.longitude, bearingDegrees: point.bearingDegrees };
    return { kind: 'live', deliveryId: delivery.id, rider, stop, headingToDropoff };
  }
  return { kind: 'awaiting', deliveryId: delivery.id, stop, headingToDropoff };
}

export function deliveryScreen(delivery: CustomerDeliveryDetail): 'offers' | 'tracking' | 'outcome' | 'status' {
  if (showsRiderOffers(delivery)) return 'offers';
  if (showsLiveTrackingMap(delivery)) return 'tracking';
  if (usesStatusBand(delivery)) return 'status';
  return 'outcome';
}

export function usesStatusBand(delivery: { status: DeliveryStatus; serviceClass: string | null }): boolean {
  if (delivery.status === 'SEARCHING' || delivery.status === 'ASSIGNED' || delivery.status === 'ARRIVED_AT_PICKUP') return true;
  return delivery.status === 'CREATED' && delivery.serviceClass !== 'EXPRESS' && delivery.serviceClass !== 'FLEXIBLE';
}

export function statusBandCopy(status: DeliveryStatus): { title: string; support: string } {
  if (status === 'ASSIGNED') return { title: 'Rider coming', support: 'A rider accepted this delivery.' };
  const title = status === 'SEARCHING' ? 'Finding a rider' : status === 'ARRIVED_AT_PICKUP' ? 'Rider at pickup' : status === 'CREATED' ? 'Pending' : 'Track Delivery';
  return { title, support: 'This is the latest status.' };
}

export function detailViewState(input: { isLoading: boolean; error: string | null; hasDelivery: boolean }): 'loading' | 'error' | 'ready' {
  if (input.hasDelivery) return 'ready';
  if (input.error) return 'error';
  return 'loading';
}

export function riderFixIsFresh(updatedAt: string | null | undefined, now: number): boolean {
  if (!updatedAt) return false;
  const time = new Date(updatedAt).getTime();
  if (Number.isNaN(time)) return false;
  const age = now - time;
  return age >= -5_000 && age <= LIVE_LOCATION_MAX_AGE_MS;
}

export function locationAgeLabel(updatedAt: string | null | undefined, now: number): string | null {
  if (!updatedAt) return null;
  const time = new Date(updatedAt).getTime();
  if (Number.isNaN(time)) return null;
  const seconds = Math.max(0, Math.round((now - time) / 1000));
  if (seconds < 5) return 'Updated just now';
  if (seconds < 60) return `Updated ${seconds} seconds ago`;
  const minutes = Math.round(seconds / 60);
  return minutes === 1 ? 'Updated 1 min ago' : `Updated ${minutes} min ago`;
}

export function roadDistanceLabel(metres: number): string | null {
  if (!Number.isFinite(metres) || metres < 0) return null;
  if (metres < 1000) return `${Math.round(metres)} m`;
  const kilometres = metres / 1000;
  return `${kilometres.toFixed(kilometres >= 10 ? 0 : 1)} km`;
}

export function arrivalLabel(seconds: number): string | null {
  if (!Number.isFinite(seconds) || seconds < 0) return null;
  if (seconds < 30) return '0 min';
  return `${Math.max(1, Math.round(seconds / 60))} min`;
}

const EARTH_RADIUS_METRES = 6_371_000;
/** Straight-line arrival at the active pickup or drop-off. */
export const ARRIVAL_METRES = 50;
export const PICKUP_ARRIVED_TAG = 'Arrived';

export function withinArrival(metres: number | null | undefined): boolean {
  return metres != null && Number.isFinite(metres) && metres >= 0 && metres <= ARRIVAL_METRES;
}

export function riderWithinPickup(metres: number | null | undefined): boolean {
  return withinArrival(metres);
}

/** Pickup tag only. A missing or stale fix keeps the road distance instead of showing zero. */
export function pickupDistanceTag(
  straightMetres: number | null | undefined,
  roadMetres: number | null | undefined,
  roadSeconds: number | null | undefined,
): string | null {
  if (withinArrival(straightMetres)) return PICKUP_ARRIVED_TAG;
  const distance = roadMetres == null ? null : roadDistanceLabel(roadMetres);
  const eta = roadSeconds == null ? null : arrivalLabel(roadSeconds);
  const summary = [distance, eta].filter((part): part is string => Boolean(part)).join(' · ');
  return summary || null;
}

export function straightLineMetres(latitudeA: number, longitudeA: number, latitudeB: number, longitudeB: number): number {
  const latitudeARadians = toRadians(latitudeA);
  const latitudeBRadians = toRadians(latitudeB);
  const deltaLatitude = latitudeBRadians - latitudeARadians;
  const deltaLongitude = toRadians(longitudeB - longitudeA);
  const haversine = Math.sin(deltaLatitude / 2) ** 2
    + Math.cos(latitudeARadians) * Math.cos(latitudeBRadians) * Math.sin(deltaLongitude / 2) ** 2;
  const arc = 2 * Math.atan2(Math.sqrt(haversine), Math.sqrt(1 - haversine));
  return Math.floor(EARTH_RADIUS_METRES * arc + 0.5);
}

function toRadians(degrees: number): number {
  return degrees * Math.PI / 180;
}

/** Ignore GPS wander shorter than this so a parked rider does not spin the marker. */
export const HEADING_MIN_MOVE_METRES = 15;
/** How quickly the marker catches a new direction. A half turn takes a little over a second. */
export const HEADING_DEGREES_PER_SECOND = 140;

export type MotorcycleHeading = {
  heading: number | null;
  anchor: RoutePoint | null;
};

export function normalizeBearing(degrees: number): number {
  return ((degrees % 360) + 360) % 360;
}

/** Signed turn from [from] to [to], in the range -180 to 180. */
export function shortestBearingDelta(from: number, to: number): number {
  return normalizeBearing(to - from + 180) - 180;
}

/** Clockwise degrees from north, from one GPS fix to the next. */
export function travelBearing(from: RoutePoint, to: RoutePoint): number {
  const latitudeA = toRadians(from.latitude);
  const latitudeB = toRadians(to.latitude);
  const deltaLongitude = toRadians(to.longitude - from.longitude);
  const y = Math.sin(deltaLongitude) * Math.cos(latitudeB);
  const x = Math.cos(latitudeA) * Math.sin(latitudeB) - Math.sin(latitudeA) * Math.cos(latitudeB) * Math.cos(deltaLongitude);
  return normalizeBearing(Math.atan2(y, x) * 180 / Math.PI);
}

/**
 * Direction of travel for collection and delivery alike.
 * A reported GPS bearing wins. Otherwise the bearing is the movement between
 * consecutive fixes. Short moves keep the last direction. Pickup and drop-off
 * are not inputs.
 */
export function advanceMotorcycleHeading(
  state: MotorcycleHeading,
  point: RoutePoint,
  bearingDegrees?: number | null,
): MotorcycleHeading {
  if (!Number.isFinite(point.latitude) || !Number.isFinite(point.longitude)) return state;
  const here = { latitude: point.latitude, longitude: point.longitude };
  if (!state.anchor) return { heading: state.heading, anchor: here };
  const moved = straightLineMetres(state.anchor.latitude, state.anchor.longitude, point.latitude, point.longitude);
  if (moved < HEADING_MIN_MOVE_METRES) return state;
  const heading = bearingDegrees != null && Number.isFinite(bearingDegrees)
    ? normalizeBearing(bearingDegrees)
    : travelBearing(state.anchor, point);
  return { heading, anchor: here };
}

/** Moves the shown heading toward the target along the short arc. */
export function smoothHeading(shown: number | null, target: number | null, elapsedMs: number): number | null {
  if (target == null || !Number.isFinite(target)) return shown;
  const next = normalizeBearing(target);
  if (shown == null || !Number.isFinite(shown)) return next;
  if (!Number.isFinite(elapsedMs) || elapsedMs <= 0) return normalizeBearing(shown);
  const delta = shortestBearingDelta(shown, next);
  const step = HEADING_DEGREES_PER_SECOND * elapsedMs / 1000;
  if (Math.abs(delta) <= step) return next;
  return normalizeBearing(shown + Math.sign(delta) * step);
}

/** Straight-line metres from the accepted rider's fresh GPS to the stored pickup. Road-route metres are not used. */
export function pickupStraightLineMetres(
  delivery: Pick<CustomerDeliveryDetail, 'status' | 'pickupLatitude' | 'pickupLongitude' | 'riderLocation'>,
  now: number,
): number | null {
  if (delivery.status !== 'ASSIGNED' && delivery.status !== 'RIDER_ASSIGNED' && delivery.status !== 'COLLECTING') return null;
  return freshStopMetres(delivery.riderLocation, delivery.pickupLatitude, delivery.pickupLongitude, now);
}

/** Straight-line metres from fresh GPS to the drop-off while the parcel is being delivered. */
export function dropoffStraightLineMetres(
  delivery: Pick<CustomerDeliveryDetail, 'status' | 'dropoffLatitude' | 'dropoffLongitude' | 'riderLocation'>,
  now: number,
): number | null {
  if (delivery.status !== 'COLLECTED' && delivery.status !== 'OUT_FOR_DELIVERY') return null;
  return freshStopMetres(delivery.riderLocation, delivery.dropoffLatitude, delivery.dropoffLongitude, now);
}

/** Customer-facing list status. Arrival stays derived from the 50-metre drop-off check. */
export function customerListStatusLabel(
  delivery: Pick<CustomerDelivery, 'status' | 'serviceClass' | 'deliverBy' | 'offerResponseExpired'> & {
    openBidCount?: number;
    dropoffLatitude?: number | null;
    dropoffLongitude?: number | null;
    riderLocation?: { latitude: number; longitude: number; updatedAt?: string | null } | null;
  },
  now = Date.now(),
): string {
  const metres = dropoffStraightLineMetres({
    status: delivery.status,
    dropoffLatitude: delivery.dropoffLatitude ?? null,
    dropoffLongitude: delivery.dropoffLongitude ?? null,
    riderLocation: delivery.riderLocation
      ? {
          latitude: delivery.riderLocation.latitude,
          longitude: delivery.riderLocation.longitude,
          updatedAt: delivery.riderLocation.updatedAt ?? null,
        }
      : null,
  }, now);
  if (withinArrival(metres)) return 'Arrived';
  return deliveryCardStatusLabel({ ...delivery, openBidCount: delivery.openBidCount ?? 0 });
}

/** Straight-line metres to whichever stop is active. Missing or stale GPS stays null. */
export function activeStopStraightLineMetres(
  delivery: Pick<CustomerDeliveryDetail, 'status' | 'pickupLatitude' | 'pickupLongitude' | 'dropoffLatitude' | 'dropoffLongitude' | 'riderLocation'>,
  now: number,
): number | null {
  return dropoffStraightLineMetres(delivery, now) ?? pickupStraightLineMetres(delivery, now);
}

function freshStopMetres(
  rider: CustomerDeliveryDetail['riderLocation'],
  latitude: number | null,
  longitude: number | null,
  now: number,
): number | null {
  if (!rider || !riderFixIsFresh(rider.updatedAt, now)) return null;
  if (latitude == null || longitude == null) return null;
  if (!Number.isFinite(rider.latitude) || !Number.isFinite(rider.longitude)) return null;
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;
  return straightLineMetres(rider.latitude, rider.longitude, latitude, longitude);
}

export function trackingHeadline(status: DeliveryStatus, distanceMetres?: number | null): string | null {
  if (status === 'ASSIGNED' || status === 'ARRIVED_AT_PICKUP' || status === 'RIDER_ASSIGNED' || status === 'COLLECTING') {
    if (status === 'ARRIVED_AT_PICKUP') return 'Rider arrived';
    if (withinArrival(distanceMetres)) return 'Rider arrived';
    return status === 'RIDER_ASSIGNED' || status === 'COLLECTING' ? 'Rider coming' : 'Rider on the way';
  }
  if (status === 'PICKED_UP' || status === 'COLLECTED' || status === 'OUT_FOR_DELIVERY') {
    if ((status === 'COLLECTED' || status === 'OUT_FOR_DELIVERY') && withinArrival(distanceMetres)) return 'Rider has arrived';
    return 'Parcel collected';
  }
  if (status === 'IN_TRANSIT' || status === 'ARRIVED_AT_DROPOFF') {
    if (withinArrival(distanceMetres)) return 'Rider has arrived';
    return 'Your parcel is on the way';
  }
  if (status === 'DELIVERED') return 'Parcel delivered';
  return null;
}

export function trackingSubtitle(headline: string | null, dropoffAddress?: string | null): string | null {
  if (headline === 'Rider coming' || headline === 'Rider on the way') return 'The rider is coming to collect the parcel.';
  if (headline === 'Rider arrived') return 'Hand the parcel to the rider.';
  if (headline === 'Rider has arrived') return 'Waiting for the rider to confirm delivery.';
  if (headline === 'Parcel collected') {
    const address = dropoffAddress?.trim();
    return address ? `On its way to ${address}.` : null;
  }
  return null;
}

export function customerCanCancelDelivery(status: DeliveryStatus): boolean {
  return CANCEL_BEFORE_PICKUP.has(status);
}

export function deliveryActions(delivery: CustomerDeliveryDetail, now = Date.now()) {
  return {
    offers: showsRiderOffers(delivery),
    cancel: customerCanCancelDelivery(delivery.status),
    cancelRequest: showsRiderOffers(delivery),
    searchAgain: deliveryCanSearchAgain(delivery, now),
    deleteRequest: delivery.status === 'NO_RIDER_FOUND',
    adjustPrice: delivery.status === 'NO_RIDER_FOUND',
    contact: Boolean(riderDialUrl(delivery.rider?.phone ?? null)),
    parcel: true,
    rate: delivery.rating.eligible && !delivery.rating.submitted,
  };
}

export function showsCompletedRoute(delivery: CustomerDeliveryDetail): boolean {
  const inTransit = delivery.status === 'PICKED_UP'
    || delivery.status === 'IN_TRANSIT'
    || delivery.status === 'ARRIVED_AT_DROPOFF';
  return inTransit
    && delivery.pickupLatitude !== null
    && delivery.pickupLongitude !== null
    && delivery.dropoffLatitude !== null
    && delivery.dropoffLongitude !== null;
}

export function showsDeliveredDestination(delivery: CustomerDeliveryDetail): boolean {
  return delivery.status === 'DELIVERED' && delivery.dropoffLatitude !== null && delivery.dropoffLongitude !== null;
}

export function shouldShowRiderConfirmed(acceptedDeliveryId: string | null, deliveryId: string, dismissed: boolean): boolean {
  return acceptedDeliveryId === deliveryId && !dismissed;
}

export function riderPhotoPresentation(input: { hasProfilePhoto: boolean; photoUrl: string | null; failed: boolean }): 'photo' | 'initials' {
  return input.hasProfilePhoto && input.photoUrl && !input.failed ? 'photo' : 'initials';
}

export function offerFieldText(value: string): string {
  const cleaned = value.replace(/[^\d.]/g, '');
  const dot = cleaned.indexOf('.');
  if (dot === -1) return cleaned.slice(0, 4);
  return `${cleaned.slice(0, dot).slice(0, 4)}.${cleaned.slice(dot + 1).replace(/\./g, '').slice(0, 2)}`;
}

export function customerOfferForBooking(value: string): { offeredPrice: string } | { error: string } {
  const trimmed = value.trim();
  if (!/^\d{1,4}(\.\d{1,2})?$/.test(trimmed) || trimmed.endsWith('.')) {
    return { error: 'Enter an amount from 0.01 to 1,000.' };
  }
  const [whole, fraction = ''] = trimmed.split('.');
  const cents = Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
  if (!Number.isSafeInteger(cents) || cents <= 0 || cents > 100_000) {
    return { error: 'Enter an amount from 0.01 to 1,000.' };
  }
  return { offeredPrice: `${Math.trunc(cents / 100)}.${String(cents % 100).padStart(2, '0')}` };
}

export function receivedOfferCountLabel(count: number): string {
  return count === 1 ? '1 offer' : `${count} offers`;
}

export function activeOfferCountLabel(count: number): string {
  return count === 1 ? '1 offer received' : `${count} offers received`;
}

export function activeCustomerBids<T extends { id: string; status: string }>(
  bids: readonly T[],
  dismissedIds: ReadonlySet<string> = new Set(),
): T[] {
  return bids.filter((bid) => bid.status === 'OPEN' && !dismissedIds.has(bid.id));
}

export function offersMissingSince(previous: readonly string[], next: readonly string[]): boolean {
  const current = new Set(next);
  return previous.some((id) => !current.has(id));
}

/** Identify removal reasons only when the latest response supplies a terminal status. */
export function offerRemovalNotice(
  previous: readonly string[],
  bids: readonly { id: string; status: string }[],
  dismissedIds: ReadonlySet<string> = new Set(),
): string | null {
  const statuses = new Map(bids.map((bid) => [bid.id, bid.status]));
  const removed = previous.filter((id) => !dismissedIds.has(id) && statuses.get(id) !== 'OPEN');
  if (!removed.length) return null;
  const allWithdrawn = removed.every((id) => statuses.get(id) === 'WITHDRAWN');
  const allExpired = removed.every((id) => statuses.get(id) === 'EXPIRED');
  if (allWithdrawn) return removed.length === 1 ? 'The rider withdrew this offer.' : 'Riders withdrew these offers.';
  if (allExpired) return removed.length === 1 ? 'Offer expired.' : 'Offers expired.';
  return removed.length === 1 ? 'This offer is no longer available.' : 'Some offers are no longer available.';
}

export function bidCanAccept(bid: { status: string }): boolean {
  return bid.status === 'OPEN';
}

export function createAcceptanceGate() {
  let active = false;
  return {
    begin(): boolean {
      if (active) return false;
      active = true;
      return true;
    },
    end() {
      active = false;
    },
  };
}

export const RIDER_SELECTION_IN_PROGRESS = 'Rider selection is already in progress.';

export function duplicateAcceptanceNotice(began: boolean): string | null {
  return began ? null : RIDER_SELECTION_IN_PROGRESS;
}

export type BidAcceptance = {
  deliveryId: string;
  bidId: string;
  status: 'RIDER_ASSIGNED';
  acceptedBidAmount: string;
  replayed: boolean;
};

export function readBidAcceptance(value: unknown): BidAcceptance {
  if (!isRecord(value) || value.status !== 'RIDER_ASSIGNED') throw new Error('This offer could not be accepted.');
  if (typeof value.deliveryId !== 'string' || !value.deliveryId.trim()) throw new Error('This offer could not be accepted.');
  if (typeof value.bidId !== 'string' || !value.bidId.trim()) throw new Error('This offer could not be accepted.');
  if (typeof value.acceptedBidAmount !== 'string' || !/^\d{1,10}\.\d{2}$/.test(value.acceptedBidAmount)) throw new Error('This offer could not be accepted.');
  return {
    deliveryId: value.deliveryId,
    bidId: value.bidId,
    status: 'RIDER_ASSIGNED',
    acceptedBidAmount: value.acceptedBidAmount,
    replayed: value.replayed === true,
  };
}

export async function recoverBidAcceptance(
  deliveryId: string,
  bidId: string,
  reload: () => Promise<CustomerDeliveryDetail>,
): Promise<{ delivery: CustomerDeliveryDetail; confirmed: boolean } | null> {
  const delivery = await reload().catch(() => null);
  if (!delivery || delivery.id !== deliveryId || !delivery.rider) return null;
  return { delivery, confirmed: delivery.rider.acceptedBidId === bidId };
}

type AcceptanceStore = {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
};

const ACCEPTANCE_STORE = 'customer_bid_acceptance_v1';

export function acceptanceKeyFor(storage: AcceptanceStore, deliveryId: string, bidId: string, createKey: () => string): string {
  const saved = readAcceptanceKeys(storage);
  const id = `${deliveryId}:${bidId}`;
  const existing = saved[id];
  if (existing) return existing;
  const key = createKey().trim();
  if (!key || key.length > 200) throw new Error('This offer could not be accepted.');
  saved[id] = key;
  storage.setItem(ACCEPTANCE_STORE, JSON.stringify(saved));
  return key;
}

export function clearAcceptanceKey(storage: AcceptanceStore, deliveryId: string, bidId: string) {
  const saved = readAcceptanceKeys(storage);
  delete saved[`${deliveryId}:${bidId}`];
  storage.setItem(ACCEPTANCE_STORE, JSON.stringify(saved));
}

function readAcceptanceKeys(storage: AcceptanceStore): Record<string, string> {
  const raw = storage.getItem(ACCEPTANCE_STORE);
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) return {};
    const keys: Record<string, string> = {};
    for (const [id, value] of Object.entries(parsed)) {
      if (typeof value === 'string' && value.trim()) keys[id] = value;
    }
    return keys;
  } catch {
    return {};
  }
}

export function sortRiderOffers(bids: readonly CustomerBid[], sort: OfferSort): CustomerBid[] {
  return [...bids].sort((left, right) => {
    const price = Number(left.amount) - Number(right.amount);
    const rides = left.completedDeliveries - right.completedDeliveries;
    const primary = sort === 'rides-low' ? rides : sort === 'rides-high' ? -rides : sort === 'price-high' ? -price : price;
    const secondary = sort === 'price' || sort === 'price-high' ? rides : price;
    return primary || secondary || left.id.localeCompare(right.id);
  });
}

export function readRouteLine(value: unknown): RoutePoint[] {
  if (!isRecord(value) || !Array.isArray(value.line)) return [];
  return value.line.flatMap((point) => {
    if (!isRecord(point)) return [];
    const latitude = num(point.latitude, 90);
    const longitude = num(point.longitude, 180);
    return latitude === null || longitude === null ? [] : [{ latitude, longitude }];
  });
}

export function riderClassLabel(value: RiderClassName): string {
  if (value === 'GOLD') return 'Gold';
  if (value === 'PLATINUM') return 'Platinum';
  return 'Silver';
}

export function riderRatingLine(input: { averageRating: number | null; ratingCount: number; completedDeliveries: number }): { rating: string | null; rides: string } {
  const rides = input.completedDeliveries === 1 ? '1 ride' : `${input.completedDeliveries} rides`;
  if (input.ratingCount <= 0 || input.averageRating == null) return { rating: null, rides };
  return { rating: input.averageRating.toFixed(1), rides };
}

export const ARRIVAL_TIME_UNAVAILABLE = 'Arrival time unavailable';

/** Prefer road ETA, falling back to fresh server distance at 25 km/h. */
export function offerPickupEtaSeconds(roadSeconds: unknown, distanceMeters: unknown): number | null {
  if (typeof roadSeconds === 'number' && Number.isFinite(roadSeconds) && roadSeconds > 0) return roadSeconds;
  if (typeof distanceMeters !== 'number' || !Number.isFinite(distanceMeters) || distanceMeters < 0) return null;
  return Math.max(1, Math.ceil(distanceMeters / (25 * 1000 / 60))) * 60;
}

export function pickupEtaLabel(seconds: number | null): string {
  if (seconds == null || !Number.isFinite(seconds) || seconds <= 0) return ARRIVAL_TIME_UNAVAILABLE;
  const minutes = Math.max(1, Math.round(seconds / 60));
  return minutes === 1 ? '1 min' : `${minutes} min`;
}

export function offerRiderName(name: string | null | undefined): string {
  const parts = (name ?? '').trim().split(/\s+/).filter((part) => part.length > 0);
  if (parts.length === 0) return 'Rider';
  const first = parts[0] ?? '';
  if (parts.length === 1) return first;
  const initial = Array.from(parts[parts.length - 1] ?? '')[0]?.toLocaleUpperCase() ?? '';
  return initial ? `${first} ${initial}.` : first;
}

export function riderInitials(name: string): string {
  const letters = name.trim().split(/\s+/).filter((part) => part.length > 0).slice(0, 2).map((part) => part[0]?.toUpperCase() ?? '').join('');
  return letters || 'R';
}

export function riderBikeLine(motorcycle: string | null, registrationNumber: string | null): string | null {
  const line = [motorcycle, registrationNumber].filter((part): part is string => Boolean(part)).join(' ');
  return line || null;
}

export function riderDialUrl(phone: string | null): string | null {
  const value = phone?.trim() ?? '';
  return /^\+[1-9]\d{7,14}$/.test(value) ? `tel:${value}` : null;
}

export function riderWhatsAppUrl(phone: string | null): string | null {
  const value = phone?.trim() ?? '';
  return /^\+[1-9]\d{7,14}$/.test(value) ? `https://wa.me/${value.slice(1)}` : null;
}

export function trackingCameraShouldMove(destinationChanged: boolean, gestured: boolean): { move: boolean; gestured: boolean } {
  if (destinationChanged && gestured) return { move: false, gestured: true };
  return { move: true, gestured: false };
}

/** An arrival that replaces a route already on screen keeps that camera. */
export function keepArrivalCamera(alreadyFramed: boolean): boolean {
  return alreadyFramed;
}

/** One Google map per mount. A late script load after navigation does not attach another. */
export function trackingMapCreation(existing: boolean, cancelled: boolean): 'create' | 'keep' | 'skip' {
  if (cancelled) return 'skip';
  if (existing) return 'keep';
  return 'create';
}

/** Widens a frame so its zoom does not pass the street-level arrival ceiling. */
export function capTrackingCameraZoom(
  frame: OffersMapFrame,
  width: number,
  height: number,
  maxZoom: number,
): OffersMapFrame {
  const safeWidth = Math.max(1, width);
  const safeHeight = Math.max(1, height);
  const zoom = Math.min(zoomForSpan(frame.latitudeDelta, safeHeight), zoomForSpan(frame.longitudeDelta, safeWidth));
  if (!Number.isFinite(zoom) || zoom <= maxZoom) return frame;
  return {
    ...frame,
    latitudeDelta: (360 * safeHeight) / (256 * 2 ** maxZoom),
    longitudeDelta: (360 * safeWidth) / (256 * 2 ** maxZoom),
  };
}

export function showsTrackingRoute(pointCount: number): boolean {
  return pointCount > 1;
}

/**
 * Identity of the drawn road line. Every point is included so a changed intermediate
 * vertex updates the polyline. Rider GPS ticks are not part of this line, and the
 * map is not recreated when the identity changes.
 */
export function trackingRouteKey(line: readonly RoutePoint[]): string {
  if (!showsTrackingRoute(line.length)) return '';
  return line.map((point) => `${point.latitude.toFixed(5)},${point.longitude.toFixed(5)}`).join('|');
}

export type OffersMapFrame = {
  latitude: number;
  longitude: number;
  latitudeDelta: number;
  longitudeDelta: number;
};

// Unlike Home, the bids sheet overlaps the bottom of its canvas. Apply that
// overlap once, then use the same visible-map framing as Home.
function offersPadding(width: number, height: number, overlap: number) {
  const sheet = Math.max(0, Math.min(overlap, height - 80));
  const visibleHeight = height - sheet;
  const base = Math.min(72, visibleHeight * 0.25);
  const { top, bottom } = nearbyVerticalPadding(visibleHeight, base);
  const side = Math.min(72, Math.max(16, Math.floor((width - 120) / 2)));
  return { top, bottom: sheet + bottom, left: side, right: side };
}

export function offersMapCamera(points: readonly RoutePoint[], width: number, height: number, overlap = TRACKING_SHEET_OVERLAP): OffersMapFrame {
  const safeWidth = width > 0 ? width : 360;
  const safeHeight = height > 0 ? height : 280;
  const pickup = points[0] ?? { latitude: -17.8292, longitude: 31.0522 };
  const camera = cameraFor({ center: pickup, pin: pickup,
    size: { width: safeWidth, height: safeHeight },
    span: homeSpanForPoints(pickup, points),
    padding: offersPadding(safeWidth, safeHeight, overlap),
  });
  const degreesPerPixel = 360 / (256 * 2 ** camera.zoom);
  return { ...camera.center, latitudeDelta: degreesPerPixel * safeHeight, longitudeDelta: degreesPerPixel * safeWidth };
}

export function offersFrameHolds(points: readonly RoutePoint[], frame: OffersMapFrame, width: number, height: number, overlap = TRACKING_SHEET_OVERLAP): boolean {
  if (points.length === 0 || width <= 0 || height <= 0) return false;
  const padding = offersPadding(width, height, overlap);
  const zoom = Math.min(zoomForSpan(frame.latitudeDelta, height), zoomForSpan(frame.longitudeDelta, width));
  const degreesPerPixel = 360 / (256 * 2 ** zoom);
  return points.every((point) => {
    const x = width / 2 + (point.longitude - frame.longitude) / degreesPerPixel;
    const y = height / 2 - (mercatorNorthing(point.latitude) - mercatorNorthing(frame.latitude)) / degreesPerPixel;
    return x >= padding.left - 2 && x <= width - padding.right + 2 && y >= padding.top - 2 && y <= height - padding.bottom + 2;
  });
}

const TRACKING_MIN_VIEW = 96;
const METRES_PER_LATITUDE = 111_320;
export const MAP_AREA_RADIUS_METRES = 300;

export function mapAreaBounds(point: RoutePoint): RoutePoint[] {
  const latitudeDelta = MAP_AREA_RADIUS_METRES / METRES_PER_LATITUDE;
  const longitudeDelta = latitudeDelta / Math.max(0.01, Math.cos(point.latitude * Math.PI / 180));
  return [
    { latitude: point.latitude - latitudeDelta, longitude: point.longitude - longitudeDelta },
    { latitude: point.latitude + latitudeDelta, longitude: point.longitude + longitudeDelta },
  ];
}

export type TrackingCameraOptions = {
  includeRider?: boolean;
  includeTag?: boolean;
  topInset?: number;
};

function trackingPadding(width: number, height: number, bottomInset: number, options: TrackingCameraOptions = {}) {
  const includeRider = options.includeRider === true;
  const markerTop = options.includeTag === true
    ? TRACKING_TAG_CLEARANCE
    : includeRider
      ? TRACKING_RIDER_CLEARANCE
      : 24;
  const markerBottom = includeRider ? TRACKING_RIDER_CLEARANCE : TRACKING_PIN_CLEARANCE;
  const topDesired = Math.max(TRACKING_TOP_CHROME, options.topInset ?? 0) + markerTop;
  const bottomDesired = Math.max(0, bottomInset) + markerBottom;
  const available = Math.max(0, height - TRACKING_MIN_VIEW);
  const bottomFloor = Math.min(Math.max(0, bottomInset), available);
  const top = Math.min(topDesired, Math.max(0, available - bottomFloor));
  const bottomRoom = Math.max(bottomFloor, available - top);
  const bottom = Math.max(bottomFloor, Math.min(bottomDesired, bottomRoom));
  const sideCap = Math.floor(Math.max(0, width - TRACKING_MIN_VIEW) / 2);
  const side = Math.min(TRACKING_SIDE_PADDING, sideCap);
  return { top, bottom, left: side, right: side };
}

function routeBounds(points: readonly RoutePoint[]) {
  let minLatitude = points[0]?.latitude ?? -17.8292;
  let maxLatitude = minLatitude;
  let minLongitude = points[0]?.longitude ?? 31.0522;
  let maxLongitude = minLongitude;
  for (const point of points) {
    minLatitude = Math.min(minLatitude, point.latitude);
    maxLatitude = Math.max(maxLatitude, point.latitude);
    minLongitude = Math.min(minLongitude, point.longitude);
    maxLongitude = Math.max(maxLongitude, point.longitude);
  }
  const midLatitude = (minLatitude + maxLatitude) / 2;
  const midLongitude = (minLongitude + maxLongitude) / 2;
  const latitudeSpan = (maxLatitude - minLatitude) * METRES_PER_LATITUDE;
  const longitudeScale = Math.max(0.2, METRES_PER_LATITUDE * Math.cos((midLatitude * Math.PI) / 180));
  const longitudeSpan = (maxLongitude - minLongitude) * longitudeScale;
  const halfLatitude = Math.max(latitudeSpan, TRACKING_MIN_SPAN_METRES) / 2 / METRES_PER_LATITUDE;
  const halfLongitude = Math.max(longitudeSpan, TRACKING_MIN_SPAN_METRES) / 2 / longitudeScale;
  return {
    minLatitude: midLatitude - halfLatitude,
    maxLatitude: midLatitude + halfLatitude,
    minLongitude: midLongitude - halfLongitude,
    maxLongitude: midLongitude + halfLongitude,
  };
}

/** Fits the active route, motorcycle, and destination into the map area above the card. */
export function trackingRouteCamera(
  points: readonly RoutePoint[],
  width: number,
  height: number,
  bottomInset: number,
  options: TrackingCameraOptions = {},
): OffersMapFrame {
  const safeWidth = width > 0 ? width : 360;
  const safeHeight = height > 0 ? height : TRACKING_MAP_HEIGHT;
  const padding = trackingPadding(safeWidth, safeHeight, bottomInset, options);
  const bounds = routeBounds(points);
  const spanLatitude = bounds.maxLatitude - bounds.minLatitude;
  const spanLongitude = bounds.maxLongitude - bounds.minLongitude;
  const paddedWidth = Math.max(1, safeWidth - padding.left - padding.right);
  const paddedHeight = Math.max(1, safeHeight - padding.top - padding.bottom);
  const zoom = Math.min(zoomForSpan(spanLatitude, paddedHeight), zoomForSpan(spanLongitude, paddedWidth));
  const degreesPerPixel = 360 / (256 * 2 ** zoom);
  const offsetY = (padding.bottom - padding.top) / 2;
  return {
    latitude: (bounds.minLatitude + bounds.maxLatitude) / 2 - offsetY * degreesPerPixel,
    longitude: (bounds.minLongitude + bounds.maxLongitude) / 2,
    latitudeDelta: spanLatitude * (safeHeight / paddedHeight),
    longitudeDelta: spanLongitude * (safeWidth / paddedWidth),
  };
}

export function trackingFrameHolds(
  points: readonly RoutePoint[],
  frame: OffersMapFrame,
  width: number,
  height: number,
  bottomInset: number,
  options: TrackingCameraOptions = {},
): boolean {
  if (points.length === 0 || width <= 0 || height <= 0) return false;
  const padding = trackingPadding(width, height, bottomInset, options);
  const zoom = Math.min(zoomForSpan(frame.latitudeDelta, height), zoomForSpan(frame.longitudeDelta, width));
  const degreesPerPixel = 360 / (256 * 2 ** zoom);
  return points.every((point) => {
    const x = width / 2 + (point.longitude - frame.longitude) / degreesPerPixel;
    const y = height / 2 - (point.latitude - frame.latitude) / degreesPerPixel;
    return x >= padding.left - 2 && x <= width - padding.right + 2 && y >= padding.top - 2 && y <= height - padding.bottom + 2;
  });
}

export function trackingCameraRegion(rider: RoutePoint, destination: RoutePoint | null): { latitude: number; longitude: number; latitudeDelta: number; longitudeDelta: number } {
  const together = destination !== null
    && Math.abs(rider.latitude - destination.latitude) <= TRACKING_ZOOM_DELTA
    && Math.abs(rider.longitude - destination.longitude) <= TRACKING_ZOOM_DELTA;
  const focus = together && destination
    ? { latitude: (rider.latitude + destination.latitude) / 2, longitude: (rider.longitude + destination.longitude) / 2 }
    : rider;
  const openHeight = TRACKING_MAP_HEIGHT - TRACKING_SHEET_OVERLAP - TRACKING_MARKER_CLEARANCE;
  const latitudeDelta = TRACKING_ZOOM_DELTA * (TRACKING_MAP_HEIGHT / openHeight);
  const openCenter = TRACKING_MARKER_CLEARANCE + openHeight / 2;
  const southOfCenter = (TRACKING_MAP_HEIGHT / 2 - openCenter) / TRACKING_MAP_HEIGHT;
  return {
    latitude: focus.latitude - southOfCenter * latitudeDelta,
    longitude: focus.longitude,
    latitudeDelta,
    longitudeDelta: TRACKING_ZOOM_DELTA,
  };
}

export function readCustomerDeliveryDetail(value: unknown): CustomerDeliveryDetail {
  if (!isRecord(value) || typeof value.id !== 'string' || !value.id.trim()) throw new Error('Delivery details are unavailable.');
  if (typeof value.status !== 'string' || !isKnownDeliveryStatus(value.status)) throw new Error('Delivery details are unavailable.');
  if (!isRecord(value.pickup) || !isRecord(value.dropoff) || !isRecord(value.parcel)) throw new Error('Delivery details are unavailable.');
  const pickupAddress = text(value.pickup.address);
  const dropoffAddress = text(value.dropoff.address);
  const parcelDescription = text(value.parcel.description);
  const suggestedPrice = moneyOrNull(value.suggestedPrice);
  const currency = text(value.currency);
  const pickupPoint = coordinatePair(value.pickup.latitude, value.pickup.longitude);
  const dropoffPoint = coordinatePair(value.dropoff.latitude, value.dropoff.longitude);
  const pickupArea = pickupPoint ? null : readConfirmedMapArea(value.pickup.approximateArea);
  const dropoffArea = dropoffPoint ? null : readConfirmedMapArea(value.dropoff.approximateArea);
  const serviceClass = readServiceClass(value.serviceClass);
  const deliverBy = readDeadline(value.deliverBy);
  const offeredPrice = moneyOrNull(value.offeredPrice);
  const distanceMeters = value.distanceMeters == null ? null : value.distanceMeters;
  const pricingVersion = value.pricingVersion == null ? null : value.pricingVersion;
  const estimate = readDeliveryEstimate(value.estimate);
  if (!pickupAddress || !dropoffAddress || !parcelDescription || suggestedPrice === undefined || !currency || offeredPrice === undefined || serviceClass === undefined || deliverBy === undefined || !isNullableDistance(distanceMeters) || !isNullableVersion(pricingVersion)) {
    throw new Error('Delivery details are unavailable.');
  }
  return {
    id: value.id,
    status: value.status,
    currency,
    offeredPrice,
    suggestedPrice,
    customerOffer: moneyOrNull(value.customerOffer) ?? null,
    serviceClass,
    deliverBy,
    offerResponseExpiresAt: readInstant(value.offerResponseExpiresAt),
    searchExpiresAt: readInstant(value.searchExpiresAt),
    offerResponseExpired: value.offerResponseExpired === true,
    distanceMeters,
    pricingVersion,
    ...(estimate ? { estimate } : {}),
    ...(value.pickup.unresolvedAddress === true || value.dropoff.unresolvedAddress === true || pickupArea || dropoffArea
      ? { hasUnresolvedStops: true as const } : {}),
    ...(pickupArea ? { pickupArea } : {}),
    ...(dropoffArea ? { dropoffArea } : {}),
    pickupAddress,
    senderName: text(value.pickup.contactName),
    pickupLatitude: pickupPoint?.latitude ?? null,
    pickupLongitude: pickupPoint?.longitude ?? null,
    dropoffAddress,
    recipientName: text(value.dropoff.contactName),
    dropoffLatitude: dropoffPoint?.latitude ?? null,
    dropoffLongitude: dropoffPoint?.longitude ?? null,
    parcelDescription,
    pickupContactPhone: text(value.pickup.contactPhone),
    pickupLandmark: text(value.pickup.landmark),
    pickupInstructions: text(value.pickup.instructions),
    recipientPhone: text(value.dropoff.contactPhone),
    dropoffLandmark: text(value.dropoff.landmark),
    dropoffInstructions: text(value.dropoff.instructions),
    parcelSize: readParcelSize(value.parcel.size),
    parcelInstructions: text(value.parcel.instructions),
    paymentMethod: readPaymentMethod(value.paymentMethod),
    cancellation: readCancellation(value.cancellation),
    createdAt: typeof value.createdAt === 'string' && value.createdAt.trim() ? value.createdAt : null,
    completedAt: readInstant(value.completedAt),
    riderLocation: keepsRiderLocation(value.status) ? readRiderPoint(value.riderLocation) : null,
    pickupApproach: keepsRiderLocation(value.status) ? readPickupApproach(value.pickupApproach) : null,
    rider: readAssignedRider(value.rider),
    rating: readRating(value.rating),
  };
}

export function readCustomerBids(value: unknown): CustomerBid[] {
  if (!Array.isArray(value)) throw new Error('Offers are unavailable.');
  return value.map(readBid);
}

const MONEY = /^\d{1,10}\.\d{2}$/;

function readBid(value: unknown): CustomerBid {
  if (!isRecord(value) || typeof value.id !== 'string' || !value.id.trim()) throw new Error('Offers are unavailable.');
  if (typeof value.deliveryId !== 'string' || typeof value.amount !== 'string' || !MONEY.test(value.amount) || (value.currency !== 'USD' && value.currency !== 'ZWG')) throw new Error('Offers are unavailable.');
  if (value.status !== 'OPEN' && value.status !== 'WITHDRAWN' && value.status !== 'ACCEPTED' && value.status !== 'SUPERSEDED' && value.status !== 'EXPIRED') throw new Error('Offers are unavailable.');
  const rider = isRecord(value.rider) ? value.rider : null;
  const riderName = rider && typeof rider.name === 'string' ? rider.name.trim() : '';
  if (!riderName) throw new Error('Offers are unavailable.');
  return {
    id: value.id,
    deliveryId: value.deliveryId,
    amount: value.amount,
    currency: value.currency,
    status: value.status,
    riderName,
    completedDeliveries: typeof rider?.completedDeliveries === 'number' && rider.completedDeliveries >= 0 ? rider.completedDeliveries : 0,
    averageRating: typeof rider?.averageRating === 'number' && typeof rider.ratingCount === 'number' && rider.ratingCount > 0 ? rider.averageRating : null,
    ratingCount: typeof rider?.ratingCount === 'number' && rider.ratingCount >= 0 ? rider.ratingCount : 0,
    riderClass: rider?.riderClass === 'GOLD' || rider?.riderClass === 'PLATINUM' ? rider.riderClass : 'SILVER',
    pickupEtaSeconds: offerPickupEtaSeconds(rider?.pickupEtaSeconds, rider?.distanceMeters),
    motorcycle: rider && typeof rider.motorcycle === 'string' && rider.motorcycle.trim() ? rider.motorcycle.trim() : null,
    registrationNumber: rider && typeof rider.registrationNumber === 'string' && rider.registrationNumber.trim() ? rider.registrationNumber.trim() : null,
    hasProfilePhoto: rider?.hasProfilePhoto === true,
    mapPoint: readMapPoint(rider?.mapPoint),
  };
}

function readMapPoint(value: unknown): RoutePoint | null {
  if (!isRecord(value)) return null;
  const latitude = num(value.latitude, 90);
  const longitude = num(value.longitude, 180);
  return latitude === null || longitude === null ? null : { latitude, longitude };
}

function readAssignedRider(value: unknown): AssignedRider | null {
  if (!isRecord(value) || typeof value.name !== 'string' || !value.name.trim()) return null;
  const acceptedBidId = text(value.acceptedBidId);
  return {
    ...(acceptedBidId ? { acceptedBidId } : {}),
    name: value.name.trim(),
    verified: value.verified === true,
    motorcycle: text(value.motorcycle),
    registrationNumber: text(value.registrationNumber),
    colour: text(value.colour),
    phone: text(value.phone),
    hasProfilePhoto: value.hasProfilePhoto === true,
  };
}

function readRating(value: unknown): CustomerDeliveryRating {
  if (!isRecord(value)) return { eligible: false, submitted: false, stars: null };
  const submitted = value.submitted === true;
  const stars = typeof value.stars === 'number' && Number.isInteger(value.stars) && value.stars >= 1 && value.stars <= 5 ? value.stars : null;
  return { eligible: value.eligible === true && !submitted, submitted, stars: submitted ? stars : null };
}

function readRiderPoint(value: unknown): RiderPoint | null {
  if (!isRecord(value)) return null;
  const latitude = num(value.latitude, 90);
  const longitude = num(value.longitude, 180);
  if (latitude === null || longitude === null) return null;
  const bearingDegrees = readBearing(value.bearingDegrees);
  return bearingDegrees == null
    ? { latitude, longitude, updatedAt: readInstant(value.updatedAt) }
    : { latitude, longitude, updatedAt: readInstant(value.updatedAt), bearingDegrees };
}

function readBearing(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  return normalizeBearing(value);
}

function readPickupApproach(value: unknown): PickupApproach | null {
  if (!isRecord(value)) return null;
  if (value.geometry === 'unavailable') {
    return { geometry: 'unavailable', metres: 0, seconds: null, line: [] };
  }
  if (typeof value.metres !== 'number' || !Number.isFinite(value.metres) || value.metres < 0) return null;
  const seconds = typeof value.seconds === 'number' && Number.isFinite(value.seconds) && value.seconds >= 0
    ? value.seconds
    : value.seconds == null
      ? null
      : undefined;
  if (seconds === undefined) return null;
  const line = Array.isArray(value.line) ? readRoutePoints(value.line) : [];
  const approach: PickupApproach = { metres: value.metres, seconds, line };
  if (typeof value.routeFetchedAt === 'string' && value.routeFetchedAt) approach.routeFetchedAt = value.routeFetchedAt;
  if (value.geometry === 'new' || value.geometry === 'unchanged') approach.geometry = value.geometry;
  if (typeof value.geometryVersion === 'string' && value.geometryVersion) approach.geometryVersion = value.geometryVersion;
  if (typeof value.cursorMetres === 'number' && Number.isFinite(value.cursorMetres) && value.cursorMetres >= 0) {
    approach.cursorMetres = value.cursorMetres;
  }
  const progress = readRoutePoint(value.progress);
  if (progress) approach.progress = progress;
  if (Array.isArray(value.along) && value.along.every((item) => typeof item === 'number' && Number.isFinite(item) && item >= 0)) {
    approach.along = [...value.along];
  }
  if (Array.isArray(value.join)) {
    const join = readRoutePoints(value.join);
    if (join.length > 1) approach.join = join;
  }
  return approach;
}

function readRoutePoints(value: readonly unknown[]): RoutePoint[] {
  return value.flatMap((point) => {
    const parsed = readRoutePoint(point);
    return parsed ? [parsed] : [];
  });
}

function readRoutePoint(value: unknown): RoutePoint | null {
  if (!isRecord(value)) return null;
  const latitude = num(value.latitude, 90);
  const longitude = num(value.longitude, 180);
  return latitude === null || longitude === null ? null : { latitude, longitude };
}

function coordinate(latitude: number | null, longitude: number | null): RoutePoint | null {
  if (latitude === null || longitude === null) return null;
  return { latitude, longitude };
}

function coordinatePair(latitude: unknown, longitude: unknown): RoutePoint | null {
  const parsedLatitude = num(latitude, 90);
  const parsedLongitude = num(longitude, 180);
  if (parsedLatitude === null || parsedLongitude === null) return null;
  return { latitude: parsedLatitude, longitude: parsedLongitude };
}

function readConfirmedMapArea(value: unknown): ConfirmedMapArea | null {
  if (!isRecord(value)) return null;
  const point = coordinatePair(value.latitude, value.longitude);
  const label = text(value.label);
  const availableUntil = readInstant(value.availableUntil);
  return point && label && availableUntil ? { ...point, label, availableUntil } : null;
}

function readParcelSize(value: unknown): 'SMALL' | 'MEDIUM' | 'LARGE' | null {
  if (value === 'SMALL' || value === 'MEDIUM' || value === 'LARGE') return value;
  return null;
}

function readPaymentMethod(value: unknown): 'CASH' | 'ECOCASH' | 'ONEMONEY' | 'INNBUCKS' | 'ZIPIT' | null {
  if (value === 'CASH' || value === 'ECOCASH' || value === 'ONEMONEY' || value === 'INNBUCKS' || value === 'ZIPIT') return value;
  return null;
}

function readCancellation(value: unknown): DeliveryCancellation | null {
  if (!isRecord(value)) return null;
  if (value.actor !== 'RIDER' && value.actor !== 'CUSTOMER' && value.actor !== 'SYSTEM') return null;
  return { actor: value.actor, reason: text(value.reason), afterPickup: value.afterPickup === true };
}

function readServiceClass(value: unknown): ServiceClass | null | undefined {
  if (value === undefined || value === null || value === '') return null;
  if (value === 'EXPRESS' || value === 'FLEXIBLE') return value;
  return undefined;
}

function readDeadline(value: unknown): string | null | undefined {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string' || Number.isNaN(new Date(value).getTime())) return undefined;
  return value;
}

function isNullableDistance(value: unknown): value is number | null {
  return value === null || (typeof value === 'number' && Number.isFinite(value) && value >= 0);
}

function isNullableVersion(value: unknown): value is number | null {
  return value === null || (typeof value === 'number' && Number.isInteger(value) && value >= 0);
}

function moneyOrNull(value: unknown): string | null | undefined {
  if (value === undefined || value === null || value === '') return null;
  return text(value);
}

function readInstant(value: unknown): string | null {
  if (typeof value !== 'string' || Number.isNaN(new Date(value).getTime())) return null;
  return value;
}

function num(value: unknown, limit: number): number | null {
  const numeric = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : Number.NaN;
  if (!Number.isFinite(numeric) || numeric < -limit || numeric > limit) return null;
  return numeric;
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
