import { AssignmentReleaseReason, CoordinateSource, DeliveryActorType, DeliveryStatus, type Currency, type DeliveryPayer, type ParcelSize, type PaymentMethod, type PricingModel, type ServiceClass } from '../generated/prisma/client.js';
import { GPS_FRESH_MS } from './dispatch.constants.js';
import { shouldWithholdCoordinates, storageDeadline } from './coordinate-retention.js';
import { centsFromDecimal, formatCents } from './money.js';
import { riderOpportunityExpiresAt } from './v2-search.js';

export type StoredDeliveryEstimate = {
  estimatedDistanceMeters?: number | null;
  estimatedSuggestedPrice?: string | { toFixed(digits: number): string } | null;
  estimatedPricingVersion?: number | null;
};

export function deliveryEstimate(delivery: StoredDeliveryEstimate) {
  const { estimatedDistanceMeters, estimatedSuggestedPrice, estimatedPricingVersion } = delivery;
  if (estimatedDistanceMeters == null || estimatedSuggestedPrice == null || estimatedPricingVersion == null) return {};
  return {
    estimate: {
      distanceMeters: estimatedDistanceMeters,
      suggestedPrice: formatCents(centsFromDecimal(estimatedSuggestedPrice)),
      pricingVersion: estimatedPricingVersion,
    },
  };
}

export type StoredDelivery = StoredDeliveryEstimate & {
  id: string;
  status: DeliveryStatus;
  searchGeneration?: number;
  autoRetryCount?: number;
  nextRetryAt?: Date | null;
  searchStartedAt?: Date | null;
  currency: Currency;
  payer: DeliveryPayer | null;
  paymentMethod: PaymentMethod | null;
  distanceMeters: number | null;
  pricingVersion: number | null;
  pricingModel?: PricingModel | null;
  pricingBasisPoints?: number | null;
  serviceClass?: ServiceClass | null;
  deliverBy?: Date | null;
  offerResponseExpiresAt?: Date | null;
  price: string | { toFixed(digits: number): string } | null;
  suggestedPrice: string | { toFixed(digits: number): string } | null;
  customerOffer?: string | { toFixed(digits: number): string } | null;
  pickupLatitude: string | { toFixed(digits: number): string } | null;
  pickupLongitude: string | { toFixed(digits: number): string } | null;
  pickupAddress: string;
  pickupLandmark: string | null;
  pickupInstructions: string | null;
  pickupContactName: string;
  pickupContactPhone: string;
  pickupCoordinateSource?: CoordinateSource;
  pickupPlaceId?: string | null;
  pickupCoordinateRetrievedAt?: Date | null;
  pickupCoordinateRefreshAttemptedAt?: Date | null;
  dispatchLatitude?: StoredCoordinate;
  dispatchLongitude?: StoredCoordinate;
  dispatchAreaLabel?: string | null;
  dispatchAreaRetrievedAt?: Date | null;
  dropoffLatitude: string | { toFixed(digits: number): string } | null;
  dropoffLongitude: string | { toFixed(digits: number): string } | null;
  dropoffAddress: string;
  dropoffLandmark: string | null;
  dropoffInstructions: string | null;
  recipientName: string;
  recipientPhone: string;
  dropoffCoordinateSource?: CoordinateSource;
  dropoffPlaceId?: string | null;
  dropoffCoordinateRetrievedAt?: Date | null;
  dropoffCoordinateRefreshAttemptedAt?: Date | null;
  dropoffAreaLatitude?: StoredCoordinate;
  dropoffAreaLongitude?: StoredCoordinate;
  dropoffAreaLabel?: string | null;
  dropoffAreaRetrievedAt?: Date | null;
  parcelDescription: string;
  parcelSize: ParcelSize;
  parcelInstructions: string | null;
  createdAt?: Date | string;
  statusEvents?: Array<{ newStatus: DeliveryStatus; occurredAt: Date | string }>;
};

