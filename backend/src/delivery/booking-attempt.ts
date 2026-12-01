import { randomUUID } from 'node:crypto';
import { ConflictException } from '@nestjs/common';
import { BookingAttemptState, type Prisma } from '../generated/prisma/client.js';

export const BOOKING_ATTEMPT_LEASE_MS = 120_000;
export const BOOKING_ATTEMPT_IN_PROGRESS = 'This booking is still being processed';
export const BOOKING_ATTEMPT_ABANDONED = 'This booking attempt was abandoned';
export const RESERVED_ATTEMPT_HASH = '0'.repeat(64);

export class BookingAttemptLost extends Error {
  constructor() {
    super('Booking attempt fence was lost');
    this.name = 'BookingAttemptLost';
  }
}

export type BookingAttemptView = {
  state: 'absent' | 'in_progress' | 'completed' | 'failed' | 'abandoned';
  deliveryId: string | null;
};

type AttemptDb = {
  bookingAttempt: Prisma.TransactionClient['bookingAttempt'];
  delivery: Prisma.TransactionClient['delivery'];
  $transaction<T>(work: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T>;
};

type AttemptRow = {
  id: string;
  customerId: string;
  idempotencyKey: string;
  payloadHash: string;
  state: BookingAttemptState;
  deliveryId: string | null;
  fenceToken: string;
  leaseExpiresAt: Date;
  failureMessage: string | null;
};

export type OwnedAttempt = {
  outcome: 'owned';
  attemptId: string;
  fenceToken: string;
};

export type ClaimedAttempt =
  | OwnedAttempt
  | { outcome: 'completed'; deliveryId: string }
  | { outcome: 'in_progress' };

export async function claimBookingAttempt(
  db: AttemptDb,
  input: { customerId: string; idempotencyKey: string; payloadHash: string; now: Date },
): Promise<ClaimedAttempt> {
  try {
    return await db.$transaction((tx) => claimInTransaction(tx, input));
  } catch (error) {
    if (!isUniqueViolation(error)) throw error;
    return db.$transaction((tx) => claimInTransaction(tx, input));
  }
}

async function claimInTransaction(
  tx: Prisma.TransactionClient,
  input: { customerId: string; idempotencyKey: string; payloadHash: string; now: Date },
): Promise<ClaimedAttempt> {
  await lockAttempt(tx, input.customerId, input.idempotencyKey);
  const existing = await findAttempt(tx, input.customerId, input.idempotencyKey);
  if (!existing) {
    const legacy = await tx.delivery.findUnique({ where: { createIdempotencyKey: input.idempotencyKey } });
    if (legacy) {
      const row = legacy as { id: string; customerId: string; createPayloadHash: string | null };
      if (row.customerId !== input.customerId || row.createPayloadHash !== input.payloadHash) {
        throw new ConflictException('This idempotency key was already used');
      }
      await tx.bookingAttempt.create({
        data: completedData(input, row.id, input.now),
      });
      return { outcome: 'completed', deliveryId: row.id };
    }
    const fenceToken = randomUUID();
    const created = await tx.bookingAttempt.create({
      data: {
        customerId: input.customerId,
        idempotencyKey: input.idempotencyKey,
        payloadHash: input.payloadHash,
        state: BookingAttemptState.IN_PROGRESS,
        fenceToken,
        leaseExpiresAt: new Date(input.now.getTime() + BOOKING_ATTEMPT_LEASE_MS),
      },
    });
    return { outcome: 'owned', attemptId: created.id, fenceToken };
  }
  return decideExisting(tx, existing, input);
}

async function decideExisting(
  tx: Prisma.TransactionClient,
  existing: AttemptRow,
  input: { customerId: string; idempotencyKey: string; payloadHash: string; now: Date },
): Promise<ClaimedAttempt> {
  if (existing.state === BookingAttemptState.ABANDONED) {
    throw new ConflictException(BOOKING_ATTEMPT_ABANDONED);
  }
  if (existing.payloadHash !== input.payloadHash) {
    throw new ConflictException('This idempotency key was already used');
  }
  if (existing.state === BookingAttemptState.COMPLETED && existing.deliveryId) {
    return { outcome: 'completed', deliveryId: existing.deliveryId };
  }
  if (existing.state === BookingAttemptState.FAILED) {
    throw new ConflictException(existing.failureMessage ?? 'The delivery could not be booked.');
  }
  if (existing.leaseExpiresAt.getTime() > input.now.getTime()) {
    return { outcome: 'in_progress' };
  }
  const fenceToken = randomUUID();
  const reclaimed = await tx.bookingAttempt.updateMany({
    where: {
      id: existing.id,
      state: BookingAttemptState.IN_PROGRESS,
      fenceToken: existing.fenceToken,
      leaseExpiresAt: { lte: input.now },
    },
    data: {
      fenceToken,
      leaseExpiresAt: new Date(input.now.getTime() + BOOKING_ATTEMPT_LEASE_MS),
    },
  });
  if (reclaimed.count !== 1) {
    return { outcome: 'in_progress' };
  }
  return { outcome: 'owned', attemptId: existing.id, fenceToken };
}

export async function renewBookingAttempt(
  tx: Pick<Prisma.TransactionClient, 'bookingAttempt'>,
  attemptId: string,
  fenceToken: string,
  now: Date,
): Promise<boolean> {
  const renewed = await tx.bookingAttempt.updateMany({
    where: { id: attemptId, fenceToken, state: BookingAttemptState.IN_PROGRESS },
    data: { leaseExpiresAt: new Date(now.getTime() + BOOKING_ATTEMPT_LEASE_MS) },
  });
  return renewed.count === 1;
}

export async function completeBookingAttempt(
  tx: Pick<Prisma.TransactionClient, 'bookingAttempt'>,
  attemptId: string,
  fenceToken: string,
  deliveryId: string,
): Promise<boolean> {
  const completed = await tx.bookingAttempt.updateMany({
    where: { id: attemptId, fenceToken, state: BookingAttemptState.IN_PROGRESS },
    data: { state: BookingAttemptState.COMPLETED, deliveryId },
  });
  return completed.count === 1;
}

export async function failBookingAttempt(
  db: Pick<AttemptDb, 'bookingAttempt'>,
  attemptId: string,
  fenceToken: string,
  failureMessage: string,
): Promise<void> {
  await db.bookingAttempt.updateMany({
    where: { id: attemptId, fenceToken, state: BookingAttemptState.IN_PROGRESS },
    data: {
      state: BookingAttemptState.FAILED,
      failureMessage: failureMessage.slice(0, 200),
    },
  });
}

export async function readBookingAttemptStatus(
  db: Pick<AttemptDb, 'bookingAttempt' | 'delivery'>,
  customerId: string,
  idempotencyKey: string,
): Promise<BookingAttemptView> {
  const attempt = await findAttempt(db, customerId, idempotencyKey);
  if (attempt) {
    return viewOf(attempt);
  }
  const legacy = await db.delivery.findUnique({ where: { createIdempotencyKey: idempotencyKey } });
  if (!legacy) {
    return { state: 'absent', deliveryId: null };
  }
  const row = legacy as { id: string; customerId: string };
  if (row.customerId !== customerId) {
    return { state: 'absent', deliveryId: null };
  }
  return { state: 'completed', deliveryId: row.id };
}

export async function abandonBookingAttempt(
  db: AttemptDb,
  input: { customerId: string; idempotencyKey: string; now: Date },
): Promise<BookingAttemptView> {
  try {
    return await db.$transaction((tx) => abandonInTransaction(tx, input));
  } catch (error) {
    if (!isUniqueViolation(error)) throw error;
    return db.$transaction((tx) => abandonInTransaction(tx, input));
  }
}

async function abandonInTransaction(
  tx: Prisma.TransactionClient,
  input: { customerId: string; idempotencyKey: string; now: Date },
): Promise<BookingAttemptView> {
  await lockAttempt(tx, input.customerId, input.idempotencyKey);
  const existing = await findAttempt(tx, input.customerId, input.idempotencyKey);
  if (!existing) {
    await tx.bookingAttempt.create({
      data: {
        customerId: input.customerId,
        idempotencyKey: input.idempotencyKey,
        payloadHash: RESERVED_ATTEMPT_HASH,
        state: BookingAttemptState.ABANDONED,
        fenceToken: randomUUID(),
        leaseExpiresAt: input.now,
      },
    });
    return { state: 'abandoned', deliveryId: null };
  }
  if (existing.state !== BookingAttemptState.IN_PROGRESS) {
    return viewOf(existing);
  }
  const abandoned = await tx.bookingAttempt.updateMany({
    where: {
      id: existing.id,
      state: BookingAttemptState.IN_PROGRESS,
      fenceToken: existing.fenceToken,
      leaseExpiresAt: { lte: input.now },
    },
    data: {
      state: BookingAttemptState.ABANDONED,
      fenceToken: randomUUID(),
    },
  });
  if (abandoned.count !== 1) {
    const current = await findAttempt(tx, input.customerId, input.idempotencyKey);
    return current ? viewOf(current) : { state: 'in_progress', deliveryId: null };
  }
  return { state: 'abandoned', deliveryId: null };
}

function viewOf(attempt: AttemptRow): BookingAttemptView {
  if (attempt.state === BookingAttemptState.COMPLETED && attempt.deliveryId) {
    return { state: 'completed', deliveryId: attempt.deliveryId };
  }
  if (attempt.state === BookingAttemptState.FAILED) {
    return { state: 'failed', deliveryId: null };
  }
  if (attempt.state === BookingAttemptState.ABANDONED) {
    return { state: 'abandoned', deliveryId: null };
  }
  return { state: 'in_progress', deliveryId: null };
}

function completedData(
  input: { customerId: string; idempotencyKey: string; payloadHash: string },
  deliveryId: string,
  now: Date,
) {
  return {
    customerId: input.customerId,
    idempotencyKey: input.idempotencyKey,
    payloadHash: input.payloadHash,
    state: BookingAttemptState.COMPLETED,
    deliveryId,
    fenceToken: randomUUID(),
    leaseExpiresAt: now,
  };
}

async function findAttempt(
  db: { bookingAttempt: Prisma.TransactionClient['bookingAttempt'] },
  customerId: string,
  idempotencyKey: string,
): Promise<AttemptRow | null> {
  return db.bookingAttempt.findUnique({
    where: { customerId_idempotencyKey: { customerId, idempotencyKey } },
  });
}

async function lockAttempt(tx: Prisma.TransactionClient, customerId: string, idempotencyKey: string): Promise<void> {
  await tx.$queryRaw`
    SELECT "id" FROM "booking_attempts"
    WHERE "customer_id" = CAST(${customerId} AS uuid)
      AND "idempotency_key" = ${idempotencyKey}
    FOR UPDATE
  `;
}

function isUniqueViolation(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && (error as { code: string }).code === 'P2002';
}
