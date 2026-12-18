import { execFile } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { promisify } from 'node:util';
import pg from 'pg';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { UserRole } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { DispatchConfigService } from './dispatch-config.service.js';
import { DISPATCH_SCAN_RIDERS, DISPATCH_SCAN_SEARCHES } from './dispatch.constants.js';
import { deliveriesInsideDispatchRadius } from './dispatch-eligibility.js';
import { scanDispatchOpportunities } from './dispatch-scan.js';
import { RiderLocationService } from '../rider/rider-location.service.js';
import { V2OutboxSender } from './v2-outbox-sender.service.js';
import { V2PushSender, type V2PushMessage, type V2PushOutcome } from './v2-push-sender.js';
import { DispatchService } from './dispatch.service.js';
import { restartV2Search } from './v2-search.js';
import { BidService } from './bid.service.js';

const exec = promisify(execFile);
const require = createRequire(import.meta.url);
const PRISMA_CLI = require.resolve('prisma/build/index.js');
const HOST = '127.0.0.1';
const PORT = 54378;
const DATABASE = 'dispatch_enforcement';
const CONTAINER = 'riders-dispatch-enforcement-pg';
const DISPOSABLE_URL = `postgresql://postgres:postgres@${HOST}:${PORT}/${DATABASE}`;
const NOW = new Date('2026-12-07T12:00:00.000Z');
const PICKUP = { latitude: -17.8292, longitude: 31.0522 };

let prisma: PrismaService;
let locations: RiderLocationService;
let phone = 791800100;
let customerId = '';
let adminId = '';
const previousDatabaseUrl = process.env.DATABASE_URL;
const previousSsl = process.env.DATABASE_SSL_CA;
const previousMarketplace = process.env.V2_MARKETPLACE_ENABLED;
const previousArea = process.env.SERVICE_AREA;

beforeAll(async () => {
  if (!DISPOSABLE_URL.includes('@127.0.0.1:') || !DISPOSABLE_URL.endsWith(`/${DATABASE}`)) {
    throw new Error('Refusing a database that is not the disposable dispatch target');
  }
  await exec('docker', ['rm', '-f', CONTAINER], { windowsHide: true }).catch(() => undefined);
  await exec('docker', [
    'run', '-d', '--name', CONTAINER,
    '--publish', `${HOST}:${PORT}:5432`,
    '--env', 'POSTGRES_PASSWORD=postgres',
    '--env', `POSTGRES_DB=${DATABASE}`,
    'postgis/postgis:17-3.5',
  ], { windowsHide: true, maxBuffer: 20 * 1024 * 1024 });
  const observer = await waitForPostgres();
  const identity = await observer.query<{ current_database: string }>('SELECT current_database()');
  if (identity.rows[0]?.current_database !== DATABASE) {
    await observer.end();
    throw new Error('Disposable database identity did not match');
  }
  const hosted = await observer.query(
    "SELECT nspname FROM pg_namespace WHERE nspname IN ('auth', 'storage', 'supabase_migrations')",
  );
  if (hosted.rows.length > 0) {
    await observer.end();
    throw new Error('Refusing a database that already contains hosted Supabase schemas');
  }
  await observer.end();
  process.env.DATABASE_URL = DISPOSABLE_URL;
  delete process.env.DATABASE_SSL_CA;
  delete process.env.SERVICE_AREA;
  process.env.V2_MARKETPLACE_ENABLED = 'true';
  await applyMigrationsInSeparateSessions();
  prisma = new PrismaService();
  await prisma.$connect();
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
  customerId = account.id;
}, 480_000);

afterAll(async () => {
  await prisma?.$disconnect().catch(() => undefined);
  await exec('docker', ['rm', '-f', CONTAINER], { windowsHide: true }).catch(() => undefined);
  if (previousDatabaseUrl === undefined) delete process.env.DATABASE_URL;
  else process.env.DATABASE_URL = previousDatabaseUrl;
  if (previousSsl === undefined) delete process.env.DATABASE_SSL_CA;
  else process.env.DATABASE_SSL_CA = previousSsl;
  if (previousMarketplace === undefined) delete process.env.V2_MARKETPLACE_ENABLED;
  else process.env.V2_MARKETPLACE_ENABLED = previousMarketplace;
  if (previousArea === undefined) delete process.env.SERVICE_AREA;
  else process.env.SERVICE_AREA = previousArea;
});

