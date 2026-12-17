import { execFile } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { promisify } from 'node:util';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { ConflictException } from '@nestjs/common';
import { UserRole } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { BOOKING_ATTEMPT_LEASE_MS, completeBookingAttempt } from './booking-attempt.js';
import { DeliveryService } from './delivery.service.js';

const exec = promisify(execFile);
const require = createRequire(import.meta.url);
const PRISMA_CLI = require.resolve('prisma/build/index.js');
const HOST = '127.0.0.1';
const PORT = 54359;
const DATABASE = 'booking_attempts';
const CONTAINER = 'riders-booking-attempt-pg';
const DISPOSABLE_URL = `postgresql://postgres:postgres@${HOST}:${PORT}/${DATABASE}`;
const NOW = new Date('2026-12-01T12:00:00.000Z');
const LEGACY_DELIVERY = '00000000-0000-7000-8000-00000000b103';
const NEW_MIGRATION = '20261201170000_booking_attempts';

let prisma: PrismaService;
let customer: { userId: string; role: typeof UserRole.CUSTOMER; customerAccountId: string };
let other: { userId: string; role: typeof UserRole.CUSTOMER; customerAccountId: string };
let phone = 791000100;
const previousDatabaseUrl = process.env.DATABASE_URL;
const previousFlag = process.env.V2_MARKETPLACE_ENABLED;
const previousSsl = process.env.DATABASE_SSL_CA;

beforeAll(async () => {
  await exec('docker', ['rm', '-f', CONTAINER], { windowsHide: true }).catch(() => undefined);
  await exec('docker', [
    'run', '-d', '--name', CONTAINER,
    '--publish', `${HOST}:${PORT}:5432`,
    '--env', 'POSTGRES_PASSWORD=postgres',
    '--env', `POSTGRES_DB=${DATABASE}`,
    'postgis/postgis:17-3.5',
  ], { windowsHide: true, maxBuffer: 20 * 1024 * 1024 });
  const observer = await waitForPostgres();
  const hosted = await observer.query("SELECT nspname FROM pg_namespace WHERE nspname IN ('auth', 'storage', 'supabase_migrations')");
  if (hosted.rows.length > 0) {
    await observer.end();
    throw new Error('Refusing a database that already contains hosted Supabase schemas');
  }
  await observer.end();
  process.env.DATABASE_URL = DISPOSABLE_URL;
  delete process.env.DATABASE_SSL_CA;
  process.env.V2_MARKETPLACE_ENABLED = 'true';
  await applyHistoricalMigrations();
  await insertLegacyDelivery();
  await exec(process.execPath, [PRISMA_CLI, 'migrate', 'deploy'], {
    cwd: process.cwd(),
    env: process.env,
    windowsHide: true,
    maxBuffer: 20 * 1024 * 1024,
  });
  prisma = new PrismaService();
  await prisma.$connect();
  const admin = await prisma.user.create({
    data: { fullName: 'Admin', phone: nextPhone(), role: UserRole.ADMIN, accountStatus: 'ACTIVE', phoneVerifiedAt: NOW },
  });
  customer = await customerAccount('Owner');
  other = await customerAccount('Other');
  if (!await prisma.walletConfig.findFirst({ where: { currency: 'USD', isActive: true } })) {
    await prisma.walletConfig.create({
      data: { configVersion: 100, currency: 'USD', welcomeBonus: '0.00', defaultBorrowingLimit: '50.00', platformFee: '1.50', isActive: true, createdById: admin.id },
    });
  }
  if (!await prisma.v2CommissionRate.findFirst({ where: { isActive: true } })) {
    await prisma.v2CommissionRate.create({
      data: { rateVersion: 100, basisPoints: 1000, isActive: true, createdById: admin.id },
    });
  }
  if (!await prisma.commissionPolicy.findFirst({ where: { isActive: true } })) {
    await prisma.commissionPolicy.create({
      data: { policyVersion: 100, model: 'ON_COMPLETION', isActive: true, createdById: admin.id },
    });
  }
  await prisma.deliveryPricingConfig.updateMany({ where: { serviceClass: 'EXPRESS', isActive: true }, data: { isActive: false } });
  await prisma.deliveryPricingConfig.create({
    data: {
      pricingVersion: 100, pricingModel: 'BASE_PLUS_PER_KILOMETRE', serviceClass: 'EXPRESS', currency: 'USD',
      baseFee: '2.00', pricePerKilometre: '0.80', minimumTripMetres: 0, maximumTripMetres: 100_000,
      isActive: true, createdById: admin.id,
    },
  });
}, 300_000);

