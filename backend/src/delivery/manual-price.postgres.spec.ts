import { execFile } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { promisify } from 'node:util';
import pg from 'pg';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { ConflictException } from '@nestjs/common';
import { DeliveryStatus, UserRole } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { BidAcceptanceService } from './bid-acceptance.service.js';
import { BidService } from './bid.service.js';
import { commissionCents } from './commission-calculator.js';
import { PrismaRetentionStore } from './coordinate-retention.service.js';
import { runRetention } from './coordinate-retention.js';
import { DispatchService } from './dispatch.service.js';
import { DeliveryService } from './delivery.service.js';
import { confirmDispatchArea, type DispatchAreaInput, type DispatchAreaPlace } from './dispatch-area.js';
import { deliveriesInsideDispatchRadius } from './dispatch-eligibility.js';
import { scanDispatchOpportunities } from './dispatch-scan.js';
import { MANUAL_PRICE_CAPABILITY, riderOpportunityDeviceWhere } from './manual-price.js';
import { signedCentsFromDecimal } from '../rider/wallet-money.js';
import { OUTSIDE_SERVICE_AREA } from './service-area.js';
import { restartV2Search } from './v2-search.js';

const exec = promisify(execFile);
const HOST = '127.0.0.1';
const PORT = 54379;
const DATABASE = 'manual_price_m2';
const CONTAINER = 'riders-m2-manual-price-pg';
const DISPOSABLE_URL = `postgresql://postgres:postgres@${HOST}:${PORT}/${DATABASE}`;
const NOW = new Date('2026-12-07T12:00:00.000Z');
const LEGACY_EXACT_ID = '00000000-0000-7000-8000-00000000e102';
const LEGACY_MANUAL_ID = '00000000-0000-7000-8000-00000000e103';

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
const previousArea = process.env.SERVICE_AREA;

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
  delete process.env.SERVICE_AREA;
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
  restore('SERVICE_AREA', previousArea);
}, 60_000);

it('preserves exact pricing and legacy pickup dispatch areas across the estimate migration', async () => {
  const prior = await prisma.delivery.findMany({
    where: { id: { in: [LEGACY_EXACT_ID, LEGACY_MANUAL_ID] } },
    orderBy: { id: 'asc' },
  });
  expect(prior).toHaveLength(2);
  const [exact, manual] = prior;
  expect(exact).toMatchObject({
    pickupAddress: 'Exact historical pickup',
    dropoffAddress: 'Historical drop-off',
    distanceMeters: 1200,
    pricingVersion: 7,
    pickupLandmark: 'Blue gate',
    dropoffInstructions: 'Ring bell',
  });
  expect(exact?.suggestedPrice?.toFixed(2)).toBe('5.00');
  expect(exact?.pickupLatitude?.toFixed(2)).toBe('-17.82');
  expect(manual?.pickupLatitude).toBeNull();
  expect(manual?.dispatchLatitude?.toFixed(2)).toBe('-17.88');
  expect(manual?.dispatchAreaLabel).toBe('Mufakose');
  for (const previous of prior) {
    expect(previous).toMatchObject({
      estimatedDistanceMeters: null, estimatedSuggestedPrice: null, estimatedPricingVersion: null,
      dispatchAreaPlaceId: null, dispatchAreaRetrievedAt: null, dropoffAreaLatitude: null,
    });
  }
});

it('carries an estimate through capable-rider bidding and delivery while charging commission on the bid', async () => {
  const service = bookings();
  const created = await service.create(customer, body({
    pickup: unresolved('Estimate lifecycle pickup'),
    dispatchArea: mufakoseArea(),
    dropoff: unresolved('Estimate lifecycle drop-off'),
    dropoffArea: amsterdamArea(),
    estimateRequested: true,
  }), 'estimate-lifecycle');
  const rider = await fundedRider();
  await locate(rider.riderProfileId, -17.883, 30.99, NOW);
  const capabilities = new Set([MANUAL_PRICE_CAPABILITY]);
  const bids = new BidService(prisma);
  expect((await bids.listOpenRequests(rider, NOW)).map(row => row.id)).not.toContain(created.id);
  const visible = (await bids.listOpenRequests(rider, NOW, capabilities)).find(row => row.id === created.id);
  expect(visible).toMatchObject({ estimate: created.estimate, offeredPrice: '4.50', suggestedPrice: null, distanceMeters: null });
  const bid = await bids.submit(rider, { deliveryId: created.id, amountCents: 1_200, currency: 'USD' }, 'estimate-lifecycle-bid', NOW, capabilities);
  const accepted = await new BidAcceptanceService(prisma).accept(customer, created.id, bid.id, 'estimate-lifecycle-accept', NOW);
  expect(accepted.reserved).toBe(true);
  const dispatch = new DispatchService(prisma);
  const active = await dispatch.activeAssignment(rider, NOW);
  expect(active.assignment).toMatchObject({
    estimate: created.estimate,
    agreedPrice: '12.00',
    pickup: { latitude: null, unresolvedAddress: true, approximateArea: { label: 'Mufakose' } },
    dropoff: { latitude: null, approximateArea: { label: 'Amsterdam' } },
  });
  const afterRetention = new Date(Date.now() + 31 * 24 * 60 * 60 * 1_000);
  const expiredAreas = await dispatch.activeAssignment(rider, afterRetention);
  expect(expiredAreas.assignment).toMatchObject({ estimate: created.estimate });
  expect(expiredAreas.assignment?.pickup.approximateArea).toBeUndefined();
  expect(expiredAreas.assignment?.dropoff.approximateArea).toBeUndefined();

  expect((await dispatch.progress(rider, created.id, { status: 'COLLECTED' }, NOW, 'estimate-lifecycle-collect')).status).toBe('COLLECTED');
  expect((await dispatch.progress(rider, created.id, { status: 'DELIVERED' }, NOW, 'estimate-lifecycle-deliver')).status).toBe('DELIVERED');
  const wallet = await prisma.riderWallet.findFirstOrThrow({ where: { riderProfileId: rider.riderProfileId, currency: 'USD' } });
  const fees = await prisma.riderWalletEntry.findMany({ where: { riderWalletId: wallet.id, entryType: 'PLATFORM_FEE' } });
  expect(fees.map(fee => signedCentsFromDecimal(fee.amount))).toEqual([-commissionCents(1_200, 1_000)]);
});

