import { ConflictException } from '@nestjs/common';
import {
  AssignmentStatus,
  BidStatus,
  DeliveryActorType,
  DeliveryStatus,
  Prisma,
} from '../generated/prisma/client.js';
import { activeDispatchMaximumMetres } from './dispatch-config.js';
import { dispatchSearchReady } from './manual-price.js';
import { insertMarketplaceNotice } from './v2-marketplace-notice.js';
import { closeUnassignedV2Deliveries, v2RequestRemainsOpen } from './v2-deadline.js';

export const V2_SEARCH_WINDOW_MS = 300_000;
export const V2_OFFER_RESPONSE_MS = 300_000;

export function offerResponseElapsed(deadline: Date | null | undefined, now: Date): boolean {
  return deadline != null && deadline.getTime() <= now.getTime();
}

export function offerResponseDeadline(firstOfferAt: Date): Date {
  return new Date(firstOfferAt.getTime() + V2_OFFER_RESPONSE_MS);
}

type SearchDelivery = {
  id: string;
  status: DeliveryStatus;
  serviceClass?: string | null;
  searchGeneration: number;
  searchStartedAt?: Date | null;
  deliverBy?: Date | null;
  offerResponseExpiresAt?: Date | null;
  pickupLatitude?: string | number | { toFixed(digits: number): string } | null;
  pickupLongitude?: string | number | { toFixed(digits: number): string } | null;
  dispatchLatitude?: string | number | { toFixed(digits: number): string } | null;
  dispatchLongitude?: string | number | { toFixed(digits: number): string } | null;
  dispatchAreaLabel?: string | null;
};

export function v2SearchExpiresAt(startedAt: Date): Date {
  return new Date(startedAt.getTime() + V2_SEARCH_WINDOW_MS);
}

export function riderOpportunityExpiresAt(searchStartedAt: Date | null | undefined): string {
  if (searchStartedAt == null || Number.isNaN(searchStartedAt.getTime())) {
    return '';
  }
  return v2SearchExpiresAt(searchStartedAt).toISOString();
}

export function marketplaceWindowElapsed(
  delivery: Pick<SearchDelivery, 'searchStartedAt' | 'offerResponseExpiresAt'>,
  now: Date,
): boolean {
  return offerResponseElapsed(marketplaceDeadline(delivery), now);
}

export function marketplaceDeadline(delivery: Pick<SearchDelivery, 'searchStartedAt' | 'offerResponseExpiresAt'>): Date | null {
  return delivery.offerResponseExpiresAt ?? (delivery.searchStartedAt ? v2SearchExpiresAt(delivery.searchStartedAt) : null);
}

export function v2SearchStartData(now: Date): {
  searchStartedAt: Date;
  nextRetryAt: Date;
  autoRetryCount: number;
  searchGeneration: number;
} {
  return {
    searchStartedAt: now,
    nextRetryAt: v2SearchExpiresAt(now),
    autoRetryCount: 0,
    searchGeneration: 0,
  };
}

export function v2SearchExpiryDecision(input: {
  status: DeliveryStatus;
  serviceClass: string | null;
  searchGeneration: number;
  searchStartedAt: Date | null;
  claimedStartedAt: Date | null;
  acceptedAssignments: number;
  deliverBy: Date | null;
  now: Date;
  offerResponseExpiresAt?: Date | null;
}): 'expire' | 'keep' | 'ignore' {
  if (
    input.status !== DeliveryStatus.CREATED
    || input.serviceClass == null
    || input.searchGeneration !== 0
    || (input.searchStartedAt?.getTime() ?? null) !== (input.claimedStartedAt?.getTime() ?? null)
    || !v2RequestRemainsOpen(input.deliverBy, input.now)
  ) {
    return 'ignore';
  }
  if (input.acceptedAssignments > 0) return 'keep';
  return marketplaceWindowElapsed(input, input.now) ? 'expire' : 'keep';
}