beforeEach(async () => {
  await prisma.delivery.updateMany({
    where: {
      status: { notIn: ['CANCELLED', 'DELIVERED', 'FAILED', 'NO_RIDER_FOUND'] },
    },
    data: { status: 'CANCELLED' },
  });
});

afterAll(async () => {
  await prisma?.$disconnect().catch(() => undefined);
  await exec('docker', ['rm', '-f', CONTAINER], { windowsHide: true }).catch(() => undefined);
  if (previousDatabaseUrl === undefined) delete process.env.DATABASE_URL;
  else process.env.DATABASE_URL = previousDatabaseUrl;
  if (previousFlag === undefined) delete process.env.V2_MARKETPLACE_ENABLED;
  else process.env.V2_MARKETPLACE_ENABLED = previousFlag;
  if (previousSsl === undefined) delete process.env.DATABASE_SSL_CA;
  else process.env.DATABASE_SSL_CA = previousSsl;
});

it('returns the open delivery when the same booking is confirmed again', async () => {
  const service = serviceWith(async () => 1_500);
  const created = await service.create(customer, body(), 'same-booking-a');
  const retried = await service.create(customer, body(), 'same-booking-b');
  expect(retried.id).toBe(created.id);
  const stored = await prisma.delivery.findUniqueOrThrow({ where: { id: created.id } });
  expect(await prisma.delivery.count({ where: { createPayloadHash: stored.createPayloadHash } })).toBe(1);
  const separate = await service.create(customer, body('5.00'), 'same-booking-c');
  expect(separate.id).not.toBe(created.id);
  await prisma.delivery.update({ where: { id: created.id }, data: { status: 'CANCELLED' } });
  const afterCancel = await service.create(customer, body(), 'same-booking-d');
  expect(afterCancel.id).not.toBe(created.id);
  await prisma.delivery.updateMany({
    where: { id: { in: [separate.id, afterCancel.id] } },
    data: { status: 'CANCELLED' },
  });
});

it('creates one delivery when two confirmations of the same booking race', async () => {
  const service = serviceWith(async () => 1_500);
  const [first, second] = await Promise.all([
    service.create(customer, body('6.00'), 'race-booking-a'),
    service.create(customer, body('6.00'), 'race-booking-b'),
  ]);
  expect(first.id).toBe(second.id);
  expect(await prisma.delivery.count({ where: { createIdempotencyKey: { in: ['race-booking-a', 'race-booking-b'] } } })).toBe(1);
  await prisma.delivery.update({ where: { id: first.id }, data: { status: 'CANCELLED' } });
});

it('replays a committed booking after the response is lost', async () => {
  const service = serviceWith(async () => 1_500);
  const created = await service.create(customer, body(), 'lost-response');
  const replayed = await service.create(customer, body(), 'lost-response');
  expect(replayed.id).toBe(created.id);
  expect(await prisma.delivery.count({ where: { createIdempotencyKey: 'lost-response' } })).toBe(1);
  expect(await prisma.bookingAttempt.count({ where: { idempotencyKey: 'lost-response', state: 'COMPLETED' } })).toBe(1);
});

it('reserves an attempt that never reached the backend and rejects the delayed request', async () => {
  const service = serviceWith(async () => 1_500);
  expect(await service.bookingAttemptStatus(customer, 'never-arrived')).toEqual({ state: 'absent', deliveryId: null });
  expect(await service.abandonBookingAttempt(customer, 'never-arrived')).toEqual({ state: 'abandoned', deliveryId: null });
  await expect(service.create(customer, body(), 'never-arrived')).rejects.toThrow('This booking attempt was abandoned');
  expect(await prisma.delivery.count({ where: { createIdempotencyKey: 'never-arrived' } })).toBe(0);
});