it('seeds one active ten-kilometre configuration and rolls an audit failure back', async () => {
  const seeded = await prisma.dispatchConfig.findMany();
  expect(seeded).toEqual([expect.objectContaining({
    configVersion: 1,
    maximumRadiusMetres: 10_000,
    isActive: true,
    createdById: null,
  })]);
  const audit = await prisma.dispatchConfigAudit.findUniqueOrThrow({ where: { configVersion: 1 } });
  expect(audit.actorType).toBe('SYSTEM');
  expect(audit.actorId).toBeNull();
  expect(audit.previousMaximumRadiusMetres).toBeNull();
  expect(audit.newMaximumRadiusMetres).toBe(10_000);

  const service = new DispatchConfigService(prisma);
  await expect(service.replace(
    { userId: '00000000-0000-7000-8000-000000000099' },
    { maximumRadiusKilometres: 4 },
    NOW,
  )).rejects.toThrow();
  expect(await prisma.dispatchConfig.count({ where: { isActive: true } })).toBe(1);
  expect((await service.current()).maximumRadiusMetres).toBe(10_000);

  const published = await Promise.all([
    service.replace({ userId: adminId }, { maximumRadiusKilometres: 4 }, NOW),
    service.replace({ userId: adminId }, { maximumRadiusKilometres: 30 }, NOW),
  ]);
  expect(published.map((row) => row.configVersion).sort()).toEqual([2, 3]);
  expect(await prisma.dispatchConfig.count({ where: { isActive: true } })).toBe(1);
  const versions = await prisma.dispatchConfig.findMany({ orderBy: { configVersion: 'asc' } });
  expect(new Set(versions.map((row) => row.configVersion)).size).toBe(3);
  expect(await prisma.dispatchConfigAudit.count()).toBe(3);
});

