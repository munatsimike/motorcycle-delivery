import { MODULE_METADATA } from '@nestjs/common/constants.js';
import { afterEach, describe, expect, it } from 'vitest';
import { EcocashReconciliationWorker } from './ecocash-reconciliation.worker.js';
import { RiderModule } from './rider.module.js';

const SANDBOX = {
  NODE_ENV: 'development',
  ECOCASH_ENABLED: 'true',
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
};

describe('EcoCash reconciliation scheduler', () => {
  const previous = new Map<string, string | undefined>();

  afterEach(() => {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    previous.clear();
  });

  it('is registered once and does nothing unless reconciliation is enabled', async () => {
    const providers = Reflect.getMetadata(MODULE_METADATA.PROVIDERS, RiderModule) as unknown[];
    expect(providers.filter((provider) => provider === EcocashReconciliationWorker)).toHaveLength(1);
    remember(previous, {});
    delete process.env.ECOCASH_RECONCILIATION_ENABLED;
    const provider = {
      async charge() {
        throw new Error('charge');
      },
      async lookup() {
        throw new Error('lookup');
      },
    };
    const worker = new EcocashReconciliationWorker({} as never, provider as never, idleScheduler());
    expect(await worker.run()).toBe(0);
    remember(previous, { ECOCASH_RECONCILIATION_ENABLED: 'true', ECOCASH_ENABLED: 'false', NODE_ENV: 'development' });
    expect(await worker.run()).toBe(0);
  });

  it('credits only when automatic crediting and the sandbox provider are both enabled', async () => {
    for (const key of Object.keys(process.env)) {
      if (!key.startsWith('RAILWAY_') && key !== 'TRUST_RAILWAY_EDGE_CLIENT_IP') continue;
      if (!previous.has(key)) previous.set(key, process.env[key]);
      delete process.env[key];
    }
    remember(previous, {
      ...SANDBOX,
      ECOCASH_TOP_UP_ENABLED: 'false',
      ECOCASH_RECONCILIATION_ENABLED: 'false',
      ECOCASH_AUTO_CREDIT_ENABLED: 'true',
    });
    const calls: string[] = [];
    const prisma = {
      walletPayment: {
        async findMany({ where }: { where?: { status?: string } }) {
          calls.push(where?.status ?? 'lookup');
          return [];
        },
      },
    };
    const provider = {
      async charge() {
        throw new Error('charge');
      },
      async lookup() {
        throw new Error('lookup');
      },
    };
    const worker = new EcocashReconciliationWorker(prisma as never, provider as never, idleScheduler());
    expect(await worker.run()).toBe(0);
    expect(calls).toEqual(['VERIFIED']);
    remember(previous, { NODE_ENV: 'production', ECOCASH_AUTO_CREDIT_ENABLED: 'true' });
    calls.length = 0;
    expect(await worker.run()).toBe(0);
    expect(calls).toEqual([]);
  });
});

function idleScheduler() {
  return {
    addInterval() {},
    deleteInterval() {},
    doesExist() {
      return false;
    },
  } as never;
}

function remember(saved: Map<string, string | undefined>, env: Record<string, string>): void {
  for (const [key, value] of Object.entries(env)) {
    if (!saved.has(key)) saved.set(key, process.env[key]);
    process.env[key] = value;
  }
  if (!saved.has('ECOCASH_RECONCILIATION_ENABLED')) {
    saved.set('ECOCASH_RECONCILIATION_ENABLED', process.env.ECOCASH_RECONCILIATION_ENABLED);
  }
}