it('lets one concurrent request create the delivery', async () => {
  let release: (metres: number) => void = () => undefined;
  const hold = new Promise<number>((resolve) => { release = resolve; });
  let entered: () => void = () => undefined;
  const started = new Promise<void>((resolve) => { entered = resolve; });
  const service = serviceWith(async () => { entered(); return hold; });
  const first = service.create(customer, body(), 'concurrent-key');
  await started;
  await expect(service.create(customer, body(), 'concurrent-key')).rejects.toThrow('still being processed');
  release(1_500);
  const created = await first;
  expect(await prisma.delivery.count({ where: { createIdempotencyKey: 'concurrent-key' } })).toBe(1);
  expect(created.id).toBeTruthy();
});

it('rejects a different payload for the same key', async () => {
  const service = serviceWith(async () => 1_500);
  await service.create(customer, body(), 'payload-key');
  await expect(service.create(customer, body('5.00'), 'payload-key')).rejects.toBeInstanceOf(ConflictException);
  expect(await prisma.delivery.count({ where: { createIdempotencyKey: 'payload-key' } })).toBe(1);
});

it('records a definitive pricing failure without a delivery', async () => {
  const activeIds = (await prisma.deliveryPricingConfig.findMany({ where: { isActive: true }, select: { id: true } })).map((row) => row.id);
  await prisma.deliveryPricingConfig.updateMany({ data: { isActive: false } });
  try {
    const service = serviceWith(async () => 1_500);
    await expect(service.create(customer, body(), 'pricing-failed')).rejects.toThrow('Express pricing is not available');
    const attempt = await prisma.bookingAttempt.findUnique({ where: { customerId_idempotencyKey: { customerId: customer.customerAccountId, idempotencyKey: 'pricing-failed' } } });
    expect(attempt?.state).toBe('FAILED');
    expect(await prisma.delivery.count({ where: { createIdempotencyKey: 'pricing-failed' } })).toBe(0);
  } finally {
    await prisma.deliveryPricingConfig.updateMany({ where: { id: { in: activeIds } }, data: { isActive: true } });
  }
});

it('does not persist an attempt for a validation failure', async () => {
  const service = serviceWith(async () => 1_500);
  await expect(service.create(customer, { ...body(), serviceClass: 'SAME_DAY' }, 'invalid-body')).rejects.toThrow('Choose Express or Flexible');
  expect(await prisma.bookingAttempt.count({ where: { idempotencyKey: 'invalid-body' } })).toBe(0);
});

it('leaves an in-progress attempt when the worker crashes before the delivery', async () => {
  await prisma.$executeRawUnsafe(`CREATE OR REPLACE FUNCTION route_cooldown_until(cid uuid, plat double precision, plng double precision, dlat double precision, dlng double precision)
    RETURNS timestamptz LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'worker crashed'; END $$`);
  const service = serviceWith(async () => 1_500);
  try {
    await expect(service.create(customer, body(), 'crashed-before')).rejects.toThrow();
  } finally {
    await prisma.$executeRawUnsafe(`CREATE OR REPLACE FUNCTION route_cooldown_until(cid uuid, plat double precision, plng double precision, dlat double precision, dlng double precision)
RETURNS timestamptz LANGUAGE plpgsql AS $$
DECLARE deadline timestamptz;
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended(cid::text, 81271));
 DELETE FROM route_offer_cooldowns WHERE customer_id=cid AND expires_at <= clock_timestamp();
 SELECT max(expires_at) INTO deadline FROM route_offer_cooldowns
 WHERE customer_id=cid AND expires_at > clock_timestamp()
 AND route_cooldown_distance(pickup_lat,pickup_lng,plat,plng)<=100
 AND route_cooldown_distance(dropoff_lat,dropoff_lng,dlat,dlng)<=100;
 SELECT greatest(deadline, max(offer_response_expires_at + interval '5 minutes')) INTO deadline FROM deliveries
 WHERE customer_id=cid AND status='CREATED' AND offer_response_expires_at <= clock_timestamp() AND offer_response_expires_at + interval '5 minutes' > clock_timestamp()
 AND route_cooldown_distance(pickup_latitude::double precision,pickup_longitude::double precision,plat,plng)<=100
 AND route_cooldown_distance(dropoff_latitude::double precision,dropoff_longitude::double precision,dlat,dlng)<=100;
 RETURN deadline;
END $$`);
  }
  const attempt = await prisma.bookingAttempt.findUnique({ where: { customerId_idempotencyKey: { customerId: customer.customerAccountId, idempotencyKey: 'crashed-before' } } });
  expect(attempt?.state).toBe('IN_PROGRESS');
  expect(await prisma.delivery.count({ where: { createIdempotencyKey: 'crashed-before' } })).toBe(0);
});

