import { execFile } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { promisify } from 'node:util';
import { INestApplication } from '@nestjs/common';
import { MODULE_METADATA } from '@nestjs/common/constants.js';
import { Test } from '@nestjs/testing';
import { PrismaPg } from '@prisma/adapter-pg';
import pg from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { AccessTokenService } from '../auth/access-token.service.js';
import { RiderAccessGuard } from '../auth/rider-access.guard.js';
import { RiderAccessService } from '../auth/rider-access.service.js';
import { PrismaClient, WalletPaymentStatus } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { EcocashPaymentProvider, type EcocashChargeRequest, type EcocashProviderResult, type EcocashTransaction } from './ecocash-client.js';
import { EcocashReconciliationWorker } from './ecocash-reconciliation.worker.js';
import { ecocashAutoCreditEnabled } from './ecocash-config.js';
import { LOOKUP_AGE_EXCEEDED, LOOKUP_AGE_PARKED_AT, reconcileEcocashTopUps, lookupEcocashTopUp, type PrismaClientLike } from './ecocash-top-up.js';
import { postEcocashCredit, reconcileUncreditedEcocashCredits, type EcocashCreditClient } from './ecocash-credit.js';
import { signedCentsFromDecimal } from './wallet-money.js';
import { EcocashAttemptHistoryController } from './ecocash-attempt-history.controller.js';
import { EcocashAttemptHistoryService } from './ecocash-attempt-history.service.js';
import { EcocashTopUpController } from './ecocash-top-up.controller.js';
import { EcocashTopUpService } from './ecocash-top-up.service.js';
import { RiderModule } from './rider.module.js';

const exec = promisify(execFile);
const HOST = '127.0.0.1';
const PORT = 54358;
const DATABASE = 'ecocash_phase1';
const CONTAINER = 'riders-ecocash-phase1-pg';
const DISPOSABLE_URL = `postgresql://postgres:postgres@${HOST}:${PORT}/${DATABASE}`;
const BACKEND = resolve(import.meta.dirname, '../..');
const USER_A = '00000000-0000-7000-8000-0000000000a1';
const USER_B = '00000000-0000-7000-8000-0000000000b1';
const USER_C = '00000000-0000-7000-8000-0000000000c1';
const ADMIN = '00000000-0000-7000-8000-0000000000ad';
const PROFILE_A = '00000000-0000-7000-8000-0000000000aa';
const PROFILE_B = '00000000-0000-7000-8000-0000000000bb';
const SESSION_A = '00000000-0000-7000-8000-0000000000c1';
const SESSION_B = '00000000-0000-7000-8000-0000000000c2';
const SESSION_C = '00000000-0000-7000-8000-0000000000c3';
const FAMILY_A = '00000000-0000-7000-8000-0000000000f1';
const FAMILY_B = '00000000-0000-7000-8000-0000000000f2';
const FAMILY_C = '00000000-0000-7000-8000-0000000000f3';
const SECRET = '0123456789abcdef0123456789abcdef';

let app: INestApplication;
let prisma: PrismaClient;
let observer: pg.Client;
let devBefore = '';
let devUrl = '';
const savedEnv = new Map<string, string | undefined>();
let provider: ScriptedProvider;

beforeAll(async () => {
  provider = new ScriptedProvider();
  devUrl = configuredDatabaseUrl();
  assertDevelopmentDatabase(devUrl);
  devBefore = await checksum(devUrl);
  assertDisposable(DISPOSABLE_URL);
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
  const identity = await observer.query('SELECT current_database() AS database');
  if (identity.rows[0]?.database !== DATABASE) {
    throw new Error('Disposable database identity did not match');
  }
  rememberEnv();
  process.env.DATABASE_URL = DISPOSABLE_URL;
  process.env.DATABASE_SSL_CA = '';
  process.env.NODE_ENV = 'development';
  process.env.JWT_ACCESS_SECRET = SECRET;
  process.env.ECOCASH_ENABLED = 'true';
  process.env.ECOCASH_TOP_UP_ENABLED = 'true';
  process.env.ECOCASH_ENVIRONMENT = 'sandbox';
  process.env.ECOCASH_SANDBOX_BASE_URL = 'https://developers.ecocash.co.zw';
  process.env.ECOCASH_USERNAME = 'sandbox-user';
  process.env.ECOCASH_PASSWORD = 'sandbox-pass';
  process.env.ECOCASH_MERCHANT_CODE = 'ABC123';
  process.env.ECOCASH_MERCHANT_NUMBER = '771234567';
  process.env.ECOCASH_MERCHANT_PIN = '2468';
  process.env.ECOCASH_TERMINAL_ID = 'TERM01';
  process.env.ECOCASH_LOCATION = 'Harare';
  process.env.ECOCASH_SUPER_MERCHANT_NAME = 'Riders';
  process.env.ECOCASH_MERCHANT_NAME = 'Riders';
  process.env.ECOCASH_PURCHASE_CATEGORY = 'Online Payment';
  process.env.ECOCASH_CHARGE_DESCRIPTION = 'Riders wallet top-up';
  process.env.ECOCASH_AUTO_CREDIT_ENABLED = 'false';
  for (const key of Object.keys(process.env)) {
    if (key.startsWith('RAILWAY_')) delete process.env[key];
  }
  delete process.env.TRUST_RAILWAY_EDGE_CLIENT_IP;
  delete process.env.ECOCASH_RECONCILIATION_ENABLED;
  delete process.env.ECOCASH_RECONCILE_MAX_AGE_MS;
  await applyMigrations(observer);
  prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: DISPOSABLE_URL }) });
  await prisma.$connect();
  await seed();
  const moduleRef = await Test.createTestingModule({
    controllers: registeredWalletControllers(),
    providers: [
      EcocashTopUpService,
      EcocashAttemptHistoryService,
      RiderAccessGuard,
      RiderAccessService,
      AccessTokenService,
      { provide: PrismaService, useValue: prisma },
      { provide: EcocashPaymentProvider, useValue: provider },
    ],
  }).compile();
  app = moduleRef.createNestApplication();
  await app.init();
  await app.listen(0, '127.0.0.1');
}, 300_000);

afterAll(async () => {
  await app?.close().catch(() => undefined);
  await prisma?.$disconnect().catch(() => undefined);
  await observer?.end().catch(() => undefined);
  await exec('docker', ['rm', '-f', CONTAINER], { windowsHide: true }).catch(() => undefined);
  for (const [key, value] of savedEnv) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  if (devUrl) {
    const after = await checksum(devUrl);
    if (after !== devBefore) {
      throw new Error('Development database checksum changed during EcoCash tests');
    }
  }
}, 60_000);

it('creates one pending payment for the authenticated rider and does not credit the wallet', async () => {
  const before = await financialSnapshot();
  provider.use(charged());
  let visibleDuringCharge = false;
  provider.onCharge = async () => {
    const rows = await observer.query('SELECT status, charge_attempted_at FROM wallet_payments WHERE provider = $1', ['ECOCASH']);
    visibleDuringCharge = rows.rows.length === 1 && rows.rows[0]?.charge_attempted_at !== null;
  };
  const response = await request(app.getHttpServer())
    .post('/riders/me/wallet/ecocash-top-ups')
    .set('authorization', await token(USER_A, 'RIDER', SESSION_A))
    .set('idempotency-key', 'top-up-1')
    .send({ amount: '2.50', currency: 'USD', endUserId: '0771234567' });
  expect(response.status).toBe(200);
  expect(response.body).toMatchObject({
    status: 'PENDING',
    amountCents: 250,
    currency: 'USD',
    payerMsisdn: '771234567',
    credited: false,
    replayed: false,
  });
  expect(visibleDuringCharge).toBe(true);
  expect(provider.charges).toBe(1);
  const stored = await prisma.walletPayment.findUnique({
    where: { id: response.body.paymentId },
    include: { riderWallet: true, entry: true },
  });
  expect(stored?.riderWallet.riderProfileId).toBe(PROFILE_A);
  expect(stored?.clientCorrelator).toMatch(/^[0-9]{16}$/);
  expect(stored?.referenceCode).toBe(`RDR${stored?.clientCorrelator}`);
  expect(stored?.entry).toBeNull();
  expect(await financialSnapshot()).toBe(before);
});

it('recovers the original payment without charging, crediting, or exposing another rider', async () => {
  const before = await financialSnapshot();
  const charges = provider.charges;
  const lookups = provider.lookups;
  const entries = await prisma.riderWalletEntry.count();
  const recovered = await request(app.getHttpServer())
    .post('/riders/me/wallet/ecocash-top-ups/recovery')
    .set('authorization', await token(USER_A, 'RIDER', SESSION_A))
    .set('idempotency-key', 'top-up-1')
    .send({ amount: '2.50', currency: 'USD', endUserId: '0771234567' });
  expect(recovered.status).toBe(200);
  expect(recovered.headers['cache-control']).toBe('private, no-store');
  expect(Object.keys(recovered.body).sort()).toEqual(['amount', 'createdAt', 'currency', 'paymentId', 'referenceCode', 'state']);
  expect(recovered.body).toMatchObject({ state: 'pending', amount: '2.50', currency: 'USD' });
  expect(JSON.stringify(recovered.body)).not.toContain('771234567');
  const unknown = await request(app.getHttpServer())
    .post('/riders/me/wallet/ecocash-top-ups/recovery')
    .set('authorization', await token(USER_A, 'RIDER', SESSION_A))
    .set('idempotency-key', 'missing-top-up')
    .send({ amount: '2.50', currency: 'USD', endUserId: '0771234567' });
  const differentAmount = await request(app.getHttpServer())
    .post('/riders/me/wallet/ecocash-top-ups/recovery')
    .set('authorization', await token(USER_A, 'RIDER', SESSION_A))
    .set('idempotency-key', 'top-up-1')
    .send({ amount: '9.00', currency: 'USD', endUserId: '0771234567' });
  const differentSubscriber = await request(app.getHttpServer())
    .post('/riders/me/wallet/ecocash-top-ups/recovery')
    .set('authorization', await token(USER_A, 'RIDER', SESSION_A))
    .set('idempotency-key', 'top-up-1')
    .send({ amount: '2.50', currency: 'USD', endUserId: '0771111111' });
  const otherRider = await request(app.getHttpServer())
    .post('/riders/me/wallet/ecocash-top-ups/recovery')
    .set('authorization', await token(USER_B, 'RIDER', SESSION_B))
    .set('idempotency-key', 'top-up-1')
    .send({ amount: '2.50', currency: 'USD', endUserId: '0771234567' });
  expect(unknown.status).toBe(404);
  expect(differentAmount.status).toBe(409);
  expect(differentSubscriber.status).toBe(409);
  expect(otherRider.status).toBe(404);
  process.env.ECOCASH_TOP_UP_ENABLED = 'false';
  const blocked = await request(app.getHttpServer())
    .post('/riders/me/wallet/ecocash-top-ups')
    .set('authorization', await token(USER_A, 'RIDER', SESSION_A))
    .set('idempotency-key', 'top-up-disabled')
    .send({ amount: '2.50', currency: 'USD', endUserId: '0771234567' });
  const stillRecovered = await request(app.getHttpServer())
    .post('/riders/me/wallet/ecocash-top-ups/recovery')
    .set('authorization', await token(USER_A, 'RIDER', SESSION_A))
    .set('idempotency-key', 'top-up-1')
    .send({ amount: '2.50', currency: 'USD', endUserId: '0771234567' });
  process.env.ECOCASH_TOP_UP_ENABLED = 'true';
  expect(blocked.status).toBe(503);
  expect(stillRecovered.status).toBe(200);
  expect(provider.charges).toBe(charges);
  expect(provider.lookups).toBe(lookups);
  expect(await prisma.riderWalletEntry.count()).toBe(entries);
  const stored = await prisma.walletPayment.findUnique({ where: { idempotencyKey: 'top-up-1' } });
  expect(stored?.status).toBe('PENDING');
  expect(await financialSnapshot()).toBe(before);
});

it('rejects a missing key, an invalid number, and a non-positive amount before any charge', async () => {
  provider.reset(charged());
  const missing = await request(app.getHttpServer())
    .post('/riders/me/wallet/ecocash-top-ups')
    .set('authorization', await token(USER_A, 'RIDER', SESSION_A))
    .send({ amount: '2.50', endUserId: '0771234567' });
  const invalidNumber = await request(app.getHttpServer())
    .post('/riders/me/wallet/ecocash-top-ups')
    .set('authorization', await token(USER_A, 'RIDER', SESSION_A))
    .set('idempotency-key', 'bad-number')
    .send({ amount: '2.50', endUserId: '123' });
  const zero = await request(app.getHttpServer())
    .post('/riders/me/wallet/ecocash-top-ups')
    .set('authorization', await token(USER_A, 'RIDER', SESSION_A))
    .set('idempotency-key', 'zero')
    .send({ amount: '0.00', endUserId: '0771234567' });
  const wrongCurrency = await request(app.getHttpServer())
    .post('/riders/me/wallet/ecocash-top-ups')
    .set('authorization', await token(USER_A, 'RIDER', SESSION_A))
    .set('idempotency-key', 'zwg')
    .send({ amount: '2.50', currency: 'ZWG', endUserId: '0771234567' });
  expect(missing.status).toBe(400);
  expect(invalidNumber.status).toBe(400);
  expect(zero.status).toBe(400);
  expect(wrongCurrency.status).toBe(503);
  expect(wrongCurrency.body.code).toBe('PAYMENT_METHOD_UNAVAILABLE');
  expect(provider.charges).toBe(0);
  expect(JSON.stringify([missing.body, invalidNumber.body, zero.body, wrongCurrency.body])).not.toContain('sandbox-pass');
});

