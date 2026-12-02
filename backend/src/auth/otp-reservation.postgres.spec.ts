import { execFile } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { promisify } from 'node:util';
import pg from 'pg';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { AuthPurpose, AuthSubjectRole } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { OTP_IP_HOURLY_LIMIT, OTP_MAX_CHECK_ATTEMPTS, OTP_PHONE_HOURLY_LIMIT, OTP_SCOPE_CHANGE_MESSAGE, TWILIO_OTP_VALIDITY_MS } from './auth.constants.js';
import type { Clock } from './clock.js';
import type { PhoneVerificationProvider } from './phone-verification.provider.js';
import type { SessionService } from './session.service.js';
import { TooManyRequestsException } from './too-many-requests.exception.js';
import { UnauthorizedException } from '@nestjs/common';
import { hashSecret } from './token-hash.js';
import { WhatsAppAuthService } from './whatsapp-auth.service.js';

const exec = promisify(execFile);
const HOST = '127.0.0.1';
const PORT = 54371;
const DATABASE = 'otp_reservation';
const CONTAINER = 'riders-otp-reservation-pg';
const DISPOSABLE_URL = `postgresql://postgres:postgres@${HOST}:${PORT}/${DATABASE}`;
const PHONE = '+263771110001';
const LIMITED_PHONE = '+263771110002';
const PURPOSE_PHONE = '+263771110003';
const OUTSIDE_PHONE = '+263771110004';
const SID = `VE${'a'.repeat(32)}`;

let prisma: PrismaService | undefined;
let probe: pg.Client | undefined;
let started = false;
const previousDatabaseUrl = process.env.DATABASE_URL;
const previousSsl = process.env.DATABASE_SSL_CA;
const now = new Date('2026-10-23T12:00:00.000Z');
const sends: string[] = [];
let providerSawFreeLocks = false;

beforeAll(async () => {
  assertDisposableTarget();
  await exec('docker', ['rm', '-f', CONTAINER], { windowsHide: true }).catch(() => undefined);
  await exec('docker', [
    'run', '-d', '--name', CONTAINER,
    '--publish', `${HOST}:${PORT}:5432`,
    '--env', 'POSTGRES_PASSWORD=postgres',
    '--env', `POSTGRES_DB=${DATABASE}`,
    'postgis/postgis:17-3.5',
  ], { windowsHide: true, maxBuffer: 20 * 1024 * 1024 });
  started = true;
  probe = await waitForPostgres();
  const hosted = await probe.query("SELECT nspname FROM pg_namespace WHERE nspname IN ('auth', 'storage', 'supabase_migrations')");
  if (hosted.rows.length > 0) {
    throw new Error('Refusing a database that already contains hosted schemas');
  }
  const identity = await probe.query<{ current_database: string }>('SELECT current_database()');
  if (identity.rows[0]?.current_database !== DATABASE) {
    throw new Error('Refusing a database that is not the disposable OTP reservation database');
  }
  process.env.DATABASE_URL = DISPOSABLE_URL;
  delete process.env.DATABASE_SSL_CA;
  process.env.WHATSAPP_VERIFICATION_ENABLED = 'true';
  process.env.WHATSAPP_VERIFICATION_PROVIDER = 'twilio';
  process.env.WHATSAPP_VERIFICATION_SERVICE_SID = `VA${'c'.repeat(32)}`;
  process.env.WHATSAPP_VERIFICATION_SENDER = '+263771000000';
  delete process.env.PRIVATE_TEST_AUTH_ENABLED;
  delete process.env.DEV_OTP_ENABLED;
  await applyMigrations();
  prisma = new PrismaService();
  await prisma.$connect();
}, 300_000);

afterAll(async () => {
  await prisma?.$disconnect().catch(() => undefined);
  await probe?.end().catch(() => undefined);
  if (previousDatabaseUrl === undefined) {
    delete process.env.DATABASE_URL;
  } else {
    process.env.DATABASE_URL = previousDatabaseUrl;
  }
  if (previousSsl === undefined) {
    delete process.env.DATABASE_SSL_CA;
  } else {
    process.env.DATABASE_SSL_CA = previousSsl;
  }
  if (started) {
    await exec('docker', ['rm', '-f', CONTAINER], { windowsHide: true }).catch(() => undefined);
  }
}, 120_000);