it('enforces suburb area provenance and keeps estimates separate from exact pricing', async () => {
  const service = bookings({ metres: async () => 1_500 });
  const manual = await service.create(customer, body({ dropoff: unresolved('Schema test drop-off') }), 'schema-manual');
  const exact = await service.create(customer, body(), 'schema-exact');
  const client = new pg.Client({ connectionString: DISPOSABLE_URL });
  await client.connect();
  try {
    const update = (id: string, assignment: string) =>
      client.query(`UPDATE deliveries SET ${assignment} WHERE id = $1`, [id]);
    const estimate = "estimated_distance_meters = 1500, estimated_suggested_price = 3.00, estimated_pricing_version = 1";
    const area = "dropoff_area_latitude = -17.8, dropoff_area_longitude = 31, dropoff_area_label = 'Area', dropoff_area_place_id = 'google-area-id', dropoff_area_retrieved_at = now()";
    await expect(update(manual.id, 'estimated_distance_meters = 1500')).rejects.toMatchObject({ constraint: 'deliveries_estimate_snapshot_chk' });
    await expect(update(manual.id, estimate.replace('1500', '0'))).rejects.toMatchObject({ constraint: 'deliveries_estimate_snapshot_chk' });
    await expect(update(exact.id, estimate)).rejects.toMatchObject({ constraint: 'deliveries_estimate_snapshot_chk' });
    await expect(update(manual.id, 'dropoff_area_latitude = -17.8')).rejects.toMatchObject({ constraint: 'deliveries_dropoff_area_chk' });
    await expect(update(manual.id, area.replace('-17.8', '91'))).rejects.toMatchObject({ constraint: 'deliveries_dropoff_area_chk' });
    await expect(update(exact.id, area)).rejects.toMatchObject({ constraint: 'deliveries_dropoff_area_chk' });
    await expect(update(manual.id, "dispatch_area_place_id = 'google-area-id'")).rejects.toMatchObject({ constraint: 'deliveries_dispatch_area_provenance_chk' });
    await expect(update(manual.id, `${area}, ${estimate}`)).resolves.toMatchObject({ rowCount: 1 });
    const row = await prisma.delivery.findUniqueOrThrow({ where: { id: manual.id } });
    expect(row).toMatchObject({
      dropoffAddress: 'Schema test drop-off',
      dropoffLatitude: null,
      distanceMeters: null,
      suggestedPrice: null,
      pricingVersion: null,
      estimatedDistanceMeters: 1500,
      estimatedPricingVersion: 1,
    });
  } finally {
    await client.end();
  }
});

it('estimates mixed and both-area bookings while preserving addresses and the customer offer', async () => {
  const routed: number[][] = [];
  const service = new DeliveryService(prisma, { metres: async (...coordinates) => {
    routed.push(coordinates);
    return 1_500;
  } }, () => NOW, undefined, areaLookup());
  const mixed = body({
    dropoff: unresolved('Blue gate, Mufakose'),
    dropoffArea: mufakoseArea(),
    estimateRequested: true,
  });
  const quote = await service.estimate(mixed);
  expect(quote.estimate).toMatchObject({ distanceMeters: 1_500, suggestedPrice: '3.00' });
  const booked = await service.create(customer, mixed, 'estimate-mixed');
  expect(booked).toMatchObject({
    ...quote,
    distanceMeters: null,
    suggestedPrice: null,
    pricingVersion: null,
    customerOffer: '4.50',
    dropoff: { address: 'Blue gate, Mufakose', latitude: null, longitude: null },
  });
  expect(routed[0]?.slice(2)).toEqual([-17.883, 30.99]);

  const both = body({
    pickup: unresolved('Pickup plot in Mufakose'),
    dispatchArea: mufakoseArea(),
    dropoff: unresolved('Drop at the gate in Amsterdam'),
    dropoffArea: amsterdamArea(),
    estimateRequested: true,
  });
  expect(await service.create(customer, both, 'estimate-both')).toMatchObject(quote);
  expect(routed.at(-1)).toEqual([-17.883, 30.99, 52.3731, 4.8922]);
  expect(await service.create(customer, both, 'estimate-both')).toMatchObject(quote);
  expect(routed).toHaveLength(3);
  await expect(service.create(customer, { ...both, dropoffArea: mufakoseArea() }, 'estimate-both')).rejects.toBeInstanceOf(ConflictException);
});

