import { execFile } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { promisify } from 'node:util';
import { ConflictException } from '@nestjs/common';
import pg from 'pg';
import { afterAll, beforeAll, expect, it } from 'vitest';
import {
  LicenceImageStatus,
  MotorcycleVerificationStatus,
  RiderApprovalStatus,
  RiderVerificationStatus,
  UserRole,
} from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { LicenceReviewService } from './licence-review.service.js';
import { MotorcycleReviewService } from './motorcycle-review.service.js';
import { MotorcycleService } from './motorcycle.service.js';
import { RiderApprovalService } from './rider-approval.service.js';
import type { ObjectStorage } from './object-storage.js';
import type { RiderReviewAlertService } from './rider-review-alert.service.js';

const exec = promisify(execFile);
const HOST = '127.0.0.1';
const PORT = 54522;
const DATABASE = 'admin_task4c';
const CONTAINER = 'riders-admin-task4c-pg';
const DISPOSABLE_URL = `postgresql://postgres:postgres@${HOST}:${PORT}/${DATABASE}`;
const BACKEND = resolve(import.meta.dirname, '../..');
const NOW = new Date('2026-12-23T18:00:00.000Z');
const reviewAlerts = { consider: async () => undefined } as unknown as RiderReviewAlertService;
const storage = {
  put: async () => undefined,
  get: async () => Buffer.from('private-bytes'),
  delete: async () => undefined,
} as unknown as ObjectStorage;

let prisma: PrismaService;
let licences: LicenceReviewService;
let motorcycles: MotorcycleService;
let reviews: MotorcycleReviewService;
let approvals: RiderApprovalService;
let observer: pg.Client;
let adminId = '';
let phone = 771500000;
let registration = 4000;
let devUrl = '';
let devBefore = '';
const previous = new Map<string, string | undefined>();

beforeAll(async () => {
  assertDisposable(DISPOSABLE_URL);
  devUrl = localDevelopmentDatabaseUrl();
  assertDevelopmentDatabase(devUrl);
  devBefore = await checksum(devUrl);
  await exec('docker', ['rm', '-f', CONTAINER], { windowsHide: true }).catch(() => undefined);
  await exec('docker', [
    'run', '-d', '--name', CONTAINER,
    '--publish', `${HOST}:${PORT}:5432`,
    '--env', 'POSTGRES_PASSWORD=postgres',
    '--env', `POSTGRES_DB=${DATABASE}`,
    'postgis/postgis:17-3.5',
  ], { windowsHide: true, maxBuffer: 20 * 1024 * 1024 });
  observer = await waitForPostgres();
  const hosted = await observer.query("SELECT nspname FROM pg_namespace WHERE nspname IN ('auth', 'storage', 'supabase_migrations')");
  if (hosted.rows.length > 0) {
    throw new Error('Refusing a database that already contains hosted Supabase schemas');
  }
  const identity = await observer.query('SELECT current_database() AS database, inet_server_addr()::text AS address');
  if (identity.rows[0]?.database !== DATABASE) {
    throw new Error('Disposable database identity did not match');
  }
  rememberEnv();
  process.env.DATABASE_URL = DISPOSABLE_URL;
  process.env.DATABASE_SSL_CA = '';
  process.env.ECOCASH_ENABLED = 'false';
  process.env.ECOCASH_AUTO_CREDIT_ENABLED = 'false';
  for (const key of Object.keys(process.env)) {
    if (key.startsWith('RAILWAY_')) delete process.env[key];
  }
  await applyMigrations(observer);
  prisma = new PrismaService();
  await prisma.$connect();
  licences = new LicenceReviewService(prisma, storage, reviewAlerts);
  motorcycles = new MotorcycleService(prisma, reviewAlerts);
  reviews = new MotorcycleReviewService(prisma, reviewAlerts);
  approvals = new RiderApprovalService(prisma);
  const admin = await prisma.user.create({
    data: { fullName: 'Ada Admin', phone: nextPhone(), role: UserRole.ADMIN, accountStatus: 'ACTIVE', phoneVerifiedAt: NOW },
  });
  adminId = admin.id;
}, 300_000);

afterAll(async () => {
  await prisma?.$disconnect().catch(() => undefined);
  await observer?.end().catch(() => undefined);
  await exec('docker', ['rm', '-f', CONTAINER], { windowsHide: true }).catch(() => undefined);
  for (const [key, value] of previous) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  if (devUrl) {
    const after = await checksum(devUrl);
    if (after !== devBefore) {
      throw new Error('Local development administrative data changed during the disposable Task 4C tests');
    }
  }
}, 60_000);