it('replays the same key and rejects a changed payload, another rider, or a second open payment', async () => {
  provider.reset(charged());
  const open = await prisma.walletPayment.findFirstOrThrow({
    where: { riderWallet: { riderProfileId: PROFILE_A }, status: 'PENDING' },
  });
  const retry = await postTopUp(USER_A, SESSION_A, 'RIDER', 'top-up-1', { amount: '2.50', endUserId: '0771234567' });
  const changed = await postTopUp(USER_A, SESSION_A, 'RIDER', 'top-up-1', { amount: '3.00', endUserId: '0771234567' });
  const secondKey = await postTopUp(USER_A, SESSION_A, 'RIDER', 'second-open', { amount: '1.00', endUserId: '0771234567' });
  const otherRider = await postTopUp(USER_B, SESSION_B, 'RIDER', 'top-up-1', { amount: '2.50', endUserId: '0771234567' });
  expect(retry.status).toBe(200);
  expect(retry.body.paymentId).toBe(open.id);
  expect(retry.body.replayed).toBe(true);
  expect(changed.status).toBe(409);
  expect(secondKey.status).toBe(409);
  expect(otherRider.status).toBe(409);
  expect(provider.charges).toBe(0);
  const lookup = await request(app.getHttpServer())
    .post(`/riders/me/wallet/ecocash-top-ups/${open.id}/lookup`)
    .set('authorization', await token(USER_B, 'RIDER', SESSION_B));
  expect(lookup.status).toBe(404);
  expect(JSON.stringify(lookup.body)).not.toContain(open.clientCorrelator);
});

it('allows one charge when the same key or two keys race', async () => {
  provider.reset(charged());
  const sameKey = await Promise.all([
    postTopUp(USER_B, SESSION_B, 'RIDER', 'race-same', { amount: '1.50', endUserId: '0771234567' }),
    postTopUp(USER_B, SESSION_B, 'RIDER', 'race-same', { amount: '1.50', endUserId: '0771234567' }),
  ]);
  expect(sameKey.every((response) => response.status === 200)).toBe(true);
  expect(new Set(sameKey.map((response) => response.body.paymentId)).size).toBe(1);
  await releaseWallet(PROFILE_B);
  provider.reset(charged());
  const differentKeys = await Promise.allSettled([
    postTopUp(USER_B, SESSION_B, 'RIDER', 'race-a', { amount: '4.00', endUserId: '0771234567' }),
    postTopUp(USER_B, SESSION_B, 'RIDER', 'race-b', { amount: '4.00', endUserId: '0771234567' }),
  ]);
  const fulfilled = differentKeys.filter((result) => result.status === 'fulfilled').map((result) => result.value);
  expect(differentKeys.every((result) => result.status === 'fulfilled')).toBe(true);
  expect(fulfilled.every((response) => response.status === 200)).toBe(true);
  expect(new Set(fulfilled.map((response) => response.body.paymentId)).size).toBe(1);
  const rows = await prisma.walletPayment.count({
    where: { riderWallet: { riderProfileId: PROFILE_B }, status: { in: ['PENDING', 'UNRESOLVED'] } },
  });
  expect(rows).toBe(1);
  expect(provider.charges).toBe(1);
  const changedAmount = await postTopUp(USER_B, SESSION_B, 'RIDER', 'race-c', { amount: '5.00', endUserId: '0771234567' });
  expect(changedAmount.status).toBe(409);
  expect(provider.charges).toBe(1);
  await releaseWallet(PROFILE_B);
  provider.reset(charged());
  const mixed = await Promise.all([
    postTopUp(USER_B, SESSION_B, 'RIDER', 'race-d', { amount: '6.00', endUserId: '0771234567' }),
    postTopUp(USER_B, SESSION_B, 'RIDER', 'race-e', { amount: '7.00', endUserId: '0771234567' }),
  ]);
  expect(mixed.map((response) => response.status).sort()).toEqual([200, 409]);
  expect(provider.charges).toBe(1);
  await releaseWallet(PROFILE_A);
  await releaseWallet(PROFILE_B);
  provider.reset(charged());
  const sharedKey = await Promise.all([
    postTopUp(USER_A, SESSION_A, 'RIDER', 'shared-key', { amount: '1.00', endUserId: '0771234567' }),
    postTopUp(USER_B, SESSION_B, 'RIDER', 'shared-key', { amount: '1.00', endUserId: '0771234567' }),
  ]);
  expect(sharedKey.map((response) => response.status).sort()).toEqual([200, 409]);
  expect(provider.charges).toBe(1);
  expect(JSON.stringify(sharedKey.map((response) => response.body))).not.toMatch(/25P02|prisma|sandbox-pass|2468/i);
  const sharedRows = await prisma.walletPayment.count({ where: { idempotencyKey: 'shared-key' } });
  expect(sharedRows).toBe(1);
});

it('does not send a second charge after a timeout, an HTTP 500, or a crash once the attempt is recorded', async () => {
  await releaseWallet(PROFILE_A);
  const before = await financialSnapshot();
  provider.reset({ kind: 'uncertain', reason: 'timeout' });
  const timedOut = await postTopUp(USER_A, SESSION_A, 'RIDER', 'timeout-1', { amount: '1.25', endUserId: '0771234567' });
  expect(timedOut.body.status).toBe('PENDING');
  const retry = await postTopUp(USER_A, SESSION_A, 'RIDER', 'timeout-1', { amount: '1.25', endUserId: '0771234567' });
  expect(retry.body.paymentId).toBe(timedOut.body.paymentId);
  expect(provider.charges).toBe(1);
  await releaseWallet(PROFILE_A);
  provider.reset({ kind: 'uncertain', reason: 'unavailable' });
  const serverError = await postTopUp(USER_A, SESSION_A, 'RIDER', 'server-1', { amount: '1.25', endUserId: '0771234567' });
  const serverRetry = await postTopUp(USER_A, SESSION_A, 'RIDER', 'server-1', { amount: '1.25', endUserId: '0771234567' });
  expect(serverError.body.status).toBe('PENDING');
  expect(serverRetry.body.replayed).toBe(true);
  expect(provider.charges).toBe(1);
  await releaseWallet(PROFILE_A);
  provider.reset({ kind: 'uncertain', reason: 'timeout' });
  provider.throwOnCharge = true;
  const crashed = await postTopUp(USER_A, SESSION_A, 'RIDER', 'crash-1', { amount: '1.25', endUserId: '0771234567' });
  expect(crashed.status).toBe(200);
  expect(crashed.body.status).toBe('PENDING');
  provider.throwOnCharge = false;
  const afterCrash = await postTopUp(USER_A, SESSION_A, 'RIDER', 'crash-1', { amount: '1.25', endUserId: '0771234567' });
  expect(afterCrash.body.paymentId).toBe(crashed.body.paymentId);
  expect(provider.charges).toBe(1);
  const claimed = await prisma.walletPayment.findUniqueOrThrow({ where: { id: crashed.body.paymentId } });
  expect(claimed.chargeAttemptedAt).not.toBeNull();
  expect(await financialSnapshot()).toBe(before);
});

it('looks up a charged payment without crediting and keeps ownership', async () => {
  await releaseWallet(PROFILE_A);
  const before = await financialSnapshot();
  provider.reset(charged());
  const started = await postTopUp(USER_A, SESSION_A, 'RIDER', 'lookup-1', { amount: '2.00', endUserId: '0771234567' });
  provider.reset(charged(started.body.clientCorrelator, started.body.referenceCode, started.body.providerReference, 200, 'USD'));
  const lookedUp = await request(app.getHttpServer())
    .post(`/riders/me/wallet/ecocash-top-ups/${started.body.paymentId}/lookup`)
    .set('authorization', await token(USER_A, 'RIDER', SESSION_A));
  expect(lookedUp.status).toBe(200);
  expect(lookedUp.body).toMatchObject({ status: 'VERIFIED', credited: false, providerReference: started.body.providerReference });
  const again = await request(app.getHttpServer())
    .post(`/riders/me/wallet/ecocash-top-ups/${started.body.paymentId}/lookup`)
    .set('authorization', await token(USER_A, 'RIDER', SESSION_A));
  expect(again.body.status).toBe('VERIFIED');
  expect(provider.lookups).toBe(1);
  const entry = await prisma.riderWalletEntry.count({ where: { walletPaymentId: started.body.paymentId } });
  expect(entry).toBe(0);
  expect(await financialSnapshot()).toBe(before);
});

it('does not let a later decline overwrite a verified lookup that was already stored', async () => {
  await releaseWallet(PROFILE_A);
  provider.reset(charged());
  const started = await postTopUp(USER_A, SESSION_A, 'RIDER', 'stale-1', { amount: '2.00', endUserId: '0771234567' });
  provider.blockLookups = true;
  const first = request(app.getHttpServer())
    .post(`/riders/me/wallet/ecocash-top-ups/${started.body.paymentId}/lookup`)
    .set('authorization', await token(USER_A, 'RIDER', SESSION_A));
  const second = request(app.getHttpServer())
    .post(`/riders/me/wallet/ecocash-top-ups/${started.body.paymentId}/lookup`)
    .set('authorization', await token(USER_A, 'RIDER', SESSION_A));
  const pending = Promise.all([first, second]);
  await waitFor(() => provider.blocks.length === 2);
  provider.blocks[0]?.(charged(started.body.clientCorrelator, started.body.referenceCode, started.body.providerReference, 200, 'USD'));
  await waitFor(async () => (await prisma.walletPayment.findUnique({ where: { id: started.body.paymentId } }))?.status === WalletPaymentStatus.VERIFIED);
  provider.blocks[1]?.({ kind: 'declined', httpStatus: 422, responseCode: '05' });
  await pending;
  const stored = await prisma.walletPayment.findUnique({ where: { id: started.body.paymentId } });
  expect(stored?.status).toBe(WalletPaymentStatus.VERIFIED);
}, 20_000);

it('rejects unauthenticated, expired, and customer requests', async () => {
  const open = await request(app.getHttpServer())
    .post('/riders/me/wallet/ecocash-top-ups')
    .send({ amount: '1.00', endUserId: '0771234567' });
  const expired = await request(app.getHttpServer())
    .post('/riders/me/wallet/ecocash-top-ups')
    .set('authorization', await token(USER_A, 'RIDER', SESSION_A, -2_000))
    .set('idempotency-key', 'expired')
    .send({ amount: '1.00', endUserId: '0771234567' });
  const customer = await postTopUp(USER_C, SESSION_C, 'CUSTOMER', 'customer-1', { amount: '1.00', endUserId: '0771234567' });
  const malformed = await request(app.getHttpServer())
    .post('/riders/me/wallet/ecocash-top-ups/not-a-uuid/lookup')
    .set('authorization', await token(USER_A, 'RIDER', SESSION_A));
  expect(open.status).toBe(401);
  expect(expired.status).toBe(401);
  expect(customer.status).toBe(403);
  expect(malformed.status).toBe(400);
  expect(JSON.stringify([open.body, expired.body, customer.body, malformed.body])).not.toMatch(/prisma|sandbox-pass|2468/i);
});

it('does not let expiry conceal a later confirmed charge', async () => {
  await releaseWallet(PROFILE_A);
  provider.reset({ kind: 'not_found' });
  const started = await postTopUp(USER_A, SESSION_A, 'RIDER', 'expired-1', { amount: '1.10', endUserId: '0771234567' });
  await prisma.walletPayment.update({
    where: { id: started.body.paymentId },
    data: { expiresAt: new Date(Date.now() - 1000) },
  });
  const expired = await request(app.getHttpServer())
    .post(`/riders/me/wallet/ecocash-top-ups/${started.body.paymentId}/lookup`)
    .set('authorization', await token(USER_A, 'RIDER', SESSION_A));
  expect(expired.body.status).toBe('EXPIRED');
  provider.reset(charged(started.body.clientCorrelator, started.body.referenceCode));
  const lateMissing = await request(app.getHttpServer())
    .post(`/riders/me/wallet/ecocash-top-ups/${started.body.paymentId}/lookup`)
    .set('authorization', await token(USER_A, 'RIDER', SESSION_A));
  expect(lateMissing.body.status).toBe('UNRESOLVED');
  expect(lateMissing.body.credited).toBe(false);
  const stored = await prisma.walletPayment.findUniqueOrThrow({ where: { id: started.body.paymentId } });
  expect(stored.lastProviderResponseCode).toBe('AMOUNT_CURRENCY_UNVERIFIED');
  provider.reset(charged(started.body.clientCorrelator, started.body.referenceCode, stored.providerTransactionId ?? 'MP-LOOKUP', 110, 'USD'));
  const late = await request(app.getHttpServer())
    .post(`/riders/me/wallet/ecocash-top-ups/${started.body.paymentId}/lookup`)
    .set('authorization', await token(USER_A, 'RIDER', SESSION_A));
  expect(late.body.status).toBe('VERIFIED');
  expect(late.body.credited).toBe(false);
  expect(provider.charges).toBe(0);
  expect(provider.lookups).toBe(1);
});

