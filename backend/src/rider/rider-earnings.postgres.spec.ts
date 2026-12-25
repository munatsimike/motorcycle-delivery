import { execFile } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { promisify } from 'node:util';
import pg from 'pg';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { UserRole, WalletActorType, WalletEntryType } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { BidAcceptanceService } from '../delivery/bid-acceptance.service.js';
import { DispatchService } from '../delivery/dispatch.service.js';
import { RiderLocationService } from './rider-location.service.js';
import { ensureRiderLocationPosition } from '../delivery/rider-position-test-db.js';
import { issuePromotionalCredit } from './promotional-credit.js';
import { RiderEarningsService } from './rider-earnings.service.js';

const exec = promisify(execFile);
const HOST = '127.0.0.1';
const PORT = 54552;
const DATABASE = 'rider_earnings';
const CONTAINER = 'riders-earnings-pg';
const DISPOSABLE_URL = `postgresql://postgres:postgres@${HOST}:${PORT}/${DATABASE}`;
const BACKEND = resolve(import.meta.dirname, '../..');
const NOW = new Date('2026-12-25T08:00:00.000Z');
const DEADLINE = new Date('2026-12-25T18:00:00.000Z');

let prisma: PrismaService;
let acceptance: BidAcceptanceService;
let dispatch: DispatchService;
let locations: RiderLocationService;
let earnings: RiderEarningsService;
let customer: { userId: string; role: typeof UserRole.CUSTOMER; customerAccountId: string };
let adminId = '';
let phone = 772250000;
let registration = 9000;
const previousDatabaseUrl = process.env.DATABASE_URL;
const previousFlag = process.env.V2_MARKETPLACE_ENABLED;
const previousSsl = process.env.DATABASE_SSL_CA;
const previousZig = process.env.RIDER_ZWG_OFFERS_ENABLED;

beforeAll(async () => {
  process.env.RIDER_ZWG_OFFERS_ENABLED = 'true';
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
  earnings = new RiderEarningsService(prisma);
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
  if (previousZig === undefined) delete process.env.RIDER_ZWG_OFFERS_ENABLED;
  else process.env.RIDER_ZWG_OFFERS_ENABLED = previousZig;
}, 60_000);

it('counts a completed USD delivery from snapshotted price and commission', async () => {
  const world = await completeDelivery({ currency: 'USD', amount: '10.00', at: NOW });
  const report = await earnings.read(world.riderProfileId, { period: 'today' }, NOW);
  expect(report.paymentVerified).toBe(false);
  expect(usd(report)).toMatchObject({
    completedDeliveries: 1,
    gross: '10.00',
    platformFees: '1.00',
    promotionalCredits: '0.00',
    net: '9.00',
  });
  expect(zig(report).completedDeliveries).toBe(0);
});

it('applies promotional credit toward the platform fee and raises net earnings', async () => {
  const rider = await createRider();
  await issuePromo(rider.riderProfileId, 40);
  const world = await completeDelivery({ rider, currency: 'USD', amount: '10.00', at: NOW });
  const reservation = await prisma.walletFeeReservation.findFirstOrThrow({ where: { assignmentId: world.assignmentId } });
  expect(reservation.promotionalAmount.toFixed(2)).toBe('0.40');
  expect(usd(await earnings.read(rider.riderProfileId, { period: 'today' }, NOW))).toMatchObject({
    completedDeliveries: 1,
    gross: '10.00',
    platformFees: '1.00',
    promotionalCredits: '0.40',
    effectivePlatformCharges: '0.60',
    net: '9.40',
  });
});

it('keeps a rider USD and ZiG completed deliveries in separate totals', async () => {
  const rider = await createRider();
  await completeDelivery({ rider, currency: 'USD', amount: '10.00', at: NOW });
  await completeDelivery({ rider, currency: 'ZWG', amount: '20.00', at: new Date(NOW.getTime() + 5_000) });
  const report = await earnings.read(rider.riderProfileId, { period: 'today' }, NOW);
  expect(usd(report)).toMatchObject({ completedDeliveries: 1, gross: '10.00', platformFees: '1.00', net: '9.00' });
  expect(zig(report)).toMatchObject({ completedDeliveries: 1, gross: '20.00', platformFees: '2.00', net: '18.00' });
});

it('keeps ZiG earnings separate and allocates a converted promotional fee in ZiG', async () => {
  const rider = await createRider({ usd: '0.00', zig: '0.00' });
  await issuePromo(rider.riderProfileId, 500);
  await completeDelivery({ rider, currency: 'ZWG', amount: '10.00', at: NOW });
  const report = await earnings.read(rider.riderProfileId, { period: 'today' }, NOW);
  expect(usd(report).completedDeliveries).toBe(0);
  expect(zig(report)).toMatchObject({
    completedDeliveries: 1,
    gross: '10.00',
    platformFees: '1.00',
    promotionalCredits: '1.00',
    net: '10.00',
  });
});