it('returns the committed delivery when the response is lost after commit', async () => {
  const service = serviceWith(async () => 1_500);
  const created = await service.create(customer, body(), 'crashed-after');
  const replayed = await service.create(customer, body(), 'crashed-after');
  expect(replayed.id).toBe(created.id);
  expect(await service.bookingAttemptStatus(customer, 'crashed-after')).toEqual({ state: 'completed', deliveryId: created.id });
});

it('records the Prisma migration and backfills the legacy delivery key', async () => {
  const applied = await prisma.$queryRaw<Array<{ finished_at: Date | null; rolled_back_at: Date | null }>>`
    SELECT "finished_at", "rolled_back_at" FROM "_prisma_migrations"
    WHERE "migration_name" = ${NEW_MIGRATION}
  `;
  expect(applied).toHaveLength(1);
  expect(applied[0]?.finished_at).toBeTruthy();
  expect(applied[0]?.rolled_back_at).toBeNull();
  const trigger = await prisma.$queryRaw<Array<{ tgname: string }>>`
    SELECT tgname FROM pg_trigger WHERE tgname = 'booking_attempts_guard_delivery' AND NOT tgisinternal
  `;
  expect(trigger).toHaveLength(1);
  const attempt = await prisma.bookingAttempt.findUnique({ where: { deliveryId: LEGACY_DELIVERY } });
  expect(attempt).toMatchObject({ state: 'COMPLETED', idempotencyKey: 'legacy-migration-key', customerId: '00000000-0000-7000-8000-00000000b102' });
  const legacy = await prisma.delivery.findUniqueOrThrow({ where: { id: LEGACY_DELIVERY } });
  expect(legacy.distanceMeters).toBe(1_500);
  expect(legacy.suggestedPrice?.toFixed(2)).toBe('3.20');
  expect(legacy.pricingVersion).toBe(1);
  expect(legacy.dispatchLatitude).toBeNull();
  expect(legacy.dispatchAreaLabel).toBeNull();
  expect(legacy.pickupCoordinateSource).toBe('UNREVIEWED');
});

it('keeps a live 120 second lease, rejects a legacy insert, and lets the customer recover after expiry', async () => {
  expect(BOOKING_ATTEMPT_LEASE_MS).toBe(120_000);
  let release: (metres: number) => void = () => undefined;
  const hold = new Promise<number>((resolve) => { release = resolve; });
  let entered: () => void = () => undefined;
  const started = new Promise<void>((resolve) => { entered = resolve; });
  const service = serviceWith(async () => { entered(); return hold; });
  const pending = service.create(customer, body(), 'lease-key');
  await started;
  const owned = await prisma.bookingAttempt.findUniqueOrThrow({
    where: { customerId_idempotencyKey: { customerId: customer.customerAccountId, idempotencyKey: 'lease-key' } },
  });
  expect(owned.leaseExpiresAt.getTime() - NOW.getTime()).toBe(BOOKING_ATTEMPT_LEASE_MS);
  expect(await service.abandonBookingAttempt(customer, 'lease-key')).toEqual({ state: 'in_progress', deliveryId: null });
  await expect(legacyDeliveryInsert(customer.customerAccountId, 'lease-key')).rejects.toThrow(/booking attempt was abandoned/);
  const expired = serviceWith(async () => 1_500, new Date(NOW.getTime() + BOOKING_ATTEMPT_LEASE_MS + 1));
  expect(await expired.abandonBookingAttempt(customer, 'lease-key')).toEqual({ state: 'abandoned', deliveryId: null });
  await expect(legacyDeliveryInsert(customer.customerAccountId, 'lease-key')).rejects.toThrow(/booking attempt was abandoned/);
  release(1_500);
  await expect(pending).rejects.toThrow('still being processed');
  expect(await prisma.delivery.count({ where: { createIdempotencyKey: 'lease-key' } })).toBe(0);
  expect(await expired.bookingAttemptStatus(customer, 'lease-key')).toEqual({ state: 'abandoned', deliveryId: null });
});

