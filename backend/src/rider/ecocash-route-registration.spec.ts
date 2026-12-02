import { INestApplication } from '@nestjs/common';
import { MODULE_METADATA } from '@nestjs/common/constants.js';
import { Test } from '@nestjs/testing';
import { AccountStatus, UserRole, WalletPaymentMethod, WalletPaymentStatus } from '../generated/prisma/client.js';
import { AccessTokenService } from '../auth/access-token.service.js';
import { RiderAccessGuard } from '../auth/rider-access.guard.js';
import { RiderAccessService } from '../auth/rider-access.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { EcocashPaymentProvider, type EcocashChargeRequest, type EcocashProviderResult } from './ecocash-client.js';
import { EcocashTopUpController } from './ecocash-top-up.controller.js';
import { EcocashTopUpService } from './ecocash-top-up.service.js';
import { RiderModule } from './rider.module.js';
import { RiderWalletController } from './rider-wallet.controller.js';
import { WalletService } from './wallet.service.js';

const SECRET = '0123456789abcdef0123456789abcdef';
const NOW = new Date('2026-12-02T12:00:00.000Z');
const LATER = new Date('2027-01-01T00:00:00.000Z');
const USER_A = '00000000-0000-7000-8000-0000000000a1';
const USER_B = '00000000-0000-7000-8000-0000000000b1';
const USER_C = '00000000-0000-7000-8000-0000000000c1';
const PROFILE_A = '00000000-0000-7000-8000-0000000000aa';
const PROFILE_B = '00000000-0000-7000-8000-0000000000bb';
const SESSION_A = '00000000-0000-7000-8000-0000000000c1';
const SESSION_B = '00000000-0000-7000-8000-0000000000c2';
const SESSION_C = '00000000-0000-7000-8000-0000000000c3';