export function toCustomerDeliverySummary(delivery: {
  id: string;
  status: DeliveryStatus;
  createdAt: Date;
  pickupAddress: string;
  dropoffAddress: string;
  serviceClass?: ServiceClass | null;
  deliverBy?: Date | null;
  offerResponseExpiresAt?: Date | null;
  currency?: Currency | null;
  suggestedPrice?: string | { toFixed(digits: number): string } | null;
  price?: string | { toFixed(digits: number): string } | null;
  distanceMeters?: number | null;
} & StoredDeliveryEstimate, openBidCount = 0) {
  return {
    id: delivery.id,
    reference: delivery.id,
    status: delivery.status,
    createdAt: delivery.createdAt,
    serviceClass: delivery.serviceClass ?? null,
    deliverBy: delivery.deliverBy instanceof Date ? delivery.deliverBy.toISOString() : null,
    offerResponseExpiresAt: delivery.offerResponseExpiresAt instanceof Date ? delivery.offerResponseExpiresAt.toISOString() : null,
    offerResponseExpired: delivery.status === DeliveryStatus.NO_RIDER_FOUND && delivery.offerResponseExpiresAt != null,
    currency: delivery.currency ?? null,
    suggestedPrice: moneyOrNull(delivery.suggestedPrice),
    offeredPrice: moneyOrNull(delivery.price),
    distanceMeters: finiteDistance(delivery.distanceMeters),
    ...deliveryEstimate(delivery),
    openBidCount,
    pickup: { address: delivery.pickupAddress },
    dropoff: { address: delivery.dropoffAddress },
  };
}

export type RiderPoint = {
  latitude: string;
  longitude: string;
  updatedAt?: string;
  riderProfileId?: string;
  /** Horizontal GPS accuracy in metres, when the rider fix included a usable value. */
  accuracyMetres?: number | null;
};

export type PickupApproachView = {
  metres: number;
  seconds: number | null;
  line: Array<{ latitude: number; longitude: number }>;
  /** Age of the stored route. The minute label is a duration from that route, not a live traffic update. */
  routeFetchedAt?: string;
};

export type CustomerDeliveryRouteView = {
  line: Array<{ latitude: number; longitude: number }>;
  metres?: number;
  seconds?: number | null;
};

/** Customer JSON keeps the drawn line and the travel figures. The full path and manoeuvres stay on the internal route. */
export function toCustomerPickupApproach(approach: PickupApproachView & {
  path?: unknown;
  steps?: unknown;
  distanceConsistent?: unknown;
}): PickupApproachView {
  const view: PickupApproachView = {
    metres: approach.metres,
    seconds: approach.seconds,
    line: approach.line,
  };
  if (typeof approach.routeFetchedAt === 'string') view.routeFetchedAt = approach.routeFetchedAt;
  return view;
}

export function toCustomerDeliveryRoute(route: CustomerDeliveryRouteView & {
  path?: unknown;
  steps?: unknown;
}): CustomerDeliveryRouteView {
  const view: CustomerDeliveryRouteView = { line: route.line };
  if ('metres' in route) {
    view.metres = route.metres;
  }
  if ('seconds' in route) {
    view.seconds = route.seconds;
  }
  return view;
}

export type AssignedRiderView = {
  acceptedBidId?: string;
  name: string;
  verified: boolean;
  motorcycle: string | null;
  registrationNumber: string | null;
  colour: string | null;
  phone: string | null;
  hasProfilePhoto: boolean;
};

const ASSIGNED_RIDER_STATUSES = new Set<DeliveryStatus>([
  DeliveryStatus.ASSIGNED,
  DeliveryStatus.ARRIVED_AT_PICKUP,
  DeliveryStatus.PICKED_UP,
  DeliveryStatus.IN_TRANSIT,
  DeliveryStatus.ARRIVED_AT_DROPOFF,
  DeliveryStatus.RIDER_ASSIGNED,
  DeliveryStatus.COLLECTING,
  DeliveryStatus.COLLECTED,
  DeliveryStatus.OUT_FOR_DELIVERY,
  DeliveryStatus.DELIVERED,
]);

export function assignedRiderStatus(status: DeliveryStatus): boolean {
  return ASSIGNED_RIDER_STATUSES.has(status);
}