it('keeps riders inside the snapshotted radius and notifies each rider once', async () => {
  const near = await hire();
  const far = await hire();
  const started = new Date(NOW.getTime() - 60_000);
  const delivery = await openDelivery(started, 10_000);
  expect(delivery.dispatchRadiusMetres).toBe(10_000);
  expect(delivery.searchStartedAt).toEqual(started);

  await locations.update(near, { ...northOfPickup(500), accuracy: 20 }, NOW);
  await locations.update(far, { latitude: 52.3676, longitude: 4.9041, accuracy: 20 }, NOW);
  const finalTier = await deliveriesInsideDispatchRadius(prisma, near.riderProfileId, [delivery.id], NOW);
  expect(finalTier.has(delivery.id)).toBe(true);
  const netherlands = await deliveriesInsideDispatchRadius(prisma, far.riderProfileId, [delivery.id], NOW);
  expect(netherlands.has(delivery.id)).toBe(false);

  const fresh = new Date(NOW.getTime() + 1_000);
  await prisma.delivery.update({ where: { id: delivery.id }, data: { searchStartedAt: fresh, dispatchRadiusMetres: 10_000 } });
  await locations.update(near, northOfPickup(3_000), fresh);
  expect((await deliveriesInsideDispatchRadius(prisma, near.riderProfileId, [delivery.id], fresh)).has(delivery.id)).toBe(false);
  const secondRing = new Date(fresh.getTime() + 20_000);
  expect((await deliveriesInsideDispatchRadius(prisma, near.riderProfileId, [delivery.id], secondRing)).has(delivery.id)).toBe(true);
  await locations.update(near, northOfPickup(6_000), secondRing);
  expect((await deliveriesInsideDispatchRadius(prisma, near.riderProfileId, [delivery.id], secondRing)).has(delivery.id)).toBe(false);
  const thirdRing = new Date(fresh.getTime() + 40_000);
  expect((await deliveriesInsideDispatchRadius(prisma, near.riderProfileId, [delivery.id], thirdRing)).has(delivery.id)).toBe(true);

  await prisma.delivery.update({ where: { id: delivery.id }, data: { dispatchRadiusMetres: 1_000 } });
  await locations.update(near, northOfPickup(1_500), thirdRing);
  expect((await deliveriesInsideDispatchRadius(prisma, near.riderProfileId, [delivery.id], thirdRing)).has(delivery.id)).toBe(false);
  await prisma.delivery.update({ where: { id: delivery.id }, data: { dispatchRadiusMetres: 30_000 } });
  await locations.update(near, northOfPickup(20_000), thirdRing);
  expect((await deliveriesInsideDispatchRadius(prisma, near.riderProfileId, [delivery.id], thirdRing)).has(delivery.id)).toBe(true);

  await prisma.delivery.update({ where: { id: delivery.id }, data: { searchStartedAt: started, dispatchRadiusMetres: 10_000 } });
  await prisma.riderLocation.delete({ where: { riderProfileId: near.riderProfileId } });
  await locations.update(near, northOfPickup(500), new Date(NOW.getTime() - 60_000));
  expect((await deliveriesInsideDispatchRadius(prisma, near.riderProfileId, [delivery.id], NOW)).has(delivery.id)).toBe(false);
  await prisma.riderLocation.delete({ where: { riderProfileId: near.riderProfileId } });
  expect((await deliveriesInsideDispatchRadius(prisma, near.riderProfileId, [delivery.id], NOW)).has(delivery.id)).toBe(false);

  const blank = await openDelivery(started, 10_000);
  await prisma.delivery.update({
    where: { id: blank.id },
    data: { pickupLatitude: null, pickupLongitude: null, searchStartedAt: null },
  });
  await locations.update(near, northOfPickup(500), NOW);
  expect((await deliveriesInsideDispatchRadius(prisma, near.riderProfileId, [blank.id], NOW)).has(blank.id)).toBe(false);

  const plan = await prisma.$transaction(async (tx) => {
    await tx.$executeRawUnsafe('SET LOCAL enable_seqscan = off');
    return tx.$queryRawUnsafe<Array<{ 'QUERY PLAN': string }>>(
      `EXPLAIN SELECT l."rider_profile_id"
       FROM "rider_locations" l
       WHERE ST_DWithin(
         l."position",
         ST_SetSRID(ST_MakePoint($1, $2), 4326)::geography,
         $3
       )`,
      PICKUP.longitude,
      PICKUP.latitude,
      2_000,
    );
  });
  const text = plan.map((row) => row['QUERY PLAN']).join('\n');
  expect(text).toContain('rider_locations_position_gix');

  await locations.update(far, northOfPickup(500), NOW);
  await Promise.all([
    prisma.$transaction((tx) => scanDispatchOpportunities(tx, NOW)),
    prisma.$transaction((tx) => scanDispatchOpportunities(tx, NOW)),
  ]);
  const notices = await prisma.v2OutboxEvent.findMany({
    where: { deliveryId: delivery.id, eventType: 'RIDER_OPPORTUNITY' },
  });
  const probe = await prisma.$queryRaw<unknown[]>`
    SELECT d."id"::text AS delivery_id, d."status"::text AS status, d."search_started_at", d."pickup_latitude" IS NOT NULL AS has_pickup,
           (SELECT COUNT(*) FROM "rider_locations")::int AS locations
    FROM "deliveries" d
    WHERE d."id" = CAST(${delivery.id} AS uuid)
  `;
  expect(notices, JSON.stringify(probe)).toHaveLength(2);
  expect(new Set(notices.map((row) => row.riderProfileId))).toEqual(new Set([near.riderProfileId, far.riderProfileId]));
  expect(notices.every((row) => row.dedupeKey.includes(started.toISOString()))).toBe(true);
  await prisma.$transaction((tx) => scanDispatchOpportunities(tx, NOW));
  expect(await prisma.v2OutboxEvent.count({ where: { deliveryId: delivery.id, eventType: 'RIDER_OPPORTUNITY' } })).toBe(2);

  await prisma.bid.create({
    data: { deliveryId: delivery.id, riderProfileId: near.riderProfileId, amount: '9.00', currency: 'USD', status: 'OPEN' },
  });
  await prisma.$transaction((tx) => scanDispatchOpportunities(tx, NOW));
  expect(await prisma.v2OutboxEvent.count({ where: { deliveryId: delivery.id, eventType: 'RIDER_OPPORTUNITY' } })).toBe(2);

  const legacy = await prisma.v2OutboxEvent.create({
    data: {
      eventType: 'RIDER_OPPORTUNITY',
      dedupeKey: `opportunity:${delivery.id}:${started.toISOString()}`,
      deliveryId: delivery.id,
      riderProfileId: null,
    },
  });
  await prisma.$transaction((tx) => scanDispatchOpportunities(tx, NOW));
  const closedLegacy = await prisma.v2OutboxEvent.findUniqueOrThrow({ where: { id: legacy.id } });
  expect(closedLegacy.status).toBe('FAILED');
  expect(closedLegacy.lastFailure).toBe('not_available');

  await locations.update(far, { latitude: 52.3676, longitude: 4.9041 }, NOW);
  const sender = new V2OutboxSender(prisma, new RecordingSender());
  const farNotice = notices.find((row) => row.riderProfileId === far.riderProfileId);
  await sender.drain(NOW);
  const waiting = await prisma.v2OutboxEvent.findUniqueOrThrow({ where: { id: farNotice!.id } });
  expect(waiting.status).toBe('PENDING');
  expect(waiting.attemptCount).toBe(0);
  expect(waiting.sentAt).toBeNull();

  await locations.update(far, northOfPickup(500), NOW);
  await prisma.riderPushDevice.create({
    data: { riderProfileId: far.riderProfileId, fcmToken: `token-${far.riderProfileId}` },
  });
  const recording = new RecordingSender();
  await new V2OutboxSender(prisma, recording).drain(new Date(NOW.getTime() + 3_000));
  expect(recording.sent.map((message) => message.token)).toContain(`token-${far.riderProfileId}`);
  const sent = await prisma.v2OutboxEvent.findUniqueOrThrow({ where: { id: farNotice!.id } });
  expect(sent.status).toBe('SENT');
  await prisma.$transaction((tx) => scanDispatchOpportunities(tx, new Date(NOW.getTime() + 4_000)));
  expect(await prisma.v2OutboxEvent.count({ where: { dedupeKey: sent.dedupeKey } })).toBe(1);

  await prisma.delivery.update({ where: { id: delivery.id }, data: { status: 'CANCELLED' } });
  await new DispatchService(prisma).processDispatchScan(new Date(NOW.getTime() + 5_000));
  const afterCancel = await prisma.v2OutboxEvent.findMany({
    where: { deliveryId: delivery.id, eventType: 'RIDER_OPPORTUNITY', status: 'PENDING' },
  });
  expect(afterCancel).toEqual([]);

  await prisma.v2CommissionRate.create({
    data: { rateVersion: 1, basisPoints: 1_000, isActive: true, createdById: adminId },
  });
  await prisma.riderWallet.create({
    data: { riderProfileId: near.riderProfileId, currency: 'USD', balance: '0.00', borrowingLimitOverride: '50.00' },
  });
  const bids = new BidService(prisma);
  const open = await openDelivery(NOW, 10_000);
  await locations.update(near, northOfPickup(500), NOW);
  const placed = await bids.submit(near, { deliveryId: open.id, amountCents: 1_500, currency: 'USD' }, 'bid-key', NOW);
  await locations.update(near, { latitude: 52.3676, longitude: 4.9041 }, NOW);
  await expect(bids.submit(near, { deliveryId: open.id, amountCents: 1_800, currency: 'USD' }, 'counter-key', NOW)).rejects.toThrow();
  const replay = await bids.submit(near, { deliveryId: open.id, amountCents: 1_500, currency: 'USD' }, 'bid-key', NOW);
  expect(replay.id).toBe(placed.id);
  expect(await prisma.bid.count({ where: { deliveryId: open.id, status: 'OPEN' } })).toBe(1);
});