it('recovers a failed payment from a later complete charge without posting another charge', async () => {
  await releaseWallet(PROFILE_A);
  const before = await financialSnapshot();
  provider.reset({ kind: 'declined', httpStatus: 422, responseCode: '05' });
  const started = await postTopUp(USER_A, SESSION_A, 'RIDER', 'failed-recover', { amount: '1.40', endUserId: '0771234567' });
  expect(started.body.status).toBe('FAILED');
  provider.reset(charged(started.body.clientCorrelator, started.body.referenceCode, 'MP-LATE', 140, 'USD'));
  const recovered = await request(app.getHttpServer())
    .post(`/riders/me/wallet/ecocash-top-ups/${started.body.paymentId}/lookup`)
    .set('authorization', await token(USER_A, 'RIDER', SESSION_A));
  expect(recovered.body).toMatchObject({ status: 'VERIFIED', credited: false });
  expect(provider.charges).toBe(0);
  expect(provider.lookups).toBe(1);
  expect(await financialSnapshot()).toBe(before);
});

it('reconciles a claimed payment by lookup and does not send another charge', async () => {
  await releaseWallet(PROFILE_A);
  const before = await financialSnapshot();
  provider.reset({ kind: 'uncertain', reason: 'timeout' });
  const started = await postTopUp(USER_A, SESSION_A, 'RIDER', 'reconcile-1', { amount: '1.25', endUserId: '0771234567' });
  await prisma.walletPayment.update({
    where: { id: started.body.paymentId },
    data: { nextLookupAt: new Date(Date.now() - 1000) },
  });
  provider.reset(charged(started.body.clientCorrelator, started.body.referenceCode, 'MP-RECON', 125, 'USD'));
  const processed = await Promise.all([
    reconcileEcocashTopUps(prisma as unknown as PrismaClientLike, provider),
    reconcileEcocashTopUps(prisma as unknown as PrismaClientLike, provider),
  ]);
  expect(processed.reduce((sum, count) => sum + count, 0)).toBe(1);
  expect(provider.charges).toBe(0);
  expect(provider.lookups).toBe(1);
  const stored = await prisma.walletPayment.findUniqueOrThrow({ where: { id: started.body.paymentId } });
  expect(stored.status).toBe(WalletPaymentStatus.VERIFIED);
  expect(await prisma.riderWalletEntry.count({ where: { walletPaymentId: stored.id } })).toBe(0);
  expect(await financialSnapshot()).toBe(before);
});

it('does not look up a due payment while scheduled reconciliation is disabled', async () => {
  await releaseWallet(PROFILE_A);
  await parkDuePayments();
  delete process.env.ECOCASH_RECONCILIATION_ENABLED;
  provider.reset({ kind: 'uncertain', reason: 'timeout' });
  const started = await postTopUp(USER_A, SESSION_A, 'RIDER', 'schedule-off', { amount: '1.05', endUserId: '0771234567' });
  await prisma.walletPayment.update({
    where: { id: started.body.paymentId },
    data: { nextLookupAt: new Date(Date.now() - 1000) },
  });
  provider.reset({ kind: 'uncertain', reason: 'timeout' });
  const worker = reconciliationWorker();
  expect(await worker.run()).toBe(0);
  expect(provider.lookups).toBe(0);
  expect(provider.charges).toBe(0);
  expect(await prisma.riderWalletEntry.count({ where: { walletPaymentId: started.body.paymentId } })).toBe(0);
});

it('reconciles pending and unresolved payments after restart without charging or crediting', async () => {
  await releaseWallet(PROFILE_A);
  await parkDuePayments();
  const before = await financialSnapshot();
  process.env.ECOCASH_TOP_UP_ENABLED = 'false';
  process.env.ECOCASH_RECONCILIATION_ENABLED = 'true';
  process.env.ECOCASH_AUTO_CREDIT_ENABLED = 'false';
  try {
    provider.reset({ kind: 'uncertain', reason: 'timeout' });
    process.env.ECOCASH_TOP_UP_ENABLED = 'true';
    const started = await postTopUp(USER_A, SESSION_A, 'RIDER', 'schedule-pending', { amount: '1.15', endUserId: '0771234567' });
    process.env.ECOCASH_TOP_UP_ENABLED = 'false';
    await prisma.walletPayment.update({
      where: { id: started.body.paymentId },
      data: { nextLookupAt: new Date(Date.now() - 1000) },
    });
    provider.reset({ kind: 'pending', httpStatus: 200, transaction: {
      clientCorrelator: started.body.clientCorrelator,
      referenceCode: started.body.referenceCode,
      endUserId: '771234567',
      ecocashReference: null,
      serverReferenceCode: null,
      transactionOperationStatus: 'PENDING SUBSCRIBER VALIDATION',
      responseCode: null,
      requestedAmountCents: 115,
      chargedAmountCents: 0,
      currency: 'USD',
    } });
    const first = reconciliationWorker();
    expect(await first.run()).toBe(1);
    expect(provider.charges).toBe(0);
    const pending = await prisma.walletPayment.findUniqueOrThrow({ where: { id: started.body.paymentId } });
    expect(pending.status).toBe(WalletPaymentStatus.PENDING);
    expect(pending.nextLookupAt && pending.nextLookupAt.getTime()).toBeGreaterThan(Date.now());
    provider.throwOnLookup = true;
    await prisma.walletPayment.update({
      where: { id: started.body.paymentId },
      data: { nextLookupAt: new Date(Date.now() - 1000), status: WalletPaymentStatus.UNRESOLVED },
    });
    const restarted = reconciliationWorker();
    await expect(restarted.run()).resolves.toBe(1);
    const unresolved = await prisma.walletPayment.findUniqueOrThrow({ where: { id: started.body.paymentId } });
    expect(unresolved.status).toBe(WalletPaymentStatus.UNRESOLVED);
    provider.reset(charged(unresolved.clientCorrelator ?? '', unresolved.referenceCode ?? '', 'MP-DELAYED', 115, 'USD'));
    await prisma.walletPayment.update({
      where: { id: started.body.paymentId },
      data: { nextLookupAt: new Date(Date.now() - 1000) },
    });
    expect(await reconciliationWorker().run()).toBe(1);
    const verified = await prisma.walletPayment.findUniqueOrThrow({ where: { id: started.body.paymentId } });
    expect(verified.status).toBe(WalletPaymentStatus.VERIFIED);
    expect(await prisma.riderWalletEntry.count({ where: { walletPaymentId: verified.id } })).toBe(0);
    expect(provider.charges).toBe(0);
    expect(await financialSnapshot()).toBe(before);
  } finally {
    process.env.ECOCASH_TOP_UP_ENABLED = 'true';
    delete process.env.ECOCASH_RECONCILIATION_ENABLED;
    process.env.ECOCASH_AUTO_CREDIT_ENABLED = 'false';
  }
});

it('lets one scheduler claim a payment while another instance and the rider also look it up', async () => {
  await releaseWallet(PROFILE_A);
  await parkDuePayments();
  const before = await financialSnapshot();
  process.env.ECOCASH_RECONCILIATION_ENABLED = 'true';
  try {
    provider.reset({ kind: 'uncertain', reason: 'timeout' });
    const started = await postTopUp(USER_A, SESSION_A, 'RIDER', 'schedule-race', { amount: '1.25', endUserId: '0771234567' });
    const stored = await prisma.walletPayment.findUniqueOrThrow({ where: { id: started.body.paymentId } });
    await prisma.walletPayment.update({
      where: { id: stored.id },
      data: { nextLookupAt: new Date(Date.now() - 1000) },
    });
    provider.reset(charged(stored.clientCorrelator ?? '', stored.referenceCode ?? '', 'MP-RACE', 125, 'USD'));
    provider.blockLookups = true;
    const first = reconciliationWorker().run();
    const second = reconciliationWorker().run();
    const rider = request(app.getHttpServer())
      .post(`/riders/me/wallet/ecocash-top-ups/${stored.id}/lookup`)
      .set('authorization', await token(USER_A, 'RIDER', SESSION_A));
    const deadline = Date.now() + 5000;
    while (provider.blocks.length < 1 && Date.now() < deadline) {
      await new Promise((resolveWait) => setTimeout(resolveWait, 20));
    }
    expect(provider.charges).toBe(0);
    const proof = charged(stored.clientCorrelator ?? '', stored.referenceCode ?? '', 'MP-RACE', 125, 'USD');
    for (const resume of [...provider.blocks]) resume(proof);
    provider.blockLookups = false;
    await Promise.all([first, second, rider]);
    const verified = await prisma.walletPayment.findUniqueOrThrow({ where: { id: stored.id } });
    expect(verified.status).toBe(WalletPaymentStatus.VERIFIED);
    expect(await prisma.riderWalletEntry.count({ where: { walletPaymentId: stored.id } })).toBe(0);
    expect(provider.charges).toBe(0);
    expect(await financialSnapshot()).toBe(before);
  } finally {
    provider.blockLookups = false;
    for (const resume of provider.blocks) resume({ kind: 'uncertain', reason: 'timeout' });
    delete process.env.ECOCASH_RECONCILIATION_ENABLED;
  }
});

it('limits a pass to the requested batch and parks an aged payment for later investigation', async () => {
  await releaseWallet(PROFILE_A);
  await releaseWallet(PROFILE_B);
  await parkDuePayments();
  const before = await financialSnapshot();
  process.env.ECOCASH_RECONCILIATION_ENABLED = 'true';
  process.env.ECOCASH_RECONCILE_MAX_AGE_MS = String(15 * 60 * 1000);
  try {
    provider.reset({ kind: 'uncertain', reason: 'timeout' });
    const first = await postTopUp(USER_A, SESSION_A, 'RIDER', 'schedule-batch-a', { amount: '1.30', endUserId: '0771234567' });
    const second = await postTopUp(USER_B, SESSION_B, 'RIDER', 'schedule-batch-b', { amount: '1.35', endUserId: '0771234567' });
    const now = Date.now();
    await prisma.walletPayment.update({
      where: { id: first.body.paymentId },
      data: { nextLookupAt: new Date(now - 1000) },
    });
    await prisma.walletPayment.update({
      where: { id: second.body.paymentId },
      data: { nextLookupAt: new Date(now - 5000), chargeAttemptedAt: new Date(now - 16 * 60 * 1000), status: WalletPaymentStatus.UNRESOLVED },
    });
    provider.reset({ kind: 'not_found' });
    expect(await reconcileEcocashTopUps(prisma as unknown as PrismaClientLike, provider, new Date(), 1)).toBe(1);
    expect(provider.lookups).toBe(0);
    const aged = await prisma.walletPayment.findUniqueOrThrow({ where: { id: second.body.paymentId } });
    expect(aged.status).toBe(WalletPaymentStatus.UNRESOLVED);
    expect(aged.nextLookupAt?.toISOString()).toBe(LOOKUP_AGE_PARKED_AT.toISOString());
    expect(await prisma.walletPaymentException.findUnique({ where: { walletPaymentId: aged.id } })).toMatchObject({ code: LOOKUP_AGE_EXCEEDED });
    const waiting = await prisma.walletPayment.findUniqueOrThrow({ where: { id: first.body.paymentId } });
    expect(waiting.status).toBe(WalletPaymentStatus.PENDING);
    expect(waiting.nextLookupAt && waiting.nextLookupAt.getTime()).toBeLessThan(now);
    provider.reset(charged(waiting.clientCorrelator ?? '', waiting.referenceCode ?? '', 'MP-BATCH', 130, 'USD'));
    expect(await reconciliationWorker().run()).toBe(1);
    expect(provider.lookups).toBe(1);
    expect(provider.charges).toBe(0);
    provider.lookupQueue.push(charged(aged.clientCorrelator ?? '', aged.referenceCode ?? '', 'MP-AGED', 135, 'USD'));
    const investigated = await request(app.getHttpServer())
      .post(`/riders/me/wallet/ecocash-top-ups/${aged.id}/lookup`)
      .set('authorization', await token(USER_B, 'RIDER', SESSION_B));
    expect(investigated.body).toMatchObject({ status: 'VERIFIED', credited: false });
    expect(await prisma.riderWalletEntry.count({ where: { walletPaymentId: { in: [first.body.paymentId, second.body.paymentId] } } })).toBe(0);
    expect(await financialSnapshot()).toBe(before);
  } finally {
    delete process.env.ECOCASH_RECONCILIATION_ENABLED;
    delete process.env.ECOCASH_RECONCILE_MAX_AGE_MS;
  }
});

