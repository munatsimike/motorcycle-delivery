import { BadRequestException } from '@nestjs/common';
import { HEADERS_METADATA, MODULE_METADATA } from '@nestjs/common/constants.js';
import { WalletPaymentStatus } from '../generated/prisma/client.js';
import { readKeysetCursor } from '../common/list-cursor.js';
import { EcocashAttemptHistoryController } from './ecocash-attempt-history.controller.js';
import { RiderModule } from './rider.module.js';
import {
  ecocashAttemptAmount,
  ecocashAttemptState,
  readEcocashAttempts,
} from './ecocash-attempt-history.js';
import { describe, expect, it } from 'vitest';

const RIDER = '00000000-0000-7000-8000-0000000000aa';
const FIRST = '00000000-0000-7000-8000-000000000303';
const SECOND = '00000000-0000-7000-8000-000000000302';

describe('EcoCash attempt display', () => {
  it('derives the four payment states from the stored status and the linked credit', () => {
    expect(ecocashAttemptState(WalletPaymentStatus.PENDING, false)).toBe('pending');
    expect(ecocashAttemptState(WalletPaymentStatus.UNRESOLVED, false)).toBe('pending');
    expect(ecocashAttemptState(WalletPaymentStatus.EXPIRED, false)).toBe('pending');
    expect(ecocashAttemptState(WalletPaymentStatus.FAILED, false)).toBe('failed');
    expect(ecocashAttemptState(WalletPaymentStatus.REFUNDED, false)).toBe('failed');
    expect(ecocashAttemptState(WalletPaymentStatus.REVERSED, false)).toBe('failed');
    expect(ecocashAttemptState(WalletPaymentStatus.VERIFIED, false)).toBe('verified_awaiting_credit');
    expect(ecocashAttemptState(WalletPaymentStatus.VERIFIED, true)).toBe('credited');
  });

  it('keeps a credit visible when the payment was later refunded or reversed', () => {
    expect(ecocashAttemptState(WalletPaymentStatus.REFUNDED, true)).toBe('credited_conflict');
    expect(ecocashAttemptState(WalletPaymentStatus.REVERSED, true)).toBe('credited_conflict');
    expect(ecocashAttemptState(WalletPaymentStatus.FAILED, true)).toBe('credited_conflict');
    expect(ecocashAttemptState(WalletPaymentStatus.PENDING, true)).toBe('credited_conflict');
  });

  it('keeps two decimal places', () => {
    expect(ecocashAttemptAmount('10.50')).toBe('10.50');
    expect(ecocashAttemptAmount({ toFixed: () => '0.10' })).toBe('0.10');
    expect(() => ecocashAttemptAmount('10.5')).toThrow();
  });
});

describe('EcoCash attempt page', () => {
  it('returns one attempt per payment and omits provider fields', async () => {
    const seen: unknown[] = [];
    const page = await readEcocashAttempts(fakeDb(seen), RIDER, { limit: '1' });
    expect(page.attempts).toEqual([{
      paymentId: FIRST,
      state: 'credited',
      amount: '10.50',
      currency: 'USD',
      createdAt: '2026-12-02T03:00:00.000000Z',
      referenceCode: 'RDRSAFE',
    }]);
    expect(page.nextCursor).toBeTruthy();
    expect(readKeysetCursor(page.nextCursor).id).toBe(FIRST);
    expect(JSON.stringify(page)).not.toMatch(/771999001|secret-correlator|provider-secret|history-idem|SECRET-CODE/);
    expect(seen).toEqual([RIDER]);
  });

  it('rejects a malformed cursor or a limit outside 1 to 50 before reading payments', async () => {
    const db = {
      async $queryRaw() {
        throw new Error('payments were read');
      },
      walletPayment: { async findMany() { throw new Error('payments were read'); } },
    };
    await expect(readEcocashAttempts(db, RIDER, { limit: '0' })).rejects.toBeInstanceOf(BadRequestException);
    await expect(readEcocashAttempts(db, RIDER, { limit: '51' })).rejects.toBeInstanceOf(BadRequestException);
    await expect(readEcocashAttempts(db, RIDER, { limit: 'abc' })).rejects.toBeInstanceOf(BadRequestException);
    await expect(readEcocashAttempts(db, RIDER, { cursor: '%%%' })).rejects.toBeInstanceOf(BadRequestException);
    await expect(readEcocashAttempts(db, RIDER, { cursor: 'not-a-cursor' })).rejects.toBeInstanceOf(BadRequestException);
  });

  it('is registered as its own rider wallet route', () => {
    const registered = Reflect.getMetadata(MODULE_METADATA.CONTROLLERS, RiderModule) as Function[];
    expect(registered).toContain(EcocashAttemptHistoryController);
  });

  it('marks the authenticated read as private and uncached', () => {
    const headers = Reflect.getMetadata(HEADERS_METADATA, EcocashAttemptHistoryController.prototype.list) as Array<{ name: string; value: string }>;
    expect(headers).toContainEqual({ name: 'Cache-Control', value: 'private, no-store' });
  });
});

function fakeDb(seen: unknown[]) {
  return {
    async $queryRaw() {
      return [
        { id: FIRST, at: '2026-12-02T03:00:00.000000Z' },
        { id: SECOND, at: '2026-12-02T03:00:00.000000Z' },
      ];
    },
    walletPayment: {
      async findMany(args: { where: { riderWallet: { riderProfileId: string } } }) {
        seen.push(args.where.riderWallet.riderProfileId);
        return [{
          id: FIRST,
          status: WalletPaymentStatus.VERIFIED,
          amount: { toFixed: () => '10.50' },
          currency: 'USD' as const,
          referenceCode: 'RDRSAFE',
          payerMsisdn: '771999001',
          clientCorrelator: 'secret-correlator',
          providerTransactionId: 'provider-secret',
          idempotencyKey: 'history-idem',
          lastProviderResponseCode: 'SECRET-CODE',
          entry: { id: 'entry-1' },
        }];
      },
    },
  };
}
