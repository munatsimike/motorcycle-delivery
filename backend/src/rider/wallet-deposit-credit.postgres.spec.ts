import { execFile } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { promisify } from 'node:util';
import { ConflictException } from '@nestjs/common';
import pg from 'pg';
import { afterAll, beforeAll, expect, it } from 'vitest';
import {
  Currency,
  UserRole,
  WalletActorType,
  WalletEntryType,
  WalletPaymentMethod,
  WalletPaymentStatus,
} from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { issuePromotionalCredit } from './promotional-credit.js';
import { creditWallet, postLedgerEntry } from './wallet-ledger.js';
import { WalletService } from './wallet.service.js';

const exec = promisify(execFile);
const HOST = '127.0.0.1';
const PORT = 54521;
const DATABASE = 'wallet_task4b';
const CONTAINER = 'riders-wallet-task4b-pg';
const DISPOSABLE_URL = `postgresql://postgres:postgres@${HOST}:${PORT}/${DATABASE}`;
const BACKEND = resolve(import.meta.dirname, '../..');
const NOW = new Date('2026-12-23T09:00:00.000Z');
const ADMIN = { userId: '' };

let prisma: PrismaService;
let wallets: WalletService;
let observer: pg.Client;
let adminId = '';
let secondAdminId = '';
let phone = 771400000;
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
  wallets = new WalletService(prisma);
  const admin = await prisma.user.create({
    data: { fullName: 'Ada Admin', phone: nextPhone(), role: UserRole.ADMIN, accountStatus: 'ACTIVE', phoneVerifiedAt: NOW },
  });
  const second = await prisma.user.create({
    data: { fullName: 'Sam Admin', phone: nextPhone(), role: UserRole.ADMIN, accountStatus: 'ACTIVE', phoneVerifiedAt: NOW },
  });
  adminId = admin.id;
  secondAdminId = second.id;
  ADMIN.userId = admin.id;
  const config = await prisma.walletConfig.findFirst({ where: { isActive: true } });
  if (!config) {
    throw new Error('Wallet configuration is not configured');
  }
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
      throw new Error('Local development wallet data changed during the disposable Task 4B tests');
    }
  }
}, 60_000);

it('credits a confirmed cash deposit once and records the administrator, receipt and ledger', async () => {
  const riderId = await createRider();
  const first = await wallets.topUp(ADMIN, riderId, cash('R-4B-1', '2.00'), 'cash-once', NOW);
  const replay = await wallets.topUp(ADMIN, riderId, cash('R-4B-1', '2.00'), 'cash-once', new Date('2026-12-23T10:00:00.000Z'));
  expect(first).toMatchObject({ amount: '2.00', currency: 'USD', replayed: false, externalReceiptNumber: 'R-4B-1' });
  expect(replay).toMatchObject({ paymentId: first.paymentId, entryId: first.entryId, replayed: true, balance: '2.00' });
  const payment = await prisma.walletPayment.findUniqueOrThrow({ where: { id: first.paymentId } });
  const entry = await prisma.riderWalletEntry.findUniqueOrThrow({ where: { id: first.entryId } });
  expect(payment).toMatchObject({
    status: WalletPaymentStatus.VERIFIED,
    confirmedById: adminId,
    method: WalletPaymentMethod.CASH,
    currency: Currency.USD,
  });
  expect(entry).toMatchObject({
    actorType: WalletActorType.ADMIN,
    actorId: adminId,
    walletPaymentId: payment.id,
    amount: expect.anything(),
  });
  expect(entry.amount.toFixed(2)).toBe('2.00');
  expect((await usdWallet(riderId)).balance.toFixed(2)).toBe('2.00');
  expect((await zigWallet(riderId)).balance.toFixed(2)).toBe('0.00');
  expect(await prisma.riderWalletEntry.count({ where: { riderWalletId: (await usdWallet(riderId)).id } })).toBe(1);
});