it('excludes cancelled and incomplete deliveries and does not leak another rider', async () => {
  const owner = await createRider();
  const other = await createRider();
  const live = await acceptedDelivery({ rider: owner, currency: 'USD', amount: '10.00' });
  expect(usd(await earnings.read(owner.riderProfileId, { period: 'today' }, NOW)).completedDeliveries).toBe(0);
  await dispatch.cancelBeforePickup(owner, live.assignmentId, `cancel-${live.assignmentId}`, { reason: 'WRONG_ADDRESS' }, NOW);
  await completeDelivery({ rider: other, currency: 'USD', amount: '15.00', at: NOW });
  expect(usd(await earnings.read(owner.riderProfileId, { period: 'today' }, NOW)).completedDeliveries).toBe(0);
  expect(usd(await earnings.read(other.riderProfileId, { period: 'today' }, NOW)).gross).toBe('15.00');
});

it('uses Harare completion time and keeps historical snapshots after later rate changes', async () => {
  const lateThursday = new Date('2026-12-24T21:30:00.000Z');
  const rider = await createRider({}, lateThursday);
  await completeDelivery({ rider, currency: 'USD', amount: '10.00', at: lateThursday });
  expect(usd(await earnings.read(rider.riderProfileId, { period: 'today' }, NOW)).completedDeliveries).toBe(0);
  expect(usd(await earnings.read(rider.riderProfileId, { period: 'week' }, NOW)).completedDeliveries).toBe(1);

  await prisma.v2CommissionRate.updateMany({ data: { isActive: false } });
  await prisma.v2CommissionRate.create({
    data: { rateVersion: 2, basisPoints: 2_500, isActive: true, createdById: adminId },
  });
  await prisma.exchangeRate.updateMany({ data: { isActive: false } });
  await prisma.exchangeRate.create({
    data: { rateVersion: 2, zigPerUsd: '40.0000', isActive: true, createdById: adminId },
  });
  try {
    expect(usd(await earnings.read(rider.riderProfileId, { period: 'week' }, NOW))).toMatchObject({
      gross: '10.00',
      platformFees: '1.00',
      net: '9.00',
    });
  } finally {
    await prisma.v2CommissionRate.updateMany({ data: { isActive: false } });
    await prisma.v2CommissionRate.update({ where: { rateVersion: 1 }, data: { isActive: true } });
    await prisma.exchangeRate.updateMany({ data: { isActive: false } });
    await prisma.exchangeRate.update({ where: { rateVersion: 1 }, data: { isActive: true } });
  }
});

it('does not double-count a replayed delivery confirmation', async () => {
  const world = await completeDelivery({ currency: 'USD', amount: '10.00', at: NOW });
  await dispatch.progress(world.rider, world.deliveryId, { status: 'DELIVERED' }, NOW, `deliver-${world.deliveryId}`);
  expect(usd(await earnings.read(world.riderProfileId, { period: 'today' }, NOW)).completedDeliveries).toBe(1);
});

function usd(report: Awaited<ReturnType<RiderEarningsService['read']>>) {
  return report.currencies.find((row) => row.currency === 'USD')!;
}

function zig(report: Awaited<ReturnType<RiderEarningsService['read']>>) {
  return report.currencies.find((row) => row.currency === 'ZWG')!;
}

async function completeDelivery(options: {
  rider?: { userId: string; riderProfileId: string };
  currency: 'USD' | 'ZWG';
  amount: string;
  at: Date;
}) {
  const world = await acceptedDelivery(options);
  await locations.update(world.rider, point('-17.8292000', '31.0522000', options.at), options.at);
  await dispatch.progress(world.rider, world.deliveryId, { status: 'COLLECTED' }, options.at, `collect-${world.deliveryId}`);
  const dropoffAt = new Date(options.at.getTime() + 1_000);
  await locations.update(world.rider, point('-17.8210000', '31.0400000', dropoffAt), dropoffAt);
  await dispatch.progress(world.rider, world.deliveryId, { status: 'DELIVERED' }, dropoffAt, `deliver-${world.deliveryId}`);
  return world;
}