it('ignores a client attempt to set status, provider reference, or credited', async () => {
  await releaseWallet(PROFILE_A);
  provider.reset(charged());
  const response = await postTopUp(USER_A, SESSION_A, 'RIDER', 'forged-1', {
    amount: '1.00',
    endUserId: '0771234567',
    status: 'VERIFIED',
    credited: true,
    providerTransactionId: 'MP-FORGED',
    walletId: PROFILE_B,
  });
  expect(response.status).toBe(200);
  expect(response.body.status).toBe('PENDING');
  expect(response.body.credited).toBe(false);
  expect(response.body.providerReference).not.toBe('MP-FORGED');
  const stored = await prisma.walletPayment.findUnique({ where: { id: response.body.paymentId }, include: { riderWallet: true } });
  expect(stored?.riderWallet.riderProfileId).toBe(PROFILE_A);
  expect(stored?.providerTransactionId).toBe(response.body.providerReference);
  expect(stored?.providerTransactionId).not.toBe('MP-FORGED');
});

it('keeps admin receipts unchanged and enforces the payment unique indexes', async () => {
  await releaseWallet(PROFILE_A);
  await releaseWallet(PROFILE_B);
  const before = await financialSnapshot();
  const adminBefore = await prisma.walletPayment.findMany({
    where: { method: { in: ['CASH', 'ECOCASH'] } },
    orderBy: { id: 'asc' },
  });
  provider.reset(charged());
  const created = await postTopUp(USER_A, SESSION_A, 'RIDER', 'unique-1', { amount: '1.00', endUserId: '0771234567' });
  const stored = await prisma.walletPayment.findUniqueOrThrow({ where: { id: created.body.paymentId } });
  const walletB = await prisma.riderWallet.findUniqueOrThrow({ where: { riderProfileId_currency: { riderProfileId: PROFILE_B, currency: 'USD' } } });
  await expect(observer.query(duplicatePaymentSql('client'), [
    walletB.id, 'unique-correlator', 'b'.repeat(64), stored.clientCorrelator, 'RDR3234567890123456',
  ])).rejects.toMatchObject({ code: '23505', constraint: 'wallet_payments_client_correlator_key' });
  await expect(observer.query(duplicatePaymentSql('reference'), [
    walletB.id, 'unique-reference', 'c'.repeat(64), '3234567890123456', stored.referenceCode,
  ])).rejects.toMatchObject({ code: '23505', constraint: 'wallet_payments_reference_code_key' });
  await expect(observer.query(duplicatePaymentSql('idempotency'), [
    walletB.id, stored.idempotencyKey, 'd'.repeat(64), '4234567890123456', 'RDR4234567890123456',
  ])).rejects.toMatchObject({ code: '23505', constraint: 'wallet_payments_idempotency_key_key' });
  await expect(observer.query(duplicatePaymentSql('pending'), [
    stored.riderWalletId, 'unique-pending', 'e'.repeat(64), '5234567890123456', 'RDR5234567890123456',
  ])).rejects.toMatchObject({ code: '23505', constraint: 'wallet_payments_one_unresolved_idx' });
  provider.lookupQueue.push(charged(stored.clientCorrelator ?? '', stored.referenceCode ?? '', 'MP-ADMIN'));
  const collided = await request(app.getHttpServer())
    .post(`/riders/me/wallet/ecocash-top-ups/${stored.id}/lookup`)
    .set('authorization', await token(USER_A, 'RIDER', SESSION_A));
  expect(JSON.stringify(collided.body)).not.toMatch(/prisma|P2002|sandbox-pass|2468/i);
  const adminAfter = await prisma.walletPayment.findMany({
    where: { method: { in: ['CASH', 'ECOCASH'] } },
    orderBy: { id: 'asc' },
  });
  expect(adminAfter).toEqual(adminBefore);
  expect(await financialSnapshot()).toBe(before);
});

it('credits one verified payment from provider evidence and does not credit unresolved evidence', async () => {
  await releaseWallet(PROFILE_A);
  provider.reset(charged());
  const unresolved = await postTopUp(USER_A, SESSION_A, 'RIDER', 'credit-missing', { amount: '1.10', endUserId: '0771234567' });
  const storedUnresolved = await prisma.walletPayment.findUniqueOrThrow({ where: { id: unresolved.body.paymentId } });
  provider.lookupQueue.push(charged(storedUnresolved.clientCorrelator ?? '', storedUnresolved.referenceCode ?? '', storedUnresolved.providerTransactionId, null, null));
  const lookedUp = await request(app.getHttpServer())
    .post(`/riders/me/wallet/ecocash-top-ups/${storedUnresolved.id}/lookup`)
    .set('authorization', await token(USER_A, 'RIDER', SESSION_A));
  expect(lookedUp.body).toMatchObject({ status: 'UNRESOLVED', credited: false });
  const walletBefore = await prisma.riderWallet.findUniqueOrThrow({ where: { riderProfileId_currency: { riderProfileId: PROFILE_A, currency: 'USD' } } });
  const refused = await postEcocashCredit(
    prisma as unknown as EcocashCreditClient,
    storedUnresolved.id,
    evidence(storedUnresolved, 110, 'USD'),
  );
  expect(refused.credited).toBe(false);
  expect(await prisma.walletPayment.findUnique({ where: { id: storedUnresolved.id } })).toMatchObject({ status: 'UNRESOLVED' });
  await releaseWallet(PROFILE_A);

  provider.reset(charged());
  const started = await postTopUp(USER_A, SESSION_A, 'RIDER', 'credit-verified', { amount: '2.00', endUserId: '0771234567' });
  const pending = await prisma.walletPayment.findUniqueOrThrow({ where: { id: started.body.paymentId } });
  provider.lookupQueue.push(charged(pending.clientCorrelator ?? '', pending.referenceCode ?? '', null, 200, 'USD'));
  const verified = await request(app.getHttpServer())
    .post(`/riders/me/wallet/ecocash-top-ups/${pending.id}/lookup`)
    .set('authorization', await token(USER_A, 'RIDER', SESSION_A));
  expect(verified.body).toMatchObject({ status: 'VERIFIED', credited: false });
  const row = await prisma.walletPayment.findUniqueOrThrow({ where: { id: pending.id } });
  const missing = await postEcocashCredit(prisma as unknown as EcocashCreditClient, row.id, evidence(row, null, null));
  const mismatched = await postEcocashCredit(prisma as unknown as EcocashCreditClient, row.id, evidence(row, 201, 'USD'));
  expect(missing.credited).toBe(false);
  expect(mismatched.credited).toBe(false);
  const first = await postEcocashCredit(prisma as unknown as EcocashCreditClient, row.id, evidence(row, 200, 'USD'));
  const second = await postEcocashCredit(prisma as unknown as EcocashCreditClient, row.id, evidence(row, 200, 'USD'));
  const expectedBalance = ((signedCentsFromDecimal(walletBefore.balance) + 200) / 100).toFixed(2);
  expect(first).toMatchObject({ credited: true, replayed: false, balance: expectedBalance });
  expect(second).toMatchObject({ credited: true, replayed: true, entryId: first.entryId });
  const entries = await prisma.riderWalletEntry.findMany({ where: { walletPaymentId: row.id } });
  expect(entries).toHaveLength(1);
  expect(entries[0]?.entryType).toBe('TOP_UP');
  expect(entries[0]?.actorType).toBe('SYSTEM');
  expect(entries[0]?.actorId).toBeNull();
  expect(signedCentsFromDecimal(entries[0]?.amount ?? '0')).toBe(200);
  const walletAfter = await prisma.riderWallet.findUniqueOrThrow({ where: { riderProfileId_currency: { riderProfileId: PROFILE_A, currency: 'USD' } } });
  expect(walletAfter.balance.toFixed(2)).toBe(expectedBalance);
  expect(walletAfter.promotionalBalance.toFixed(2)).toBe(walletBefore.promotionalBalance.toFixed(2));
  expect(walletAfter.borrowingLimitOverride?.toFixed(2)).toBe(walletBefore.borrowingLimitOverride?.toFixed(2));
  expect(await ledgerMatchesBalance(walletAfter.id)).toBe(true);
  expect(await prisma.walletFeeReservation.count()).toBe(1);
  expect(await prisma.walletPayment.count({ where: { method: { in: ['CASH', 'ECOCASH'] } } })).toBe(2);
  expect(provider.charges).toBe(1);
});

it('posts one credit when lookup is explicitly allowed and a later lookup does not post again', async () => {
  await releaseWallet(PROFILE_A);
  provider.reset(charged());
  const started = await postTopUp(USER_A, SESSION_A, 'RIDER', 'credit-lookup', { amount: '1.50', endUserId: '0771234567' });
  const pending = await prisma.walletPayment.findUniqueOrThrow({ where: { id: started.body.paymentId } });
  const before = await prisma.riderWallet.findUniqueOrThrow({ where: { riderProfileId_currency: { riderProfileId: PROFILE_A, currency: 'USD' } } });
  provider.use(charged(pending.clientCorrelator ?? '', pending.referenceCode ?? '', null, 150, 'USD'));
  const credited = await lookupEcocashTopUp(
    prisma as unknown as PrismaClientLike,
    provider,
    { userId: USER_A, riderProfileId: PROFILE_A },
    pending.id,
    new Date(),
    { credit: true },
  );
  const again = await lookupEcocashTopUp(
    prisma as unknown as PrismaClientLike,
    provider,
    { userId: USER_A, riderProfileId: PROFILE_A },
    pending.id,
    new Date(),
    { credit: true },
  );
  expect(credited).toMatchObject({ status: 'VERIFIED', credited: true, replayed: false });
  expect(again).toMatchObject({ status: 'VERIFIED', credited: true, replayed: true });
  expect(await prisma.riderWalletEntry.count({ where: { walletPaymentId: pending.id } })).toBe(1);
  const after = await prisma.riderWallet.findUniqueOrThrow({ where: { riderProfileId_currency: { riderProfileId: PROFILE_A, currency: 'USD' } } });
  expect(signedDifference(before.balance, after.balance)).toBe(150);
  expect(provider.charges).toBe(1);
  expect(await ledgerMatchesBalance(after.id)).toBe(true);
});

it('recovers a verified uncredited payment once and never sends another charge', async () => {
  await releaseWallet(PROFILE_A);
  provider.reset(charged());
  const started = await postTopUp(USER_A, SESSION_A, 'RIDER', 'credit-recover', { amount: '1.25', endUserId: '0771234567' });
  const pending = await prisma.walletPayment.findUniqueOrThrow({ where: { id: started.body.paymentId } });
  provider.lookupQueue.push(charged(pending.clientCorrelator ?? '', pending.referenceCode ?? '', null, 125, 'USD'));
  const verified = await request(app.getHttpServer())
    .post(`/riders/me/wallet/ecocash-top-ups/${pending.id}/lookup`)
    .set('authorization', await token(USER_A, 'RIDER', SESSION_A));
  expect(verified.body).toMatchObject({ status: 'VERIFIED', credited: false });
  expect(await prisma.riderWalletEntry.count({ where: { walletPaymentId: pending.id } })).toBe(0);
  const charges = provider.charges;
  const lookups = provider.lookups;
  await expect(reconcileUncreditedEcocashCredits(prisma as unknown as EcocashCreditClient, provider)).resolves.toBe(0);
  expect(provider.charges).toBe(charges);
  expect(provider.lookups).toBe(lookups);
  await parkOtherCredits(pending.id);
  provider.lookupQueue.push(charged(pending.clientCorrelator ?? '', pending.referenceCode ?? '', null, null, null));
  expect(await reconcileUncreditedEcocashCredits(prisma as unknown as EcocashCreditClient, provider, new Date(), 20, true)).toBe(0);
  expect(await prisma.walletPayment.findUnique({ where: { id: pending.id } })).toMatchObject({ status: 'VERIFIED' });
  expect(await prisma.riderWalletEntry.count({ where: { walletPaymentId: pending.id } })).toBe(0);
  await prisma.walletPayment.update({ where: { id: pending.id }, data: { nextLookupAt: new Date() } });
  provider.lookupQueue.push(charged(pending.clientCorrelator ?? '', pending.referenceCode ?? '', null, 125, 'USD'));
  provider.lookupQueue.push(charged(pending.clientCorrelator ?? '', pending.referenceCode ?? '', null, 125, 'USD'));
  const recovered = await Promise.all([
    reconcileUncreditedEcocashCredits(prisma as unknown as EcocashCreditClient, provider, new Date(), 20, true),
    reconcileUncreditedEcocashCredits(prisma as unknown as EcocashCreditClient, provider, new Date(), 20, true),
  ]);
  expect(recovered.reduce((sum, count) => sum + count, 0)).toBe(1);
  expect(await prisma.riderWalletEntry.count({ where: { walletPaymentId: pending.id } })).toBe(1);
  expect(provider.charges).toBe(charges);
  const wallet = await prisma.riderWallet.findUniqueOrThrow({ where: { riderProfileId_currency: { riderProfileId: PROFILE_A, currency: 'USD' } } });
  expect(await ledgerMatchesBalance(wallet.id)).toBe(true);
});