export async function expireDueV2Searches(tx: Prisma.TransactionClient, now: Date): Promise<number> {
  const candidates = await tx.delivery.findMany({
    where: {
      status: DeliveryStatus.CREATED,
      searchGeneration: 0,
      serviceClass: { not: null },
      // Match the existing Date-based eligibility check conservatively. The
      // exclusive next-millisecond boundary includes stored microseconds that
      // JavaScript Date would truncate to the deadline millisecond.
      AND: [{ OR: [
        { offerResponseExpiresAt: { lt: new Date(now.getTime() + 1) } },
        { offerResponseExpiresAt: null, searchStartedAt: { lt: new Date(now.getTime() - V2_SEARCH_WINDOW_MS + 1) } },
      ] }],
    },
    orderBy: { id: 'asc' },
    select: { id: true, searchStartedAt: true, offerResponseExpiresAt: true },
  });
  let expired = 0;
  for (const candidate of candidates) {
    if (!marketplaceWindowElapsed(candidate, now)) {
      continue;
    }
    if (await expireLockedV2Search(tx, candidate.id, candidate.searchStartedAt, now)) {
      expired += 1;
    }
    if (expired >= 50) {
      break;
    }
  }
  return expired;
}

export async function expireV2Delivery(tx: Prisma.TransactionClient, deliveryId: string, now: Date): Promise<void> {
  await closeUnassignedV2Deliveries(tx, now, deliveryId);
  const delivery = await tx.delivery.findUnique({ where: { id: deliveryId } });
  if (delivery && marketplaceWindowElapsed(delivery, now)) {
    await expireLockedV2Search(tx, deliveryId, delivery.searchStartedAt, now);
  }
}

export async function expireLockedV2Search(
  tx: Prisma.TransactionClient,
  deliveryId: string,
  claimedStartedAt: Date | null,
  now: Date,
): Promise<boolean> {
  await tx.$queryRaw`SELECT "id" FROM "deliveries" WHERE "id" = CAST(${deliveryId} AS uuid) FOR UPDATE`;
  const delivery = await tx.delivery.findUnique({ where: { id: deliveryId } });
  if (!delivery) {
    return false;
  }
  const openBids = (await tx.bid.findMany({
    where: { deliveryId, status: BidStatus.OPEN },
    select: { id: true, riderProfileId: true },
  }));
  const acceptedAssignments = (await tx.deliveryAssignment.findMany({
    where: { deliveryId, status: AssignmentStatus.ACCEPTED },
    select: { id: true },
  })).length;
  const decision = v2SearchExpiryDecision({
    status: delivery.status,
    serviceClass: delivery.serviceClass,
    searchGeneration: delivery.searchGeneration,
    searchStartedAt: delivery.searchStartedAt,
    claimedStartedAt,
    acceptedAssignments,
    deliverBy: delivery.deliverBy,
    now,
    offerResponseExpiresAt: delivery.offerResponseExpiresAt,
  });
  if (decision !== 'expire') {
    return false;
  }
  if (openBids.length > 0) {
    await tx.bid.updateMany({
      where: { deliveryId: delivery.id, status: BidStatus.OPEN },
      data: { status: BidStatus.EXPIRED },
    });
    for (const bid of openBids) {
      await insertMarketplaceNotice(tx, {
        eventType: 'BID_EXPIRED', deliveryId: delivery.id,
        riderProfileId: bid.riderProfileId, customerAccountId: null,
        createdAt: now, dedupeKey: `bid:${bid.id}:BID_EXPIRED`,
      });
    }
  }
  await tx.delivery.update({
    where: { id: delivery.id },
    data: { status: DeliveryStatus.NO_RIDER_FOUND, nextRetryAt: null, updatedAt: now },
  });
  await tx.deliveryStatusEvent.create({
    data: {
      deliveryId: delivery.id,
      previousStatus: DeliveryStatus.CREATED,
      newStatus: DeliveryStatus.NO_RIDER_FOUND,
      actorId: null,
      actorType: DeliveryActorType.SYSTEM,
      occurredAt: now,
    },
  });
  return true;
}

