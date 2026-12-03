import { BadRequestException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import { EcocashAdminService, ecocashCreditState, scheduledEcocashLookup } from './ecocash-admin.service.js';

const PARKED = new Date('9999-12-31T00:00:00.000Z');

function row(overrides: Record<string, unknown> = {}) {
  return {
    id: '018f3b2e-6c2a-7c1a-8f0a-8b6e4d2c9a11',
    status: 'VERIFIED',
    amount: '15.00',
    currency: 'USD',
    referenceCode: 'REF-100',
    clientCorrelator: 'corr-100',
    providerTransactionId: 'prov-100',
    ecocashReference: 'eco-100',
    payerMsisdn: '263771000001',
    lastProviderResponseCode: '00',
    chargeAttemptedAt: new Date('2026-12-01T08:00:00.000Z'),
    verifiedAt: new Date('2026-12-01T08:01:00.000Z'),
    nextLookupAt: new Date('2026-12-01T08:02:00.000Z'),
    createdAt: new Date('2026-12-01T08:00:00.000Z'),
    riderWallet: {
      riderProfileId: '018f3b2e-6c2a-7c1a-8f0a-8b6e4d2c9a22',
      riderProfile: { user: { fullName: 'Tendai Moyo', phone: '+263771000001' } },
    },
    entry: null,
    exception: null,
    merchantPin: '9999',
    payloadHash: 'a'.repeat(64),
    password: 'sandbox-password',
    ...overrides,
  };
}

function service(rows = [row()]) {
  const calls: Array<{ method: string; args: unknown }> = [];
  const prisma = {
    walletPayment: {
      async count(args: unknown) {
        calls.push({ method: 'count', args });
        return [9, 4, 2, 3][calls.filter((call) => call.method === 'count').length - 1] ?? 0;
      },
      async findMany(args: unknown) {
        calls.push({ method: 'findMany', args });
        return rows;
      },
      async findFirst() {
        return rows[0] ?? null;
      },
    },
  };
  return { service: new EcocashAdminService(prisma as never), calls };
}

describe('EcoCash admin monitoring', () => {
  it('keeps provider verification separate from wallet credit', () => {
    expect(ecocashCreditState('VERIFIED', false)).toBe('verified_uncredited');
    expect(ecocashCreditState('VERIFIED', true)).toBe('credited');
    expect(ecocashCreditState('PENDING', true)).toBe('credited_conflict');
    expect(ecocashCreditState('FAILED', false)).toBe('not_credited');
  });

  it('does not present a parked lookup as the next scheduled lookup', () => {
    expect(scheduledEcocashLookup(PARKED)).toBeNull();
    expect(scheduledEcocashLookup(null)).toBeNull();
    expect(scheduledEcocashLookup(new Date('2026-12-01T08:02:00.000Z'))).toBe('2026-12-01T08:02:00.000Z');
  });

  it('paginates and summarises every matching payment, not the current page', async () => {
    const { service: payments, calls } = service();
    const page = await payments.list({ page: '2', limit: '20', q: 'Tendai', status: 'VERIFIED', credit: 'verified_uncredited', from: '2026-12-01', to: '2026-12-03', exception: 'true' });
    const find = calls.find((call) => call.method === 'findMany');
    expect(find?.args).toMatchObject({ skip: 20, take: 20 });
    expect(JSON.stringify(find?.args)).toContain('Tendai');
    expect(JSON.stringify(find?.args)).toContain('verified');
    expect(page.pagination).toEqual({ page: 2, limit: 20, total: 9, totalPages: 1 });
    expect(page.summary).toEqual({ total: 9, credited: 4, pendingUnresolved: 2, verifiedUncredited: 3 });
    expect(page.data).toHaveLength(1);
    expect(page.summary.total).not.toBe(page.data.length);
  });

  it('redacts credentials and raw provider material from the payment detail', async () => {
    const { service: payments } = service([row({
      entry: null,
      nextLookupAt: PARKED,
      exception: { code: 'LOOKUP_AGE_EXCEEDED', usdBalance: '0.00', createdAt: new Date('2026-12-02T00:00:00.000Z') },
    })]);
    const detail = await payments.get('018f3b2e-6c2a-7c1a-8f0a-8b6e4d2c9a11');
    const encoded = JSON.stringify(detail);
    expect(encoded).not.toContain('9999');
    expect(encoded).not.toContain('sandbox-password');
    expect(encoded).not.toContain('a'.repeat(64));
    expect(detail.providerVerified).toBe(true);
    expect(detail.walletCredited).toBe(false);
    expect(detail.creditStatus).toBe('verified_uncredited');
    expect(detail.nextScheduledLookup).toBeNull();
    expect(detail.lookupParked).toBe(true);
    expect(detail.lastLookupAt).toBeNull();
    expect(detail.exception?.code).toBe('LOOKUP_AGE_EXCEEDED');
    expect(detail.ledger).toBeNull();
    expect(detail.chargeAttemptedAt).toBe('2026-12-01T08:00:00.000Z');
  });

  it('includes the ledger reference when the payment was credited', async () => {
    const { service: payments } = service([row({
      entry: {
        id: '018f3b2e-6c2a-7c1a-8f0a-8b6e4d2c9a33',
        amount: '15.00',
        currency: 'USD',
        idempotencyKey: 'ecocash-credit:018f3b2e-6c2a-7c1a-8f0a-8b6e4d2c9a11',
        createdAt: new Date('2026-12-01T08:03:00.000Z'),
      },
    })]);
    const detail = await payments.get('018f3b2e-6c2a-7c1a-8f0a-8b6e4d2c9a11');
    expect(detail.walletCredited).toBe(true);
    expect(detail.ledger).toMatchObject({
      transactionId: '018f3b2e-6c2a-7c1a-8f0a-8b6e4d2c9a33',
      reference: 'ecocash-credit:018f3b2e-6c2a-7c1a-8f0a-8b6e4d2c9a11',
      creditedAt: '2026-12-01T08:03:00.000Z',
    });
  });

  it('rejects an unknown filter before reading payments', async () => {
    const { service: payments, calls } = service();
    await expect(payments.list({ status: 'CHARGED' })).rejects.toBeInstanceOf(BadRequestException);
    expect(calls).toEqual([]);
  });
});