it('lets only one of two concurrent credit workers post the ledger entry', async () => {
  await releaseWallet(PROFILE_A);
  provider.reset(charged());
  const started = await postTopUp(USER_A, SESSION_A, 'RIDER', 'credit-race', { amount: '0.80', endUserId: '0771234567' });
  const pending = await prisma.walletPayment.findUniqueOrThrow({ where: { id: started.body.paymentId } });
  provider.lookupQueue.push(charged(pending.clientCorrelator ?? '', pending.referenceCode ?? '', null, 80, 'USD'));
  const verified = await request(app.getHttpServer())
    .post(`/riders/me/wallet/ecocash-top-ups/${pending.id}/lookup`)
    .set('authorization', await token(USER_A, 'RIDER', SESSION_A));
  expect(verified.body.status).toBe('VERIFIED');
  const row = await prisma.walletPayment.findUniqueOrThrow({ where: { id: pending.id } });
  const proof = evidence(row, 80, 'USD');
  const posted = await Promise.all([
    postEcocashCredit(prisma as unknown as EcocashCreditClient, row.id, proof),
    postEcocashCredit(prisma as unknown as EcocashCreditClient, row.id, proof),
  ]);
  expect(posted.filter((result) => result.credited)).toHaveLength(2);
  expect(posted.filter((result) => !result.replayed)).toHaveLength(1);
  expect(await prisma.riderWalletEntry.count({ where: { walletPaymentId: row.id } })).toBe(1);
  const wallet = await prisma.riderWallet.findUniqueOrThrow({ where: { riderProfileId_currency: { riderProfileId: PROFILE_A, currency: 'USD' } } });
  expect(await ledgerMatchesBalance(wallet.id)).toBe(true);
});

it('uses the credit switch only after provider amount and currency evidence', async () => {
  await releaseWallet(PROFILE_A);
  expect(process.env.ECOCASH_AUTO_CREDIT_ENABLED).not.toBe('true');
  provider.reset(charged());
  const missing = await postTopUp(USER_A, SESSION_A, 'RIDER', 'flag-missing', { amount: '0.70', endUserId: '0771234567' });
  const unresolvedRow = await prisma.walletPayment.findUniqueOrThrow({ where: { id: missing.body.paymentId } });
  process.env.ECOCASH_AUTO_CREDIT_ENABLED = 'true';
  try {
    provider.lookupQueue.push(charged(unresolvedRow.clientCorrelator ?? '', unresolvedRow.referenceCode ?? '', null, null, null));
    const unresolved = await request(app.getHttpServer())
      .post(`/riders/me/wallet/ecocash-top-ups/${unresolvedRow.id}/lookup`)
      .set('authorization', await token(USER_A, 'RIDER', SESSION_A));
    expect(unresolved.body).toMatchObject({ status: 'UNRESOLVED', credited: false });
    expect(await prisma.riderWalletEntry.count({ where: { walletPaymentId: unresolvedRow.id } })).toBe(0);
  } finally {
    process.env.ECOCASH_AUTO_CREDIT_ENABLED = 'false';
  }
  await releaseWallet(PROFILE_A);
  provider.reset(charged());
  const started = await postTopUp(USER_A, SESSION_A, 'RIDER', 'flag-verified', { amount: '0.70', endUserId: '0771234567' });
  const pending = await prisma.walletPayment.findUniqueOrThrow({ where: { id: started.body.paymentId } });
  const before = await prisma.riderWallet.findUniqueOrThrow({ where: { riderProfileId_currency: { riderProfileId: PROFILE_A, currency: 'USD' } } });
  provider.lookupQueue.push(charged(pending.clientCorrelator ?? '', pending.referenceCode ?? '', null, 70, 'USD'));
  const held = await request(app.getHttpServer())
    .post(`/riders/me/wallet/ecocash-top-ups/${pending.id}/lookup`)
    .set('authorization', await token(USER_A, 'RIDER', SESSION_A));
  expect(held.body).toMatchObject({ status: 'VERIFIED', credited: false });
  expect(await prisma.riderWalletEntry.count({ where: { walletPaymentId: pending.id } })).toBe(0);
  process.env.ECOCASH_AUTO_CREDIT_ENABLED = 'true';
  try {
    provider.lookupQueue.push(charged(pending.clientCorrelator ?? '', pending.referenceCode ?? '', null, 70, 'USD'));
    const credited = await request(app.getHttpServer())
      .post(`/riders/me/wallet/ecocash-top-ups/${pending.id}/lookup`)
      .set('authorization', await token(USER_A, 'RIDER', SESSION_A));
    const replayed = await request(app.getHttpServer())
      .post(`/riders/me/wallet/ecocash-top-ups/${pending.id}/lookup`)
      .set('authorization', await token(USER_A, 'RIDER', SESSION_A));
    expect(credited.body).toMatchObject({ status: 'VERIFIED', credited: true });
    expect(replayed.body).toMatchObject({ status: 'VERIFIED', credited: true });
    expect(await prisma.riderWalletEntry.count({ where: { walletPaymentId: pending.id } })).toBe(1);
    const after = await prisma.riderWallet.findUniqueOrThrow({ where: { riderProfileId_currency: { riderProfileId: PROFILE_A, currency: 'USD' } } });
    expect(signedDifference(before.balance, after.balance)).toBe(70);
    expect(await ledgerMatchesBalance(after.id)).toBe(true);
    expect(provider.charges).toBe(1);
  } finally {
    process.env.ECOCASH_AUTO_CREDIT_ENABLED = 'false';
  }
});

it('credits one verified payment from the scheduler and keeps sandbox evidence out of production', async () => {
  await releaseWallet(PROFILE_A);
  await parkDuePayments();
  const nodeEnv = process.env.NODE_ENV;
  process.env.ECOCASH_RECONCILIATION_ENABLED = 'false';
  process.env.ECOCASH_AUTO_CREDIT_ENABLED = 'false';
  provider.reset(charged());
  const started = await postTopUp(USER_A, SESSION_A, 'RIDER', 'schedule-credit', { amount: '1.45', endUserId: '0771234567' });
  const pending = await prisma.walletPayment.findUniqueOrThrow({ where: { id: started.body.paymentId } });
  const before = await prisma.riderWallet.findUniqueOrThrow({ where: { riderProfileId_currency: { riderProfileId: PROFILE_A, currency: 'USD' } } });
  provider.lookupQueue.push(charged(pending.clientCorrelator ?? '', pending.referenceCode ?? '', null, 145, 'USD'));
  const verified = await request(app.getHttpServer())
    .post(`/riders/me/wallet/ecocash-top-ups/${pending.id}/lookup`)
    .set('authorization', await token(USER_A, 'RIDER', SESSION_A));
  expect(verified.body).toMatchObject({ status: 'VERIFIED', credited: false });
  const charges = provider.charges;
  try {
    process.env.NODE_ENV = 'production';
    process.env.ECOCASH_AUTO_CREDIT_ENABLED = 'true';
    process.env.ECOCASH_TOP_UP_ENABLED = 'false';
    expect(await reconciliationWorker().run()).toBe(0);
    expect(await prisma.riderWalletEntry.count({ where: { walletPaymentId: pending.id } })).toBe(0);

    process.env.NODE_ENV = 'development';
    provider.lookupQueue.push(charged(pending.clientCorrelator ?? '', pending.referenceCode ?? '', null, 146, 'USD'));
    expect(await reconciliationWorker().run()).toBe(0);
    expect(await prisma.riderWalletEntry.count({ where: { walletPaymentId: pending.id } })).toBe(0);
    await prisma.riderWallet.update({ where: { id: before.id }, data: { balance: '0.01' } });
    await prisma.walletPayment.update({ where: { id: pending.id }, data: { nextLookupAt: new Date(Date.now() - 1000) } });
    provider.lookupQueue.push(charged(pending.clientCorrelator ?? '', pending.referenceCode ?? '', null, 145, 'USD'));
    expect(await reconciliationWorker().run()).toBe(0);
    expect(await prisma.riderWalletEntry.count({ where: { walletPaymentId: pending.id } })).toBe(0);
    expect((await prisma.riderWallet.findUniqueOrThrow({ where: { id: before.id } })).balance.toFixed(2)).toBe('0.01');
    await prisma.riderWallet.update({ where: { id: before.id }, data: { balance: before.balance } });

    await prisma.walletPayment.update({ where: { id: pending.id }, data: { nextLookupAt: new Date(Date.now() - 1000) } });
    provider.reset(charged(pending.clientCorrelator ?? '', pending.referenceCode ?? '', pending.providerTransactionId, 145, 'USD'));
    const raced = await Promise.all([reconciliationWorker().run(), reconciliationWorker().run()]);
    expect(raced.reduce((sum, count) => sum + count, 0)).toBe(1);
    expect(await prisma.riderWalletEntry.count({ where: { walletPaymentId: pending.id } })).toBe(1);
    const after = await prisma.riderWallet.findUniqueOrThrow({ where: { id: before.id } });
    expect(signedDifference(before.balance, after.balance)).toBe(145);
    expect(await ledgerMatchesBalance(after.id)).toBe(true);
    expect(provider.charges).toBe(0);
    expect(await reconciliationWorker().run()).toBe(0);
    expect(await prisma.riderWalletEntry.count({ where: { walletPaymentId: pending.id } })).toBe(1);
  } finally {
    process.env.NODE_ENV = nodeEnv;
    process.env.ECOCASH_TOP_UP_ENABLED = 'true';
    process.env.ECOCASH_AUTO_CREDIT_ENABLED = 'false';
    delete process.env.ECOCASH_RECONCILIATION_ENABLED;
    const credited = await prisma.riderWalletEntry.count({ where: { walletPaymentId: pending.id } });
    if (credited === 0) {
      await prisma.riderWallet.update({ where: { id: before.id }, data: { balance: before.balance } }).catch(() => undefined);
    }
  }
  expect(charges).toBe(1);
});

it('lets a rider lookup and the scheduler credit the same verified payment once', async () => {
  await releaseWallet(PROFILE_A);
  await parkDuePayments();
  provider.reset(charged());
  const started = await postTopUp(USER_A, SESSION_A, 'RIDER', 'schedule-rider-credit', { amount: '1.55', endUserId: '0771234567' });
  const pending = await prisma.walletPayment.findUniqueOrThrow({ where: { id: started.body.paymentId } });
  provider.lookupQueue.push(charged(pending.clientCorrelator ?? '', pending.referenceCode ?? '', null, 155, 'USD'));
  const verified = await request(app.getHttpServer())
    .post(`/riders/me/wallet/ecocash-top-ups/${pending.id}/lookup`)
    .set('authorization', await token(USER_A, 'RIDER', SESSION_A));
  expect(verified.body).toMatchObject({ status: 'VERIFIED', credited: false });
  const stored = await prisma.walletPayment.findUniqueOrThrow({ where: { id: pending.id } });
  const charges = provider.charges;
  process.env.ECOCASH_TOP_UP_ENABLED = 'false';
  process.env.ECOCASH_RECONCILIATION_ENABLED = 'false';
  process.env.ECOCASH_AUTO_CREDIT_ENABLED = 'true';
  try {
    provider.reset(charged(stored.clientCorrelator ?? '', stored.referenceCode ?? '', stored.providerTransactionId, 155, 'USD'));
    provider.blockLookups = true;
    const scheduled = reconciliationWorker().run();
    const rider = request(app.getHttpServer())
      .post(`/riders/me/wallet/ecocash-top-ups/${stored.id}/lookup`)
      .set('authorization', await token(USER_A, 'RIDER', SESSION_A));
    const deadline = Date.now() + 5000;
    while (provider.lookups < 2 && Date.now() < deadline) {
      await new Promise((resolveWait) => setTimeout(resolveWait, 20));
    }
    const proof = charged(stored.clientCorrelator ?? '', stored.referenceCode ?? '', stored.providerTransactionId, 155, 'USD');
    for (const resume of [...provider.blocks]) resume(proof);
    provider.blockLookups = false;
    await Promise.all([scheduled, rider]);
    expect(await prisma.riderWalletEntry.count({ where: { walletPaymentId: stored.id } })).toBe(1);
    const wallet = await prisma.riderWallet.findUniqueOrThrow({ where: { riderProfileId_currency: { riderProfileId: PROFILE_A, currency: 'USD' } } });
    expect(await ledgerMatchesBalance(wallet.id)).toBe(true);
    expect(provider.charges).toBe(0);
  } finally {
    provider.blockLookups = false;
    for (const resume of provider.blocks) resume({ kind: 'uncertain', reason: 'timeout' });
    process.env.ECOCASH_TOP_UP_ENABLED = 'true';
    process.env.ECOCASH_AUTO_CREDIT_ENABLED = 'false';
    delete process.env.ECOCASH_RECONCILIATION_ENABLED;
  }
  expect(charges).toBe(1);
});