export async function restartV2Search(
  tx: Prisma.TransactionClient,
  delivery: SearchDelivery,
  actorId: string,
  now: Date,
): Promise<{ deliveryId: string; status: DeliveryStatus; searchGeneration: number }> {
  if (delivery.serviceClass !== 'EXPRESS' && delivery.serviceClass !== 'FLEXIBLE') {
    throw new ConflictException('This delivery cannot be searched');
  }
  if (!v2RequestRemainsOpen(delivery.deliverBy ?? null, now)) {
    throw new ConflictException('This delivery cannot be searched');
  }
  const accepted = await tx.deliveryAssignment.findMany({
    where: { deliveryId: delivery.id, status: AssignmentStatus.ACCEPTED },
    select: { id: true },
  });
  if (accepted.length > 0 || (delivery.status !== DeliveryStatus.NO_RIDER_FOUND && delivery.status !== DeliveryStatus.CREATED)) {
    throw new ConflictException('This delivery cannot be searched');
  }
  const held = delivery.status === DeliveryStatus.CREATED && delivery.searchStartedAt == null;
  if (delivery.status === DeliveryStatus.CREATED && !held) {
    return { deliveryId: delivery.id, status: DeliveryStatus.CREATED, searchGeneration: delivery.searchGeneration };
  }
  if (!dispatchSearchReady(delivery)) {
    throw new ConflictException('This delivery cannot be searched');
  }
  // Restarting the same expired delivery is allowed immediately. Route cooldowns
  // still protect the creation of separate duplicate delivery requests.
  // The new attempt snapshots the current maximum. An open search keeps the
  // maximum it already stored, so this read happens only for a real retry.
  const started = v2SearchStartData(now);
  const dispatchRadiusMetres = await activeDispatchMaximumMetres(tx);
  await tx.delivery.update({
    where: { id: delivery.id },
    data: {
      status: DeliveryStatus.CREATED,
      ...started,
      offerResponseExpiresAt: null,
      dispatchRadiusMetres,
      updatedAt: now,
    },
  });
  // Declines belong to the previous search window, not this renewed request.
  // Otherwise riders who declined earlier never see Search again.
  await tx.riderRequestDecline.deleteMany({ where: { deliveryId: delivery.id } });
  // A renewed search must not reuse bids left open from the previous window.
  await tx.bid.updateMany({
    where: { deliveryId: delivery.id, status: BidStatus.OPEN },
    data: { status: BidStatus.EXPIRED },
  });
  if (!held) {
    await tx.deliveryStatusEvent.create({
      data: {
        deliveryId: delivery.id,
        previousStatus: DeliveryStatus.NO_RIDER_FOUND,
        newStatus: DeliveryStatus.CREATED,
        actorId,
        actorType: DeliveryActorType.CUSTOMER,
        occurredAt: now,
      },
    });
  }
  const currentPrefix = `opportunity:${delivery.id}:${started.searchStartedAt.toISOString()}:%`;
  await tx.$executeRaw`
    UPDATE "v2_outbox_events"
    SET "status" = 'FAILED'::"v2_outbox_status",
        "last_failure" = 'not_available',
        "failed_at" = ${now},
        "next_attempt_at" = NULL,
        "claimed_at" = NULL,
        "claim_token" = NULL
    WHERE "delivery_id" = CAST(${delivery.id} AS uuid)
      AND "status" = 'PENDING'::"v2_outbox_status"
      AND "event_type" = 'RIDER_OPPORTUNITY'::"v2_outbox_event_type"
      AND "claimed_at" IS NULL
      AND "dedupe_key" NOT LIKE ${currentPrefix}
  `;
  return { deliveryId: delivery.id, status: DeliveryStatus.CREATED, searchGeneration: 0 };
}