export function withAssignedRider<T>(
  view: T,
  rider: AssignedRiderView | null,
): T | (T & { rider: AssignedRiderView }) {
  if (!rider) {
    return view;
  }
  return { ...view, rider };
}

export type CustomerRatingView = {
  eligible: boolean;
  submitted: boolean;
  stars: number | null;
};

export function withCustomerRating<T>(view: T, rating: CustomerRatingView): T & { rating: CustomerRatingView } {
  return { ...view, rating };
}

const RIDER_CANCEL_REASONS = new Set<string>([
  AssignmentReleaseReason.PAYMENT_NOT_AGREED,
  AssignmentReleaseReason.PARCEL_NOT_AS_DESCRIBED,
  AssignmentReleaseReason.PARCEL_TOO_LARGE,
  AssignmentReleaseReason.SENDER_UNAVAILABLE,
  AssignmentReleaseReason.WRONG_ADDRESS,
  AssignmentReleaseReason.BREAKDOWN,
  AssignmentReleaseReason.OTHER,
]);

const COLLECTED_STAGES = new Set<string>([
  DeliveryStatus.COLLECTED,
  DeliveryStatus.OUT_FOR_DELIVERY,
  DeliveryStatus.PICKED_UP,
  DeliveryStatus.IN_TRANSIT,
  DeliveryStatus.ARRIVED_AT_DROPOFF,
]);

export type CustomerCancellationView = {
  actor: 'RIDER' | 'CUSTOMER' | 'SYSTEM';
  reason: string | null;
  afterPickup: boolean;
};

export function customerCancellationView(input: {
  actorType: string | null;
  releaseReason: string | null;
  cancellationStage: string | null;
}): CustomerCancellationView | null {
  const riderReason = input.releaseReason != null && RIDER_CANCEL_REASONS.has(input.releaseReason)
    ? input.releaseReason
    : null;
  const actor = input.actorType === DeliveryActorType.RIDER
    || input.actorType === DeliveryActorType.CUSTOMER
    || input.actorType === DeliveryActorType.SYSTEM
    ? input.actorType
    : input.releaseReason === AssignmentReleaseReason.CUSTOMER_CANCELLED
      ? DeliveryActorType.CUSTOMER
      : riderReason
        ? DeliveryActorType.RIDER
        : null;
  if (!actor) {
    return null;
  }
  return {
    actor,
    reason: actor === DeliveryActorType.RIDER ? riderReason : null,
    afterPickup: input.cancellationStage != null && COLLECTED_STAGES.has(input.cancellationStage),
  };
}

export function withCustomerCancellation<T>(
  view: T,
  cancellation: CustomerCancellationView | null,
): T | (T & { cancellation: CustomerCancellationView }) {
  if (!cancellation) {
    return view;
  }
  return { ...view, cancellation };
}

export function freshRiderPoint(point: RiderPoint | null, updatedAt: Date | null, now: Date): RiderPoint | null {
  if (!point || !updatedAt || !(updatedAt.getTime() > now.getTime() - GPS_FRESH_MS)) {
    return null;
  }
  return point;
}

type StoredCoordinate = string | { toFixed(digits: number): string } | null;

type CustomerStopMapFields = {
  unresolvedAddress?: true;
  approximateArea?: { latitude: string; longitude: string; label: string; availableUntil: string };
};

function customerStopMap(
  now: Date | undefined,
  source: CoordinateSource | undefined,
  latitude: StoredCoordinate = null,
  longitude: StoredCoordinate = null,
  label?: string | null,
  retrievedAt?: Date | null,
): CustomerStopMapFields {
  if (!now || source !== CoordinateSource.CUSTOMER_ENTERED) return {};
  if (latitude == null || longitude == null || !label || !retrievedAt) return { unresolvedAddress: true };
  const deadline = storageDeadline(retrievedAt);
  if (now.getTime() >= deadline) return { unresolvedAddress: true };
  return {
    unresolvedAddress: true,
    approximateArea: {
      latitude: typeof latitude === 'string' ? latitude : latitude.toFixed(7),
      longitude: typeof longitude === 'string' ? longitude : longitude.toFixed(7),
      label,
      availableUntil: new Date(deadline).toISOString(),
    },
  };
}