it('rotates scan batches, keeps retries bounded, and uses the geography index', async () => {
  await prisma.delivery.updateMany({ where: { status: 'CREATED' }, data: { status: 'CANCELLED' } });
  const otherUser = await prisma.user.create({
    data: { fullName: 'Other customer', phone: nextPhone(), role: UserRole.CUSTOMER, accountStatus: 'ACTIVE', phoneVerifiedAt: NOW },
  });
  const otherAccount = await prisma.customerAccount.create({
    data: { userId: otherUser.id, kind: 'INDIVIDUAL', name: 'Other customer', address: 'Harare' },
  });
  const rider = await hire();
  const firstTick = new Date('2026-12-07T14:00:00.000Z');
  await locations.update(rider, northOfPickup(400), firstTick);
  const searches = [];
  for (let index = 0; index < DISPATCH_SCAN_SEARCHES + 5; index += 1) {
    searches.push(await openDelivery(new Date(firstTick.getTime() - 120_000 + index * 1_000), 10_000, otherAccount.id));
  }
  await prisma.$transaction((tx) => scanDispatchOpportunities(tx, firstTick));
  const firstIds = new Set((await prisma.v2OutboxEvent.findMany({
    where: { deliveryId: { in: searches.map((row) => row.id) }, eventType: 'RIDER_OPPORTUNITY' },
    select: { deliveryId: true },
  })).map((row) => row.deliveryId));
  expect(firstIds.size).toBe(DISPATCH_SCAN_SEARCHES);
  await prisma.$transaction((tx) => scanDispatchOpportunities(tx, new Date(firstTick.getTime() + 2_000)));
  const covered = await prisma.v2OutboxEvent.findMany({
    where: { deliveryId: { in: searches.map((row) => row.id) }, eventType: 'RIDER_OPPORTUNITY' },
  });
  expect(new Set(covered.map((row) => row.deliveryId)).size).toBe(searches.length);
  expect(covered).toHaveLength(searches.length);
  await prisma.v2OutboxEvent.updateMany({
    where: { deliveryId: { in: searches.map((row) => row.id) }, status: 'PENDING' },
    data: { status: 'FAILED', lastFailure: 'not_available' },
  });

  await prisma.delivery.updateMany({ where: { status: 'CREATED' }, data: { status: 'CANCELLED' } });
  await locations.update(rider, { latitude: 52.3676, longitude: 4.9041 }, firstTick);
  const crowd = await openDelivery(new Date(firstTick.getTime() - 30_000), 10_000, otherAccount.id);
  for (let index = 0; index < DISPATCH_SCAN_RIDERS + 3; index += 1) {
    const hired = await hire();
    await locations.update(hired, northOfPickup(100), firstTick);
  }
  await prisma.$transaction((tx) => scanDispatchOpportunities(tx, firstTick));
  const firstRiders = await prisma.v2OutboxEvent.count({ where: { deliveryId: crowd.id, eventType: 'RIDER_OPPORTUNITY' } });
  expect(firstRiders).toBe(DISPATCH_SCAN_RIDERS);
  await prisma.$transaction((tx) => scanDispatchOpportunities(tx, new Date(firstTick.getTime() + 2_000)));
  expect(await prisma.v2OutboxEvent.count({ where: { deliveryId: crowd.id, eventType: 'RIDER_OPPORTUNITY' } })).toBe(DISPATCH_SCAN_RIDERS + 3);
  await prisma.$transaction((tx) => scanDispatchOpportunities(tx, new Date(firstTick.getTime() + 4_000)));
  expect(await prisma.v2OutboxEvent.count({ where: { deliveryId: crowd.id, eventType: 'RIDER_OPPORTUNITY' } })).toBe(DISPATCH_SCAN_RIDERS + 3);

  await prisma.$executeRawUnsafe(
    `WITH seeded AS (
       INSERT INTO "users" ("id", "full_name", "phone", "role", "account_status", "phone_verified_at", "created_at", "updated_at")
       SELECT gen_random_uuid(), 'Far', '+26375' || lpad(g::text, 6, '0'), 'RIDER'::"user_role", 'ACTIVE'::"account_status", $1, $1, $1
       FROM generate_series(1, 400) g
       RETURNING "id"
     ),
     profiles AS (
       INSERT INTO "rider_profiles" ("id", "user_id", "created_at", "updated_at")
       SELECT gen_random_uuid(), seeded."id", $1, $1 FROM seeded
       RETURNING "id"
     )
     INSERT INTO "rider_locations" ("rider_profile_id", "latitude", "longitude", "position", "updated_at")
     SELECT profiles."id", 52.3676, 4.9041,
            ST_SetSRID(ST_MakePoint(4.9041, 52.3676), 4326)::geography,
            $1
     FROM profiles`,
    NOW,
  );
  const plan = await prisma.$queryRawUnsafe<Array<{ 'QUERY PLAN': string }>>(
    `EXPLAIN SELECT l."rider_profile_id"
     FROM "rider_locations" l
     WHERE ST_DWithin(
       l."position",
       ST_SetSRID(ST_MakePoint($1, $2), 4326)::geography,
       2000
     )`,
    PICKUP.longitude,
    PICKUP.latitude,
  );
  const planText = plan.map((row) => row['QUERY PLAN']).join('\n');
  expect(planText, planText).toContain('rider_locations_position_gix');

  const retryAt = new Date(firstTick.getTime() + 60_000);
  expect(await prisma.v2OutboxEvent.count({ where: { deliveryId: crowd.id, status: 'PENDING' } })).toBeGreaterThan(0);
  await prisma.$transaction(async (tx) => {
    const row = await tx.delivery.findUniqueOrThrow({ where: { id: crowd.id } });
    await tx.delivery.update({ where: { id: crowd.id }, data: { status: 'NO_RIDER_FOUND' } });
    await restartV2Search(tx, { ...row, status: 'NO_RIDER_FOUND' }, adminId, retryAt);
  });
  expect(await prisma.v2OutboxEvent.count({ where: { deliveryId: crowd.id, status: 'PENDING' } })).toBe(0);

  const fresh = await openDelivery(retryAt, 10_000, otherAccount.id);
  await prisma.v2OutboxEvent.create({
    data: {
      eventType: 'RIDER_OPPORTUNITY',
      status: 'PENDING',
      dedupeKey: `opportunity:${fresh.id}:${retryAt.toISOString()}:${rider.riderProfileId}`,
      deliveryId: fresh.id,
      riderProfileId: rider.riderProfileId,
      createdAt: new Date(retryAt.getTime() - 5_000),
    },
  });
  await locations.update(rider, { latitude: 52.3676, longitude: 4.9041 }, retryAt);
  const waiting = new V2OutboxSender(prisma, new RecordingSender());
  await waiting.drain(retryAt);
  await waiting.drain(new Date(retryAt.getTime() + 2_000));
  const deferred = await prisma.v2OutboxEvent.findFirstOrThrow({ where: { deliveryId: fresh.id, riderProfileId: rider.riderProfileId } });
  expect(deferred.attemptCount).toBe(0);
  expect(deferred.status).toBe('PENDING');

  await locations.update(rider, northOfPickup(400), retryAt);
  await prisma.riderWallet.create({
    data: { riderProfileId: rider.riderProfileId, currency: 'USD', balance: '0.00', borrowingLimitOverride: '50.00' },
  });
  await prisma.riderPushDevice.create({ data: { riderProfileId: rider.riderProfileId, fcmToken: `retry-${rider.riderProfileId}` } });
  const ready = await openDelivery(retryAt, 10_000, otherAccount.id);
  await prisma.v2OutboxEvent.create({
    data: {
      eventType: 'RIDER_OPPORTUNITY',
      dedupeKey: `opportunity:${ready.id}:${retryAt.toISOString()}:${rider.riderProfileId}`,
      deliveryId: ready.id,
      riderProfileId: rider.riderProfileId,
    },
  });
  await prisma.v2OutboxEvent.update({
    where: { id: deferred.id },
    data: { nextAttemptAt: new Date(retryAt.getTime() + 3_000) },
  });
  const preferred = new RecordingSender();
  await new V2OutboxSender(prisma, preferred).drain(new Date(retryAt.getTime() + 3_000), 1);
  expect(preferred.sent.map((message) => message.deliveryId)).toEqual([ready.id]);
  expect((await prisma.v2OutboxEvent.findUniqueOrThrow({ where: { id: deferred.id } })).attemptCount).toBe(0);
  await prisma.v2OutboxEvent.updateMany({
    where: { status: 'PENDING', id: { not: deferred.id } },
    data: { status: 'FAILED', lastFailure: 'not_available' },
  });
  const failing = new V2OutboxSender(prisma, new TemporarySender());
  let cursor = new Date(retryAt.getTime() + 4_000);
  for (let attempt = 0; attempt < 5; attempt += 1) {
    await failing.drain(cursor);
    const current = await prisma.v2OutboxEvent.findUniqueOrThrow({ where: { id: deferred.id } });
    cursor = current.nextAttemptAt ?? cursor;
  }
  const exhausted = await prisma.v2OutboxEvent.findUniqueOrThrow({ where: { id: deferred.id } });
  expect(exhausted.attemptCount).toBe(5);
  expect(exhausted.status).toBe('FAILED');
}, 120_000);