it('records a licence rejection with the administrator and the derived account change', async () => {
  const rider = await createRider();
  const imageId = await storeLicence(rider.profileId);
  await licences.review({ userId: adminId }, rider.profileId, {
    decision: 'REJECT',
    licenceImageId: imageId,
    rejectionReason: 'Unreadable',
  }, NOW);

  const profile = await prisma.riderProfile.findUniqueOrThrow({ where: { id: rider.profileId } });
  expect(profile.verificationStatus).toBe(RiderVerificationStatus.REJECTED);
  expect(profile.approvalStatus).toBe(RiderApprovalStatus.REJECTED);
  const licenceReviews = await prisma.riderLicenceReview.findMany({ where: { riderProfileId: rider.profileId } });
  expect(licenceReviews).toEqual([
    expect.objectContaining({
      reviewerId: adminId,
      decision: 'REJECT',
      rejectionReason: 'Unreadable',
    }),
  ]);
  const approvalAudits = await prisma.riderApprovalAudit.findMany({ where: { riderProfileId: rider.profileId } });
  expect(approvalAudits).toEqual([
    expect.objectContaining({
      actorId: adminId,
      action: 'STATUS_SYNC',
      previousApprovalStatus: RiderApprovalStatus.PENDING,
      newApprovalStatus: RiderApprovalStatus.REJECTED,
    }),
  ]);
  expect(JSON.stringify(approvalAudits)).not.toContain('Unreadable');
  expect(JSON.stringify(approvalAudits)).not.toContain(imageId);
});

it('keeps motorcycle rejection history after the rider resubmits the motorcycle', async () => {
  const rider = await createRider();
  const bike = await motorcycles.register(
    { userId: rider.userId, riderProfileId: rider.profileId },
    { registrationNumber: nextRegistration(), make: 'Honda', model: 'Ace', colour: 'Red' },
    NOW,
  );
  await reviews.review({ userId: adminId }, bike.id, 'REJECT', NOW);
  await motorcycles.update(
    { userId: rider.userId, riderProfileId: rider.profileId },
    bike.id,
    { registrationNumber: bike.registrationNumber, make: 'Honda', model: 'Ace', colour: 'Blue' },
    new Date(NOW.getTime() + 60_000),
  );

  const current = await prisma.motorcycle.findUniqueOrThrow({ where: { id: bike.id } });
  expect(current.verificationStatus).toBe(MotorcycleVerificationStatus.PENDING);
  expect(current.rejectedAt).toBeNull();
  expect(current.rejectedById).toBeNull();
  const history = await prisma.motorcycleReview.findMany({ where: { motorcycleId: bike.id } });
  expect(history).toEqual([
    expect.objectContaining({
      reviewerId: adminId,
      decision: 'REJECT',
      previousVerificationStatus: MotorcycleVerificationStatus.PENDING,
      newVerificationStatus: MotorcycleVerificationStatus.REJECTED,
      registrationNumber: bike.registrationNumber,
    }),
  ]);
});

it('does not write a motorcycle review when the decision is refused', async () => {
  const rider = await createRider();
  const bike = await motorcycles.register(
    { userId: rider.userId, riderProfileId: rider.profileId },
    { registrationNumber: nextRegistration(), make: 'Honda', model: 'Ace', colour: 'Red' },
    NOW,
  );
  await reviews.review({ userId: adminId }, bike.id, 'VERIFY', NOW);
  await expect(reviews.review({ userId: adminId }, bike.id, 'REJECT', NOW)).rejects.toBeInstanceOf(ConflictException);
  expect(await prisma.motorcycleReview.count({ where: { motorcycleId: bike.id } })).toBe(1);
});

it('records suspension and reactivation with previous and new account status', async () => {
  const rider = await createApprovedRider();
  await approvals.decide({ userId: adminId }, rider.profileId, 'SUSPEND', NOW);
  await prisma.riderProfile.update({
    where: { id: rider.profileId },
    data: { verificationStatus: RiderVerificationStatus.PENDING, licenceNumber: null, licenceClass: null, verifiedAt: null, reviewerId: null },
  });
  await approvals.decide({ userId: adminId }, rider.profileId, 'REACTIVATE', new Date(NOW.getTime() + 60_000));

  const rows = await prisma.riderApprovalAudit.findMany({
    where: { riderProfileId: rider.profileId },
    orderBy: { createdAt: 'asc' },
  });
  expect(rows.map((row) => [row.action, row.previousApprovalStatus, row.newApprovalStatus, row.actorId])).toEqual([
    ['APPROVE', RiderApprovalStatus.PENDING, RiderApprovalStatus.APPROVED, adminId],
    ['SUSPEND', RiderApprovalStatus.APPROVED, RiderApprovalStatus.SUSPENDED, adminId],
    ['REACTIVATE', RiderApprovalStatus.SUSPENDED, RiderApprovalStatus.PENDING, adminId],
  ]);
});

