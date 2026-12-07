import { DeliveryStatus, Prisma, V2OutboxEventType } from '../generated/prisma/client.js';
import { riderOpportunityDedupe } from './dispatch-eligibility.js';
import { assignmentNoticeDedupe, insertMarketplaceNotice, approvalDedupe, bidNoticeDedupe, customerBidNoticeType } from './v2-marketplace-notice.js';

// Writes the rider notice for a committed acceptance. The unique
// (assignment, event type) key rejects a second row. Call this in the
// acceptance transaction, after the assignment exists. A future worker
// reads PENDING rows; this function does not send a push.
export async function recordBidAccepted(
  tx: Prisma.TransactionClient,
  input: { deliveryId: string; assignmentId: string; riderProfileId: string },
): Promise<void> {
  await tx.v2OutboxEvent.create({
    data: {
      eventType: V2OutboxEventType.BID_ACCEPTED,
      dedupeKey: assignmentNoticeDedupe(input.assignmentId, V2OutboxEventType.BID_ACCEPTED),
      deliveryId: input.deliveryId,
      assignmentId: input.assignmentId,
      riderProfileId: input.riderProfileId,
    },
  });
}

// Historical customer notice for a reopened request. Rider cancellation no
// longer writes this event. The function remains so an existing row can still
// be recorded by hand in tests.
export async function recordRequestReopened(
  tx: Prisma.TransactionClient,
  input: { deliveryId: string; assignmentId: string; customerAccountId: string },
): Promise<void> {
  await tx.v2OutboxEvent.create({
    data: {
      eventType: V2OutboxEventType.REQUEST_REOPENED,
      dedupeKey: assignmentNoticeDedupe(input.assignmentId, V2OutboxEventType.REQUEST_REOPENED),
      deliveryId: input.deliveryId,
      assignmentId: input.assignmentId,
      customerAccountId: input.customerAccountId,
    },
  });
}

const CUSTOMER_STATUS_EVENT: Partial<Record<DeliveryStatus, V2OutboxEventType>> = {
  [DeliveryStatus.COLLECTING]: V2OutboxEventType.COLLECTING,
  [DeliveryStatus.COLLECTED]: V2OutboxEventType.COLLECTED,
  [DeliveryStatus.OUT_FOR_DELIVERY]: V2OutboxEventType.OUT_FOR_DELIVERY,
  [DeliveryStatus.DELIVERED]: V2OutboxEventType.DELIVERED,
};

// Writes the customer notice for a committed V2 status step. Call this in
// the same transaction as the status change, after commission capture when
// the step is DELIVERED. A replay returns before this function runs. The
// unique (assignment, event type) key rejects a second row.
export async function recordV2CustomerStatus(
  tx: Prisma.TransactionClient,
  input: {
    status: DeliveryStatus;
    deliveryId: string;
    assignmentId: string;
    customerAccountId: string;
  },
): Promise<void> {
  const eventType = CUSTOMER_STATUS_EVENT[input.status];
  if (!eventType) {
    return;
  }
  await tx.v2OutboxEvent.create({
    data: {
      eventType,
      dedupeKey: assignmentNoticeDedupe(input.assignmentId, eventType),
      deliveryId: input.deliveryId,
      assignmentId: input.assignmentId,
      customerAccountId: input.customerAccountId,
    },
  });
}

export async function recordRiderOpportunity(
  tx: Prisma.TransactionClient,
  input: { deliveryId: string; openedAt: Date; riderProfileId: string; createdAt: Date },
): Promise<void> {
  if (!input.riderProfileId) {
    return;
  }
  await insertMarketplaceNotice(tx, {
    eventType: 'RIDER_OPPORTUNITY',
    deliveryId: input.deliveryId,
    riderProfileId: input.riderProfileId,
    customerAccountId: null,
    createdAt: input.createdAt,
    dedupeKey: riderOpportunityDedupe(input.deliveryId, input.openedAt, input.riderProfileId),
  });
}

export async function recordCustomerBidNotice(
  tx: Prisma.TransactionClient,
  input: {
    bidId: string;
    deliveryId: string;
    customerAccountId: string;
    amountCents: number;
    offeredCents: number;
    createdAt: Date;
  },
): Promise<void> {
  const eventType = customerBidNoticeType(input.amountCents, input.offeredCents);
  await insertMarketplaceNotice(tx, {
    eventType,
    deliveryId: input.deliveryId,
    riderProfileId: null,
    customerAccountId: input.customerAccountId,
    createdAt: input.createdAt,
    dedupeKey: bidNoticeDedupe(input.bidId, eventType),
  });
}

const CANCELLATION_NOTICE = `INSERT INTO "v2_outbox_events" (
  "id", "event_type", "status", "dedupe_key", "delivery_id", "assignment_id",
  "rider_profile_id", "customer_account_id", "attempt_count", "created_at"
) VALUES (
  gen_random_uuid(),
  $1::"v2_outbox_event_type",
  'PENDING'::"v2_outbox_status",
  $2,
  $3::uuid,
  $4::uuid,
  $5::uuid,
  $6::uuid,
  0,
  now()
)
ON CONFLICT ("dedupe_key") DO NOTHING`;

export async function recordRiderCancelled(
  tx: Prisma.TransactionClient,
  input: { deliveryId: string; assignmentId: string; customerAccountId: string },
): Promise<void> {
  await tx.$executeRawUnsafe(
    CANCELLATION_NOTICE,
    'RIDER_CANCELLED',
    assignmentNoticeDedupe(input.assignmentId, 'RIDER_CANCELLED'),
    input.deliveryId,
    input.assignmentId,
    null,
    input.customerAccountId,
  );
}

export async function recordCustomerCancelled(
  tx: Prisma.TransactionClient,
  input: { deliveryId: string; assignmentId: string; riderProfileId: string },
): Promise<void> {
  await tx.$executeRawUnsafe(
    CANCELLATION_NOTICE,
    'CUSTOMER_CANCELLED',
    assignmentNoticeDedupe(input.assignmentId, 'CUSTOMER_CANCELLED'),
    input.deliveryId,
    input.assignmentId,
    input.riderProfileId,
    null,
  );
}

export async function recordRiderApproved(
  tx: Prisma.TransactionClient,
  input: { riderProfileId: string; approvedAt: Date },
): Promise<void> {
  await insertMarketplaceNotice(tx, {
    eventType: 'ACCOUNT_APPROVED',
    deliveryId: null,
    riderProfileId: input.riderProfileId,
    customerAccountId: null,
    createdAt: input.approvedAt,
    dedupeKey: approvalDedupe(input.riderProfileId, input.approvedAt),
  });
}