it('expires captured GPS at 60 seconds despite late uploads, retries and missing timestamps', async () => {
  const rider = await hire();
  const id = rider.riderProfileId;
  const start = new Date(NOW.getTime() + 86_400_000);
  const at = (ms: number) => new Date(start.getTime() + ms);
  const delivery = await openDelivery(start, 10_000);
  const eligible = async (ms: number) =>
    (await deliveriesInsideDispatchRadius(prisma, id, [delivery.id], at(ms))).has(delivery.id);
  const notices = () => prisma.v2OutboxEvent.count({ where: {
    deliveryId: delivery.id, riderProfileId: id, eventType: 'RIDER_OPPORTUNITY',
  } });
  const point = { ...northOfPickup(400), capturedAt: start.getTime(), accuracyMetres: 12 };
  await locations.update(rider, point, at(20_000));
  await locations.update(rider, point, at(30_000));
  for (const change of [{ latitude: -17.7 }, { accuracyMetres: 1 }, { capturedAt: start.getTime() - 1 }]) {
    await expect(locations.update(rider, { ...point, ...change }, at(31_000)))
      .rejects.toThrow('newer rider location');
  }
  expect(await eligible(59_999)).toBe(true);
  expect(await eligible(60_000)).toBe(false);
  await locations.update(rider, northOfPickup(100), at(61_000));
  expect(await eligible(61_000)).toBe(false);
  await prisma.$transaction((tx) => scanDispatchOpportunities(tx, at(61_000)));
  expect(await notices()).toBe(0);
  await locations.update(rider, { ...point, capturedAt: at(62_000).getTime() }, at(62_000));
  expect(await eligible(62_000)).toBe(true);
  await prisma.$transaction((tx) => scanDispatchOpportunities(tx, at(62_000)));
  expect(await notices()).toBe(1);
});