it('rejects updates and deletes of administrative audit rows', async () => {
  const rider = await createRider();
  const bike = await motorcycles.register(
    { userId: rider.userId, riderProfileId: rider.profileId },
    { registrationNumber: nextRegistration(), make: 'Honda', model: 'Ace', colour: 'Red' },
    NOW,
  );
  await reviews.review({ userId: adminId }, bike.id, 'REJECT', NOW);
  const review = await prisma.motorcycleReview.findFirstOrThrow({ where: { motorcycleId: bike.id } });
  await expect(observer.query('UPDATE motorcycle_reviews SET decision = $1 WHERE id = $2', ['VERIFY', review.id]))
    .rejects.toThrow(/append-only/);
  await expect(observer.query('DELETE FROM motorcycle_reviews WHERE id = $1', [review.id]))
    .rejects.toThrow(/append-only/);
  await expect(observer.query('UPDATE rider_approval_audits SET action = $1 WHERE rider_profile_id = $2', ['SUSPEND', rider.profileId]))
    .rejects.toThrow(/append-only/);

  const pricing = await prisma.pricingConfigAudit.create({
    data: { actorId: adminId, previousVersion: null, nextVersion: 1 },
  });
  await expect(observer.query('UPDATE pricing_config_audits SET next_version = 2 WHERE id = $1', [pricing.id]))
    .rejects.toThrow(/append-only/);
  await expect(observer.query('DELETE FROM pricing_config_audits WHERE id = $1', [pricing.id]))
    .rejects.toThrow(/append-only/);
});

it('does not leave an approval audit when a licence review rolls back', async () => {
  const rider = await createRider();
  await expect(licences.review({ userId: adminId }, rider.profileId, {
    decision: 'REJECT',
    licenceImageId: '018f5b2a-6c3d-7e4f-8a9b-0c1d2e3f4a5b',
    rejectionReason: 'Unreadable',
  }, NOW)).rejects.toBeInstanceOf(ConflictException);
  expect(await prisma.riderLicenceReview.count({ where: { riderProfileId: rider.profileId } })).toBe(0);
  expect(await prisma.riderApprovalAudit.count({ where: { riderProfileId: rider.profileId } })).toBe(0);
  const profile = await prisma.riderProfile.findUniqueOrThrow({ where: { id: rider.profileId } });
  expect(profile.verificationStatus).toBe(RiderVerificationStatus.PENDING);
  expect(profile.approvalStatus).toBe(RiderApprovalStatus.PENDING);
});

async function createRider() {
  const user = await prisma.user.create({
    data: { fullName: 'Rider', phone: nextPhone(), role: UserRole.RIDER, accountStatus: 'ACTIVE', phoneVerifiedAt: NOW },
  });
  const profile = await prisma.riderProfile.create({ data: { userId: user.id } });
  return { userId: user.id, profileId: profile.id };
}

async function createApprovedRider() {
  const rider = await createRider();
  await prisma.riderProfile.update({
    where: { id: rider.profileId },
    data: {
      verificationStatus: RiderVerificationStatus.VERIFIED,
      licenceNumber: `LIC${nextRegistration()}`,
      licenceClass: '4',
      verifiedAt: NOW,
      reviewerId: adminId,
    },
  });
  const bike = await prisma.motorcycle.create({
    data: {
      riderProfileId: rider.profileId,
      registrationNumber: nextRegistration(),
      make: 'Honda',
      model: 'Ace',
      colour: 'Red',
      verificationStatus: MotorcycleVerificationStatus.VERIFIED,
      isActive: true,
      verifiedAt: NOW,
      verifiedById: adminId,
    },
  });
  await approvals.sync({ userId: adminId }, rider.profileId, NOW);
  return { ...rider, motorcycleId: bike.id };
}

async function storeLicence(riderProfileId: string) {
  const image = await prisma.riderLicenceImage.create({
    data: {
      riderProfileId,
      objectKey: `riders/${riderProfileId}/licences/${nextRegistration()}`,
      contentType: 'image/jpeg',
      byteSize: 12,
      sha256: 'a'.repeat(64),
      status: LicenceImageStatus.STORED,
      uploadedAt: NOW,
    },
  });
  return image.id;
}

