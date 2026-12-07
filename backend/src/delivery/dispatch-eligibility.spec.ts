import { describe, expect, it } from 'vitest';
import { NEARBY_RIDER_FRESH_MS, NEARBY_RIDER_RADIUS_METRES } from './nearby-riders.query.js';
import { DISPATCH_ROUND_RADII_METRES, GPS_FRESH_MS } from './dispatch.constants.js';
import { opportunityMatchesAttempt, riderOpportunityDedupe } from './dispatch-eligibility.js';

describe('dispatch opportunity identity', () => {
  it('keeps the search timestamp inside the dedupe key without splitting on colons', () => {
    const opened = new Date('2026-12-07T10:15:30.000Z');
    const deliveryId = '00000000-0000-7000-8000-0000000000d1';
    const riderProfileId = '00000000-0000-7000-8000-0000000000aa';
    const key = riderOpportunityDedupe(deliveryId, opened, riderProfileId);
    expect(key).toBe(`opportunity:${deliveryId}:${opened.toISOString()}:${riderProfileId}`);
    expect(key.split(':').length).toBeGreaterThan(4);
    expect(opportunityMatchesAttempt(key, deliveryId, opened, riderProfileId)).toBe(true);
    expect(opportunityMatchesAttempt(key, deliveryId, new Date(opened.getTime() + 1_000), riderProfileId)).toBe(false);
    expect(opportunityMatchesAttempt(`opportunity:${deliveryId}:${opened.toISOString()}`, deliveryId, opened, riderProfileId)).toBe(false);
  });

  it('leaves the customer nearby count on a two-kilometre, two-minute window', () => {
    expect(NEARBY_RIDER_RADIUS_METRES).toBe(DISPATCH_ROUND_RADII_METRES[0]);
    expect(NEARBY_RIDER_RADIUS_METRES).toBe(2_000);
    expect(NEARBY_RIDER_FRESH_MS).toBe(120_000);
    expect(GPS_FRESH_MS).toBe(60_000);
  });
});
