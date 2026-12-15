import { execFile } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { promisify } from 'node:util';
import pg from 'pg';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { UserRole } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { RiderLocationService } from './rider-location.service.js';

const exec = promisify(execFile);
const require = createRequire(import.meta.url);
const PRISMA_CLI = require.resolve('prisma/build/index.js');
const HOST = '127.0.0.1';
const PORT = 54374;
const DATABASE = 'rider_location_accuracy';
const CONTAINER = 'riders-location-accuracy-pg';
const DISPOSABLE_URL = `postgresql://postgres:postgres@${HOST}:${PORT}/${DATABASE}`;
const MIGRATION = '20261201190000_rider_location_accuracy';
const NOW = new Date('2026-12-01T12:00:00.000Z');

let prisma: PrismaService;
let locations: RiderLocationService;
const previousDatabaseUrl = process.env.DATABASE_URL;
const previousSsl = process.env.DATABASE_SSL_CA;
let phone = 791200100;

beforeAll(async () => {
  if (!DISPOSABLE_URL.includes('@127.0.0.1:') || !DISPOSABLE_URL.endsWith(`/${DATABASE}`)) {
    throw new Error('Refusing a database that is not the disposable location target');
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
  await applyHistoricalMigrations();
  await exec(process.execPath, [PRISMA_CLI, 'migrate', 'deploy'], {
    cwd: process.cwd(),
    env: process.env,
    windowsHide: true,
    maxBuffer: 20 * 1024 * 1024,
  });
  prisma = new PrismaService();
  await prisma.$connect();
  locations = new RiderLocationService(prisma);
}, 480_000);

afterAll(async () => {
  await prisma?.$disconnect().catch(() => undefined);
  await exec('docker', ['rm', '-f', CONTAINER], { windowsHide: true }).catch(() => undefined);
  if (previousDatabaseUrl === undefined) delete process.env.DATABASE_URL;
  else process.env.DATABASE_URL = previousDatabaseUrl;
  if (previousSsl === undefined) delete process.env.DATABASE_SSL_CA;
  else process.env.DATABASE_SSL_CA = previousSsl;
});

it('records the accuracy migration on the disposable database', async () => {
  const applied = await prisma.$queryRaw<Array<{ migration_name: string; finished_at: Date | null; rolled_back_at: Date | null }>>`
    SELECT migration_name, finished_at, rolled_back_at
    FROM "_prisma_migrations"
    WHERE migration_name = ${MIGRATION}
  `;
  expect(applied).toHaveLength(1);
  expect(applied[0]?.finished_at).toBeTruthy();
  expect(applied[0]?.rolled_back_at).toBeNull();
  const column = await prisma.$queryRaw<Array<{ data_type: string; is_nullable: string }>>`
    SELECT data_type, is_nullable
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'rider_locations'
      AND column_name = 'accuracy_metres'
  `;
  expect(column).toEqual([{ data_type: 'double precision', is_nullable: 'YES' }]);
});

it('stores metres, keeps an older row, and accepts a location that omits accuracy', async () => {
  const precise = await rider();
  const created = await locations.update(precise, {
    latitude: -17.8292,
    longitude: 31.0522,
    accuracyMetres: 12.5,
  }, NOW);
  expect(created.updatedAt).toBe(NOW.toISOString());
  expect(await accuracyOf(precise.riderProfileId)).toBe(12.5);

  const moved = new Date('2026-12-01T12:00:05.000Z');
  await locations.update(precise, { latitude: -17.8293, longitude: 31.0523, accuracy: '8' }, moved);
  await expect(locations.update(precise, { latitude: -17.8, longitude: 31, accuracyMetres: 5 }, NOW))
    .rejects.toThrow('newer rider location');
  expect(await accuracyOf(precise.riderProfileId)).toBe(8);

  const legacy = await rider();
  await prisma.$executeRaw`
    INSERT INTO "rider_locations" (
      "rider_profile_id", "latitude", "longitude", "position", "updated_at"
    ) VALUES (
      ${legacy.riderProfileId}::uuid,
      -17.8294::numeric,
      31.0524::numeric,
      ST_SetSRID(ST_MakePoint(31.0524, -17.8294), 4326)::geography,
      ${NOW}
    )
  `;
  expect(await accuracyOf(legacy.riderProfileId)).toBeNull();

  await locations.update(legacy, { latitude: -17.8295, longitude: 31.0525 }, moved);
  expect(await accuracyOf(legacy.riderProfileId)).toBeNull();
  const point = await prisma.riderLocation.findUniqueOrThrow({ where: { riderProfileId: legacy.riderProfileId } });
  expect(Number(point.latitude)).toBeCloseTo(-17.8295, 7);
  expect(Number(point.longitude)).toBeCloseTo(31.0525, 7);

  await expect(locations.update(precise, { latitude: -17.8296, longitude: 31.0526, accuracy: 'nope' }, moved))
    .rejects.toThrow('valid location accuracy');
  expect(await accuracyOf(precise.riderProfileId)).toBe(8);
});

it('rejects a future or replayed capture and keeps an omitted timestamp off confirmation', async () => {
  const profile = await rider();
  const fresh = new Date(NOW.getTime() - 10_000);
  await locations.update(profile, {
    latitude: -17.8292,
    longitude: 31.0522,
    capturedAt: fresh.getTime(),
  }, NOW);
  await expect(locations.update(profile, {
    latitude: -17.7,
    longitude: 31.1,
    capturedAt: NOW.getTime() + 60_000,
  }, NOW)).rejects.toThrow('current location');
  await expect(locations.update(profile, {
    latitude: -17.7,
    longitude: 31.1,
    capturedAt: fresh.getTime() - 5_000,
  }, NOW)).rejects.toThrow('newer rider location');
  const kept = await prisma.riderLocation.findUniqueOrThrow({ where: { riderProfileId: profile.riderProfileId } });
  expect(Number(kept.latitude)).toBeCloseTo(-17.8292, 5);
  expect(kept.capturedAt?.toISOString()).toBe(fresh.toISOString());

  const later = new Date(NOW.getTime() + 5_000);
  await locations.update(profile, { latitude: -17.81, longitude: 31.01 }, later);
  const keptPoint = await prisma.riderLocation.findUniqueOrThrow({ where: { riderProfileId: profile.riderProfileId } });
  expect(keptPoint.capturedAt?.toISOString()).toBe(fresh.toISOString());
  expect(keptPoint.updatedAt.toISOString()).toBe(later.toISOString());
  expect(Number(keptPoint.latitude)).toBeCloseTo(-17.8292, 5);
  expect(Number(keptPoint.longitude)).toBeCloseTo(31.0522, 5);
});

async function rider() {
  const user = await prisma.user.create({
    data: {
      fullName: 'Rider',
      phone: nextPhone(),
      role: UserRole.RIDER,
      accountStatus: 'ACTIVE',
      phoneVerifiedAt: NOW,
    },
  });
  const profile = await prisma.riderProfile.create({ data: { userId: user.id } });
  return { userId: user.id, riderProfileId: profile.id };
}

async function accuracyOf(riderProfileId: string): Promise<number | null> {
  const rows = await prisma.$queryRaw<Array<{ accuracy_metres: number | null }>>`
    SELECT accuracy_metres FROM rider_locations WHERE rider_profile_id = ${riderProfileId}::uuid
  `;
  return rows[0]?.accuracy_metres ?? null;
}

function nextPhone(): string {
  phone += 1;
  return `+263${phone}`;
}

async function applyHistoricalMigrations(): Promise<void> {
  const root = new URL('../../prisma/migrations/', import.meta.url);
  const names = readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name !== MIGRATION)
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