describe('registered EcoCash wallet routes', () => {
  const previous = new Map<string, string | undefined>();
  let app: INestApplication;
  let provider: ScriptedProvider;
  const transactions: string[] = [];

  beforeAll(async () => {
    const registered = Reflect.getMetadata(MODULE_METADATA.CONTROLLERS, RiderModule) as Function[];
    expect(registered).toContain(EcocashTopUpController);
    expect(registered).toContain(RiderWalletController);
    remember(previous);
    provider = new ScriptedProvider();
    const moduleRef = await Test.createTestingModule({
      controllers: [EcocashTopUpController, RiderWalletController].filter((controller) => registered.includes(controller)),
      providers: [
        EcocashTopUpService,
        RiderAccessGuard,
        RiderAccessService,
        AccessTokenService,
        { provide: PrismaService, useValue: memoryPrisma() },
        { provide: EcocashPaymentProvider, useValue: provider },
        {
          provide: WalletService,
          useValue: {
            async transactions(riderProfileId: string) {
              transactions.push(riderProfileId);
              return { transactions: [], nextCursor: null };
            },
            async summary() {
              return {};
            },
          },
        },
      ],
    }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  it('serves charge, lookup and ledger reads only for the authenticated rider', async () => {
    expect(process.env.ECOCASH_AUTO_CREDIT_ENABLED).not.toBe('true');
    const anonymous = await Promise.all([
      request(app.getHttpServer()).post('/riders/me/wallet/ecocash-top-ups').send({ amount: '2.50', endUserId: '0771234567' }),
      request(app.getHttpServer()).post('/riders/me/wallet/ecocash-top-ups/01936b6a-7c8d-7000-8000-000000000001/lookup'),
      request(app.getHttpServer()).get('/riders/me/wallet/transactions'),
    ]);
    expect(anonymous.map((response) => response.status)).toEqual([401, 401, 401]);

    const customer = await token(USER_C, UserRole.CUSTOMER, SESSION_C);
    const forbidden = await Promise.all([
      request(app.getHttpServer()).post('/riders/me/wallet/ecocash-top-ups').set('authorization', customer).set('idempotency-key', 'customer').send({ amount: '2.50', endUserId: '0771234567' }),
      request(app.getHttpServer()).post('/riders/me/wallet/ecocash-top-ups/01936b6a-7c8d-7000-8000-000000000001/lookup').set('authorization', customer),
      request(app.getHttpServer()).get('/riders/me/wallet/transactions').set('authorization', customer),
    ]);
    expect(forbidden.map((response) => response.status)).toEqual([403, 403, 403]);
    expect(provider.charges).toBe(0);

    provider.use(charged());
    const started = await request(app.getHttpServer())
      .post('/riders/me/wallet/ecocash-top-ups')
      .set('authorization', await token(USER_A, UserRole.RIDER, SESSION_A))
      .set('idempotency-key', 'route-1')
      .send({ amount: '2.50', currency: 'USD', endUserId: '0771234567' });
    expect(started.status).toBe(200);
    expect(started.body).toMatchObject({ status: 'PENDING', credited: false, amount: '2.50' });
    expect(provider.charges).toBe(1);
    expect(JSON.stringify(started.body)).not.toMatch(/sandbox-pass|2468|merchantPin/);

    const foreign = await request(app.getHttpServer())
      .post(`/riders/me/wallet/ecocash-top-ups/${started.body.paymentId}/lookup`)
      .set('authorization', await token(USER_B, UserRole.RIDER, SESSION_B));
    expect(foreign.status).toBe(404);
    expect(provider.lookups).toBe(0);

    const ledger = await request(app.getHttpServer())
      .get('/riders/me/wallet/transactions?riderProfileId=' + PROFILE_B)
      .set('authorization', await token(USER_A, UserRole.RIDER, SESSION_A));
    expect(ledger.status).toBe(200);
    expect(transactions).toEqual([PROFILE_A]);
    expect(provider.charges).toBe(1);
    expect(provider.lookups).toBe(0);
  });
});

function charged(): EcocashProviderResult {
  return {
    kind: 'transaction',
    httpStatus: 200,
    transaction: {
      clientCorrelator: 'ignored',
      referenceCode: 'ignored',
      endUserId: '771234567',
      ecocashReference: 'MP1',
      transactionOperationStatus: 'Charged',
      responseCode: '00',
      amountCents: null,
      currency: null,
    },
  };
}

class ScriptedProvider extends EcocashPaymentProvider {
  charges = 0;
  lookups = 0;
  private next: EcocashProviderResult = { kind: 'uncertain', reason: 'unavailable' };

  use(result: EcocashProviderResult): void {
    this.next = result;
  }

  override async charge(input: EcocashChargeRequest): Promise<EcocashProviderResult> {
    this.charges += 1;
    const result = this.next;
    if (result.kind === 'transaction') {
      result.transaction.clientCorrelator = input.clientCorrelator;
      result.transaction.referenceCode = input.referenceCode;
      result.transaction.endUserId = input.endUserId;
    }
    return result;
  }

  override async lookup(): Promise<EcocashProviderResult> {
    this.lookups += 1;
    return this.next;
  }
}

function remember(saved: Map<string, string | undefined>): void {
  const env = {
    NODE_ENV: 'development',
    JWT_ACCESS_SECRET: SECRET,
    ECOCASH_ENABLED: 'true',
    ECOCASH_TOP_UP_ENABLED: 'true',
    ECOCASH_ENVIRONMENT: 'sandbox',
    ECOCASH_SANDBOX_BASE_URL: 'https://developers.ecocash.co.zw',
    ECOCASH_USERNAME: 'sandbox-user',
    ECOCASH_PASSWORD: 'sandbox-pass',
    ECOCASH_MERCHANT_CODE: 'ABC123',
    ECOCASH_MERCHANT_NUMBER: '771234567',
    ECOCASH_MERCHANT_PIN: '2468',
    ECOCASH_TERMINAL_ID: 'TERM01',
    ECOCASH_LOCATION: 'Harare',
    ECOCASH_SUPER_MERCHANT_NAME: 'Riders',
    ECOCASH_MERCHANT_NAME: 'Riders',
    ECOCASH_PURCHASE_CATEGORY: 'Online Payment',
    ECOCASH_CHARGE_DESCRIPTION: 'Riders wallet top-up',
    ECOCASH_AUTO_CREDIT_ENABLED: 'false',
  };
  for (const [key, value] of Object.entries(env)) {
    saved.set(key, process.env[key]);
    process.env[key] = value;
  }
  for (const key of Object.keys(process.env)) {
    if (!key.startsWith('RAILWAY_') && key !== 'TRUST_RAILWAY_EDGE_CLIENT_IP') continue;
    saved.set(key, process.env[key]);
    delete process.env[key];
  }
}

function token(userId: string, role: UserRole, sessionId: string): string {
  const tokens = new AccessTokenService();
  return `Bearer ${tokens.sign({ sub: userId, role, sid: sessionId }, new Date()).token}`;
}

function memoryPrisma(): PrismaService {
  const profiles = new Map([
    [PROFILE_A, { id: PROFILE_A, userId: USER_A }],
    [PROFILE_B, { id: PROFILE_B, userId: USER_B }],
  ]);
  const users = new Map([
    [USER_A, { id: USER_A, role: UserRole.RIDER, accountStatus: AccountStatus.ACTIVE, phoneVerifiedAt: NOW, riderProfile: profiles.get(PROFILE_A) }],
    [USER_B, { id: USER_B, role: UserRole.RIDER, accountStatus: AccountStatus.ACTIVE, phoneVerifiedAt: NOW, riderProfile: profiles.get(PROFILE_B) }],
    [USER_C, { id: USER_C, role: UserRole.CUSTOMER, accountStatus: AccountStatus.ACTIVE, phoneVerifiedAt: NOW, riderProfile: null }],
  ]);
  const sessions = new Map([
    [SESSION_A, { id: SESSION_A, userId: USER_A, appRole: UserRole.RIDER, revokedAt: null, replacedBySessionId: null, expiresAt: LATER }],
    [SESSION_B, { id: SESSION_B, userId: USER_B, appRole: UserRole.RIDER, revokedAt: null, replacedBySessionId: null, expiresAt: LATER }],
    [SESSION_C, { id: SESSION_C, userId: USER_C, appRole: UserRole.CUSTOMER, revokedAt: null, replacedBySessionId: null, expiresAt: LATER }],
  ]);
  const wallets: Array<Record<string, unknown>> = [
    { id: '00000000-0000-7000-8000-0000000000w1', riderProfileId: PROFILE_A, currency: 'USD', balance: '0.00', borrowingLimitOverride: null, welcomeBonusAwardedAt: null },
    { id: '00000000-0000-7000-8000-0000000000w2', riderProfileId: PROFILE_B, currency: 'USD', balance: '0.00', borrowingLimitOverride: null, welcomeBonusAwardedAt: null },
  ];
  const payments: Array<Record<string, unknown>> = [];
  const db = {
    refreshSession: {
      async findUnique({ where }: { where: { id: string } }) {
        return sessions.get(where.id) ?? null;
      },
    },
    user: {
      async findUnique({ where }: { where: { id: string } }) {
        return users.get(where.id) ?? null;
      },
    },
    riderProfile: {
      async findUnique({ where }: { where: { id: string } }) {
        return profiles.get(where.id) ?? null;
      },
    },
    riderWallet: {
      async findUnique({ where }: { where: { id?: string; riderProfileId_currency?: { riderProfileId: string; currency: string } } }) {
        return wallets.find((wallet) => {
          if (where.id) return wallet.id === where.id;
          return wallet.riderProfileId === where.riderProfileId_currency?.riderProfileId
            && wallet.currency === where.riderProfileId_currency?.currency;
        }) ?? null;
      },
      async create({ data }: { data: Record<string, unknown> }) {
        const row = { id: `wallet-${wallets.length}`, ...data };
        wallets.push(row);
        return row;
      },
      async update() {
        throw new Error('wallet balance was changed');
      },
    },
    riderWalletEntry: {
      async create() {
        throw new Error('ledger entry was created');
      },
    },
    walletPayment: {
      async findUnique({ where, include }: { where: { id?: string; idempotencyKey?: string }; include?: { riderWallet?: unknown; entry?: unknown } }) {
        const row = payments.find((payment) => payment.id === where.id || payment.idempotencyKey === where.idempotencyKey) ?? null;
        if (!row || !include) return row;
        const wallet = wallets.find((item) => item.id === row.riderWalletId);
        return { ...row, riderWallet: wallet, entry: null };
      },
      async findFirst({ where }: { where: { riderWalletId?: string; status?: { in: string[] }; idempotencyKey?: string } }) {
        return payments.find((payment) => {
          if (where.riderWalletId && payment.riderWalletId !== where.riderWalletId) return false;
          if (where.status?.in && !where.status.in.includes(String(payment.status))) return false;
          if (where.idempotencyKey && payment.idempotencyKey !== where.idempotencyKey) return false;
          return true;
        }) ?? null;
      },
      async findMany({ where }: { where?: { id?: { in?: string[] }; riderWallet?: { riderProfileId?: string }; method?: string; provider?: string } }) {
        return payments.filter((payment) => {
          if (where?.id?.in && !where.id.in.includes(String(payment.id))) return false;
          if (where?.method && payment.method !== where.method) return false;
          if (where?.provider && payment.provider !== where.provider) return false;
          if (where?.riderWallet?.riderProfileId) {
            const wallet = wallets.find((item) => item.id === payment.riderWalletId);
            if (wallet?.riderProfileId !== where.riderWallet.riderProfileId) return false;
          }
          return true;
        }).map((payment) => ({ ...payment, entry: null }));
      },
      async create({ data }: { data: Record<string, unknown> }) {
        const row = {
          id: '01936b6a-7c8d-7000-8000-000000000001',
          method: WalletPaymentMethod.GATEWAY,
          status: WalletPaymentStatus.PENDING,
          ...data,
        };
        payments.push(row);
        return row;
      },
      async update({ where, data }: { where: { id: string }; data: Record<string, unknown> }) {
        const row = payments.find((payment) => payment.id === where.id);
        if (!row) throw new Error('payment missing');
        Object.assign(row, data);
        return row;
      },
      async updateMany({ where, data }: { where: { id?: string; status?: string; chargeAttemptedAt?: null }; data: Record<string, unknown> }) {
        const row = payments.find((payment) => {
          if (where.id && payment.id !== where.id) return false;
          if (typeof where.status === 'string' && payment.status !== where.status) return false;
          if ('chargeAttemptedAt' in where && where.chargeAttemptedAt == null && payment.chargeAttemptedAt != null) return false;
          return true;
        });
        if (!row) return { count: 0 };
        Object.assign(row, data);
        return { count: 1 };
      },
    },
    async $queryRaw(query: unknown) {
      const text = JSON.stringify(query);
      const riderId = text.includes(PROFILE_A) ? PROFILE_A : text.includes(PROFILE_B) ? PROFILE_B : null;
      return payments
        .filter((payment) => {
          const wallet = wallets.find((item) => item.id === payment.riderWalletId);
          return wallet?.riderProfileId === riderId && payment.provider === 'ECOCASH' && payment.method === WalletPaymentMethod.GATEWAY;
        })
        .map((payment) => ({ id: String(payment.id), at: '2026-12-02T12:00:00.000000Z' }));
    },
    async $transaction<T>(work: (tx: object) => Promise<T>) {
      return work(db);
    },
  };
  return db as unknown as PrismaService;
}
