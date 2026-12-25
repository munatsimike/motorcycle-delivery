import { execFile } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { promisify } from 'node:util';
import pg from 'pg';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { UserRole } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { BidAcceptanceService } from './bid-acceptance.service.js';
import { DispatchService } from './dispatch.service.js';
import { RiderLocationService } from '../rider/rider-location.service.js';
import { ensureRiderLocationPosition } from './rider-position-test-db.js';

const exec = promisify(execFile);
const HOST = '127.0.0.1';
const PORT = 54551;
const DATABASE = 'stop_arrival';
const CONTAINER = 'riders-stop-arrival-pg';
const DISPOSABLE_URL = `postgresql://postgres:postgres@${HOST}:${PORT}/${DATABASE}`;
const BACKEND = resolve(import.meta.dirname, '../..');
const NOW = new Date('2026-12-24T08:00:00.000Z');
const DEADLINE = new Date('2026-12-24T18:00:00.000Z');

let prisma: PrismaService;
let acceptance: BidAcceptanceService;
let dispatch: DispatchService;
let locations: RiderLocationService;
let customer: { userId: string; role: typeof UserRole.CUSTOMER; customerAccountId: string };
let adminId = '';
let phone = 772240000;
let registration = 8000;
const previousDatabaseUrl = process.env.DATABASE_URL;
const previousFlag = process.env.V2_MARKETPLACE_ENABLED;
const previousSsl = process.env.DATABASE_SSL_CA;

beforeAll(async () => {
  assertDisposable(DISPOSABLE_URL);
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
  process.env.DATABASE_URL = DISPOSABLE_URL;
  delete process.env.DATABASE_SSL_CA;
  process.env.V2_MARKETPLACE_ENABLED = 'true';
  await applyMigrations(observer);
  await ensureRiderLocationPosition((sql) => observer.query(sql));
  await observer.end();
  prisma = new PrismaService();
  await prisma.$connect();
  acceptance = new BidAcceptanceService(prisma);
  dispatch = new DispatchService(prisma);
  locations = new RiderLocationService(prisma);
  const admin = await prisma.user.create({
    data: { fullName: 'Admin', phone: nextPhone(), role: UserRole.ADMIN, accountStatus: 'ACTIVE', phoneVerifiedAt: NOW },
  });
  adminId = admin.id;
  const customerUser = await prisma.user.create({
    data: { fullName: 'Customer', phone: nextPhone(), role: UserRole.CUSTOMER, accountStatus: 'ACTIVE', phoneVerifiedAt: NOW },
  });
  const account = await prisma.customerAccount.create({
    data: { userId: customerUser.id, kind: 'INDIVIDUAL', name: 'Customer', address: 'Harare' },
  });
  customer = { userId: customerUser.id, role: UserRole.CUSTOMER, customerAccountId: account.id };
  const walletConfig = await prisma.walletConfig.findFirst({ where: { currency: 'USD' }, orderBy: { configVersion: 'asc' } });
  if (!walletConfig) {
    await prisma.walletConfig.create({
      data: {
        configVersion: 1, currency: 'USD', welcomeBonus: '0.00', defaultBorrowingLimit: '50.00',
        platformFee: '1.50', isActive: true, createdById: adminId,
      },
    });
  }
  const commission = await prisma.v2CommissionRate.findFirst({ where: { isActive: true } });
  if (!commission) {
    await prisma.v2CommissionRate.create({
      data: { rateVersion: 1, basisPoints: 1_000, isActive: true, createdById: adminId },
    });
  }
}, 180_000);

afterAll(async () => {
  await prisma?.$disconnect().catch(() => undefined);
  await exec('docker', ['rm', '-f', CONTAINER], { windowsHide: true }).catch(() => undefined);
  if (previousDatabaseUrl === undefined) delete process.env.DATABASE_URL;
  else process.env.DATABASE_URL = previousDatabaseUrl;
  if (previousFlag === undefined) delete process.env.V2_MARKETPLACE_ENABLED;
  else process.env.V2_MARKETPLACE_ENABLED = previousFlag;
  if (previousSsl === undefined) delete process.env.DATABASE_SSL_CA;
  else process.env.DATABASE_SSL_CA = previousSsl;
}, 60_000);

it('keeps confirmation hidden until a valid pickup arrival is recorded', async () => {
  const world = await acceptedDelivery();
  await locate(world.rider.riderProfileId, '-17.8200000', NOW);
  const active = await dispatch.activeAssignment(world.rider, NOW);
  expect(active.assignment?.pickupConfirmationEligible).toBe(false);
  await expect(confirm(world, 'COLLECTED')).rejects.toThrow('Move closer');
});

