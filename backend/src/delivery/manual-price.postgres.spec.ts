import { execFile } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { promisify } from 'node:util';
import pg from 'pg';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { ConflictException } from '@nestjs/common';
import { UserRole } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { BidAcceptanceService } from './bid-acceptance.service.js';
import { BidService } from './bid.service.js';
import { commissionCents } from './commission-calculator.js';
import { DeliveryService } from './delivery.service.js';
import { deliveriesInsideDispatchRadius } from './dispatch-eligibility.js';
import { scanDispatchOpportunities } from './dispatch-scan.js';
import { MANUAL_PRICE_CAPABILITY } from './manual-price.js';
import { restartV2Search } from './v2-search.js';

const exec = promisify(execFile);
const require = createRequire(import.meta.url);
const PRISMA_CLI = require.resolve('prisma/build/index.js');
const HOST = '127.0.0.1';
const PORT = 54379;
const DATABASE = 'manual_price_m2';
const CONTAINER = 'riders-m2-manual-price-pg';
const DISPOSABLE_URL = `postgresql://postgres:postgres@${HOST}:${PORT}/${DATABASE}`;
const NOW = new Date('2026-12-07T12:00:00.000Z');

let prisma: PrismaService;
let customer: { userId: string; role: typeof UserRole.CUSTOMER; customerAccountId: string };
let other: { userId: string; role: typeof UserRole.CUSTOMER; customerAccountId: string };
let adminId = '';
let phone = 791200100;
let registration = 2000;
const previousDatabaseUrl = process.env.DATABASE_URL;
const previousFlag = process.env.V2_MARKETPLACE_ENABLED;
const previousManual = process.env.MANUAL_PRICE_BOOKINGS_ENABLED;
const previousSsl = process.env.DATABASE_SSL_CA;

beforeAll(async () => {
  if (/supabase|railway|pooler/i.test(DISPOSABLE_URL)) throw new Error('Refusing a hosted database');
  await exec('docker', ['rm', '-f', CONTAINER], { windowsHide: true }).catch(() => undefined);
  await exec('docker', [
    'run', '-d', '--name', CONTAINER,
    '--publish', `${HOST}:${PORT}:5432`,
    '--env', 'POSTGRES_PASSWORD=postgres',
    '--env', `POSTGRES_DB=${DATABASE}`,
    'postgis/postgis:17-3.5',
  ], { windowsHide: true, maxBuffer: 20 * 1024 * 1024 });
  const observer = await waitForPostgres();
  await observer.end();
  process.env.DATABASE_URL = DISPOSABLE_URL;
  delete process.env.DATABASE_SSL_CA;
  process.env.V2_MARKETPLACE_ENABLED = 'true';
  process.env.MANUAL_PRICE_BOOKINGS_ENABLED = 'true';
  await applyMigrations();
  prisma = new PrismaService();
  await prisma.$connect();
  const admin = await prisma.user.create({
    data: { fullName: 'Admin', phone: nextPhone(), role: UserRole.ADMIN, accountStatus: 'ACTIVE', phoneVerifiedAt: NOW },
  });
  adminId = admin.id;
  customer = await customerAccount('Owner');
  other = await customerAccount('Other');
  if (!await prisma.walletConfig.findFirst({ where: { currency: 'USD', isActive: true } })) {
    await prisma.walletConfig.create({
      data: { configVersion: 100, currency: 'USD', welcomeBonus: '0.00', defaultBorrowingLimit: '50.00', platformFee: '1.50', isActive: true, createdById: admin.id },
    });
  }
  const activeRate = await prisma.v2CommissionRate.findFirst({ where: { isActive: true } });
  if (activeRate?.basisPoints !== 1000) {
    if (activeRate) await prisma.v2CommissionRate.update({ where: { id: activeRate.id }, data: { isActive: false } });
    const highest = await prisma.v2CommissionRate.findFirst({ orderBy: { rateVersion: 'desc' } });
    await prisma.v2CommissionRate.create({
      data: { rateVersion: (highest?.rateVersion ?? 0) + 1, basisPoints: 1000, isActive: true, createdById: admin.id },
    });
  }
  await prisma.deliveryPricingConfig.updateMany({ where: { serviceClass: 'EXPRESS', isActive: true }, data: { isActive: false } });
  const highestPrice = await prisma.deliveryPricingConfig.findFirst({ orderBy: { pricingVersion: 'desc' } });
  await prisma.deliveryPricingConfig.create({
    data: {
      pricingVersion: (highestPrice?.pricingVersion ?? 0) + 1,
      pricingModel: 'BASE_PLUS_PER_KILOMETRE', serviceClass: 'EXPRESS', currency: 'USD',
      baseFee: '2.00', pricePerKilometre: '0.80', minimumTripMetres: 0, maximumTripMetres: 100_000,
      isActive: true, createdById: admin.id,
    },
  });
}, 300_000);

