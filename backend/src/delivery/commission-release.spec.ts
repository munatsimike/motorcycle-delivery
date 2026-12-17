import { describe, expect, it } from 'vitest';
import { heldCommissionMatches } from './dispatch.service.js';

describe('held commission release', () => {
  it('matches a USD hold to the recorded paying amount', () => {
    expect(heldCommissionMatches({
      commissionCents: 100,
      payingCents: 100,
      sourceCents: 100,
      sourceCurrency: 'USD',
      deliveryCurrency: 'USD',
    })).toBe(true);
  });

  it('matches a ZiG hold without converting it back to another currency', () => {
    expect(heldCommissionMatches({
      commissionCents: 100,
      payingCents: 100,
      sourceCents: 100,
      sourceCurrency: 'ZWG',
      deliveryCurrency: 'ZWG',
    })).toBe(true);
  });

  it('matches a converted hold by the stored source amount, not the paying-wallet cents', () => {
    expect(heldCommissionMatches({
      commissionCents: 100,
      payingCents: 3,
      sourceCents: 100,
      sourceCurrency: 'ZWG',
      deliveryCurrency: 'ZWG',
    })).toBe(true);
    expect(heldCommissionMatches({
      commissionCents: 100,
      payingCents: 3_300,
      sourceCents: 100,
      sourceCurrency: 'USD',
      deliveryCurrency: 'USD',
    })).toBe(true);
  });

  it('rejects a hold whose stored source does not belong to this delivery', () => {
    expect(heldCommissionMatches({
      commissionCents: 100,
      payingCents: 3,
      sourceCents: 100,
      sourceCurrency: 'USD',
      deliveryCurrency: 'ZWG',
    })).toBe(false);
    expect(heldCommissionMatches({
      commissionCents: 200,
      payingCents: 3,
      sourceCents: 100,
      sourceCurrency: 'ZWG',
      deliveryCurrency: 'ZWG',
    })).toBe(false);
  });
});