it('records pickup arrival, keeps it after leaving, and allows confirm away from the stop', async () => {
  const world = await acceptedDelivery();
  const arrived = await locations.update(world.rider, point('-17.8000000', NOW), NOW);
  expect(arrived.confirmations).toEqual([{
    assignmentId: world.assignmentId,
    pickupConfirmationEligible: true,
    dropoffConfirmationEligible: false,
  }]);
  await locations.update(world.rider, point('-17.8200000', new Date(NOW.getTime() + 1_000)), new Date(NOW.getTime() + 1_000));
  const afterLeave = await dispatch.activeAssignment(world.rider, new Date(NOW.getTime() + 1_000));
  expect(afterLeave.assignment?.pickupConfirmationEligible).toBe(true);
  const collected = await dispatch.progress(
    world.rider, world.deliveryId, { status: 'COLLECTED' }, new Date(NOW.getTime() + 1_000), `collect-${world.deliveryId}`,
  );
  expect(collected.status).toBe('COLLECTED');
});

it('records drop-off arrival, keeps it after leaving, and allows delivery away from the stop', async () => {
  const world = await acceptedDelivery();
  await locations.update(world.rider, point('-17.8000000', NOW), NOW);
  await confirm(world, 'COLLECTED');
  await locations.update(world.rider, point('-17.8100000', new Date(NOW.getTime() + 1_000)), new Date(NOW.getTime() + 1_000));
  expect((await dispatch.activeAssignment(world.rider, new Date(NOW.getTime() + 1_000))).assignment?.dropoffConfirmationEligible).toBe(true);
  await locations.update(world.rider, point('-17.8300000', new Date(NOW.getTime() + 2_000)), new Date(NOW.getTime() + 2_000));
  expect((await dispatch.activeAssignment(world.rider, new Date(NOW.getTime() + 2_000))).assignment?.dropoffConfirmationEligible).toBe(true);
  const delivered = await dispatch.progress(
    world.rider, world.deliveryId, { status: 'DELIVERED' }, new Date(NOW.getTime() + 2_000), `deliver-${world.deliveryId}`,
  );
  expect(delivered.status).toBe('DELIVERED');
});

it('restores eligibility after a fresh assignment read, as after an app restart', async () => {
  const world = await acceptedDelivery();
  await locations.update(world.rider, point('-17.8000000', NOW), NOW);
  const restarted = new DispatchService(prisma);
  expect((await restarted.activeAssignment(world.rider, NOW)).assignment?.pickupConfirmationEligible).toBe(true);
});

it('does not reuse arrival after cancellation or across another rider, delivery or stage', async () => {
  const cancelled = await acceptedDelivery();
  await locations.update(cancelled.rider, point('-17.8000000', NOW), NOW);
  await dispatch.cancelBeforePickup(cancelled.rider, cancelled.assignmentId, `cancel-${cancelled.assignmentId}`, { reason: 'WRONG_ADDRESS' }, NOW);
  expect((await dispatch.activeAssignment(cancelled.rider, NOW)).assignment).toBeNull();
  await expect(confirm(cancelled, 'COLLECTED')).rejects.toThrow('Delivery not found');
  expect(await prisma.deliveryStopArrival.count({
    where: { assignmentId: cancelled.assignmentId, stage: 'PICKUP' },
  })).toBe(1);

  const later = await acceptedDelivery({ rider: cancelled.rider, pickupLatitude: '-17.8400000' });
  expect((await dispatch.activeAssignment(cancelled.rider, NOW)).assignment?.assignmentId).toBe(later.assignmentId);
  expect((await dispatch.activeAssignment(cancelled.rider, NOW)).assignment?.pickupConfirmationEligible).toBe(false);
  await expect(confirm(later, 'COLLECTED')).rejects.toThrow('Move closer');

  const first = await acceptedDelivery();
  const second = await acceptedDelivery();
  await locations.update(first.rider, point('-17.8000000', NOW), NOW);
  await locations.update(second.rider, point('-17.8200000', NOW), NOW);
  expect((await dispatch.activeAssignment(second.rider, NOW)).assignment?.pickupConfirmationEligible).toBe(false);
  await expect(confirm(second, 'COLLECTED')).rejects.toThrow('Move closer');
  await confirm(first, 'COLLECTED');
  await expect(dispatch.progress(first.rider, first.deliveryId, { status: 'DELIVERED' }, NOW, `early-${first.deliveryId}`))
    .rejects.toThrow('Move closer');
});

