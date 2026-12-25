import {
  AssignmentStatus,
  DeliveryStatus,
  DeliveryStopStage,
  type Delivery,
  type Prisma,
} from '../generated/prisma/client.js';
import type { PrismaService } from '../prisma/prisma.service.js';
import {
  assertStopProximity,
  stopFixQualifies,
  unresolvedStopExempt,
} from './stop-proximity.js';

const PICKUP_STATUSES = new Set<DeliveryStatus>([
  DeliveryStatus.ASSIGNED,
  DeliveryStatus.ARRIVED_AT_PICKUP,
  DeliveryStatus.RIDER_ASSIGNED,
  DeliveryStatus.COLLECTING,
]);

const DROPOFF_STATUSES = new Set<DeliveryStatus>([
  DeliveryStatus.PICKED_UP,
  DeliveryStatus.IN_TRANSIT,
  DeliveryStatus.ARRIVED_AT_DROPOFF,
  DeliveryStatus.COLLECTED,
  DeliveryStatus.OUT_FOR_DELIVERY,
]);

const LIVE_STATUSES = [...PICKUP_STATUSES, ...DROPOFF_STATUSES];

type Coord = { toString(): string } | number | string | null;
type Target = {
  id: string;
  status: DeliveryStatus;
  pickupLatitude: Coord;
  pickupLongitude: Coord;
  pickupCoordinateSource?: Delivery['pickupCoordinateSource'] | null;
  pickupPlaceId?: string | null;
  dropoffLatitude: Coord;
  dropoffLongitude: Coord;
  dropoffCoordinateSource?: Delivery['dropoffCoordinateSource'] | null;
  dropoffPlaceId?: string | null;
};

type ArrivalRow = {
  riderProfileId: string;
  assignmentId: string;
  deliveryId: string;
  stage: DeliveryStopStage;
  stopLatitude: { toString(): string } | number | string;
  stopLongitude: { toString(): string } | number | string;
};

export type ConfirmationEligibility = {
  assignmentId: string;
  pickupConfirmationEligible: boolean;
  dropoffConfirmationEligible: boolean;
};

export function confirmationStage(status: DeliveryStatus): 'pickup' | 'dropoff' | null {
  if (PICKUP_STATUSES.has(status)) return 'pickup';
  if (DROPOFF_STATUSES.has(status)) return 'dropoff';
  return null;
}

function stageEnum(side: 'pickup' | 'dropoff'): DeliveryStopStage {
  return side === 'pickup' ? DeliveryStopStage.PICKUP : DeliveryStopStage.DROPOFF;
}

function coordText(value: unknown): string | null {
  if (value == null) return null;
  const number = Number(value);
  return Number.isFinite(number) ? number.toFixed(7) : null;
}

function sameStop(
  arrival: ArrivalRow,
  delivery: Target,
  side: 'pickup' | 'dropoff',
): boolean {
  return coordText(arrival.stopLatitude) === coordText(delivery[`${side}Latitude`])
    && coordText(arrival.stopLongitude) === coordText(delivery[`${side}Longitude`]);
}

export function arrivalMatches(
  arrival: ArrivalRow | undefined,
  riderProfileId: string,
  assignmentId: string,
  delivery: Target,
  side: 'pickup' | 'dropoff',
): boolean {
  return arrival != null
    && arrival.riderProfileId === riderProfileId
    && arrival.assignmentId === assignmentId
    && arrival.deliveryId === delivery.id
    && arrival.stage === stageEnum(side)
    && sameStop(arrival, delivery, side);
}

export function eligibilityFromArrivals(
  riderProfileId: string,
  assignmentId: string,
  delivery: Target,
  arrivals: ArrivalRow[],
): ConfirmationEligibility {
  const stage = confirmationStage(delivery.status);
  const pickup = arrivals.find((row) => row.stage === DeliveryStopStage.PICKUP);
  const dropoff = arrivals.find((row) => row.stage === DeliveryStopStage.DROPOFF);
  return {
    assignmentId,
    pickupConfirmationEligible: stage === 'pickup'
      && arrivalMatches(pickup, riderProfileId, assignmentId, delivery, 'pickup'),
    dropoffConfirmationEligible: stage === 'dropoff'
      && arrivalMatches(dropoff, riderProfileId, assignmentId, delivery, 'dropoff'),
  };
}