afterAll(async () => {
  await prisma?.$disconnect().catch(() => undefined);
  await exec('docker', ['rm', '-f', CONTAINER], { windowsHide: true }).catch(() => undefined);
  restore('DATABASE_URL', previousDatabaseUrl);
  restore('V2_MARKETPLACE_ENABLED', previousFlag);
  restore('MANUAL_PRICE_BOOKINGS_ENABLED', previousManual);
  restore('DATABASE_SSL_CA', previousSsl);
}, 60_000);

it('keeps a resolved booking on the road tariff and the existing search', async () => {
  let calls = 0;
  const service = new DeliveryService(prisma, { metres: async () => { calls += 1; return 1_500; } }, () => NOW);
  const created = await service.create(customer, body(), 'resolved-booking');
  expect(calls).toBe(1);
  expect(created).toMatchObject({ distanceMeters: 1_500, suggestedPrice: '3.00', customerOffer: '4.50' });
  const stored = await prisma.delivery.findUniqueOrThrow({ where: { id: created.id } });
  expect(stored.searchStartedAt).toEqual(NOW);
  expect(stored.pricingVersion).not.toBeNull();
  expect(stored.dispatchLatitude).toBeNull();
  expect(stored.pickupLatitude?.toFixed(4)).toBe('-17.8292');
});

it('stores a manual-price booking without a distance, a suggested price, or a zero', async () => {
  let calls = 0;
  const service = new DeliveryService(prisma, { metres: async () => { calls += 1; return 1_500; } }, () => NOW);
  const dropoff = await service.create(customer, body({ dropoff: unresolved('Blue gate, Damrak') }), 'manual-dropoff');
  const pickup = await service.create(customer, body({ pickup: unresolved('House 12, Mufakose') }), 'manual-pickup');
  const both = await service.create(customer, body({
    pickup: unresolved('House 14, Mufakose'),
    dropoff: unresolved('Blue gate, Amsterdam'),
  }), 'manual-both');
  expect(calls).toBe(0);
  for (const created of [dropoff, pickup, both]) {
    expect(created.distanceMeters).toBeNull();
    expect(created.suggestedPrice).toBeNull();
    expect(created.pricingVersion).toBeNull();
    expect(created.customerOffer).toBe('4.50');
    expect(JSON.stringify(created)).not.toContain('"distanceMeters":0');
  }
  const dropoffRow = await prisma.delivery.findUniqueOrThrow({ where: { id: dropoff.id } });
  expect(dropoffRow.dropoffAddress).toBe('Blue gate, Damrak');
  expect(dropoffRow.dropoffLandmark).toBe('Opposite the shop');
  expect(dropoffRow.dropoffCoordinateSource).toBe('CUSTOMER_ENTERED');
  expect(dropoffRow.searchStartedAt).toEqual(NOW);
  expect(dropoffRow.pickupLatitude).not.toBeNull();
  const pickupRow = await prisma.delivery.findUniqueOrThrow({ where: { id: pickup.id } });
  expect(pickupRow.pickupAddress).toBe('House 12, Mufakose');
  expect(pickupRow.pickupLandmark).toBe('Opposite the shop');
  expect(pickupRow.searchStartedAt).toBeNull();
  expect(pickupRow.pickupLatitude).toBeNull();
  expect(pickupRow.dispatchLatitude).toBeNull();
  const bothRow = await prisma.delivery.findUniqueOrThrow({ where: { id: both.id } });
  expect(bothRow.searchStartedAt).toBeNull();
  expect(bothRow.dropoffLatitude).toBeNull();
});