it('evaluates drop-off eligibility immediately after a delayed pickup confirmation', async () => {
  const world = await acceptedDelivery();
  await locations.update(world.rider, point('-17.8000000', NOW), NOW);
  const later = new Date(NOW.getTime() + 1_000);
  await locations.update(world.rider, point('-17.8100000', later), later);
  const collected = await dispatch.progress(world.rider, world.deliveryId, { status: 'COLLECTED' }, later, `late-${world.deliveryId}`);
  expect(collected).toMatchObject({
    status: 'COLLECTED',
    pickupConfirmationEligible: false,
    dropoffConfirmationEligible: true,
  });
});

it('records one arrival when two location updates race at the stop', async () => {
  const world = await acceptedDelivery();
  await Promise.allSettled([
    locations.update(world.rider, point('-17.8000000', NOW), NOW),
    locations.update(world.rider, point('-17.8000000', NOW), NOW),
  ]);
  expect(await prisma.deliveryStopArrival.count({ where: { assignmentId: world.assignmentId, stage: 'PICKUP' } })).toBe(1);
  const results = await Promise.allSettled([
    dispatch.progress(world.rider, world.deliveryId, { status: 'COLLECTED' }, NOW, `race-a-${world.deliveryId}`),
    dispatch.progress(world.rider, world.deliveryId, { status: 'COLLECTED' }, NOW, `race-b-${world.deliveryId}`),
  ]);
  expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
  expect((await prisma.delivery.findUniqueOrThrow({ where: { id: world.deliveryId } })).status).toBe('COLLECTED');
});

it('does not invent a new unresolved-address exemption', async () => {
  const world = await acceptedDelivery({ unresolvedPickup: true });
  await locations.update(world.rider, point('-17.8200000', NOW), NOW);
  expect(await prisma.deliveryStopArrival.count({ where: { assignmentId: world.assignmentId } })).toBe(0);
  const collected = await confirm(world, 'COLLECTED');
  expect(collected.status).toBe('COLLECTED');
});

async function confirm(world: Awaited<ReturnType<typeof acceptedDelivery>>, status: 'COLLECTED' | 'DELIVERED') {
  return dispatch.progress(world.rider, world.deliveryId, { status }, NOW, `${status}-${world.deliveryId}`);
}

async function locate(riderProfileId: string, latitude: string, capturedAt: Date) {
  await prisma.riderLocation.upsert({
    where: { riderProfileId },
    create: { riderProfileId, latitude, longitude: '31', accuracyMetres: 8, capturedAt, updatedAt: capturedAt },
    update: { latitude, longitude: '31', accuracyMetres: 8, capturedAt, updatedAt: capturedAt },
  });
}

function point(latitude: string, capturedAt: Date) {
  return { latitude, longitude: '31', accuracyMetres: 8, capturedAt: capturedAt.getTime() };
}

async function acceptedDelivery(options: {
  unresolvedPickup?: boolean;
  rider?: { userId: string; riderProfileId: string };
  pickupLatitude?: string;
} = {}) {
  const rider = options.rider ?? await newRider();
  if (!options.rider) {
    await prisma.riderWallet.create({
      data: { riderProfileId: rider.riderProfileId, currency: 'USD', balance: '0.00', borrowingLimitOverride: '50.00' },
    });
  }
  const pickupLatitude = options.pickupLatitude ?? '-17.8';
  const delivery = await prisma.delivery.create({
    data: {
      customerId: customer.customerAccountId,
      pickupAddress: 'Pickup',
      pickupCoordinateSource: options.unresolvedPickup ? 'CUSTOMER_ENTERED' : 'DEVICE_GEOCODER',
      pickupLatitude: options.unresolvedPickup ? null : pickupLatitude,
      pickupLongitude: options.unresolvedPickup ? null : '31',
      pickupCoordinateRetrievedAt: options.unresolvedPickup ? null : NOW,
      pickupContactName: 'Sender',
      pickupContactPhone: '+263770000001',
      dropoffAddress: 'Dropoff',
      dropoffCoordinateSource: 'DEVICE_GEOCODER',
      dropoffLatitude: '-17.81',
      dropoffLongitude: '31',
      dropoffCoordinateRetrievedAt: NOW,
      parcelDescription: 'Parcel',
      parcelSize: 'SMALL',
      recipientName: 'Recipient',
      recipientPhone: '+263770000002',
      suggestedPrice: '9.00',
      distanceMeters: 1_000,
      pricingVersion: 1,
      currency: 'USD',
      serviceClass: 'EXPRESS',
      deliverBy: DEADLINE,
      status: 'CREATED',
      searchGeneration: 0,
    },
  });
  const bid = await prisma.bid.create({
    data: { deliveryId: delivery.id, riderProfileId: rider.riderProfileId, amount: '10.00', currency: 'USD', status: 'OPEN' },
  });
  const accepted = await acceptance.accept(customer, delivery.id, bid.id, `accept-${delivery.id}`, NOW);
  return {
    deliveryId: delivery.id,
    assignmentId: accepted.assignmentId,
    rider,
  };
}