function nextPhone(): string {
  phone += 1;
  return `+263${phone}`;
}

function nextRegistration(): string {
  registration += 1;
  return `T4C${registration}`;
}

function localDevelopmentDatabaseUrl(): string {
  const text = readFileSync(resolve(BACKEND, '.env'), 'utf8');
  const line = text.split(/\r?\n/).find((entry) => entry.startsWith('DATABASE_URL='));
  if (!line) {
    throw new Error('Local development DATABASE_URL is missing');
  }
  return line.slice('DATABASE_URL='.length).trim().replace(/^"|"$/g, '');
}

function assertDevelopmentDatabase(databaseUrl: string): void {
  const parsed = new URL(databaseUrl);
  const port = parsed.port || '5432';
  const database = decodeURIComponent(parsed.pathname.replace(/^\//, ''));
  if (!['127.0.0.1', 'localhost', '::1'].includes(parsed.hostname) || port !== '5432' || database !== 'delivery_db') {
    throw new Error('Refusing to run while the configured database is not local delivery_db');
  }
  if (/supabase|railway|rlwy|neon|pooler/i.test(databaseUrl) || /jlemgmehlgvrshaalzlm/i.test(databaseUrl)) {
    throw new Error('Refusing a hosted database');
  }
}

function assertDisposable(databaseUrl: string): void {
  const parsed = new URL(databaseUrl);
  if (parsed.hostname !== HOST || parsed.port !== String(PORT) || parsed.pathname !== `/${DATABASE}`) {
    throw new Error('Refusing a database that is not the disposable Task 4C database');
  }
  if (parsed.pathname.includes('delivery_db') || /supabase|railway|rlwy|neon|pooler/i.test(databaseUrl)) {
    throw new Error('Refusing a hosted or development database');
  }
}

async function checksum(databaseUrl: string): Promise<string> {
  assertDevelopmentDatabase(databaseUrl);
  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  const result = await client.query(`
    SELECT md5(CONCAT(
      (SELECT COUNT(*) FROM rider_profiles),
      (SELECT COUNT(*) FROM motorcycles),
      (SELECT COUNT(*) FROM rider_licence_reviews),
      (SELECT COUNT(*) FROM rider_approval_audits),
      (SELECT COUNT(*) FROM rider_wallets),
      (SELECT COUNT(*) FROM rider_wallet_entries)
    )) AS checksum
  `);
  await client.end();
  return String(result.rows[0]?.checksum);
}

function rememberEnv(): void {
  for (const key of ['DATABASE_URL', 'DATABASE_SSL_CA', 'ECOCASH_ENABLED', 'ECOCASH_AUTO_CREDIT_ENABLED']) {
    previous.set(key, process.env[key]);
  }
}

async function applyMigrations(connected: pg.Client): Promise<void> {
  const names = readdirSync(resolve(BACKEND, 'prisma/migrations'), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  const server = await connected.query('SHOW server_version');
  if (!String(server.rows[0]?.server_version).startsWith('17.')) {
    throw new Error('Refusing a database that is not PostgreSQL 17');
  }
  for (const name of names) {
    assertDisposable(DISPOSABLE_URL);
    const sql = readFileSync(resolve(BACKEND, 'prisma/migrations', name, 'migration.sql'), 'utf8');
    const client = new pg.Client({ connectionString: DISPOSABLE_URL });
    await client.connect();
    try {
      const current = await client.query('SELECT current_database() AS database');
      if (current.rows[0]?.database !== DATABASE) {
        throw new Error('Refusing to migrate a database that is not the disposable Task 4C database');
      }
      await client.query('BEGIN');
      for (const statement of sqlStatements(sql)) {
        await client.query(statement);
      }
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

async function waitForPostgres(): Promise<pg.Client> {
  const started = Date.now();
  let lastError: unknown;
  while (Date.now() - started < 90_000) {
    const client = new pg.Client({ connectionString: DISPOSABLE_URL, connectionTimeoutMillis: 1000 });
    try {
      await client.connect();
      await client.query('SELECT 1');
      return client;
    } catch (error) {
      lastError = error;
      await client.end().catch(() => undefined);
      await new Promise((resolveWait) => setTimeout(resolveWait, 500));
    }
  }
  throw lastError instanceof Error ? lastError : new Error('PostgreSQL did not start');
}