it('rejects a manual booking when the flag is disabled and keeps the existing row', async () => {
  const legacy = await prisma.delivery.create({
    data: {
      customerId: customer.customerAccountId,
      pickupAddress: '12 Samora Machel Avenue',
      pickupCoordinateSource: 'UNREVIEWED',
      pickupContactName: 'Tendai Moyo',
      pickupContactPhone: '+263771234567',
      dropoffAddress: '4 Jason Moyo Avenue',
      dropoffCoordinateSource: 'UNREVIEWED',
      parcelDescription: 'Documents',
      parcelSize: 'SMALL',
      recipientName: 'Rudo Ncube',
      recipientPhone: '+263777654321',
      suggestedPrice: '3.20',
      distanceMeters: 1_500,
      pricingVersion: 1,
      customerOffer: '4.00',
    },
  });
  const stored = await prisma.delivery.findUniqueOrThrow({ where: { id: legacy.id } });
  expect(stored.distanceMeters).toBe(1_500);
  expect(stored.suggestedPrice?.toFixed(2)).toBe('3.20');
  expect(stored.dispatchAreaLabel).toBeNull();
  process.env.MANUAL_PRICE_BOOKINGS_ENABLED = 'false';
  try {
    const service = new DeliveryService(prisma, { metres: async () => 1_500 }, () => NOW);
    await expect(service.create(customer, body({ dropoff: unresolved('Somewhere new') }), 'flag-off')).rejects.toThrow(
      'Manual-price bookings are not available',
    );
    expect(await prisma.delivery.count({ where: { createIdempotencyKey: 'flag-off' } })).toBe(0);
  } finally {
    process.env.MANUAL_PRICE_BOOKINGS_ENABLED = 'true';
  }
});

it('rejects an invalid offer and does not let a resolved booking skip the tariff', async () => {
  const service = new DeliveryService(prisma, { metres: async () => 9_999_999 }, () => NOW);
  await expect(service.create(customer, body({ offeredPrice: '0.00' }), 'zero-offer')).rejects.toThrow('Enter an offered price');
  await expect(service.create(customer, body({ offeredPrice: '1000.01' }), 'large-offer')).rejects.toThrow('1000.00 or less');
  await expect(service.create(customer, body(), 'too-far')).rejects.toThrow();
  expect(await prisma.delivery.count({ where: { createIdempotencyKey: 'too-far' } })).toBe(0);
});

it('blocks a repeated unresolved address and still separates different text and customers', async () => {
  const service = new DeliveryService(prisma, { metres: async () => 1_500 }, () => NOW);
  const first = await service.create(customer, body({
    pickup: unresolved('Stand 4, Kuwadzana'),
    dropoff: unresolved('Shop 2, Kuwadzana'),
  }), 'cooldown-first');
  await prisma.$executeRaw`
    UPDATE "deliveries"
    SET "offer_response_expires_at" = clock_timestamp() - interval '1 minute'
    WHERE "id" = ${first.id}::uuid
  `;
  await expect(service.create(customer, body({
    pickup: unresolved('  stand   4, kuwadzana '),
    dropoff: unresolved('Shop 2, Kuwadzana'),
  }), 'cooldown-same')).rejects.toBeInstanceOf(ConflictException);
  const different = await service.create(customer, body({
    pickup: unresolved('Stand 9, Kuwadzana'),
    dropoff: unresolved('Shop 2, Kuwadzana'),
  }), 'cooldown-different');
  const foreign = await service.create(other, body({
    pickup: unresolved('Stand 4, Kuwadzana'),
    dropoff: unresolved('Shop 2, Kuwadzana'),
  }), 'cooldown-other');
  expect(different.id).not.toBe(first.id);
  expect(foreign.id).not.toBe(first.id);
});