it('keeps manual offers for identical areas, unavailable routes, and out-of-tariff estimates', async () => {
  const mixed = body({ dropoff: unresolved('Manual fallback'), dropoffArea: mufakoseArea(), estimateRequested: true });
  for (const [key, distance] of [['no-road', null], ['past-tariff', 100_001]] as const) {
    const service = bookings({ metres: async () => {
      if (distance == null) throw new Error('Route unavailable');
      return distance;
    } });
    expect(await service.estimate(mixed)).toEqual({ estimate: null });
    expect(await service.create(customer, mixed, key)).toMatchObject({ customerOffer: '4.50', distanceMeters: null });
  }

  let routed = false;
  const service = bookings({ metres: async () => { routed = true; return 1_500; } });
  const same = body({
    pickup: unresolved('Pickup in Mufakose'),
    dispatchArea: mufakoseArea(),
    dropoff: unresolved('Drop-off in Mufakose'),
    dropoffArea: mufakoseArea(),
    estimateRequested: true,
  });
  expect(await service.estimate(same)).toEqual({ estimate: null });
  expect(await service.create(customer, same, 'same-area')).toMatchObject({ customerOffer: '4.50', distanceMeters: null });
  expect(routed).toBe(false);
  await expect(service.estimate({ ...mixed, dropoffArea: mufakoseArea(-17.7) })).rejects.toThrow('Enter a valid pickup area');
});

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
  const nearby = await fundedRider();
  await locate(nearby.riderProfileId, -17.8292, 31.0522, NOW);
  await registerDevice(nearby.riderProfileId, 'resolved-old', false);
  await prisma.$transaction((tx) => scanDispatchOpportunities(tx, NOW));
  expect(await prisma.v2OutboxEvent.count({ where: { deliveryId: created.id, riderProfileId: nearby.riderProfileId } })).toBe(1);
});