async function readFix(tx: Prisma.TransactionClient, riderId: string) {
  const [fix] = await tx.$queryRaw<Array<{
    latitude: number;
    longitude: number;
    accuracyMetres: number | null;
    capturedAt: Date | null;
  }>>`
    SELECT latitude::float8 AS latitude, longitude::float8 AS longitude,
           accuracy_metres AS "accuracyMetres", captured_at AS "capturedAt"
    FROM rider_locations WHERE rider_profile_id = ${riderId}::uuid FOR SHARE
  `;
  return fix;
}

async function recordArrival(
  tx: Prisma.TransactionClient,
  riderProfileId: string,
  assignmentId: string,
  delivery: Target,
  side: 'pickup' | 'dropoff',
  now: Date,
): Promise<boolean> {
  if (unresolvedStopExempt(delivery, side)) return false;
  const lat = delivery[`${side}Latitude`];
  const lng = delivery[`${side}Longitude`];
  if (lat == null || lng == null) return false;
  const stopLatitude = Number(lat);
  const stopLongitude = Number(lng);
  const fix = await readFix(tx, riderProfileId);
  if (!stopFixQualifies(fix, stopLatitude, stopLongitude, now) || !fix?.capturedAt) {
    return false;
  }
  await tx.deliveryStopArrival.upsert({
    where: { assignmentId_stage: { assignmentId, stage: stageEnum(side) } },
    create: {
      riderProfileId,
      assignmentId,
      deliveryId: delivery.id,
      stage: stageEnum(side),
      latitude: fix.latitude,
      longitude: fix.longitude,
      accuracyMetres: fix.accuracyMetres,
      capturedAt: fix.capturedAt,
      stopLatitude,
      stopLongitude,
      verifiedAt: now,
    },
    update: {},
  });
  return true;
}

export async function recordLiveStopArrivals(
  prisma: PrismaService | Prisma.TransactionClient,
  riderProfileId: string,
  now: Date,
): Promise<ConfirmationEligibility[]> {
  const run = async (tx: Prisma.TransactionClient) => {
    const rows = await tx.deliveryAssignment.findMany({
      where: {
        riderProfileId,
        status: AssignmentStatus.ACCEPTED,
        delivery: { status: { in: LIVE_STATUSES } },
      },
      include: { delivery: true, stopArrivals: true },
    });
    const eligibility: ConfirmationEligibility[] = [];
    for (const row of rows) {
      if (row.riderProfileId !== riderProfileId || row.deliveryId !== row.delivery.id) continue;
      const side = confirmationStage(row.delivery.status);
      if (side) {
        await recordArrival(tx, riderProfileId, row.id, row.delivery, side, now);
      }
      const arrivals = await tx.deliveryStopArrival.findMany({
        where: { assignmentId: row.id, riderProfileId, deliveryId: row.delivery.id },
      });
      eligibility.push(eligibilityFromArrivals(riderProfileId, row.id, row.delivery, arrivals));
    }
    return eligibility;
  };
  if ('$transaction' in prisma) {
    return prisma.$transaction((tx) => run(tx));
  }
  return run(prisma);
}

export async function confirmationEligibilityForRider(
  prisma: PrismaService | Prisma.TransactionClient,
  riderProfileId: string,
): Promise<ConfirmationEligibility[]> {
  const rows = await prisma.deliveryAssignment.findMany({
    where: {
      riderProfileId,
      status: AssignmentStatus.ACCEPTED,
      delivery: { status: { in: LIVE_STATUSES } },
    },
    include: { delivery: true, stopArrivals: true },
  });
  return rows.flatMap((row) => {
    if (row.riderProfileId !== riderProfileId) return [];
    return [eligibilityFromArrivals(riderProfileId, row.id, row.delivery, row.stopArrivals)];
  });
}

export async function assertStopConfirmation(
  tx: Prisma.TransactionClient,
  riderId: string,
  assignmentId: string,
  delivery: Target,
  side: 'pickup' | 'dropoff',
  clock?: Date,
) {
  if (unresolvedStopExempt(delivery, side)) return;
  const arrival = await tx.deliveryStopArrival.findUnique({
    where: { assignmentId_stage: { assignmentId, stage: stageEnum(side) } },
  });
  if (arrivalMatches(arrival ?? undefined, riderId, assignmentId, delivery, side)) {
    return;
  }
  await assertStopProximity(tx, riderId, delivery, side, clock);
  await recordArrival(tx, riderId, assignmentId, delivery, side, clock ?? new Date());
}

export async function evaluateDropoffAfterPickup(
  tx: Prisma.TransactionClient,
  riderId: string,
  assignmentId: string,
  delivery: Target,
  now: Date,
) {
  await recordArrival(tx, riderId, assignmentId, delivery, 'dropoff', now);
}