it('replays the same manual request and rejects a changed body on the same key', async () => {
  const service = new DeliveryService(prisma, { metres: async () => 1_500 }, () => NOW);
  const created = await service.create(customer, body({ dropoff: unresolved('Gate 3, Avondale') }), 'idem-manual');
  const replayed = await service.create(customer, body({ dropoff: unresolved('Gate 3, Avondale') }), 'idem-manual');
  expect(replayed.id).toBe(created.id);
  await expect(service.create(customer, body({
    dropoff: unresolved('Gate 3, Avondale'),
    offeredPrice: '8.00',
  }), 'idem-manual')).rejects.toThrow('This idempotency key was already used');
  expect(await prisma.delivery.count({ where: { createIdempotencyKey: 'idem-manual' } })).toBe(1);
});

it('does not dispatch an unresolved pickup until a separate area is confirmed, and does not notify older riders', async () => {
  const service = new DeliveryService(prisma, { metres: async () => 1_500 }, () => NOW);
  const created = await service.create(customer, body({ pickup: unresolved('Corner plot, Mufakose') }), 'dispatch-hold');
  const rider = await createRider();
  await prisma.riderWallet.create({
    data: { riderProfileId: rider.riderProfileId, currency: 'USD', balance: '0.00', borrowingLimitOverride: '50.00' },
  });
  await prisma.$executeRaw`
    INSERT INTO "rider_locations" ("rider_profile_id", "latitude", "longitude", "position", "updated_at")
    VALUES (
      ${rider.riderProfileId}::uuid,
      -17.8292000,
      31.0522000,
      ST_SetSRID(ST_MakePoint(31.0522000, -17.8292000), 4326)::geography,
      ${NOW}
    )
  `;
  const held = await prisma.delivery.findUniqueOrThrow({ where: { id: created.id } });
  expect(held.searchStartedAt).toBeNull();
  expect(await deliveriesInsideDispatchRadius(prisma, rider.riderProfileId, [created.id], NOW)).toEqual(new Set());
  await prisma.$transaction((tx) => scanDispatchOpportunities(tx, NOW));
  expect(await prisma.v2OutboxEvent.count({ where: { deliveryId: created.id } })).toBe(0);
  const bids = new BidService(prisma);
  expect((await bids.listOpenRequests(rider, NOW)).map((row) => row.id)).not.toContain(created.id);
  await prisma.delivery.update({
    where: { id: created.id },
    data: { dispatchLatitude: '-17.8292000', dispatchLongitude: '31.0522000', dispatchAreaLabel: 'Mufakose' },
  });
  const opened = await prisma.$transaction((tx) => restartV2Search(tx, {
    id: held.id,
    status: held.status,
    serviceClass: 'EXPRESS',
    searchGeneration: 0,
    searchStartedAt: null,
    deliverBy: held.deliverBy,
    pickupLatitude: null,
    pickupLongitude: null,
    dispatchLatitude: '-17.8292000',
    dispatchLongitude: '31.0522000',
    dispatchAreaLabel: 'Mufakose',
  }, customer.userId, NOW));
  expect(opened.status).toBe('CREATED');
  const searching = await prisma.delivery.findUniqueOrThrow({ where: { id: created.id } });
  expect(searching.pickupLatitude).toBeNull();
  expect(searching.dispatchAreaLabel).toBe('Mufakose');
  expect(searching.searchStartedAt).toEqual(NOW);
  expect([...(await deliveriesInsideDispatchRadius(prisma, rider.riderProfileId, [created.id], NOW))]).toEqual([created.id]);
  expect((await bids.listOpenRequests(rider, NOW)).map((row) => row.id)).not.toContain(created.id);
  const visible = await bids.listOpenRequests(rider, NOW, new Set([MANUAL_PRICE_CAPABILITY]));
  expect(visible.map((row) => row.id)).toContain(created.id);
  const shown = visible.find((row) => row.id === created.id);
  expect(shown?.distanceMeters).toBeNull();
  expect(shown?.suggestedPrice).toBeNull();
  expect(shown?.offeredPrice).toBe('4.50');
  expect(shown?.pickupLatitude).toBeNull();
  expect(await prisma.v2OutboxEvent.count({ where: { deliveryId: created.id } })).toBe(0);
  await expect(bids.submit(rider, { deliveryId: created.id, amountCents: 1_200, currency: 'USD' }, 'old-rider-bid', NOW))
    .rejects.toThrow('This request is no longer available');
  const counter = await bids.submit(
    rider,
    { deliveryId: created.id, amountCents: 1_200, currency: 'USD' },
    'capable-counter',
    NOW,
    new Set([MANUAL_PRICE_CAPABILITY]),
  );
  expect(counter.amount).toBe('12.00');
  const acceptance = new BidAcceptanceService(prisma);
  const accepted = await acceptance.accept(customer, created.id, counter.id, 'accept-manual', NOW);
  expect(accepted.reserved).toBe(true);
  const agreed = await prisma.delivery.findUniqueOrThrow({ where: { id: created.id } });
  const assignment = await prisma.deliveryAssignment.findFirstOrThrow({ where: { deliveryId: created.id, status: 'ACCEPTED' } });
  expect(agreed.price?.toFixed(2)).toBe('12.00');
  expect(agreed.distanceMeters).toBeNull();
  expect(agreed.suggestedPrice).toBeNull();
  expect(assignment.acceptedCommissionAmount?.toFixed(2)).toBe((commissionCents(1_200, 1_000) / 100).toFixed(2));
  expect(assignment.acceptedBidAmount?.toFixed(2)).toBe('12.00');
});