it('stores a manual-price booking without a distance, a suggested price, or a zero', async () => {
  let calls = 0;
  const service = bookings({ metres: async () => { calls += 1; return 1_500; } });
  const dropoff = await service.create(customer, body({ dropoff: unresolved('Blue gate, Damrak') }), 'manual-dropoff');
  const pickup = await service.create(customer, body({
    pickup: unresolved('House 12, Mufakose'),
    dispatchArea: mufakoseArea(),
  }), 'manual-pickup');
  const both = await service.create(customer, body({
    pickup: unresolved('House 14, Mufakose'),
    dropoff: unresolved('Blue gate, Amsterdam'),
    dispatchArea: mufakoseArea(),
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
  expect(dropoffRow.dispatchLatitude).toBeNull();
  const pickupRow = await prisma.delivery.findUniqueOrThrow({ where: { id: pickup.id } });
  expect(pickupRow.pickupAddress).toBe('House 12, Mufakose');
  expect(pickupRow.pickupLandmark).toBe('Opposite the shop');
  expect(pickupRow.searchStartedAt).toEqual(NOW);
  expect(pickupRow.pickupLatitude).toBeNull();
  expect(pickupRow.pickupLongitude).toBeNull();
  expect(pickupRow.dispatchAreaLabel).toBe('Mufakose');
  expect(pickupRow.dispatchLatitude?.toFixed(4)).toBe('-17.8830');
  const bothRow = await prisma.delivery.findUniqueOrThrow({ where: { id: both.id } });
  expect(bothRow.searchStartedAt).toEqual(NOW);
  expect(bothRow.pickupLatitude).toBeNull();
  expect(bothRow.dropoffLatitude).toBeNull();
  expect(bothRow.dispatchAreaLabel).toBe('Mufakose');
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
  await expect(service.create(customer, body({
    dropoff: resolved('9 Borrowdale Road', 'place-far', -17.76, 31.09),
  }), 'too-far')).rejects.toThrow();
  expect(await prisma.delivery.count({ where: { createIdempotencyKey: 'too-far' } })).toBe(0);
});

it('blocks a repeated unresolved address and still separates different text and customers', async () => {
  const service = bookings();
  const first = await service.create(customer, body({
    pickup: unresolved('Stand 4, Kuwadzana'),
    dropoff: unresolved('Shop 2, Kuwadzana'),
    dispatchArea: mufakoseArea(),
  }), 'cooldown-first');
  await prisma.$executeRaw`
    UPDATE "deliveries"
    SET "offer_response_expires_at" = clock_timestamp() - interval '1 minute'
    WHERE "id" = ${first.id}::uuid
  `;
  await expect(service.create(customer, body({
    pickup: unresolved('  stand   4, kuwadzana '),
    dropoff: unresolved('Shop 2, Kuwadzana'),
    dispatchArea: mufakoseArea(),
  }), 'cooldown-same')).rejects.toBeInstanceOf(ConflictException);
  const different = await service.create(customer, body({
    pickup: unresolved('Stand 9, Kuwadzana'),
    dropoff: unresolved('Shop 2, Kuwadzana'),
    dispatchArea: mufakoseArea(),
  }), 'cooldown-different');
  const foreign = await service.create(other, body({
    pickup: unresolved('Stand 4, Kuwadzana'),
    dropoff: unresolved('Shop 2, Kuwadzana'),
    dispatchArea: mufakoseArea(),
  }), 'cooldown-other');
  expect(different.id).not.toBe(first.id);
  expect(foreign.id).not.toBe(first.id);
});

it('replays the same manual request and rejects a changed body on the same key', async () => {
  const service = bookings();
  const created = await service.create(customer, body({ dropoff: unresolved('Gate 3, Avondale') }), 'idem-manual');
  const replayed = await service.create(customer, body({ dropoff: unresolved('Gate 3, Avondale') }), 'idem-manual');
  expect(replayed.id).toBe(created.id);
  await expect(service.create(customer, body({
    dropoff: unresolved('Gate 3, Avondale'),
    offeredPrice: '8.00',
  }), 'idem-manual')).rejects.toThrow('This idempotency key was already used');
  expect(await prisma.delivery.count({ where: { createIdempotencyKey: 'idem-manual' } })).toBe(1);
});

it('requires a confirmed pickup area and rejects a moved coordinate', async () => {
  const service = bookings();
  await expect(service.create(customer, body({ pickup: unresolved('Corner plot, Mufakose') }), 'missing-area')).rejects.toThrow(
    'Confirm the pickup area',
  );
  expect(await prisma.delivery.count({ where: { createIdempotencyKey: 'missing-area' } })).toBe(0);
  await expect(service.create(customer, body({
    pickup: unresolved('Moved pin, Mufakose'),
    dispatchArea: mufakoseArea(-17.8, 30.99),
  }), 'moved-area')).rejects.toThrow('Enter a valid pickup area');
  expect(await prisma.delivery.count({ where: { createIdempotencyKey: 'moved-area' } })).toBe(0);
});

it('uses the confirmed area for progressive dispatch and keeps exact pickup coordinates null', async () => {
  const service = bookings();
  const created = await service.create(customer, body({
    pickup: unresolved('Corner plot, Mufakose'),
    dispatchArea: mufakoseArea(),
  }), 'dispatch-area');
  const stored = await prisma.delivery.findUniqueOrThrow({ where: { id: created.id } });
  expect(stored.pickupAddress).toBe('Corner plot, Mufakose');
  expect(stored.pickupLandmark).toBe('Opposite the shop');
  expect(stored.pickupLatitude).toBeNull();
  expect(stored.pickupLongitude).toBeNull();
  expect(stored.dispatchAreaLabel).toBe('Mufakose');
  expect(stored.dispatchLatitude?.toFixed(4)).toBe('-17.8830');
  expect(stored.searchStartedAt).toEqual(NOW);
  expect(stored.dispatchRadiusMetres).toBe(10_000);
  const centre = await fundedRider();
  const middle = await fundedRider();
  const far = await fundedRider();
  await locate(centre.riderProfileId, -17.883, 30.99, NOW);
  await locate(middle.riderProfileId, northOf(-17.883, 3_500), 30.99, NOW);
  await locate(far.riderProfileId, northOf(-17.883, 12_000), 30.99, NOW);
  const later = (seconds: number) => new Date(NOW.getTime() + seconds * 1_000);
  expect(await inside(centre.riderProfileId, created.id, NOW)).toEqual([created.id]);
  expect(await inside(middle.riderProfileId, created.id, NOW)).toEqual([]);
  expect(await inside(middle.riderProfileId, created.id, later(20))).toEqual([created.id]);
  expect(await inside(middle.riderProfileId, created.id, later(40))).toEqual([created.id]);
  expect(await inside(far.riderProfileId, created.id, later(40))).toEqual([]);
  await prisma.$transaction((tx) => scanDispatchOpportunities(tx, NOW));
  expect(await prisma.v2OutboxEvent.count({ where: { deliveryId: created.id } })).toBe(0);
  await registerDevice(centre.riderProfileId, 'centre-old', false);
  await registerDevice(middle.riderProfileId, 'middle-new', true);
  await prisma.$transaction((tx) => scanDispatchOpportunities(tx, NOW));
  expect(await prisma.v2OutboxEvent.count({ where: { deliveryId: created.id } })).toBe(0);
  await registerDevice(centre.riderProfileId, 'centre-new', true);
  const capableDevices = await prisma.riderPushDevice.findMany({
    where: riderOpportunityDeviceWhere(centre.riderProfileId, true),
    select: { fcmToken: true },
  });
  expect(capableDevices.map((device) => device.fcmToken)).toEqual(['centre-new']);
  expect(await prisma.riderPushDevice.count({
    where: riderOpportunityDeviceWhere(centre.riderProfileId, false),
  })).toBe(2);
  process.env.MANUAL_PRICE_BOOKINGS_ENABLED = 'false';
  try {
    await prisma.$transaction((tx) => scanDispatchOpportunities(tx, NOW));
    expect(await prisma.v2OutboxEvent.count({ where: { deliveryId: created.id, riderProfileId: centre.riderProfileId } })).toBe(1);
    expect(await prisma.v2OutboxEvent.count({ where: { deliveryId: created.id, riderProfileId: middle.riderProfileId } })).toBe(0);
    await prisma.$transaction((tx) => scanDispatchOpportunities(tx, NOW));
    expect(await prisma.v2OutboxEvent.count({ where: { deliveryId: created.id, riderProfileId: centre.riderProfileId } })).toBe(1);
  } finally {
    process.env.MANUAL_PRICE_BOOKINGS_ENABLED = 'true';
  }
  const bids = new BidService(prisma);
  const capable = new Set([MANUAL_PRICE_CAPABILITY]);
  expect((await bids.listOpenRequests(centre, NOW)).map((row) => row.id)).not.toContain(created.id);
  const visible = await bids.listOpenRequests(centre, NOW, capable);
  expect(visible.map((row) => row.id)).toContain(created.id);
  const shown = visible.find((row) => row.id === created.id);
  expect(shown?.distanceMeters).toBeNull();
  expect(shown?.suggestedPrice).toBeNull();
  expect(shown?.pricingVersion).toBeNull();
  expect(shown?.offeredPrice).toBe('4.50');
  expect(shown?.pickupLandmark).toBe('Opposite the shop');
  expect(shown?.dropoffLandmark).toBe('Opposite the shop');
  expect(shown?.pickupLatitude).toBeNull();
  expect(await bids.requestRoad(centre, created.id, NOW, capable)).toEqual({ line: [] });
  await expect(bids.submit(
    far,
    { deliveryId: created.id, amountCents: 1_200, currency: 'USD' },
    'far-bid',
    later(40),
    capable,
  )).rejects.toThrow('This request is no longer available');
  await expect(bids.submit(centre, { deliveryId: created.id, amountCents: 1_200, currency: 'USD' }, 'old-rider-bid', NOW))
    .rejects.toThrow('This request is no longer available');
  const counter = await bids.submit(
    centre,
    { deliveryId: created.id, amountCents: 1_200, currency: 'USD' },
    'capable-counter',
    NOW,
    capable,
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
  expect(agreed.pickupLatitude).toBeNull();
  expect(assignment.acceptedCommissionAmount?.toFixed(2)).toBe((commissionCents(1_200, 1_000) / 100).toFixed(2));
  expect(assignment.acceptedBidAmount?.toFixed(2)).toBe('12.00');
  const wallet = await prisma.riderWallet.findFirstOrThrow({ where: { riderProfileId: centre.riderProfileId, currency: 'USD' } });
  expect((await prisma.walletFeeReservation.findFirstOrThrow({ where: { assignmentId: assignment.id } })).status).toBe('OPEN');
  const dispatch = new DispatchService(prisma);
  process.env.MANUAL_PRICE_BOOKINGS_ENABLED = 'false';
  try {
    const collected = await dispatch.progress(centre, created.id, { status: 'COLLECTED' }, NOW, 'collect-manual');
    expect(collected.status).toBe('COLLECTED');
    expect(await prisma.riderWalletEntry.count({ where: { riderWalletId: wallet.id, entryType: 'PLATFORM_FEE' } })).toBe(0);
    // The stored point has no capture time, so delivery confirmation asks for a current location.
    await expect(dispatch.progress(centre, created.id, { status: 'DELIVERED' }, NOW, 'deliver-manual'))
      .rejects.toThrow('A current location is required to confirm. Check your location settings and try again.');
    expect(await prisma.riderWalletEntry.count({ where: { riderWalletId: wallet.id, entryType: 'PLATFORM_FEE' } })).toBe(0);
    await prisma.riderLocation.update({
      where: { riderProfileId: centre.riderProfileId },
      data: { latitude: stored.dropoffLatitude!, longitude: stored.dropoffLongitude!, updatedAt: NOW, capturedAt: NOW },
    });
    const delivered = await dispatch.progress(centre, created.id, { status: 'DELIVERED' }, NOW, 'deliver-manual');
    expect(delivered.status).toBe('DELIVERED');
    const replayed = await dispatch.progress(centre, created.id, { status: 'DELIVERED' }, NOW, 'deliver-manual');
    expect(replayed.status).toBe('DELIVERED');
  } finally {
    process.env.MANUAL_PRICE_BOOKINGS_ENABLED = 'true';
  }
  const fees = await prisma.riderWalletEntry.findMany({ where: { riderWalletId: wallet.id, entryType: 'PLATFORM_FEE' } });
  expect(fees).toHaveLength(1);
  expect(signedCentsFromDecimal(fees[0]!.amount)).toBe(-commissionCents(1_200, 1_000));
  expect((await prisma.walletFeeReservation.findFirstOrThrow({ where: { assignmentId: assignment.id } })).status).toBe('CAPTURED');
  expect((await prisma.deliveryAssignment.findUniqueOrThrow({ where: { id: assignment.id } })).status).toBe('COMPLETED');
  const finished = await prisma.delivery.findUniqueOrThrow({ where: { id: created.id } });
  expect(finished.pickupLatitude).toBeNull();
  expect(finished.distanceMeters).toBeNull();
  expect(finished.price?.toFixed(2)).toBe('12.00');
});

it('keeps a Netherlands pickup area away from a Harare rider and restores Zimbabwe coverage', async () => {
  const service = bookings();
  const created = await service.create(customer, body({
    pickup: unresolved('Houseboat, Amsterdam'),
    dropoff: unresolved('Blue gate, Amsterdam'),
    dispatchArea: amsterdamArea(),
  }), 'amsterdam-area');
  const stored = await prisma.delivery.findUniqueOrThrow({ where: { id: created.id } });
  expect(stored.pickupLatitude).toBeNull();
  expect(stored.dropoffLatitude).toBeNull();
  expect(stored.dispatchAreaLabel).toBe('Amsterdam');
  const harare = await fundedRider();
  await locate(harare.riderProfileId, -17.8292, 31.0522, NOW);
  expect(await inside(harare.riderProfileId, created.id, new Date(NOW.getTime() + 40_000))).toEqual([]);
  await registerDevice(harare.riderProfileId, 'harare-old', false);
  await registerDevice(harare.riderProfileId, 'harare-new', true);
  const amsterdamRider = await fundedRider();
  await locate(amsterdamRider.riderProfileId, 52.3731, 4.8922, NOW);
  await registerDevice(amsterdamRider.riderProfileId, 'amsterdam-old', false);
  await registerDevice(amsterdamRider.riderProfileId, 'amsterdam-new', true);
  const widened = new Date(NOW.getTime() + 40_000);
  await prisma.$transaction((tx) => scanDispatchOpportunities(tx, widened));
  expect(await prisma.v2OutboxEvent.count({ where: { deliveryId: created.id, riderProfileId: harare.riderProfileId } })).toBe(0);
  expect(await prisma.v2OutboxEvent.count({ where: { deliveryId: created.id, riderProfileId: amsterdamRider.riderProfileId } })).toBe(1);
  await prisma.$transaction((tx) => scanDispatchOpportunities(tx, widened));
  expect(await prisma.v2OutboxEvent.count({ where: { deliveryId: created.id, riderProfileId: amsterdamRider.riderProfileId } })).toBe(1);
  process.env.SERVICE_AREA = 'zimbabwe';
  try {
    await expect(service.create(customer, body({
      pickup: unresolved('Another boat, Amsterdam'),
      dispatchArea: amsterdamArea(),
    }), 'amsterdam-zimbabwe')).rejects.toThrow(OUTSIDE_SERVICE_AREA);
    const local = await service.create(customer, body({
      pickup: unresolved('Stand 8, Mufakose'),
      dispatchArea: mufakoseArea(),
    }), 'mufakose-zimbabwe');
    expect((await prisma.delivery.findUniqueOrThrow({ where: { id: local.id } })).dispatchAreaLabel).toBe('Mufakose');
  } finally {
    delete process.env.SERVICE_AREA;
  }
});

it('restarts a confirmed-area search without copying the area onto the pickup', async () => {
  const service = bookings();
  const created = await service.create(customer, body({
    pickup: unresolved('Retry plot, Mufakose'),
    dispatchArea: mufakoseArea(),
  }), 'retry-area');
  await prisma.delivery.update({ where: { id: created.id }, data: { status: DeliveryStatus.NO_RIDER_FOUND } });
  const row = await prisma.delivery.findUniqueOrThrow({ where: { id: created.id } });
  const later = new Date(NOW.getTime() + 60_000);
  await prisma.$transaction((tx) => restartV2Search(tx, {
    id: row.id,
    status: DeliveryStatus.NO_RIDER_FOUND,
    serviceClass: 'EXPRESS',
    searchGeneration: row.searchGeneration,
    searchStartedAt: row.searchStartedAt,
    deliverBy: row.deliverBy,
    pickupLatitude: null,
    pickupLongitude: null,
    dispatchLatitude: row.dispatchLatitude,
    dispatchLongitude: row.dispatchLongitude,
    dispatchAreaLabel: row.dispatchAreaLabel,
  }, customer.userId, later));
  const retried = await prisma.delivery.findUniqueOrThrow({ where: { id: created.id } });
  expect(retried.status).toBe('CREATED');
  expect(retried.pickupLatitude).toBeNull();
  expect(retried.pickupLongitude).toBeNull();
  expect(retried.pickupAddress).toBe('Retry plot, Mufakose');
  expect(retried.dispatchAreaLabel).toBe('Mufakose');
  expect(retried.searchStartedAt).toEqual(later);
});

it('refreshes active areas before expiry and purges failed and historical area points without losing search history', async () => {
  const request = await bookings().create(customer, body({
    pickup: unresolved('Retention pickup near the shop'),
    dispatchArea: mufakoseArea(),
    dropoff: unresolved('Retention drop-off near the canal'),
    dropoffArea: amsterdamArea(),
    estimateRequested: true,
  }), 'retention-estimated-areas');
  const legacy = await bookings().create(customer, body({
    pickup: unresolved('Legacy pickup without an area place ID'),
    dispatchArea: mufakoseArea(),
  }), 'retention-legacy-area');
  const mixed = await bookings().create(other, body({
    dropoff: unresolved('Retention mixed estimate drop-off'),
    dropoffArea: mufakoseArea(),
    estimateRequested: true,
  }), 'retention-mixed');
  const old = new Date(NOW.getTime() - 29.5 * 24 * 60 * 60 * 1_000);
  await prisma.delivery.update({ where: { id: request.id }, data: {
    dispatchAreaRetrievedAt: old,
    dropoffAreaRetrievedAt: old,
  } });
  const fresh = new Date(NOW.getTime() + 24 * 60 * 60 * 1_000);
  await prisma.delivery.update({ where: { id: mixed.id }, data: {
    pickupCoordinateRetrievedAt: fresh,
    dropoffAreaRetrievedAt: fresh,
  } });
  await prisma.delivery.update({ where: { id: legacy.id }, data: {
    dropoffCoordinateRetrievedAt: fresh,
    createdAt: new Date(NOW.getTime() - 31 * 24 * 60 * 60 * 1_000),
    dispatchAreaPlaceId: null,
    dispatchAreaRetrievedAt: null,
  } });

  const store = new PrismaRetentionStore(prisma);
  const candidates = store.listCandidates.bind(store);
  store.listCandidates = async (now) => (await candidates(now)).filter((row) => [request.id, legacy.id, mixed.id].includes(row.id));
  const refreshes: string[] = [];
  const first = await runRetention(store, async (placeId, side) => {
    refreshes.push(`${side}:${placeId}`);
    return side === 'pickupArea' ? { latitude: -17.8829, longitude: 30.9901 } : { latitude: 52.3732, longitude: 4.8923 };
  }, NOW);
  expect(first).toMatchObject({ refreshed: 2, cleared: 1, refreshFailed: 0 });
  expect(refreshes).toEqual(['pickupArea:place-mufakose', 'dropoffArea:place-amsterdam']);
  const oldPickup = await prisma.delivery.findUniqueOrThrow({ where: { id: legacy.id } });
  expect(oldPickup).toMatchObject({ dispatchLatitude: null, dispatchLongitude: null, dispatchAreaLabel: 'Mufakose', searchStartedAt: NOW });

  const rider = await fundedRider();
  await locate(rider.riderProfileId, -17.8829, 30.9901, NOW);
  const capabilities = new Set([MANUAL_PRICE_CAPABILITY]);
  const bids = new BidService(prisma);
  const open = await bids.listOpenRequests(rider, NOW, capabilities);
  expect(open.map((row) => row.id)).toContain(request.id);
  expect(open.map((row) => row.id)).not.toContain(legacy.id);
  const bid = await bids.submit(rider, { deliveryId: request.id, amountCents: 1_200, currency: 'USD' }, 'retention-area-bid', NOW, capabilities);
  await new BidAcceptanceService(prisma).accept(customer, request.id, bid.id, 'retention-area-accept', NOW);
  const dispatch = new DispatchService(prisma);
  const active = await dispatch.activeAssignment(rider, NOW);
  expect(active.assignment).toMatchObject({
    pickup: { latitude: null, approximateArea: { latitude: '-17.8829000' } },
    dropoff: { latitude: null, approximateArea: { latitude: '52.3732000' } },
    estimate: request.estimate,
  });

  const beforeDeadline = new Date(NOW.getTime() + 29.5 * 24 * 60 * 60 * 1_000);
  const failed = await runRetention(store, async () => { throw new Error('Places unavailable'); }, beforeDeadline);
  expect(failed.refreshFailed).toBe(2);
  expect((await dispatch.activeAssignment(rider, beforeDeadline)).assignment?.pickup.approximateArea).toBeDefined();
  const expired = new Date(fresh.getTime() + 31 * 24 * 60 * 60 * 1_000);
  const purged = await runRetention(store, async () => { throw new Error('Expired points must not be refreshed'); }, expired);
  expect(purged).toMatchObject({ cleared: 5, refreshed: 0, refreshFailed: 0 });
  expect((await prisma.delivery.findUniqueOrThrow({ where: { id: legacy.id } })).dropoffLatitude).toBeNull();
  const retained = await prisma.delivery.findUniqueOrThrow({ where: { id: request.id } });
  expect(retained).toMatchObject({
    searchStartedAt: NOW, dispatchLatitude: null, dispatchLongitude: null, dispatchAreaLabel: 'Mufakose',
    dropoffAreaLatitude: null, dropoffAreaLongitude: null, dropoffAreaLabel: 'Amsterdam',
    estimatedDistanceMeters: request.estimate?.distanceMeters,
  });
  const mixedRow = await prisma.delivery.findUniqueOrThrow({ where: { id: mixed.id } });
  expect(mixedRow).toMatchObject({ pickupLatitude: null, pickupLongitude: null, searchStartedAt: NOW, dropoffAreaLatitude: null, dropoffAreaLongitude: null });
  expect(mixedRow.pickupLocationClearedAt).toEqual(expired);
  const after = await dispatch.activeAssignment(rider, expired);
  expect(after.assignment).toMatchObject({ estimate: request.estimate, pickup: { unresolvedAddress: true } });
  expect(after.assignment?.pickup.approximateArea).toBeUndefined();
  expect(after.assignment?.dropoff.approximateArea).toBeUndefined();
  expect(await runRetention(store, async () => { throw new Error('Points already cleared'); }, expired)).toMatchObject({ cleared: 0 });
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
      if (name === '20261208120000_suburb_estimates') await seedPreEstimateBookings(client);
      for (const statement of sqlStatements(sql)) await client.query(statement);
    } finally {
      await client.end();
    }
  }
}

async function seedPreEstimateBookings(client: pg.Client) {
  const user = '00000000-0000-7000-8000-00000000e100';
  const account = '00000000-0000-7000-8000-00000000e101';
  await client.query(
    "INSERT INTO users (id, full_name, phone, role, updated_at) VALUES ($1, 'Historical customer', '+263788889900', 'CUSTOMER', now())",
    [user],
  );
  await client.query(
    "INSERT INTO customer_accounts (id, user_id, kind, name, address, updated_at) VALUES ($1, $2, 'INDIVIDUAL', 'Historical customer', 'Historical address', now())",
    [account, user],
  );
  await client.query(`
    INSERT INTO deliveries (
      id, customer_id, pickup_address, pickup_latitude, pickup_longitude, pickup_coordinate_source,
      pickup_contact_name, pickup_contact_phone, pickup_landmark,
      dropoff_address, dropoff_latitude, dropoff_longitude, dropoff_coordinate_source, dropoff_instructions,
      parcel_description, parcel_size, recipient_name, recipient_phone, updated_at,
      distance_meters, suggested_price, pricing_version,
      dispatch_latitude, dispatch_longitude, dispatch_area_label
    ) VALUES
      ($1, $3, 'Exact historical pickup', -17.82, 31.04, 'UNREVIEWED', 'Sender', '+263788889901', 'Blue gate',
       'Historical drop-off', -17.80, 31.06, 'UNREVIEWED', 'Ring bell',
       'Documents', 'SMALL', 'Recipient', '+263788889902', now(), 1200, 5.00, 7, NULL, NULL, NULL),
      ($2, $3, 'Manual historical pickup', NULL, NULL, 'CUSTOMER_ENTERED', 'Sender', '+263788889901', 'Blue gate',
       'Historical drop-off', -17.80, 31.06, 'UNREVIEWED', 'Ring bell',
       'Documents', 'SMALL', 'Recipient', '+263788889902', now(), NULL, NULL, NULL, -17.88, 30.99, 'Mufakose')
  `, [LEGACY_EXACT_ID, LEGACY_MANUAL_ID, account]);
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

const AREA_PLACES: Record<string, Omit<DispatchAreaPlace, 'placeId'>> = {
  'place-mufakose': {
    displayName: 'Mufakose',
    formattedAddress: 'Mufakose, Harare, Zimbabwe',
    latitude: -17.883,
    longitude: 30.99,
    types: ['neighborhood', 'political'],
  },
  'place-amsterdam': {
    displayName: 'Amsterdam',
    formattedAddress: 'Amsterdam, Netherlands',
    latitude: 52.3731,
    longitude: 4.8922,
    types: ['locality', 'political'],
  },
};

function areaLookup() {
  return {
    confirm: (input: DispatchAreaInput) => confirmDispatchArea(input, async (placeId) => {
      const place = AREA_PLACES[placeId];
      return place ? { placeId, ...place } : null;
    }),
  };
}

function bookings(roads: { metres: () => Promise<number> } = { metres: async () => 1_500 }) {
  return new DeliveryService(prisma, roads, () => NOW, undefined, areaLookup());
}

function mufakoseArea(latitude = -17.883, longitude = 30.99) {
  return { placeId: 'place-mufakose', label: 'Mufakose', latitude, longitude };
}

function amsterdamArea() {
  return { placeId: 'place-amsterdam', label: 'Amsterdam', latitude: 52.3731, longitude: 4.8922 };
}

function northOf(latitude: number, metres: number): number {
  return latitude + metres / 110_574;
}

async function fundedRider() {
  const rider = await createRider();
  await prisma.riderWallet.create({
    data: { riderProfileId: rider.riderProfileId, currency: 'USD', balance: '0.00', borrowingLimitOverride: '50.00' },
  });
  return rider;
}

async function registerDevice(riderProfileId: string, token: string, manualPrice: boolean) {
  await prisma.$executeRaw`
    INSERT INTO "rider_push_devices" (
      "id", "rider_profile_id", "fcm_token", "manual_price", "created_at", "updated_at"
    )
    VALUES (gen_random_uuid(), ${riderProfileId}::uuid, ${token}, ${manualPrice}, now(), now())
    ON CONFLICT ("fcm_token") DO UPDATE
    SET "rider_profile_id" = EXCLUDED."rider_profile_id",
        "manual_price" = EXCLUDED."manual_price",
        "invalidated_at" = NULL,
        "updated_at" = now()
  `;
}

async function locate(riderProfileId: string, latitude: number, longitude: number, at: Date) {
  await prisma.$executeRaw`
    INSERT INTO "rider_locations" ("rider_profile_id", "latitude", "longitude", "position", "updated_at")
    VALUES (
      ${riderProfileId}::uuid,
      ${latitude},
      ${longitude},
      ST_SetSRID(ST_MakePoint(${longitude}, ${latitude}), 4326)::geography,
      ${at}
    )
  `;
}

async function inside(riderProfileId: string, deliveryId: string, now: Date): Promise<string[]> {
  return [...await deliveriesInsideDispatchRadius(prisma, riderProfileId, [deliveryId], now)];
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