it('keeps sandbox pending and failed results uncredited, then protects a verified payment', async () => {
  await releaseWallet(PROFILE_A);
  const before = await financialSnapshot();
  provider.reset(subscriberValidation());
  const started = await postTopUp(USER_A, SESSION_A, 'RIDER', 'sandbox-pending', { amount: '1.00', endUserId: '0771234567' });
  expect(started.body).toMatchObject({ status: 'PENDING', credited: false, providerReference: null });
  const pending = await prisma.walletPayment.findUniqueOrThrow({ where: { id: started.body.paymentId } });
  expect(pending.lastProviderResponseCode).toBe('PENDING_SUBSCRIBER_VALIDATION');
  expect(pending.providerTransactionId).toBeNull();
  expect(await prisma.riderWalletEntry.count({ where: { walletPaymentId: pending.id } })).toBe(0);

  provider.lookupQueue.push(subscriberValidation(pending.clientCorrelator ?? '', pending.referenceCode ?? ''));
  const stillPending = await request(app.getHttpServer())
    .post(`/riders/me/wallet/ecocash-top-ups/${pending.id}/lookup`)
    .set('authorization', await token(USER_A, 'RIDER', SESSION_A));
  expect(stillPending.body).toMatchObject({ status: 'PENDING', credited: false, providerReference: null });

  provider.lookupQueue.push(sandboxFailed(pending.clientCorrelator ?? '', pending.referenceCode ?? ''));
  const failed = await request(app.getHttpServer())
    .post(`/riders/me/wallet/ecocash-top-ups/${pending.id}/lookup`)
    .set('authorization', await token(USER_A, 'RIDER', SESSION_A));
  expect(failed.body).toMatchObject({
    status: 'FAILED',
    credited: false,
    providerReference: 'MP261201.1146.T6443193',
  });
  expect(await prisma.riderWalletEntry.count({ where: { walletPaymentId: pending.id } })).toBe(0);
  expect(await financialSnapshot()).toBe(before);

  await releaseWallet(PROFILE_A);
  provider.reset(charged());
  const success = await postTopUp(USER_A, SESSION_A, 'RIDER', 'sandbox-verified', { amount: '1.00', endUserId: '0771234567' });
  const open = await prisma.walletPayment.findUniqueOrThrow({ where: { id: success.body.paymentId } });
  provider.lookupQueue.push(charged(open.clientCorrelator ?? '', open.referenceCode ?? '', null, 100, 'USD'));
  const verified = await request(app.getHttpServer())
    .post(`/riders/me/wallet/ecocash-top-ups/${open.id}/lookup`)
    .set('authorization', await token(USER_A, 'RIDER', SESSION_A));
  expect(verified.body).toMatchObject({ status: 'VERIFIED', credited: false });
  const verifiedRow = await prisma.walletPayment.findUniqueOrThrow({ where: { id: open.id } });
  const verifiedReference = verifiedRow.providerTransactionId;
  expect(await prisma.riderWalletEntry.count({ where: { walletPaymentId: open.id } })).toBe(0);

  process.env.ECOCASH_AUTO_CREDIT_ENABLED = 'true';
  try {
    provider.lookupQueue.push(sandboxFailed(open.clientCorrelator ?? '', open.referenceCode ?? '', 'MP-LATER-FAILURE'));
    const overwritten = await request(app.getHttpServer())
      .post(`/riders/me/wallet/ecocash-top-ups/${open.id}/lookup`)
      .set('authorization', await token(USER_A, 'RIDER', SESSION_A));
    expect(overwritten.body).toMatchObject({ status: 'VERIFIED', credited: false, providerReference: verifiedReference });
  } finally {
    process.env.ECOCASH_AUTO_CREDIT_ENABLED = 'false';
  }
  const protectedRow = await prisma.walletPayment.findUniqueOrThrow({ where: { id: open.id } });
  expect(protectedRow.status).toBe(WalletPaymentStatus.VERIFIED);
  expect(protectedRow.providerTransactionId).toBe(verifiedReference);
  expect(await prisma.riderWalletEntry.count({ where: { walletPaymentId: open.id } })).toBe(0);

  const wrongCurrency = await postEcocashCredit(prisma as unknown as EcocashCreditClient, open.id, evidence(protectedRow, 100, 'ZWG'));
  const wrongIdentity = await postEcocashCredit(prisma as unknown as EcocashCreditClient, open.id, {
    ...evidence(protectedRow, 100, 'USD'),
    endUserId: '771111111',
  });
  const wrongCorrelator = await postEcocashCredit(prisma as unknown as EcocashCreditClient, open.id, {
    ...evidence(protectedRow, 100, 'USD'),
    clientCorrelator: '9999999999999999',
  });
  expect(wrongCurrency.credited).toBe(false);
  expect(wrongIdentity.credited).toBe(false);
  expect(wrongCorrelator.credited).toBe(false);
  expect(await prisma.riderWalletEntry.count({ where: { walletPaymentId: open.id } })).toBe(0);

  const posted = await postEcocashCredit(prisma as unknown as EcocashCreditClient, open.id, evidence(protectedRow, 100, 'USD'));
  const repeated = await postEcocashCredit(prisma as unknown as EcocashCreditClient, open.id, evidence(protectedRow, 100, 'USD'));
  expect(posted.credited).toBe(true);
  expect(repeated).toMatchObject({ credited: true, replayed: true, entryId: posted.entryId });
  expect(await prisma.riderWalletEntry.count({ where: { walletPaymentId: open.id } })).toBe(1);
  const wallet = await prisma.riderWallet.findUniqueOrThrow({ where: { riderProfileId_currency: { riderProfileId: PROFILE_A, currency: 'USD' } } });
  expect(await ledgerMatchesBalance(wallet.id)).toBe(true);
  expect(process.env.ECOCASH_AUTO_CREDIT_ENABLED).toBe('false');
});

it('gates Railway sandbox initiation and only credits verified evidence from the worker', async () => {
  await releaseWallet(PROFILE_A);
  await parkDuePayments();
  const projectId = '00000000-0000-4000-8000-000000000001';
  const environmentId = '00000000-0000-4000-8000-000000000002';
  const serviceId = '00000000-0000-4000-8000-000000000003';
  const databaseHost = 'postgres-sandbox.railway.internal';
  const env = {
    NODE_ENV: 'production',
    RAILWAY_ENVIRONMENT_NAME: 'ecocash-sandbox',
    RAILWAY_PROJECT_ID: projectId,
    RAILWAY_ENVIRONMENT_ID: environmentId,
    RAILWAY_SERVICE_ID: serviceId,
    ECOCASH_RAILWAY_SANDBOX_ENABLED: 'true',
    ECOCASH_RAILWAY_SANDBOX_PROJECT_ID: projectId,
    ECOCASH_RAILWAY_SANDBOX_ENVIRONMENT_ID: environmentId,
    ECOCASH_RAILWAY_SANDBOX_SERVICE_ID: serviceId,
    ECOCASH_RAILWAY_SANDBOX_DATABASE_HOST: databaseHost,
    // The running app and worker use the injected disposable PostgreSQL client.
    DATABASE_URL: `postgresql://test:test@${databaseHost}/riders_ecocash_sandbox`,
    ECOCASH_RAILWAY_SANDBOX_RIDER_PROFILE_IDS: PROFILE_A,
    ECOCASH_TOP_UP_ENABLED: 'true',
    ECOCASH_RECONCILIATION_ENABLED: 'true',
    ECOCASH_AUTO_CREDIT_ENABLED: 'true',
  };
  for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value);
  try {
    provider.reset(subscriberValidation());
    const body = { amount: '1.00', endUserId: '0771234567' };
    const disallowed = await postTopUp(USER_B, SESSION_B, 'RIDER', 'railway-other-rider', body);
    expect(disallowed.status).toBe(403);
    vi.stubEnv('RAILWAY_ENVIRONMENT_NAME', 'production');
    const production = await postTopUp(USER_A, SESSION_A, 'RIDER', 'railway-production', body);
    expect(production.status).toBe(503);
    expect(provider.charges).toBe(0);
    vi.stubEnv('RAILWAY_ENVIRONMENT_NAME', 'ecocash-sandbox');
    expect(ecocashAutoCreditEnabled()).toBe(true);

    const started = await postTopUp(USER_A, SESSION_A, 'RIDER', 'railway-sandbox', body);
    expect(started.status).toBe(200);
    expect(started.body).toMatchObject({ status: 'PENDING', credited: false });
    const payment = await prisma.walletPayment.findUniqueOrThrow({ where: { id: started.body.paymentId } });
    expect(await ledgerMatchesBalance(payment.riderWalletId)).toBe(true);
    const walletBalance = async () => (await prisma.riderWallet.findUniqueOrThrow({ where: { id: payment.riderWalletId } })).balance;
    const before = await walletBalance();
    const creditedEntries = () => prisma.riderWalletEntry.count({ where: { walletPaymentId: payment.id } });
    const correlator = payment.clientCorrelator ?? '';
    const referenceCode = payment.referenceCode ?? '';
    const worker = reconciliationWorker();
    await parkOtherCredits(payment.id);
    const runDue = async (result: EcocashProviderResult) => {
      const now = new Date();
      provider.use(result);
      await prisma.walletPayment.update({ where: { id: payment.id }, data: { nextLookupAt: now } });
      expect(await worker.run(now)).toBeGreaterThan(0);
    };

    await runDue(subscriberValidation(correlator, referenceCode));
    const storedPayment = () => prisma.walletPayment.findUniqueOrThrow({ where: { id: payment.id } });
    expect(await storedPayment()).toMatchObject({ status: 'PENDING' });
    expect(await creditedEntries()).toBe(0);
    await runDue(charged(correlator, referenceCode, 'MP-RAILWAY-TEST', null, 'USD'));
    expect(await storedPayment()).toMatchObject({ status: 'UNRESOLVED', lastProviderResponseCode: 'AMOUNT_CURRENCY_UNVERIFIED' });
    expect(await creditedEntries()).toBe(0);
    expect((await walletBalance()).equals(before)).toBe(true);
    await runDue(charged(correlator, referenceCode, 'MP-RAILWAY-TEST', 100, 'USD'));
    expect(await storedPayment()).toMatchObject({ status: 'VERIFIED', providerTransactionId: 'MP-RAILWAY-TEST' });
    await worker.run();
    expect(await creditedEntries()).toBe(1);
    expect(signedDifference(before, await walletBalance())).toBe(100);
    expect(await ledgerMatchesBalance(payment.riderWalletId)).toBe(true);
    expect(provider.charges).toBe(1);
  } finally {
    vi.unstubAllEnvs();
  }
});