class TemporarySender extends V2PushSender {
  send(): Promise<V2PushOutcome> {
    return Promise.resolve('temporary');
  }
}

class RecordingSender extends V2PushSender {
  readonly sent: V2PushMessage[] = [];

  send(message: V2PushMessage): Promise<V2PushOutcome> {
    this.sent.push(message);
    return Promise.resolve('accepted');
  }
}

function northOfPickup(metres: number): { latitude: number; longitude: number } {
  return { latitude: PICKUP.latitude + (metres / 111_320), longitude: PICKUP.longitude };
}

async function openDelivery(searchStartedAt: Date, dispatchRadiusMetres: number, ownerId = customerId) {
  return prisma.delivery.create({
    data: {
      customerId: ownerId,
      pickupAddress: '12 Samora Machel Avenue',
      pickupCoordinateSource: 'UNREVIEWED',
      pickupLatitude: PICKUP.latitude,
      pickupLongitude: PICKUP.longitude,
      pickupContactName: 'Sender',
      pickupContactPhone: '+263770000001',
      dropoffAddress: '4 Jason Moyo Avenue',
      dropoffCoordinateSource: 'UNREVIEWED',
      dropoffLatitude: -17.84,
      dropoffLongitude: 31.06,
      parcelDescription: 'Documents',
      parcelSize: 'SMALL',
      recipientName: 'Recipient',
      recipientPhone: '+263770000002',
      suggestedPrice: '9.00',
      distanceMeters: 1_000,
      pricingVersion: 1,
      currency: 'USD',
      serviceClass: 'FLEXIBLE',
      deliverBy: new Date(searchStartedAt.getTime() + 3_600_000),
      status: 'CREATED',
      searchGeneration: 0,
      searchStartedAt,
      dispatchRadiusMetres,
    },
  });
}

async function hire() {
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
      licenceNumber: `LIC${phone}`,
      licenceClass: '4',
      verifiedAt: NOW,
      reviewerId: adminId,
    },
  });
  await prisma.motorcycle.create({
    data: {
      riderProfileId: profile.id,
      registrationNumber: `R${phone}`,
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

function nextPhone(): string {
  phone += 1;
  return `+263${phone}`;
}

async function applyMigrationsInSeparateSessions(): Promise<void> {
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
      for (const statement of sqlStatements(sql)) {
        await client.query(statement);
      }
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
  const started = Date.now();
  let lastError: unknown;
  while (Date.now() - started < 60_000) {
    const client = new pg.Client({ connectionString: DISPOSABLE_URL });
    try {
      await client.connect();
      await client.query('SELECT 1');
      return client;
    } catch (error) {
      lastError = error;
      await client.end().catch(() => undefined);
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  }
  throw lastError instanceof Error ? lastError : new Error('PostgreSQL did not start');
}