it('stops an expired worker from committing after abandonment', async () => {
  let release: (metres: number) => void = () => undefined;
  const hold = new Promise<number>((resolve) => { release = resolve; });
  let entered: () => void = () => undefined;
  const started = new Promise<void>((resolve) => { entered = resolve; });
  const service = serviceWith(async () => { entered(); return hold; });
  const pending = service.create(customer, body(), 'stale-worker');
  await started;
  const owned = await prisma.bookingAttempt.findUniqueOrThrow({ where: { customerId_idempotencyKey: { customerId: customer.customerAccountId, idempotencyKey: 'stale-worker' } } });
  await prisma.bookingAttempt.update({ where: { id: owned.id }, data: { leaseExpiresAt: new Date(NOW.getTime() - 1_000) } });
  expect(await service.abandonBookingAttempt(customer, 'stale-worker')).toEqual({ state: 'abandoned', deliveryId: null });
  release(1_500);
  await expect(pending).rejects.toThrow('still being processed');
  expect(await completeBookingAttempt(prisma, owned.id, owned.fenceToken, '00000000-0000-7000-8000-000000000099')).toBe(false);
  expect(await prisma.delivery.count({ where: { createIdempotencyKey: 'stale-worker' } })).toBe(0);
});

it('reconciles a legacy delivery that already has an idempotency key', async () => {
  const service = serviceWith(async () => 1_500);
  const created = await service.create(customer, body(), 'legacy-key');
  await prisma.bookingAttempt.delete({ where: { deliveryId: created.id } });
  expect(await service.bookingAttemptStatus(customer, 'legacy-key')).toEqual({ state: 'completed', deliveryId: created.id });
  const replayed = await service.create(customer, body(), 'legacy-key');
  expect(replayed.id).toBe(created.id);
  expect(await prisma.bookingAttempt.count({ where: { deliveryId: created.id, state: 'COMPLETED' } })).toBe(1);
});

it('does not expose another customer attempt', async () => {
  const service = serviceWith(async () => 1_500);
  const created = await service.create(customer, body(), 'account-key');
  expect(await service.bookingAttemptStatus(other, 'account-key')).toEqual({ state: 'absent', deliveryId: null });
  await expect(service.create(other, body(), 'account-key')).rejects.toBeInstanceOf(ConflictException);
  expect(await prisma.delivery.count({ where: { createIdempotencyKey: 'account-key' } })).toBe(1);
  expect(created.id).toBeTruthy();
});

function serviceWith(metres: () => Promise<number>, now = NOW) {
  return new DeliveryService(prisma, { metres }, () => now);
}

async function legacyDeliveryInsert(customerId: string, idempotencyKey: string) {
  return prisma.delivery.create({
    data: {
      customerId,
      pickupAddress: '12 Samora Machel Avenue',
      pickupCoordinateSource: 'GOOGLE_PLACES',
      pickupContactName: 'Tendai Moyo',
      pickupContactPhone: '0771234567',
      dropoffAddress: '4 Jason Moyo Avenue',
      dropoffCoordinateSource: 'GOOGLE_PLACES',
      parcelDescription: 'Documents',
      parcelSize: 'SMALL',
      recipientName: 'Rudo Ncube',
      recipientPhone: '0777654321',
      suggestedPrice: '3.20',
      distanceMeters: 1_500,
      pricingVersion: 1,
      createIdempotencyKey: idempotencyKey,
      createPayloadHash: 'ab'.repeat(32),
    },
  });
}

async function applyHistoricalMigrations(): Promise<void> {
  const root = new URL('../../prisma/migrations/', import.meta.url);
  const names = readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name !== NEW_MIGRATION)
    .map((entry) => entry.name)
    .sort();
  for (const name of names) {
    const sql = readFileSync(new URL(`${name}/migration.sql`, root), 'utf8');
    const client = new pg.Client({ connectionString: DISPOSABLE_URL });
    await client.connect();
    try {
      for (const statement of sqlStatements(sql)) await client.query(statement);
    } finally {
      await client.end();
    }
    await exec(process.execPath, [PRISMA_CLI, 'migrate', 'resolve', '--applied', name], {
      cwd: process.cwd(),
      env: process.env,
      windowsHide: true,
      maxBuffer: 20 * 1024 * 1024,
    });
  }
}