export function toCustomerDelivery(delivery: StoredDelivery, customerMapAt?: Date) {
  return {
    id: delivery.id,
    status: delivery.status,
    searchGeneration: delivery.searchGeneration ?? 0,
    autoRetryCount: delivery.autoRetryCount ?? 0,
    nextRetryAt: delivery.nextRetryAt ?? null,
    searchExpiresAt: delivery.status === DeliveryStatus.CREATED && delivery.serviceClass != null
      ? riderOpportunityExpiresAt(delivery.searchStartedAt) || null
      : null,
    currency: delivery.currency,
    payer: delivery.payer,
    paymentMethod: delivery.paymentMethod,
    distanceMeters: finiteDistance(delivery.distanceMeters),
    pricingVersion: delivery.pricingVersion ?? null,
    ...deliveryEstimate(delivery),
    pricingModel: delivery.pricingModel ?? null,
    basisPoints: delivery.pricingBasisPoints ?? null,
    serviceClass: delivery.serviceClass ?? null,
    deliverBy: delivery.deliverBy instanceof Date ? delivery.deliverBy.toISOString() : null,
    offerResponseExpiresAt: delivery.offerResponseExpiresAt instanceof Date ? delivery.offerResponseExpiresAt.toISOString() : null,
    offerResponseExpired: delivery.status === DeliveryStatus.NO_RIDER_FOUND && delivery.offerResponseExpiresAt != null,
    suggestedPrice: moneyOrNull(delivery.suggestedPrice),
    customerOffer: delivery.customerOffer == null ? null : formatCents(centsFromDecimal(delivery.customerOffer)),
    offeredPrice: delivery.price == null ? null : formatCents(centsFromDecimal(delivery.price)),
    pickup: {
      ...stop(
        withheldCoordinate(delivery, 'pickup', delivery.pickupLatitude),
        withheldCoordinate(delivery, 'pickup', delivery.pickupLongitude),
        delivery.pickupAddress,
        delivery.pickupLandmark,
        delivery.pickupInstructions,
        delivery.pickupContactName,
        delivery.pickupContactPhone,
      ),
      ...customerStopMap(customerMapAt, delivery.pickupCoordinateSource, delivery.dispatchLatitude,
        delivery.dispatchLongitude, delivery.dispatchAreaLabel, delivery.dispatchAreaRetrievedAt),
    },
    dropoff: {
      ...stop(
        withheldCoordinate(delivery, 'dropoff', delivery.dropoffLatitude),
        withheldCoordinate(delivery, 'dropoff', delivery.dropoffLongitude),
        delivery.dropoffAddress,
        delivery.dropoffLandmark,
        delivery.dropoffInstructions,
        delivery.recipientName,
        delivery.recipientPhone,
      ),
      ...customerStopMap(customerMapAt, delivery.dropoffCoordinateSource, delivery.dropoffAreaLatitude,
        delivery.dropoffAreaLongitude, delivery.dropoffAreaLabel, delivery.dropoffAreaRetrievedAt),
    },
    parcel: {
      description: delivery.parcelDescription,
      size: delivery.parcelSize,
      instructions: delivery.parcelInstructions,
    },
    createdAt: createdAtText(delivery.createdAt),
    completedAt: completedAtText(delivery),
  };
}

const CUSTOMER_RIDER_LOCATION_STATUSES = new Set<DeliveryStatus>([
  DeliveryStatus.RIDER_ASSIGNED,
  DeliveryStatus.COLLECTING,
  DeliveryStatus.COLLECTED,
  DeliveryStatus.OUT_FOR_DELIVERY,
]);

/** Live GPS stays with this delivery's accepted rider until it is delivered or cancelled. */
export function customerSharesRiderLocation(status: DeliveryStatus): boolean {
  return CUSTOMER_RIDER_LOCATION_STATUSES.has(status);
}

/** After pickup the road route runs from the rider to the drop-off. */
export function customerRoutesToDropoff(status: DeliveryStatus): boolean {
  return status === DeliveryStatus.COLLECTED || status === DeliveryStatus.OUT_FOR_DELIVERY;
}