async function applyMigrations(): Promise<void> {
  const root = new URL('../../prisma/migrations/', import.meta.url);
  const names = readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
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
  const deadline = Date.now() + 90_000;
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
  throw last instanceof Error ? last : new Error('Postgres did not start');
}

function restore(name: string, value: string | undefined) {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

function nextPhone(): string {
  phone += 1;
  return `+263${phone}`;
}

async function customerAccount(name: string) {
  const user = await prisma.user.create({
    data: { fullName: name, phone: nextPhone(), role: UserRole.CUSTOMER, accountStatus: 'ACTIVE', phoneVerifiedAt: NOW },
  });
  const account = await prisma.customerAccount.create({
    data: { userId: user.id, kind: 'INDIVIDUAL', name, address: 'Harare' },
  });
  return { userId: user.id, role: UserRole.CUSTOMER, customerAccountId: account.id };
}

async function createRider() {
  registration += 1;
  const user = await prisma.user.create({
    data: { fullName: 'Rider', phone: nextPhone(), role: UserRole.RIDER, accountStatus: 'ACTIVE', phoneVerifiedAt: NOW },
  });
  const profile = await prisma.riderProfile.create({
    data: {
      userId: user.id,
      verificationStatus: 'VERIFIED',
      approvalStatus: 'APPROVED',
      availability: 'AVAILABLE',
      receivingRequests: true,
      licenceNumber: `LIC${registration}`,
      licenceClass: '4',
      verifiedAt: NOW,
      reviewerId: adminId,
    },
  });
  await prisma.motorcycle.create({
    data: {
      riderProfileId: profile.id,
      registrationNumber: `M2${registration}`,
      make: 'Honda',
      model: 'Ace',
      colour: 'Red',
      verificationStatus: 'VERIFIED',
      isActive: true,
      verifiedAt: NOW,
      verifiedById: adminId,
    },
  });
  return { userId: user.id, riderProfileId: profile.id };
}

function body(overrides: Record<string, unknown> = {}) {
  return {
    currency: 'USD',
    offeredPrice: '4.50',
    serviceClass: 'EXPRESS',
    paymentMethod: 'CASH',
    pickup: resolved('12 Samora Machel Avenue', 'place-pickup', -17.8292, 31.0522),
    dropoff: resolved('4 Jason Moyo Avenue', 'place-drop', -17.7833, 31.0531),
    parcel: { description: 'Documents', size: 'SMALL' },
    ...overrides,
  };
}

function resolved(address: string, placeId: string, latitude: number, longitude: number) {
  return {
    latitude,
    longitude,
    address,
    placeId,
    coordinateSource: 'GOOGLE_PLACES',
    landmark: 'Opposite the shop',
    contactName: 'Tendai Moyo',
    contactPhone: '0771234567',
  };
}

function unresolved(address: string) {
  return {
    latitude: null,
    longitude: null,
    address,
    placeId: null,
    coordinateSource: 'CUSTOMER_ENTERED',
    landmark: 'Opposite the shop',
    contactName: 'Rudo Ncube',
    contactPhone: '0777654321',
  };
}