async function newRider() {
  const riderUser = await riderUserRow();
  const profile = await riderProfile(riderUser.id);
  return { userId: riderUser.id, riderProfileId: profile.id };
}

async function riderUserRow() {
  return prisma.user.create({
    data: { fullName: 'Rider', phone: nextPhone(), role: UserRole.RIDER, accountStatus: 'ACTIVE', phoneVerifiedAt: NOW },
  });
}

async function riderProfile(userId: string) {
  const profile = await prisma.riderProfile.create({
    data: {
      userId, verificationStatus: 'VERIFIED', approvalStatus: 'APPROVED', availability: 'AVAILABLE',
      receivingRequests: true, licenceNumber: `LIC${nextRegistration()}`, licenceClass: '4',
      verifiedAt: NOW, reviewerId: adminId,
    },
  });
  await prisma.motorcycle.create({
    data: {
      riderProfileId: profile.id, registrationNumber: `R${nextRegistration()}`, make: 'Honda', model: 'Ace',
      colour: 'Red', verificationStatus: 'VERIFIED', isActive: true, verifiedAt: NOW, verifiedById: adminId,
    },
  });
  return profile;
}

function nextPhone() {
  phone += 1;
  return `+263${phone}`;
}

function nextRegistration() {
  registration += 1;
  return String(registration);
}

function assertDisposable(databaseUrl: string) {
  const parsed = new URL(databaseUrl);
  if (parsed.hostname !== HOST || parsed.port !== String(PORT) || parsed.pathname !== `/${DATABASE}`) {
    throw new Error('Refusing a database that is not the disposable stop arrival database');
  }
  if (/supabase|railway|rlwy|neon|pooler/i.test(databaseUrl)) {
    throw new Error('Refusing a hosted database');
  }
}

async function applyMigrations(connected: pg.Client) {
  const names = readdirSync(resolve(BACKEND, 'prisma/migrations'), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  const server = await connected.query('SHOW server_version');
  if (!String(server.rows[0]?.server_version).startsWith('17.')) {
    throw new Error('Refusing a database that is not PostgreSQL 17');
  }
  for (const name of names) {
    const sql = readFileSync(resolve(BACKEND, 'prisma/migrations', name, 'migration.sql'), 'utf8');
    const client = new pg.Client({ connectionString: DISPOSABLE_URL });
    await client.connect();
    try {
      const current = await client.query('SELECT current_database() AS database');
      if (current.rows[0]?.database !== DATABASE) {
        throw new Error('Refusing to migrate a database that is not the disposable stop arrival database');
      }
      await client.query('BEGIN');
      for (const statement of sqlStatements(sql)) await client.query(statement);
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      const caught = error as { code?: string; message?: string };
      throw new Error(`${name} failed (${caught.code ?? 'unknown'}): ${caught.message ?? ''}`);
    } finally {
      await client.end();
    }
  }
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
      const statement = current.trim();
      if (statement) statements.push(statement);
      current = '';
      continue;
    }
    current += sql[index];
  }
  const statement = current.trim();
  if (statement) statements.push(statement);
  return statements;
}

async function waitForPostgres() {
  let lastError: unknown;
  for (let attempt = 0; attempt < 60; attempt += 1) {
    const client = new pg.Client({ connectionString: DISPOSABLE_URL, connectionTimeoutMillis: 1000 });
    try {
      await client.connect();
      await client.query('SELECT 1');
      return client;
    } catch (error) {
      lastError = error;
      await client.end().catch(() => undefined);
      await delay(500);
    }
  }
  throw lastError;
}

function delay(milliseconds: number) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}