it('lists one page of the authenticated rider EcoCash attempts without calling the provider', async () => {
  const charges = provider.charges;
  const lookups = provider.lookups;
  const paymentsBefore = await prisma.walletPayment.count();
  const entriesBefore = await prisma.riderWalletEntry.count();
  const walletA = await prisma.riderWallet.findUniqueOrThrow({
    where: { riderProfileId_currency: { riderProfileId: PROFILE_A, currency: 'USD' } },
  });
  const walletB = await prisma.riderWallet.upsert({
    where: { riderProfileId_currency: { riderProfileId: PROFILE_B, currency: 'USD' } },
    update: {},
    create: { riderProfileId: PROFILE_B, currency: 'USD', balance: '0.00', promotionalBalance: '0.00' },
  });
  const sameTime = new Date(Date.now() + 24 * 60 * 60 * 1000);
  const created: string[] = [];
  const same = [
      ['00000000-0000-7000-8000-000000000303', WalletPaymentStatus.FAILED],
      ['00000000-0000-7000-8000-000000000302', WalletPaymentStatus.FAILED],
      ['00000000-0000-7000-8000-000000000301', WalletPaymentStatus.EXPIRED],
    ] as const;
    for (const [id, status] of same) {
      created.push(await historyPayment(walletA.id, { id, status, createdAt: sameTime, referenceCode: `RDRSAME${id.slice(-4)}` }));
    }
    created.push(await historyPayment(walletA.id, {
      id: '00000000-0000-7000-8000-000000000211',
      status: WalletPaymentStatus.FAILED,
      createdAt: new Date(sameTime.getTime() - 60_000),
      referenceCode: 'RDRFAILED',
      amount: '0.10',
    }));
    created.push(await historyPayment(walletA.id, {
      id: '00000000-0000-7000-8000-000000000212',
      status: WalletPaymentStatus.VERIFIED,
      createdAt: new Date(sameTime.getTime() - 50_000),
      referenceCode: 'RDRWAITING',
      amount: '10.50',
    }));
    const credited = await historyPayment(walletA.id, {
      id: '00000000-0000-7000-8000-000000000213',
      status: WalletPaymentStatus.VERIFIED,
      createdAt: new Date(sameTime.getTime() - 40_000),
      referenceCode: 'RDRCREDITED',
      amount: '2.00',
      credit: true,
    });
    const refundedCredit = await historyPayment(walletA.id, {
      id: '00000000-0000-7000-8000-000000000214',
      status: WalletPaymentStatus.REFUNDED,
      createdAt: new Date(sameTime.getTime() - 30_000),
      referenceCode: 'RDRREFUND',
      amount: '3.00',
      credit: true,
    });
    const reversedCredit = await historyPayment(walletA.id, {
      id: '00000000-0000-7000-8000-000000000215',
      status: WalletPaymentStatus.REVERSED,
      createdAt: new Date(sameTime.getTime() - 20_000),
      referenceCode: 'RDRREVERSE',
      amount: '4.00',
      credit: true,
    });
    created.push(credited, refundedCredit, reversedCredit, await historyPayment(walletA.id, {
      id: '00000000-0000-7000-8000-000000000216',
      status: WalletPaymentStatus.REFUNDED,
      createdAt: new Date(sameTime.getTime() - 10_000),
      referenceCode: 'RDRREFUNDED',
    }));
    const openB = await prisma.walletPayment.findFirst({
      where: { riderWalletId: walletB.id, status: { in: [WalletPaymentStatus.PENDING, WalletPaymentStatus.UNRESOLVED] } },
    });
    const pendingB = openB?.id ?? await historyPayment(walletB.id, {
      id: '00000000-0000-7000-8000-000000000402',
      status: WalletPaymentStatus.PENDING,
      createdAt: new Date(sameTime.getTime() - 120_000),
      referenceCode: 'RDRPENDING',
    });
    if (!openB) created.push(pendingB);
    const other = await historyPayment(walletB.id, {
      id: '00000000-0000-7000-8000-000000000401',
      status: WalletPaymentStatus.VERIFIED,
      createdAt: new Date(sameTime.getTime() + 60_000),
      referenceCode: 'RDROTHER',
      amount: '9.00',
      credit: true,
    });
    created.push(other);

    const first = await listAttempts(USER_A, SESSION_A, 'limit=1');
    const second = await listAttempts(USER_A, SESSION_A, `limit=1&cursor=${encodeURIComponent(first.body.nextCursor)}`);
    const third = await listAttempts(USER_A, SESSION_A, `limit=1&cursor=${encodeURIComponent(second.body.nextCursor)}`);
    expect([first.status, second.status, third.status]).toEqual([200, 200, 200]);
    expect(first.body.attempts.map((row: { paymentId: string }) => row.paymentId)).toEqual(['00000000-0000-7000-8000-000000000303']);
    expect(second.body.attempts.map((row: { paymentId: string }) => row.paymentId)).toEqual(['00000000-0000-7000-8000-000000000302']);
    expect(third.body.attempts.map((row: { paymentId: string }) => row.paymentId)).toEqual(['00000000-0000-7000-8000-000000000301']);
    expect(first.body.attempts[0]).toMatchObject({ state: 'failed', amount: '1.00', currency: 'USD', referenceCode: 'RDRSAME0303' });
    expect(third.body.attempts[0]).toMatchObject({ state: 'pending', referenceCode: 'RDRSAME0301' });
    expect(new Set([first.body.attempts[0].createdAt, second.body.attempts[0].createdAt, third.body.attempts[0].createdAt]).size).toBe(1);

    const otherRow = await prisma.walletPayment.findUniqueOrThrow({ where: { id: other } });
    const foreignCursor = await listAttempts(USER_A, SESSION_A, `cursor=${encodeURIComponent(Buffer.from(`${otherRow.createdAt.toISOString()}\n${other}`, 'utf8').toString('base64url'))}`);
    const all = await listAttempts(USER_A, SESSION_A, 'limit=50');
    const ids = all.body.attempts.map((row: { paymentId: string }) => row.paymentId);
    expect(ids).not.toContain(other);
    expect(new Set(ids).size).toBe(ids.length);
    expect(foreignCursor.body.attempts.map((row: { paymentId: string }) => row.paymentId)).not.toContain(other);
    expect(all.body.nextCursor).toBeNull();
    expect(all.body.attempts).toEqual(expect.arrayContaining([
      expect.objectContaining({ paymentId: '00000000-0000-7000-8000-000000000212', state: 'verified_awaiting_credit', amount: '10.50', referenceCode: 'RDRWAITING' }),
      expect.objectContaining({ paymentId: credited, state: 'credited', amount: '2.00', referenceCode: 'RDRCREDITED' }),
      expect.objectContaining({ paymentId: refundedCredit, state: 'credited_conflict', amount: '3.00', referenceCode: 'RDRREFUND' }),
      expect.objectContaining({ paymentId: reversedCredit, state: 'credited_conflict', amount: '4.00', referenceCode: 'RDRREVERSE' }),
      expect.objectContaining({ paymentId: '00000000-0000-7000-8000-000000000216', state: 'failed', referenceCode: 'RDRREFUNDED' }),
      expect.objectContaining({ paymentId: '00000000-0000-7000-8000-000000000211', state: 'failed', amount: '0.10', referenceCode: 'RDRFAILED' }),
    ]));
    const cash = await prisma.walletPayment.findFirstOrThrow({ where: { method: 'CASH' } });
    const manual = await prisma.walletPayment.findFirstOrThrow({ where: { method: 'ECOCASH' } });
    expect(ids).not.toContain(cash.id);
    expect(ids).not.toContain(manual.id);
    const body = JSON.stringify(all.body);
    expect(body).not.toMatch(/771000999|secretcorrelator|providersecret|historyidem|SECRET-CODE|sandbox-pass|2468/);
    expect(Object.keys(all.body.attempts[0]).sort()).toEqual(['amount', 'createdAt', 'currency', 'paymentId', 'referenceCode', 'state']);

    const own = await listAttempts(USER_B, SESSION_B, 'limit=50');
    expect(own.body.attempts[0]).toMatchObject({ paymentId: other, state: 'credited', amount: '9.00', referenceCode: 'RDROTHER' });
    expect(own.body.attempts).toEqual(expect.arrayContaining([
      expect.objectContaining({ paymentId: pendingB, state: 'pending' }),
    ]));
    expect(own.body.attempts.map((row: { paymentId: string }) => row.paymentId)).not.toContain('00000000-0000-7000-8000-000000000303');
    expect(provider.charges).toBe(charges);
    expect(provider.lookups).toBe(lookups);
    expect(await prisma.walletPayment.count()).toBe(paymentsBefore + created.length);
    expect(await prisma.riderWalletEntry.count()).toBe(entriesBefore + 4);

    const malformed = await Promise.all([
      listAttempts(USER_A, SESSION_A, 'limit=0'),
      listAttempts(USER_A, SESSION_A, 'limit=51'),
      listAttempts(USER_A, SESSION_A, 'limit=abc'),
      listAttempts(USER_A, SESSION_A, 'cursor=%%%'),
      listAttempts(USER_A, SESSION_A, 'cursor=not-a-cursor'),
    ]);
    expect(malformed.map((response) => response.status)).toEqual([400, 400, 400, 400, 400]);
    expect(created.length).toBeGreaterThan(0);
});

function registeredWalletControllers(): Function[] {
  const registered = Reflect.getMetadata(MODULE_METADATA.CONTROLLERS, RiderModule) as Function[];
  const required = [EcocashTopUpController, EcocashAttemptHistoryController];
  for (const controller of required) {
    if (!registered.includes(controller)) {
      throw new Error(`${controller.name} is imported but not registered on RiderModule`);
    }
  }
  return required;
}

async function waitFor(ready: () => boolean | Promise<boolean>): Promise<void> {
  const started = Date.now();
  while (Date.now() - started < 5_000) {
    if (await ready()) return;
    await new Promise((resolveWait) => setTimeout(resolveWait, 20));
  }
  throw new Error(`Timed out waiting (${provider.lookups} lookups, ${provider.blocks.length} blocked)`);
}

async function postTopUp(
  userId: string,
  sessionId: string,
  role: 'RIDER' | 'CUSTOMER',
  key: string,
  body: Record<string, unknown>,
) {
  return request(app.getHttpServer())
    .post('/riders/me/wallet/ecocash-top-ups')
    .set('authorization', await token(userId, role, sessionId))
    .set('idempotency-key', key)
    .send({ currency: 'USD', ...body });
}

async function listAttempts(userId: string, sessionId: string, query: string) {
  return request(app.getHttpServer())
    .get(`/riders/me/wallet/ecocash-top-ups?${query}`)
    .set('authorization', await token(userId, 'RIDER', sessionId));
}

async function historyPayment(walletId: string, input: {
  id: string;
  status: WalletPaymentStatus;
  createdAt: Date;
  referenceCode: string;
  amount?: string;
  credit?: boolean;
}): Promise<string> {
  const amount = input.amount ?? '1.00';
  const closed = input.status === WalletPaymentStatus.VERIFIED
    || input.status === WalletPaymentStatus.REFUNDED
    || input.status === WalletPaymentStatus.REVERSED;
  const providerReference = `providersecret${input.id.slice(-4)}`;
  await prisma.walletPayment.create({
    data: {
      id: input.id,
      riderWalletId: walletId,
      method: 'GATEWAY',
      provider: 'ECOCASH',
      status: input.status,
      amount,
      currency: 'USD',
      referenceCode: input.referenceCode,
      payerMsisdn: '771000999',
      clientCorrelator: `secretcorrelator${input.id.slice(-4)}`,
      providerTransactionId: providerReference,
      ecocashReference: providerReference,
      idempotencyKey: `historyidem${input.id.replaceAll('-', '')}`,
      payloadHash: 'a'.repeat(64),
      lastProviderResponseCode: 'SECRET-CODE',
      nextLookupAt: input.createdAt,
      expiresAt: new Date(input.createdAt.getTime() + 15 * 60 * 1000),
      verifiedAt: closed ? input.createdAt : null,
      refundReference: input.status === WalletPaymentStatus.REFUNDED || input.status === WalletPaymentStatus.REVERSED
        ? `refund${input.id.slice(-4)}`
        : null,
      createdAt: input.createdAt,
    },
  });
  if (input.credit) {
    await prisma.riderWalletEntry.create({
      data: {
        riderWalletId: walletId,
        entryType: 'TOP_UP',
        amount,
        balanceAfter: amount,
        currency: 'USD',
        configVersion: 1,
        idempotencyKey: `history-entry-${input.id}`,
        payloadHash: 'b'.repeat(64),
        walletPaymentId: input.id,
        actorType: 'SYSTEM',
      },
    });
  }
  return input.id;
}

async function token(userId: string, role: 'RIDER' | 'CUSTOMER', sessionId: string, skewSeconds = 0): Promise<string> {
  const tokens = new AccessTokenService();
  const signed = tokens.sign({ sub: userId, role, sid: sessionId }, new Date(Date.now() + skewSeconds * 1000));
  return `Bearer ${signed.token}`;
}

async function financialSnapshot(): Promise<string> {
  const wallets = await prisma.riderWallet.findMany({ orderBy: { id: 'asc' } });
  const entries = await prisma.riderWalletEntry.findMany({ orderBy: { id: 'asc' } });
  const reservations = await prisma.walletFeeReservation.findMany({ orderBy: { id: 'asc' } });
  const limits = await prisma.walletBorrowingLimitAudit.count();
  return JSON.stringify({ wallets, entries, reservations, limits });
}

function evidence(
  row: {
    clientCorrelator: string | null;
    referenceCode: string | null;
    payerMsisdn: string | null;
    providerTransactionId: string | null;
  },
  amountCents: number | null,
  currency: string | null,
) {
  return {
    clientCorrelator: row.clientCorrelator ?? '',
    referenceCode: row.referenceCode ?? '',
    endUserId: row.payerMsisdn ?? '',
    ecocashReference: row.providerTransactionId,
    transactionOperationStatus: 'Charged',
    responseCode: '00',
    amountCents,
    currency,
  };
}

async function parkOtherCredits(paymentId: string): Promise<void> {
  await prisma.walletPayment.updateMany({
    where: { id: { not: paymentId }, method: 'GATEWAY', status: 'VERIFIED', entry: { is: null } },
    data: { nextLookupAt: new Date('2099-01-01T00:00:00.000Z') },
  });
}

async function ledgerMatchesBalance(walletId: string): Promise<boolean> {
  const wallet = await prisma.riderWallet.findUniqueOrThrow({ where: { id: walletId } });
  const entries = await prisma.riderWalletEntry.findMany({ where: { riderWalletId: walletId } });
  const posted = entries.reduce((sum, entry) => sum + signedCentsFromDecimal(entry.amount), 0);
  return posted === signedCentsFromDecimal(wallet.balance);
}

function signedDifference(
  before: { toFixed(digits: number): string },
  after: { toFixed(digits: number): string },
): number {
  return signedCentsFromDecimal(after) - signedCentsFromDecimal(before);
}

function reconciliationWorker(): EcocashReconciliationWorker {
  return new EcocashReconciliationWorker(prisma as never, provider, {
    addInterval() {},
    deleteInterval() {},
    doesExist() {
      return false;
    },
  } as never);
}

async function parkDuePayments(): Promise<void> {
  await prisma.walletPayment.updateMany({
    where: { method: 'GATEWAY', status: { in: ['PENDING', 'UNRESOLVED', 'EXPIRED'] } },
    data: { nextLookupAt: new Date('2099-01-01T00:00:00.000Z') },
  });
}