export function withCollectingRiderLocation<T extends { status: DeliveryStatus }>(
  view: T,
  point: RiderPoint | null,
): T | (T & { riderLocation: RiderPoint }) {
  if (!customerSharesRiderLocation(view.status) || point == null) {
    return view;
  }
  return {
    ...view,
    riderLocation: {
      latitude: point.latitude,
      longitude: point.longitude,
      ...(point.updatedAt ? { updatedAt: point.updatedAt } : {}),
    },
  };
}

export function withPickupApproach<T>(
  view: T,
  approach: PickupApproachView | null,
): T | (T & { pickupApproach: PickupApproachView }) {
  if (!approach) {
    return view;
  }
  return { ...view, pickupApproach: toCustomerPickupApproach(approach) };
}

export function finiteDistance(value: number | null | undefined): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.round(value) : null;
}

function moneyOrNull(value: string | { toFixed(digits: number): string } | null | undefined): string | null {
  if (value == null) {
    return null;
  }
  return formatCents(centsFromDecimal(value));
}

function withheldCoordinate(
  delivery: StoredDelivery,
  side: 'pickup' | 'dropoff',
  value: string | { toFixed(digits: number): string } | null,
): string | { toFixed(digits: number): string } | null {
  const withheld = shouldWithholdCoordinates(
    delivery.status,
    delivery.createdAt,
    side === 'pickup'
      ? {
        source: delivery.pickupCoordinateSource,
        placeId: delivery.pickupPlaceId,
        latitude: coordinateMarker(delivery.pickupLatitude),
        longitude: coordinateMarker(delivery.pickupLongitude),
        retrievedAt: delivery.pickupCoordinateRetrievedAt,
        refreshAttemptedAt: delivery.pickupCoordinateRefreshAttemptedAt,
      }
      : {
        source: delivery.dropoffCoordinateSource,
        placeId: delivery.dropoffPlaceId,
        latitude: coordinateMarker(delivery.dropoffLatitude),
        longitude: coordinateMarker(delivery.dropoffLongitude),
        retrievedAt: delivery.dropoffCoordinateRetrievedAt,
        refreshAttemptedAt: delivery.dropoffCoordinateRefreshAttemptedAt,
      },
    new Date(),
  );
  return withheld ? null : value;
}

function coordinateMarker(value: string | { toFixed(digits: number): string } | null): string | null {
  return value == null ? null : 'present';
}

function completedAtText(delivery: StoredDelivery): string | null {
  const delivered = delivery.statusEvents?.find((event) => event.newStatus === DeliveryStatus.DELIVERED);
  return delivered ? createdAtText(delivered.occurredAt) : null;
}

function createdAtText(value: Date | string | undefined): string | null {
  if (!value) {
    return null;
  }
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

export function toRiderDelivery(delivery: StoredDelivery) {
  const view = toCustomerDelivery(delivery);
  return {
    id: view.id,
    status: view.status,
    currency: view.currency,
    payer: view.payer,
    paymentMethod: view.paymentMethod,
    distanceMeters: view.distanceMeters,
    pricingVersion: view.pricingVersion,
    ...(view.estimate ? { estimate: view.estimate } : {}),
    offeredPrice: view.offeredPrice,
    pickup: view.pickup,
    dropoff: view.dropoff,
    parcel: view.parcel,
  };
}

function stop(
  latitude: string | { toFixed(digits: number): string } | null,
  longitude: string | { toFixed(digits: number): string } | null,
  address: string,
  landmark: string | null,
  instructions: string | null,
  contactName: string,
  contactPhone: string,
) {
  return {
    latitude: decimalText(latitude, 7),
    longitude: decimalText(longitude, 7),
    address,
    landmark,
    instructions,
    contactName,
    contactPhone,
  };
}

function decimalText(value: string | { toFixed(digits: number): string } | null, digits: number): string | null {
  if (value == null) {
    return null;
  }
  return typeof value === 'string' ? value : value.toFixed(digits);
}