it('reserves one challenge when two requests share a phone and purpose', async () => {
  const service = newService();
  const results = await Promise.allSettled([
    service.startRegistration(AuthSubjectRole.RIDER, registration(PHONE), '203.0.113.10'),
    service.startRegistration(AuthSubjectRole.RIDER, registration(PHONE), '203.0.113.11'),
  ]);
  expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
  expect(results.filter((result) => result.status === 'rejected' && result.reason instanceof TooManyRequestsException)).toHaveLength(1);
  expect(sends.filter((phone) => phone === PHONE)).toHaveLength(1);
  const rows = await database().authChallenge.findMany({ where: { phone: PHONE } });
  expect(rows).toHaveLength(1);
  expect(rows[0]?.status).toBe('PENDING');
  expect(await locksAreFree(PHONE, '203.0.113.10')).toBe(true);
  expect(await locksAreFree(PHONE, '203.0.113.11')).toBe(true);
});

it('does not let a second address bypass the phone limit', async () => {
  const service = newService();
  for (let index = 0; index < OTP_PHONE_HOURLY_LIMIT - 1; index += 1) {
    await service.startRegistration(AuthSubjectRole.RIDER, registration(LIMITED_PHONE), '203.0.113.20');
    now.setTime(now.getTime() + 61_000);
  }
  const before = await database().authChallenge.count({ where: { phone: LIMITED_PHONE } });
  const results = await Promise.allSettled([
    service.startRegistration(AuthSubjectRole.RIDER, registration(LIMITED_PHONE), '203.0.113.21'),
    service.startRegistration(AuthSubjectRole.RIDER, registration(LIMITED_PHONE), '198.51.100.21'),
  ]);
  expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
  expect(results.filter((result) => result.status === 'rejected' && result.reason instanceof TooManyRequestsException)).toHaveLength(1);
  expect(await database().authChallenge.count({ where: { phone: LIMITED_PHONE } })).toBe(before + 1);
  now.setTime(now.getTime() + 61_000);
  await expect(service.startRegistration(AuthSubjectRole.RIDER, registration(LIMITED_PHONE), '198.51.100.22'))
    .rejects.toBeInstanceOf(TooManyRequestsException);
  expect(await database().authChallenge.count({ where: { phone: LIMITED_PHONE } })).toBe(OTP_PHONE_HOURLY_LIMIT);
  expect(await locksAreFree(LIMITED_PHONE, '198.51.100.22')).toBe(true);
});

it('does not let concurrent requests from one address bypass the address limit', async () => {
  const service = newService();
  const remoteAddress = '203.0.113.30';
  for (let index = 0; index < OTP_IP_HOURLY_LIMIT - 1; index += 1) {
    await service.startRegistration(AuthSubjectRole.RIDER, registration(indexedPhone(index)), remoteAddress);
  }
  const before = await database().authChallenge.count({ where: { ipHash: hashSecret(remoteAddress) } });
  const results = await Promise.allSettled([
    service.startRegistration(AuthSubjectRole.RIDER, registration(indexedPhone(100)), remoteAddress),
    service.startRegistration(AuthSubjectRole.RIDER, registration(indexedPhone(101)), remoteAddress),
  ]);
  expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
  expect(results.filter((result) => result.status === 'rejected' && result.reason instanceof TooManyRequestsException)).toHaveLength(1);
  expect(await database().authChallenge.count({ where: { ipHash: hashSecret(remoteAddress) } })).toBe(before + 1);
  expect(await locksAreFree(indexedPhone(100), remoteAddress)).toBe(true);
});

it('keeps one pending purpose for a phone and releases locks after both outcomes', async () => {
  const service = newService();
  await service.startRegistration(AuthSubjectRole.RIDER, registration(PURPOSE_PHONE), '203.0.113.40');
  await expect(service.startLogin(AuthSubjectRole.RIDER, { phone: PURPOSE_PHONE, whatsappConsent: true }, '203.0.113.41'))
    .rejects.toBeInstanceOf(TooManyRequestsException);
  expect(await database().authChallenge.count({ where: { phone: PURPOSE_PHONE } })).toBe(1);
  const sentAt = now.getTime();
  now.setTime(sentAt + 61_000);
  await expect(service.startLogin(AuthSubjectRole.RIDER, { phone: PURPOSE_PHONE, whatsappConsent: true }, '203.0.113.41'))
    .rejects.toThrow(OTP_SCOPE_CHANGE_MESSAGE);
  expect(await database().authChallenge.count({ where: { phone: PURPOSE_PHONE } })).toBe(1);
  now.setTime(sentAt + TWILIO_OTP_VALIDITY_MS);
  await service.startLogin(AuthSubjectRole.RIDER, { phone: PURPOSE_PHONE, whatsappConsent: true }, '203.0.113.41');
  const rows = await database().authChallenge.findMany({ where: { phone: PURPOSE_PHONE }, orderBy: { createdAt: 'asc' } });
  expect(rows.map((row) => [row.purpose, row.status])).toEqual([
    [AuthPurpose.WHATSAPP_REGISTRATION, 'SUPERSEDED'],
    [AuthPurpose.LOGIN, 'PENDING'],
  ]);
  expect(await locksAreFree(PURPOSE_PHONE, '203.0.113.40')).toBe(true);
  expect(await locksAreFree(PURPOSE_PHONE, '203.0.113.41')).toBe(true);
});