async function acceptedDelivery(options: {
  rider?: { userId: string; riderProfileId: string };
  currency: 'USD' | 'ZWG';
  amount: string;
}) {
  const rider = options.rider ?? await createRider();
  const at = NOW;
  const delivery = await prisma.delivery.create({
    data: {
      customerId: customer.customerAccountId,
      pickupAddress: 'Pickup',
      pickupCoordinateSource: 'DEVICE_GEOCODER',
      pickupLatitude: '-17.8292000',
      pickupLongitude: '31.0522000',
      pickupCoordinateRetrievedAt: at,
      pickupContactName: 'Sender',
      pickupContactPhone: '+263770000001',
      dropoffAddress: 'Dropoff',
      dropoffCoordinateSource: 'DEVICE_GEOCODER',
      dropoffLatitude: '-17.8210000',
      dropoffLongitude: '31.0400000',
      dropoffCoordinateRetrievedAt: at,
      parcelDescription: 'Parcel',
      parcelSize: 'SMALL',
      recipientName: 'Recipient',
      recipientPhone: '+263770000002',
      suggestedPrice: '9.00',
      distanceMeters: 1_000,
      pricingVersion: 1,
      currency: options.currency,
      serviceClass: 'EXPRESS',
      deliverBy: DEADLINE,
      status: 'CREATED',
      searchGeneration: 0,
    },
  });
  const bid = await prisma.bid.create({
    data: {
      deliveryId: delivery.id,
      riderProfileId: rider.riderProfileId,
      amount: options.amount,
      currency: options.currency,
      status: 'OPEN',
    },
  });
  const accepted = await acceptance.accept(customer, delivery.id, bid.id, `accept-${delivery.id}`, NOW);
  return {
    deliveryId: delivery.id,
    assignmentId: accepted.assignmentId,
    rider,
    riderProfileId: rider.riderProfileId,
  };
}

async function createRider(balances: { usd?: string; zig?: string } = {}, at = NOW) {
  const usdBalance = balances.usd ?? '20.00';
  const zigBalance = balances.zig ?? '20.00';
  const user = await prisma.user.create({
    data: { fullName: 'Rider', phone: nextPhone(), role: UserRole.RIDER, accountStatus: 'ACTIVE', phoneVerifiedAt: NOW },
  });
  const profile = await prisma.riderProfile.create({
    data: {
      userId: user.id, verificationStatus: 'VERIFIED', approvalStatus: 'APPROVED', availability: 'AVAILABLE',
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
  const usd = await prisma.riderWallet.create({
    data: { riderProfileId: profile.id, currency: 'USD', balance: usdBalance, borrowingLimitOverride: '50.00' },
  });
  const zig = await prisma.riderWallet.create({
    data: { riderProfileId: profile.id, currency: 'ZWG', balance: zigBalance, welcomeBonusAwardedAt: NOW },
  });
  await openingEntry(usd.id, 'USD', usdBalance);
  await openingEntry(zig.id, 'ZWG', zigBalance);
  await prisma.riderLocation.create({
    data: {
      riderProfileId: profile.id, latitude: '-17.8292000', longitude: '31.0522000',
      accuracyMetres: 8, capturedAt: at, updatedAt: at,
    },
  });
  return { userId: user.id, riderProfileId: profile.id };
}

async function issuePromo(riderProfileId: string, amountCents: number) {
  const wallet = await prisma.riderWallet.findUniqueOrThrow({
    where: { riderProfileId_currency: { riderProfileId, currency: 'USD' } },
  });
  await prisma.$transaction((tx) => issuePromotionalCredit(tx, wallet, {
    riderProfileId,
    entryType: WalletEntryType.PROMOTIONAL_CREDIT,
    amountCents,
    idempotencyKey: `promo-${riderProfileId}-${amountCents}`,
    reason: 'Earnings test credit',
    actorType: WalletActorType.ADMIN,
    actorId: adminId,
    now: NOW,
    configVersion: 1,
  }));
}

async function openingEntry(walletId: string, currency: 'USD' | 'ZWG', amount: string) {
  if (amount === '0.00') return;
  await prisma.riderWalletEntry.create({
    data: {
      riderWalletId: walletId, entryType: 'ADJUSTMENT', amount, balanceAfter: amount, currency,
      configVersion: 1, idempotencyKey: `opening-${walletId}`, payloadHash: 'a'.repeat(64),
      reason: 'Opening test balance', actorType: 'ADMIN', actorId: adminId,
    },
  });
}

function point(latitude: string, longitude: string, capturedAt: Date) {
  return { latitude, longitude, accuracyMetres: 8, capturedAt: capturedAt.getTime() };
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
    throw new Error('Refusing a database that is not the disposable rider earnings database');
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
        throw new Error('Refusing to migrate a database that is not the disposable rider earnings database');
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