it('rejects a reused cash receipt or EcoCash reference for the same rider and for a different rider', async () => {
  const firstRider = await createRider();
  const secondRider = await createRider();
  await wallets.topUp(ADMIN, firstRider, cash('R-4B-DUP', '3.00'), 'cash-dup-a', NOW);
  await expect(wallets.topUp(ADMIN, firstRider, cash('R-4B-DUP', '4.00'), 'cash-dup-b', NOW))
    .rejects.toBeInstanceOf(ConflictException);
  await expect(wallets.topUp({ userId: secondAdminId }, secondRider, cash('R-4B-DUP', '9.00'), 'cash-dup-c', NOW))
    .rejects.toBeInstanceOf(ConflictException);
  await wallets.topUp(ADMIN, firstRider, ecocash('MP4B.100', '1.50'), 'eco-dup-a', NOW);
  await expect(wallets.topUp(ADMIN, secondRider, ecocash('MP4B.100', '8.00'), 'eco-dup-b', NOW))
    .rejects.toBeInstanceOf(ConflictException);
  expect((await usdWallet(firstRider)).balance.toFixed(2)).toBe('4.50');
  expect(await cashBalance(secondRider)).toBe('0.00');
});

it('credits one concurrent approval and one concurrent receipt across riders', async () => {
  const riderId = await createRider();
  const otherId = await createRider();
  const sameKey = await Promise.allSettled([
    wallets.topUp(ADMIN, riderId, ecocash('MP4B.RACE', '2.00'), 'race-same', NOW),
    wallets.topUp(ADMIN, riderId, ecocash('MP4B.RACE', '2.00'), 'race-same', NOW),
  ]);
  expect(sameKey.filter((result) => result.status === 'fulfilled')).toHaveLength(2);
  const receipts = sameKey.flatMap((result) => result.status === 'fulfilled' ? [result.value] : []);
  expect(receipts.filter((result) => result.replayed)).toHaveLength(1);
  expect(new Set(receipts.map((result) => result.paymentId)).size).toBe(1);
  expect((await usdWallet(riderId)).balance.toFixed(2)).toBe('2.00');

  const sharedReceipt = await Promise.allSettled([
    wallets.topUp(ADMIN, riderId, cash('R-4B-RACE', '1.00'), 'race-cash-a', NOW),
    wallets.topUp({ userId: secondAdminId }, otherId, cash('R-4B-RACE', '1.00'), 'race-cash-b', NOW),
  ]);
  expect(sharedReceipt.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
  expect(sharedReceipt.filter((result) => result.status === 'rejected')).toHaveLength(1);
  const balances = [await cashBalance(riderId), await cashBalance(otherId)];
  expect(balances.sort()).toEqual(['0.00', '3.00']);
});

it('serializes concurrent credits on one rider and keeps the cash ledger equal to the balance', async () => {
  const riderId = await createRider();
  const [left, right] = await Promise.all([
    wallets.topUp(ADMIN, riderId, cash('R-4B-SER-A', '1.25'), 'serial-a', NOW),
    wallets.topUp({ userId: secondAdminId }, riderId, cash('R-4B-SER-B', '2.75'), 'serial-b', NOW),
  ]);
  expect(left.replayed).toBe(false);
  expect(right.replayed).toBe(false);
  const wallet = await usdWallet(riderId);
  expect(wallet.balance.toFixed(2)).toBe('4.00');
  const posted = await prisma.riderWalletEntry.aggregate({
    where: { riderWalletId: wallet.id },
    _sum: { amount: true },
  });
  expect(posted._sum.amount?.toFixed(2)).toBe('4.00');
});

it('does not credit a pending, failed, refunded or reversed payment', async () => {
  let sequence = 0;
  for (const status of [
    WalletPaymentStatus.PENDING,
    WalletPaymentStatus.FAILED,
    WalletPaymentStatus.EXPIRED,
    WalletPaymentStatus.UNRESOLVED,
    WalletPaymentStatus.REFUNDED,
    WalletPaymentStatus.REVERSED,
  ]) {
    const riderId = await createRider();
    await wallets.ensureWallet(riderId, NOW);
    const wallet = await usdWallet(riderId);
    sequence += 1;
    const correlator = `TASK4B${String(sequence).padStart(10, '0')}`;
    const settled = status === WalletPaymentStatus.REFUNDED || status === WalletPaymentStatus.REVERSED;
    const payment = await prisma.walletPayment.create({
      data: {
        riderWalletId: wallet.id,
        method: WalletPaymentMethod.GATEWAY,
        status,
        amount: '2.00',
        currency: Currency.USD,
        provider: 'ECOCASH',
        providerTransactionId: settled ? `MP4B${sequence}` : null,
        ecocashReference: settled ? `MP4B${sequence}` : null,
        idempotencyKey: `unverified-${status}`,
        payloadHash: 'a'.repeat(64),
        payerMsisdn: '771400099',
        clientCorrelator: correlator,
        referenceCode: `RDR${correlator}`,
        nextLookupAt: NOW,
        expiresAt: new Date(NOW.getTime() + 60_000),
        lastProviderResponseCode: settled ? '00' : 'PENDING_SUBSCRIBER_VALIDATION',
        verifiedAt: settled ? NOW : null,
        refundReference: settled ? `RF4B${sequence}` : null,
      },
    });
    await expect(prisma.$transaction((tx) => creditWallet(tx, {
      riderProfileId: riderId,
      entryType: WalletEntryType.TOP_UP,
      amountCents: 200,
      idempotencyKey: `credit-${status}`,
      reason: null,
      walletPaymentId: payment.id,
      actorType: WalletActorType.ADMIN,
      actorId: adminId,
      now: NOW,
    }))).rejects.toBeInstanceOf(ConflictException);
    expect((await usdWallet(riderId)).balance.toFixed(2)).toBe('0.00');
    expect(await prisma.riderWalletEntry.count({ where: { riderWalletId: wallet.id, entryType: WalletEntryType.TOP_UP } })).toBe(0);
  }
});

it('keeps promotional credit off the cash ledger and leaves ZiG unchanged after a USD deposit', async () => {
  const riderId = await createRider();
  await wallets.ensureWallet(riderId, NOW);
  const usd = await usdWallet(riderId);
  await prisma.$transaction((tx) => issuePromotionalCredit(tx, usd, {
    riderProfileId: riderId,
    entryType: WalletEntryType.PROMOTIONAL_CREDIT,
    amountCents: 150,
    idempotencyKey: `promo-${riderId}`,
    reason: 'Launch credit',
    actorType: WalletActorType.ADMIN,
    actorId: adminId,
    now: NOW,
    configVersion: 1,
  }));
  await wallets.topUp(ADMIN, riderId, cash('R-4B-PROMO', '2.00'), 'cash-after-promo', NOW);
  const afterUsd = await usdWallet(riderId);
  expect(afterUsd.balance.toFixed(2)).toBe('2.00');
  expect(afterUsd.promotionalBalance.toFixed(2)).toBe('1.50');
  expect((await zigWallet(riderId)).balance.toFixed(2)).toBe('0.00');
  expect((await zigWallet(riderId)).promotionalBalance.toFixed(2)).toBe('0.00');
});

it('adds a USD deposit to a negative cash balance without changing commission borrowing rules', async () => {
  const riderId = await createRider();
  await wallets.ensureWallet(riderId, NOW);
  await prisma.$transaction((tx) => postLedgerEntry(tx, {
    riderProfileId: riderId,
    entryType: WalletEntryType.ADJUSTMENT,
    amountCents: -250,
    idempotencyKey: `debt-${riderId}`,
    reason: 'Opening debt',
    walletPaymentId: null,
    actorType: WalletActorType.ADMIN,
    actorId: adminId,
    now: NOW,
  }));
  const topped = await wallets.topUp(ADMIN, riderId, cash('R-4B-DEBT', '1.00'), 'repay-debt', NOW);
  expect(topped.balance).toBe('-1.50');
  const summary = await wallets.summary(riderId);
  const config = await prisma.walletConfig.findFirstOrThrow({ where: { isActive: true } });
  expect(summary.balance).toBe('-1.50');
  expect(summary.borrowingLimit).toBe(config.defaultBorrowingLimit.toFixed(2));
  expect(summary.availableCapacity).toBe((Number(config.defaultBorrowingLimit) - 1.5).toFixed(2));
});

it('rolls back a verified payment when the cash ledger does not match the wallet', async () => {
  const riderId = await createRider();
  await wallets.ensureWallet(riderId, NOW);
  await prisma.riderWallet.update({
    where: { id: (await usdWallet(riderId)).id },
    data: { balance: '5.00' },
  });
  await expect(wallets.topUp(ADMIN, riderId, cash('R-4B-DRIFT', '2.00'), 'drift-cash', NOW))
    .rejects.toBeInstanceOf(ConflictException);
  expect(await prisma.walletPayment.count({ where: { idempotencyKey: 'drift-cash' } })).toBe(0);
  expect((await usdWallet(riderId)).balance.toFixed(2)).toBe('5.00');
});

it('refuses to rewrite or delete a posted wallet credit', async () => {
  const riderId = await createRider();
  const posted = await wallets.topUp(ADMIN, riderId, cash('R-4B-APPEND', '2.00'), 'append-cash', NOW);
  await expect(observer.query(
    'UPDATE rider_wallet_entries SET amount = 9.00 WHERE id = $1',
    [posted.entryId],
  )).rejects.toThrow(/append-only/i);
  await expect(observer.query(
    'DELETE FROM rider_wallet_entries WHERE id = $1',
    [posted.entryId],
  )).rejects.toThrow(/append-only/i);
  expect((await usdWallet(riderId)).balance.toFixed(2)).toBe('2.00');
});

it('records a compensating debit without deleting the original credit', async () => {
  const riderId = await createRider();
  const posted = await wallets.topUp(ADMIN, riderId, cash('R-4B-REV', '2.00'), 'reverse-src', NOW);
  await prisma.$transaction((tx) => postLedgerEntry(tx, {
    riderProfileId: riderId,
    entryType: WalletEntryType.ADJUSTMENT,
    amountCents: -200,
    idempotencyKey: `reverse-${posted.entryId}`,
    reason: 'Cash receipt reversed',
    walletPaymentId: null,
    actorType: WalletActorType.ADMIN,
    actorId: adminId,
    now: NOW,
  }));
  expect((await usdWallet(riderId)).balance.toFixed(2)).toBe('0.00');
  expect(await prisma.riderWalletEntry.count({ where: { riderWalletId: (await usdWallet(riderId)).id } })).toBe(2);
  const original = await prisma.riderWalletEntry.findUniqueOrThrow({ where: { id: posted.entryId } });
  expect(original.amount.toFixed(2)).toBe('2.00');
});

it('treats a cash deposit without a receipt number as a separate credit under a new key', async () => {
  const riderId = await createRider();
  await wallets.topUp(ADMIN, riderId, { amount: '2.00', method: 'CASH', paymentReceived: true }, 'cash-blank-a', NOW);
  await wallets.topUp(ADMIN, riderId, { amount: '2.00', method: 'CASH', paymentReceived: true }, 'cash-blank-b', NOW);
  expect((await usdWallet(riderId)).balance.toFixed(2)).toBe('4.00');
  expect(await prisma.walletPayment.count({
    where: { riderWallet: { riderProfileId: riderId }, method: 'CASH', externalReceiptNumber: null },
  })).toBe(2);
});

it('rejects a case variant of a stored cash receipt or EcoCash reference', async () => {
  const riderId = await createRider();
  const otherId = await createRider();
  await wallets.topUp(ADMIN, riderId, cash('R-4B-CASE', '2.00'), 'case-cash-a', NOW);
  await expect(wallets.topUp(ADMIN, otherId, cash('r-4b-case', '2.00'), 'case-cash-b', NOW))
    .rejects.toBeInstanceOf(ConflictException);
  await wallets.topUp(ADMIN, riderId, ecocash('MP4B.CASE', '1.00'), 'case-eco-a', NOW);
  await expect(wallets.topUp(ADMIN, otherId, ecocash('mp4b.case', '1.00'), 'case-eco-b', NOW))
    .rejects.toBeInstanceOf(ConflictException);
  expect((await usdWallet(riderId)).balance.toFixed(2)).toBe('3.00');
  expect(await cashBalance(otherId)).toBe('0.00');
});

it('shows the administrator, receipt and timestamp on the admin wallet history', async () => {
  const riderId = await createRider();
  const posted = await wallets.topUp(ADMIN, riderId, cash('R-4B-AUDIT', '2.00'), 'audit-cash', NOW);
  const history = await wallets.adminTransactions(riderId, { limit: '20' });
  expect(history.transactions[0]).toMatchObject({
    id: posted.entryId,
    type: WalletEntryType.TOP_UP,
    amount: '2.00',
    currency: 'USD',
    actorType: 'ADMIN',
    actorName: 'Ada Admin',
    confirmedByName: 'Ada Admin',
    payment: { method: 'CASH', externalReceiptNumber: 'R-4B-AUDIT' },
  });
  const riderHistory = await wallets.transactions(riderId, { limit: '20' });
  expect(riderHistory.transactions[0]).not.toHaveProperty('actorName');
  expect(JSON.stringify(riderHistory)).not.toContain(adminId);
});

function cash(receipt: string, amount: string) {
  return { amount, method: 'CASH', paymentReceived: true, externalReceiptNumber: receipt };
}

function ecocash(reference: string, amount: string) {
  return { amount, method: 'ECOCASH', paymentReceived: true, ecocashReference: reference };
}

async function createRider() {
  const user = await prisma.user.create({
    data: { fullName: 'Rider', phone: nextPhone(), role: UserRole.RIDER, accountStatus: 'ACTIVE', phoneVerifiedAt: NOW },
  });
  const profile = await prisma.riderProfile.create({
    data: { userId: user.id },
  });
  return profile.id;
}

function usdWallet(riderProfileId: string) {
  return prisma.riderWallet.findUniqueOrThrow({
    where: { riderProfileId_currency: { riderProfileId, currency: 'USD' } },
  });
}

async function cashBalance(riderProfileId: string): Promise<string> {
  const wallet = await prisma.riderWallet.findUnique({
    where: { riderProfileId_currency: { riderProfileId, currency: 'USD' } },
  });
  return wallet?.balance.toFixed(2) ?? '0.00';
}

function zigWallet(riderProfileId: string) {
  return prisma.riderWallet.findUniqueOrThrow({
    where: { riderProfileId_currency: { riderProfileId, currency: 'ZWG' } },
  });
}

function nextPhone(): string {
  phone += 1;
  return `+263${phone}`;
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
    throw new Error('Refusing a database that is not the disposable Task 4B database');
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
      (SELECT COUNT(*) FROM rider_wallets),
      (SELECT md5(COALESCE(string_agg(balance::text, ',' ORDER BY id), '')) FROM rider_wallets),
      (SELECT md5(COALESCE(string_agg(promotional_balance::text, ',' ORDER BY id), '')) FROM rider_wallets),
      (SELECT COUNT(*) FROM rider_wallet_entries),
      (SELECT COUNT(*) FROM wallet_payments)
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
        throw new Error('Refusing to migrate a database that is not the disposable Task 4B database');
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
