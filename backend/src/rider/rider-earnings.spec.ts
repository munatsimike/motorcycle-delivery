import { BadRequestException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import {
  assignmentEarnings,
  earningsGrain,
  earningsWindow,
  readEarningsCurrency,
  readEarningsCustomRange,
  readEarningsPeriod,
  summarizeEarnings,
} from './rider-earnings.js';

const RIDER = 'rider-1';

describe('rider earnings periods', () => {
  it('uses Africa/Harare midnight and a Monday week start', () => {
    const friday = new Date('2026-12-25T08:00:00.000Z');
    expect(earningsWindow('today', friday)).toEqual({
      from: new Date('2026-12-24T22:00:00.000Z'),
      to: new Date('2026-12-25T22:00:00.000Z'),
    });
    expect(earningsWindow('week', friday)).toEqual({
      from: new Date('2026-12-20T22:00:00.000Z'),
      to: new Date('2026-12-27T22:00:00.000Z'),
    });
    expect(earningsWindow('month', friday)).toEqual({
      from: new Date('2026-11-30T22:00:00.000Z'),
      to: new Date('2026-12-31T22:00:00.000Z'),
    });
    expect(earningsWindow('year', friday)).toEqual({
      from: new Date('2025-12-31T22:00:00.000Z'),
      to: new Date('2026-12-31T22:00:00.000Z'),
    });
    expect(earningsWindow('custom', friday, { from: '2026-12-20', to: '2026-12-22' })).toEqual({
      from: new Date('2026-12-19T22:00:00.000Z'),
      to: new Date('2026-12-22T22:00:00.000Z'),
    });
  });

  it('keeps a late UTC Thursday evening on Friday in Harare', () => {
    const justAfterHarareMidnight = new Date('2026-12-24T22:00:00.000Z');
    expect(earningsWindow('today', justAfterHarareMidnight).from.toISOString()).toBe('2026-12-24T22:00:00.000Z');
    const justBefore = new Date('2026-12-24T21:59:59.000Z');
    expect(earningsWindow('today', justBefore).from.toISOString()).toBe('2026-12-23T22:00:00.000Z');
  });

  it('rejects an unknown period or currency', () => {
    expect(readEarningsPeriod(undefined)).toBe('today');
    expect(readEarningsPeriod('year')).toBe('year');
    expect(() => readEarningsPeriod('decade')).toThrow(BadRequestException);
    expect(readEarningsCurrency(undefined)).toBeNull();
    expect(() => readEarningsCurrency('EUR')).toThrow(BadRequestException);
    expect(() => readEarningsCustomRange('custom', '2026-12-22', '2026-12-20')).toThrow(BadRequestException);
  });
});

describe('rider earnings calculation', () => {
  it('uses snapshotted price and commission, then subtracts promotional credit from the fee', () => {
    const earned = assignmentEarnings(completed({
      acceptedBidAmount: '10.00',
      acceptedCommissionAmount: '1.00',
      reservation: captured({ amount: '1.00', promotionalAmount: '0.40', walletAmount: '0.60' }),
    }), RIDER);
    expect(earned).toEqual({ currency: 'USD', grossCents: 1000, feeCents: 100, promoCents: 40 });
  });

  it('keeps USD and ZiG totals separate and ignores cancelled or foreign rows', () => {
    const now = new Date('2026-12-25T08:00:00.000Z');
    const report = summarizeEarnings(RIDER, [
      completed({ acceptedBidAmount: '10.00', acceptedCommissionAmount: '1.00' }),
      completed({
        delivery: { status: 'DELIVERED', currency: 'ZWG', price: '20.00' },
        acceptedBidAmount: '20.00',
        acceptedCommissionAmount: '2.00',
      }),
      completed({ riderProfileId: 'rider-2', acceptedBidAmount: '50.00', acceptedCommissionAmount: '5.00' }),
      completed({ status: 'RELEASED', delivery: { status: 'CANCELLED', currency: 'USD', price: '9.00' } }),
      completed({ completedAt: new Date('2026-12-20T08:00:00.000Z'), acceptedBidAmount: '8.00', acceptedCommissionAmount: '0.80' }),
    ], 'today', now, null);
    expect(report.paymentVerified).toBe(false);
    expect(report.currencies).toEqual([
      {
        currency: 'USD',
        completedDeliveries: 1,
        gross: '10.00',
        platformFees: '1.00',
        promotionalCredits: '0.00',
        effectivePlatformCharges: '1.00',
        net: '9.00',
        series: expect.any(Array),
      },
      {
        currency: 'ZWG',
        completedDeliveries: 1,
        gross: '20.00',
        platformFees: '2.00',
        promotionalCredits: '0.00',
        effectivePlatformCharges: '2.00',
        net: '18.00',
        series: expect.any(Array),
      },
    ]);
  });

  it('allocates a converted promotional fee back into the delivery currency', () => {
    const earned = assignmentEarnings(completed({
      delivery: { status: 'DELIVERED', currency: 'ZWG', price: '10.00' },
      acceptedBidAmount: '10.00',
      acceptedCommissionAmount: '1.00',
      reservation: captured({
        amount: '0.03',
        promotionalAmount: '0.03',
        walletAmount: '0.00',
        currency: 'USD',
        sourceCurrency: 'ZWG',
        sourceAmount: '1.00',
      }),
    }), RIDER);
    expect(earned).toEqual({ currency: 'ZWG', grossCents: 1000, feeCents: 100, promoCents: 100 });
  });

  it('does not rewrite a snapshot when later rates would differ', () => {
    const report = summarizeEarnings(RIDER, [
      completed({ acceptedBidAmount: '10.00', acceptedCommissionAmount: '1.00' }),
    ], 'today', new Date('2026-12-25T08:00:00.000Z'), 'USD');
    expect(report.currencies).toEqual([
      expect.objectContaining({ gross: '10.00', platformFees: '1.00', net: '9.00' }),
    ]);
  });

  it('falls back to the historical V1 price and platform fee', () => {
    const earned = assignmentEarnings(completed({
      acceptedBidAmount: null,
      acceptedCommissionAmount: null,
      acceptedPlatformFee: '0.80',
      delivery: { status: 'DELIVERED', currency: 'USD', price: '8.00' },
    }), RIDER);
    expect(earned).toEqual({ currency: 'USD', grossCents: 800, feeCents: 80, promoCents: 0 });
  });

  it('keeps a fully promotional fee visible and raises net by the credit applied', () => {
    const earned = assignmentEarnings(completed({
      reservation: captured({ amount: '1.00', promotionalAmount: '1.00', walletAmount: '0.00' }),
    }), RIDER);
    expect(earned).toEqual({ currency: 'USD', grossCents: 1000, feeCents: 100, promoCents: 100 });
    const report = summarizeEarnings(RIDER, [
      completed({ reservation: captured({ amount: '1.00', promotionalAmount: '1.00', walletAmount: '0.00' }) }),
    ], 'today', new Date('2026-12-25T08:00:00.000Z'), 'USD');
    expect(report.currencies[0]).toMatchObject({
      platformFees: '1.00',
      promotionalCredits: '1.00',
      effectivePlatformCharges: '0.00',
      net: '10.00',
    });
  });

  it('plots elapsed daily net earnings that reconcile with the period total', () => {
    const now = new Date('2026-12-25T08:00:00.000Z');
    const report = summarizeEarnings(RIDER, [
      completed({ completedAt: new Date('2026-12-21T08:00:00.000Z'), acceptedBidAmount: '10.00', acceptedCommissionAmount: '1.00' }),
      completed({ completedAt: new Date('2026-12-23T08:00:00.000Z'), acceptedBidAmount: '8.00', acceptedCommissionAmount: '0.80' }),
    ], 'week', now, 'USD');
    const usd = report.currencies[0]!;
    expect(report.grain).toBe('day');
    expect(usd.series.map((point) => point.label)).toEqual(['Mon', 'Tue', 'Wed', 'Thu', 'Fri']);
    expect(usd.series.map((point) => point.net)).toEqual(['9.00', '0.00', '7.20', '0.00', '0.00']);
    expect(usd.series.reduce((sum, point) => sum + Math.round(Number(point.net) * 100), 0)).toBe(1620);
    expect(usd.net).toBe('16.20');
    expect(earningsGrain('today', earningsWindow('today', now))).toBe('hour');
    expect(earningsGrain('year', earningsWindow('year', now))).toBe('month');
  });
});

function completed(overrides: Record<string, unknown> = {}) {
  return {
    riderProfileId: RIDER,
    status: 'COMPLETED',
    completedAt: new Date('2026-12-25T08:00:00.000Z'),
    acceptedBidAmount: '10.00',
    acceptedCommissionAmount: '1.00',
    acceptedPlatformFee: null,
    delivery: { status: 'DELIVERED', currency: 'USD', price: '10.00' },
    reservation: null,
    ...overrides,
  };
}

function captured(overrides: Record<string, unknown> = {}) {
  return {
    status: 'CAPTURED',
    amount: '1.00',
    promotionalAmount: '0.00',
    walletAmount: '1.00',
    currency: 'USD',
    sourceCurrency: 'USD',
    sourceAmount: '1.00',
    ...overrides,
  };
}