async function releaseWallet(riderProfileId: string): Promise<void> {
  await prisma.walletPayment.updateMany({
    where: { riderWallet: { riderProfileId }, status: { in: ['PENDING', 'UNRESOLVED'] } },
    data: { status: WalletPaymentStatus.FAILED },
  });
}

function duplicatePaymentSql(kind: 'client' | 'reference' | 'idempotency' | 'pending'): string {
  const id = {
    client: '00000000-0000-7000-8000-0000000000e1',
    reference: '00000000-0000-7000-8000-0000000000e2',
    idempotency: '00000000-0000-7000-8000-0000000000e3',
    pending: '00000000-0000-7000-8000-0000000000e4',
  }[kind];
  return `INSERT INTO wallet_payments (
    id, rider_wallet_id, method, status, amount, currency, provider, idempotency_key, payload_hash,
    payer_msisdn, client_correlator, reference_code, next_lookup_at, expires_at, updated_at
  ) VALUES (
    '${id}', $1, 'GATEWAY', 'PENDING', 1.00, 'USD', 'ECOCASH',
    $2, $3, '771234567', $4, $5, NOW(), NOW() + INTERVAL '15 minutes', NOW()
  )`;
}

class ScriptedProvider extends EcocashPaymentProvider {
  charges = 0;
  lookups = 0;
  chargeResult: EcocashProviderResult = { kind: 'uncertain', reason: 'timeout' };
  lookupQueue: Array<EcocashProviderResult | Promise<EcocashProviderResult>> = [];
  onCharge: (() => Promise<void>) | null = null;
  throwOnCharge = false;
  throwOnLookup = false;
  blockLookups = false;
  blocks: Array<(result: EcocashProviderResult) => void> = [];
  references = new Map<string, string>();
  serial = 0;

  reset(result: EcocashProviderResult): void {
    this.charges = 0;
    this.lookups = 0;
    this.chargeResult = result;
    this.lookupQueue = [];
    this.onCharge = null;
    this.throwOnCharge = false;
    this.throwOnLookup = false;
    this.blockLookups = false;
    this.blocks = [];
  }

  use(result: EcocashProviderResult): void {
    this.chargeResult = result;
  }

  async charge(request: EcocashChargeRequest): Promise<EcocashProviderResult> {
    this.charges += 1;
    await this.onCharge?.();
    if (this.throwOnCharge) {
      throw new Error('connection interrupted');
    }
    const aligned = align(this.chargeResult, request);
    if (aligned.kind === 'transaction') {
      this.serial += 1;
      const reference = `MP${String(this.serial).padStart(8, '0')}`;
      this.references.set(request.clientCorrelator, reference);
      aligned.transaction = { ...aligned.transaction, ecocashReference: reference };
    }
    return aligned;
  }

  async lookup(request: { clientCorrelator: string; endUserId: string }): Promise<EcocashProviderResult> {
    this.lookups += 1;
    if (this.throwOnLookup) {
      this.throwOnLookup = false;
      throw new Error('timeout');
    }
    const next = this.blockLookups
      ? await new Promise<EcocashProviderResult>((resolveLookup) => {
        this.blocks.push(resolveLookup);
      })
      : await (this.lookupQueue.shift() ?? this.chargeResult);
    if (next.kind === 'transaction') {
      const stored = this.references.get(request.clientCorrelator);
      return {
        ...next,
        transaction: {
          ...next.transaction,
          clientCorrelator: request.clientCorrelator,
          ecocashReference: next.transaction.ecocashReference === 'MP-ADMIN'
            ? 'MP-ADMIN'
            : stored ?? next.transaction.ecocashReference,
        },
      };
    }
    return next;
  }
}

function subscriberValidation(
  clientCorrelator = '1234567890123456',
  referenceCode = 'RDR1234567890123456',
): EcocashProviderResult {
  return {
    kind: 'pending',
    httpStatus: 200,
    transaction: {
      clientCorrelator,
      referenceCode,
      endUserId: '771234567',
      ecocashReference: null,
      serverReferenceCode: 'SRV-PENDING',
      transactionOperationStatus: 'PENDING SUBSCRIBER VALIDATION',
      responseCode: null,
      requestedAmountCents: 100,
      chargedAmountCents: 0,
      currency: 'USD',
    },
  };
}

function sandboxFailed(
  clientCorrelator: string,
  referenceCode: string,
  ecocashReference = 'MP261201.1146.T6443193',
): EcocashProviderResult {
  return {
    kind: 'failed',
    httpStatus: 200,
    transaction: {
      clientCorrelator,
      referenceCode,
      endUserId: '771234567',
      ecocashReference,
      serverReferenceCode: 'SRV-FAILED',
      transactionOperationStatus: 'FAILED',
      responseCode: 'FAILED',
      responseMessage: 'Transaction processing failed',
      requestedAmountCents: 100,
      chargedAmountCents: 100,
      currency: 'USD',
    },
  };
}

function charged(
  clientCorrelator = '1234567890123456',
  referenceCode = 'RDR1234567890123456',
  ecocashReference = 'MP-LOOKUP',
  amountCents: number | null = null,
  currency: string | null = null,
): EcocashProviderResult {
  const transaction: EcocashTransaction = {
    clientCorrelator,
    referenceCode,
    endUserId: '771234567',
    ecocashReference,
    transactionOperationStatus: 'Charged',
    responseCode: '00',
    amountCents,
    currency,
  };
  return { kind: 'transaction', httpStatus: 200, transaction };
}

function align(result: EcocashProviderResult, request: EcocashChargeRequest): EcocashProviderResult {
  if (result.kind !== 'transaction') {
    return result;
  }
  return {
    ...result,
    transaction: {
      ...result.transaction,
      clientCorrelator: request.clientCorrelator,
      referenceCode: request.referenceCode,
      endUserId: request.endUserId,
    },
  };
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
        throw new Error('Refusing to migrate a database that is not the disposable EcoCash database');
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

async function seed(): Promise<void> {
  const now = new Date();
  const later = new Date(now.getTime() + 60 * 60 * 1000);
  await prisma.user.create({
    data: {
      id: ADMIN,
      fullName: 'Admin',
      phone: '+263770000001',
      role: 'ADMIN',
      accountStatus: 'ACTIVE',
      passwordHash: 'not-a-real-password',
    },
  });
  for (const rider of [
    { userId: USER_A, profileId: PROFILE_A, phone: '+263771110001', sessionId: SESSION_A, familyId: FAMILY_A },
    { userId: USER_B, profileId: PROFILE_B, phone: '+263771110002', sessionId: SESSION_B, familyId: FAMILY_B },
  ]) {
    await prisma.user.create({
      data: {
        id: rider.userId,
        fullName: 'Rider',
        phone: rider.phone,
        role: 'RIDER',
        accountStatus: 'ACTIVE',
        phoneVerifiedAt: now,
        whatsappConsentAt: now,
        riderProfile: { create: { id: rider.profileId } },
        refreshSessions: {
          create: {
            id: rider.sessionId,
            appRole: 'RIDER',
            familyId: rider.familyId,
            tokenHash: rider.sessionId.replaceAll('-', '').padEnd(64, 'a'),
            expiresAt: later,
            familyExpiresAt: later,
          },
        },
      },
    });
  }
  await prisma.user.create({
    data: {
      id: USER_C,
      fullName: 'Customer',
      phone: '+263771110003',
      role: 'CUSTOMER',
      accountStatus: 'ACTIVE',
      phoneVerifiedAt: now,
      whatsappConsentAt: now,
      refreshSessions: {
        create: {
          id: SESSION_C,
          appRole: 'CUSTOMER',
          familyId: FAMILY_C,
          tokenHash: SESSION_C.replaceAll('-', '').padEnd(64, 'c'),
          expiresAt: later,
          familyExpiresAt: later,
        },
      },
    },
  });
  const wallet = await prisma.riderWallet.create({
    data: {
      riderProfileId: PROFILE_A,
      currency: 'USD',
      balance: '2.00',
      promotionalBalance: '1.00',
      borrowingLimitOverride: '5.00',
    },
  });
  const payment = await prisma.walletPayment.create({
    data: {
      riderWalletId: wallet.id,
      method: 'CASH',
      status: 'VERIFIED',
      amount: '2.00',
      currency: 'USD',
      internalReceiptId: 'CRTESTRECEIPT0001',
      idempotencyKey: 'admin-cash-1',
      payloadHash: 'd'.repeat(64),
      confirmedById: ADMIN,
      verifiedAt: now,
    },
  });
  await prisma.walletPayment.create({
    data: {
      riderWalletId: wallet.id,
      method: 'ECOCASH',
      status: 'VERIFIED',
      amount: '1.00',
      currency: 'USD',
      ecocashReference: 'MP-ADMIN',
      idempotencyKey: 'admin-eco-1',
      payloadHash: 'e'.repeat(64),
      confirmedById: ADMIN,
      verifiedAt: now,
    },
  });
  await prisma.riderWalletEntry.create({
    data: {
      riderWalletId: wallet.id,
      entryType: 'TOP_UP',
      amount: '2.00',
      balanceAfter: '2.00',
      currency: 'USD',
      configVersion: 1,
      idempotencyKey: 'admin-cash-entry',
      payloadHash: 'f'.repeat(64),
      walletPaymentId: payment.id,
      actorType: 'ADMIN',
      actorId: ADMIN,
    },
  });
  await prisma.walletFeeReservation.create({
    data: {
      riderWalletId: wallet.id,
      amount: '0.30',
      promotionalAmount: '0.10',
      walletAmount: '0.20',
      currency: 'USD',
      configVersion: 1,
      status: 'OPEN',
    },
  });
  await prisma.riderWallet.create({
    data: {
      riderProfileId: PROFILE_B,
      currency: 'USD',
      balance: '0.00',
      promotionalBalance: '0.00',
    },
  });
}

function configuredDatabaseUrl(): string {
  if (process.env.DATABASE_URL) {
    return process.env.DATABASE_URL;
  }
  const text = readFileSync(resolve(BACKEND, '.env'), 'utf8');
  const line = text.split(/\r?\n/).find((entry) => entry.startsWith('DATABASE_URL='));
  if (!line) {
    throw new Error('DATABASE_URL missing');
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
  if (/supabase|railway|rlwy|neon/i.test(parsed.hostname)) {
    throw new Error('Refusing a hosted database');
  }
}

function assertDisposable(databaseUrl: string): void {
  const parsed = new URL(databaseUrl);
  if (parsed.hostname !== HOST || parsed.port !== String(PORT) || parsed.pathname !== `/${DATABASE}`) {
    throw new Error('Refusing a database that is not the disposable EcoCash test database');
  }
  if (parsed.pathname.includes('delivery_db') || /supabase|railway|rlwy|neon/i.test(databaseUrl)) {
    throw new Error('Refusing a hosted or development database');
  }
}

async function checksum(databaseUrl: string): Promise<string> {
  assertDevelopmentDatabase(databaseUrl);
  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  const result = await client.query(`
    SELECT md5(CONCAT(
      (SELECT COUNT(*) FROM rider_wallets),
      (SELECT md5(COALESCE(string_agg(balance::text, ',' ORDER BY id), '')) FROM rider_wallets),
      (SELECT md5(COALESCE(string_agg(promotional_balance::text, ',' ORDER BY id), '')) FROM rider_wallets),
      (SELECT COUNT(*) FROM rider_wallet_entries),
      (SELECT COUNT(*) FROM wallet_payments),
      (SELECT COUNT(*) FROM wallet_fee_reservations),
      (SELECT COUNT(*) FROM wallet_borrowing_limit_audits)
    )) AS checksum
  `);
  await client.end();
  return String(result.rows[0]?.checksum);
}

function rememberEnv(): void {
  for (const key of ['DATABASE_URL', 'DATABASE_SSL_CA', 'NODE_ENV', 'JWT_ACCESS_SECRET', 'ECOCASH_ENABLED', 'ECOCASH_TOP_UP_ENABLED', 'ECOCASH_ENVIRONMENT', 'ECOCASH_SANDBOX_BASE_URL', 'ECOCASH_USERNAME', 'ECOCASH_PASSWORD', 'ECOCASH_MERCHANT_CODE', 'ECOCASH_MERCHANT_NUMBER', 'ECOCASH_MERCHANT_PIN', 'ECOCASH_TERMINAL_ID', 'ECOCASH_LOCATION', 'ECOCASH_SUPER_MERCHANT_NAME', 'ECOCASH_MERCHANT_NAME', 'ECOCASH_PURCHASE_CATEGORY', 'ECOCASH_CHARGE_DESCRIPTION', 'ECOCASH_RECONCILIATION_ENABLED', 'ECOCASH_RECONCILE_MAX_AGE_MS', 'ECOCASH_AUTO_CREDIT_ENABLED', 'TRUST_RAILWAY_EDGE_CLIENT_IP']) {
    if (!savedEnv.has(key)) savedEnv.set(key, process.env[key]);
  }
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