it('calls the provider only after the reservation transaction has released its locks', async () => {
  providerSawFreeLocks = false;
  const service = newService();
  await service.startRegistration(AuthSubjectRole.CUSTOMER, registration(OUTSIDE_PHONE), '203.0.113.50');
  expect(providerSawFreeLocks).toBe(true);
  expect(sends).toContain(OUTSIDE_PHONE);
});

it('reserves failed checks atomically and does not revive a superseded challenge', async () => {
  const clock = new Date('2026-10-24T12:00:00.000Z');
  const phone = '+263771110090';
  const sid = `VE${'c'.repeat(32)}`;
  let checks = 0;
  let releaseChecks: (() => void) | undefined;
  const gate = new Promise<void>((resolve) => {
    releaseChecks = resolve;
  });
  let releaseWrong: (() => void) | undefined;
  const service = serviceFor(clock, {
    async send() {
      return { sid };
    },
    async check() {
      checks += 1;
      if (checks === 1) {
        await new Promise<void>((resolve) => {
          releaseWrong = resolve;
        });
        return false;
      }
      await gate;
      return false;
    },
  });
  await service.startRegistration(AuthSubjectRole.CUSTOMER, registration(phone), '203.0.113.90');
  const wrong = service.verifyRegistration(AuthSubjectRole.CUSTOMER, { phone, code: '000000' });
  await waitUntil(() => releaseWrong !== undefined);
  clock.setTime(clock.getTime() + 61_000);
  const scopeChange = service.startLogin(AuthSubjectRole.RIDER, { phone, whatsappConsent: true }, '203.0.113.91');
  await expect(scopeChange).rejects.toThrow(OTP_SCOPE_CHANGE_MESSAGE);
  const blocked = await database().authChallenge.findFirst({ where: { phone } });
  expect(blocked?.status).toBe('PENDING');
  expect(await database().authChallenge.count({ where: { phone } })).toBe(1);
  releaseWrong?.();
  await expect(wrong).rejects.toBeInstanceOf(UnauthorizedException);
  expect((await database().authChallenge.findFirst({ where: { id: blocked?.id } }))?.status).toBe('PENDING');

  clock.setTime(clock.getTime() + 61_000);
  const supersededPhone = '+263771110093';
  let releaseSameScope: (() => void) | undefined;
  const sameScope = serviceFor(clock, {
    async send() {
      return { sid };
    },
    async check() {
      if (!releaseSameScope) {
        await new Promise<void>((resolve) => {
          releaseSameScope = resolve;
        });
      }
      return false;
    },
  });
  await sameScope.startRegistration(AuthSubjectRole.CUSTOMER, registration(supersededPhone), '203.0.113.93');
  const lateFailure = sameScope.verifyRegistration(AuthSubjectRole.CUSTOMER, { phone: supersededPhone, code: '000000' });
  await waitUntil(() => releaseSameScope !== undefined);
  clock.setTime(clock.getTime() + 61_000);
  await sameScope.startRegistration(AuthSubjectRole.CUSTOMER, registration(supersededPhone), '203.0.113.94');
  const superseded = await database().authChallenge.findFirst({
    where: { phone: supersededPhone },
    orderBy: { createdAt: 'asc' },
  });
  expect(superseded?.status).toBe('SUPERSEDED');
  releaseSameScope?.();
  await expect(lateFailure).rejects.toBeInstanceOf(UnauthorizedException);
  expect((await database().authChallenge.findFirst({ where: { id: superseded?.id } }))?.status).toBe('SUPERSEDED');

  const limitedPhone = '+263771110091';
  checks = 0;
  const limited = serviceFor(clock, {
    async send() {
      return { sid };
    },
    async check() {
      checks += 1;
      await gate;
      return false;
    },
  });
  await limited.startRegistration(AuthSubjectRole.RIDER, registration(limitedPhone), '203.0.113.92');
  const attempts = Array.from({ length: OTP_MAX_CHECK_ATTEMPTS + 1 }, () => (
    limited.verifyRegistration(AuthSubjectRole.RIDER, { phone: limitedPhone, code: '000000' })
  ));
  const resultsPromise = Promise.allSettled(attempts);
  await waitUntil(() => checks === OTP_MAX_CHECK_ATTEMPTS);
  releaseChecks?.();
  const results = await resultsPromise;
  expect(results.filter((result) => result.status === 'rejected' && result.reason instanceof TooManyRequestsException)).toHaveLength(1);
  const row = await database().authChallenge.findFirst({ where: { phone: limitedPhone, status: 'LOCKED' } });
  expect(row?.checkAttempts).toBe(OTP_MAX_CHECK_ATTEMPTS);
  expect(checks).toBe(OTP_MAX_CHECK_ATTEMPTS);

  const thrownPhone = '+263771110094';
  let thrownChecks = 0;
  const thrown = serviceFor(clock, {
    async send() {
      return { sid };
    },
    async check() {
      thrownChecks += 1;
      throw new Error('provider check failed');
    },
  });
  await thrown.startRegistration(AuthSubjectRole.RIDER, registration(thrownPhone), '203.0.113.95');
  for (let attempt = 1; attempt <= OTP_MAX_CHECK_ATTEMPTS; attempt += 1) {
    await expect(thrown.verifyRegistration(AuthSubjectRole.RIDER, { phone: thrownPhone, code: '000000' })).rejects.toThrow('provider check failed');
  }
  const locked = await database().authChallenge.findFirst({ where: { phone: thrownPhone } });
  expect(locked?.status).toBe('LOCKED');
  expect(locked?.checkAttempts).toBe(OTP_MAX_CHECK_ATTEMPTS);
  await expect(thrown.verifyRegistration(AuthSubjectRole.RIDER, { phone: thrownPhone, code: '123456' }))
    .rejects.toBeInstanceOf(TooManyRequestsException);
  expect(thrownChecks).toBe(OTP_MAX_CHECK_ATTEMPTS);

  const acceptedPhone = '+263771110095';
  let acceptedChecks = 0;
  const accepted = serviceFor(clock, {
    async send() {
      return { sid };
    },
    async check() {
      acceptedChecks += 1;
      return acceptedChecks === OTP_MAX_CHECK_ATTEMPTS;
    },
  });
  await accepted.startRegistration(AuthSubjectRole.CUSTOMER, registration(acceptedPhone), '203.0.113.96');
  const previousAccessSecret = process.env.JWT_ACCESS_SECRET;
  process.env.JWT_ACCESS_SECRET = 'postgres-otp-test-access-secret-32';
  for (let attempt = 1; attempt < OTP_MAX_CHECK_ATTEMPTS; attempt += 1) {
    await expect(accepted.verifyRegistration(AuthSubjectRole.CUSTOMER, { phone: acceptedPhone, code: '000000' }))
      .rejects.toBeInstanceOf(UnauthorizedException);
  }
  await expect(accepted.verifyRegistration(AuthSubjectRole.CUSTOMER, { phone: acceptedPhone, code: '123456' }))
    .resolves.toMatchObject({ status: 'verified' });
  if (previousAccessSecret === undefined) {
    delete process.env.JWT_ACCESS_SECRET;
  } else {
    process.env.JWT_ACCESS_SECRET = previousAccessSecret;
  }
  const verified = await database().authChallenge.findFirst({ where: { phone: acceptedPhone } });
  expect(verified?.status).toBe('VERIFIED');
  expect(verified?.checkAttempts).toBe(OTP_MAX_CHECK_ATTEMPTS);

  const leftPhone = '+263771110096';
  const rightPhone = '+263771110097';
  let scopeSends = 0;
  const scopes = serviceFor(clock, {
    async send() {
      scopeSends += 1;
      return { sid };
    },
    async check() {
      return false;
    },
  });
  const raced = await Promise.allSettled([
    scopes.startRegistration(AuthSubjectRole.CUSTOMER, registration(leftPhone), '203.0.113.97'),
    scopes.startRegistration(AuthSubjectRole.RIDER, registration(leftPhone), '203.0.113.98'),
  ]);
  expect(raced.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
  expect(raced.filter((result) => result.status === 'rejected' && result.reason instanceof TooManyRequestsException && result.reason.message === OTP_SCOPE_CHANGE_MESSAGE)).toHaveLength(1);
  expect(scopeSends).toBe(1);
  expect(await database().authChallenge.count({ where: { phone: leftPhone } })).toBe(1);
  await scopes.startRegistration(AuthSubjectRole.RIDER, registration(rightPhone), '203.0.113.99');
  expect(await database().authChallenge.count({ where: { phone: rightPhone, status: 'PENDING' } })).toBe(1);
});

it('lets unrelated phones reserve concurrently without deadlocking', async () => {
  const service = newService();
  const first = indexedPhone(200);
  const second = indexedPhone(201);
  const results = await Promise.all([
    service.startRegistration(AuthSubjectRole.RIDER, registration(first), '203.0.113.60'),
    service.startRegistration(AuthSubjectRole.CUSTOMER, registration(second), '203.0.113.61'),
  ]);
  expect(results).toEqual([{ status: 'pending' }, { status: 'pending' }]);
  expect(await locksAreFree(first, '203.0.113.60')).toBe(true);
  expect(await locksAreFree(second, '203.0.113.61')).toBe(true);
});

function newService(): WhatsAppAuthService {
  return serviceFor(now, {
    async send(phone: string) {
      providerSawFreeLocks = await locksAreFree(phone, '203.0.113.50');
      sends.push(phone);
      return { sid: SID };
    },
    async check() {
      return false;
    },
  });
}

function serviceFor(clock: Date, verification: PhoneVerificationProvider): WhatsAppAuthService {
  const time: Clock = {
    concealmentMs: 0,
    now: () => new Date(clock.getTime()),
    pause: () => Promise.resolve(),
  };
  return new WhatsAppAuthService(
    database(),
    { async issue() { throw new Error('sessions are not used'); } } as unknown as SessionService,
    verification,
    time,
  );
}

async function waitUntil(ready: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    if (ready()) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('timed out waiting for the verification check');
}

function registration(phone: string) {
  return { phone, whatsappConsent: true };
}

function indexedPhone(index: number): string {
  return `+26377${String(index).padStart(7, '0')}`;
}

function database(): PrismaService {
  if (!prisma) {
    throw new Error('Disposable database is not connected');
  }
  return prisma;
}

function assertDisposableTarget(): void {
  if (DISPOSABLE_URL !== `postgresql://postgres:postgres@127.0.0.1:54371/otp_reservation`) {
    throw new Error('Refusing a database that is not the disposable OTP reservation database');
  }
}

async function locksAreFree(phone: string, remoteAddress: string): Promise<boolean> {
  assertDisposableTarget();
  const client = new pg.Client({ connectionString: DISPOSABLE_URL });
  await client.connect();
  try {
    const phoneKey = `otp-phone:${phone}`;
    const addressKey = `otp-ip:${hashSecret(remoteAddress)}`;
    const result = await client.query<{ phone_lock: boolean; address_lock: boolean }>(
      `SELECT pg_try_advisory_lock(('x' || substr(md5($1), 1, 16))::bit(64)::bigint) AS phone_lock,
              pg_try_advisory_lock(('x' || substr(md5($2), 1, 16))::bit(64)::bigint) AS address_lock`,
      [phoneKey, addressKey],
    );
    const row = result.rows[0];
    if (row?.phone_lock) {
      await client.query(`SELECT pg_advisory_unlock(('x' || substr(md5($1), 1, 16))::bit(64)::bigint)`, [phoneKey]);
    }
    if (row?.address_lock) {
      await client.query(`SELECT pg_advisory_unlock(('x' || substr(md5($1), 1, 16))::bit(64)::bigint)`, [addressKey]);
    }
    return row?.phone_lock === true && row.address_lock === true;
  } finally {
    await client.end();
  }
}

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
      for (const statement of sqlStatements(sql)) {
        await client.query(statement);
      }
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
      if (!dollar) {
        dollar = tag[0];
      } else if (dollar === tag[0]) {
        dollar = '';
      }
      current += tag[0];
      index += tag[0].length - 1;
      continue;
    }
    if (!dollar && sql[index] === ';') {
      if (current.trim()) {
        statements.push(current.trim());
      }
      current = '';
      continue;
    }
    current += sql[index];
  }
  if (current.trim()) {
    statements.push(current.trim());
  }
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