async function insertLegacyDelivery(): Promise<void> {
  const client = new pg.Client({ connectionString: DISPOSABLE_URL });
  await client.connect();
  try {
    await client.query(`
      INSERT INTO "users" ("id", "full_name", "phone", "role", "account_status", "phone_verified_at", "created_at", "updated_at")
      VALUES ('00000000-0000-7000-8000-00000000b101', 'Legacy Customer', '+263771009001', 'CUSTOMER', 'ACTIVE', $1, $1, $1)
    `, [NOW]);
    await client.query(`
      INSERT INTO "customer_accounts" ("id", "user_id", "kind", "name", "address", "created_at", "updated_at")
      VALUES ('00000000-0000-7000-8000-00000000b102', '00000000-0000-7000-8000-00000000b101', 'INDIVIDUAL', 'Legacy Customer', 'Address road', $1, $1)
    `, [NOW]);
    await client.query(`
      INSERT INTO "deliveries" (
        "id", "customer_id", "pickup_address", "pickup_coordinate_source", "pickup_contact_name", "pickup_contact_phone",
        "dropoff_address", "dropoff_coordinate_source", "parcel_description", "parcel_size", "recipient_name", "recipient_phone",
        "suggested_price", "distance_meters", "pricing_version", "create_idempotency_key", "create_payload_hash", "created_at", "updated_at"
      ) VALUES (
        $1::uuid, '00000000-0000-7000-8000-00000000b102', '12 Samora Machel Avenue', 'UNREVIEWED', 'Tendai Moyo', '+263771234567',
        '4 Jason Moyo Avenue', 'UNREVIEWED', 'Documents', 'SMALL', 'Rudo Ncube', '+263777654321',
        3.20, 1500, 1, 'legacy-migration-key', '${'ab'.repeat(32)}', $2, $2
      )
    `, [LEGACY_DELIVERY, NOW]);
  } finally {
    await client.end();
  }
}

function body(offeredPrice = '4.00') {
  return {
    currency: 'USD',
    offeredPrice,
    serviceClass: 'EXPRESS',
    pickup: stop('0771234567', 'Tendai Moyo', '12 Samora Machel Avenue'),
    dropoff: stop('0777654321', 'Rudo Ncube', '4 Jason Moyo Avenue'),
    parcel: { description: 'Documents', size: 'SMALL' },
  };
}

function stop(contactPhone: string, contactName: string, address: string) {
  return {
    latitude: -17.8292,
    longitude: 31.0522,
    address,
    contactName,
    contactPhone,
    placeId: 'ChIJstreet0001',
    coordinateSource: 'GOOGLE_PLACES',
  };
}

async function customerAccount(name: string) {
  const user = await prisma.user.create({
    data: { fullName: name, phone: nextPhone(), role: UserRole.CUSTOMER, accountStatus: 'ACTIVE', phoneVerifiedAt: NOW },
  });
  const account = await prisma.customerAccount.create({
    data: { userId: user.id, kind: 'INDIVIDUAL', name, address: 'Address road' },
  });
  return { userId: user.id, role: UserRole.CUSTOMER, customerAccountId: account.id };
}

function nextPhone(): string {
  phone += 1;
  return `+263${phone}`;
}

function sqlStatements(sql: string): string[] {
  const statements: string[] = [];
  let current = '';
  let dollar = '';
  for (let index = 0; index < sql.length; index += 1) {
    if (!dollar && sql.startsWith('--', index)) {
      const newline = sql.indexOf('\n', index);
      index = newline === -1 ? sql.length : newline;
      continue;
    }
    const tag = /^\$[A-Za-z0-9_]*\$/.exec(sql.slice(index));
    if (tag) {
      if (!dollar) dollar = tag[0];
      else if (dollar === tag[0]) dollar = '';
      current += tag[0];
      index += tag[0].length - 1;
      continue;
    }
    if (!dollar && sql[index] === ';') {
      if (current.trim()) statements.push(current.trim());
      current = '';
      continue;
    }
    current += sql[index];
  }
  if (current.trim()) statements.push(current.trim());
  return statements;
}

async function waitForPostgres(): Promise<pg.Client> {
  const deadline = Date.now() + 60_000;
  let last: unknown;
  while (Date.now() < deadline) {
    const client = new pg.Client({ connectionString: DISPOSABLE_URL });
    try {
      await client.connect();
      return client;
    } catch (error) {
      last = error;
      await client.end().catch(() => undefined);
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  }
  throw last;
}
