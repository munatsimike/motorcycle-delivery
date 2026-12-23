import { describe, expect, it, vi } from 'vitest';
import {
  LicenceImageStatus,
  MotorcycleVerificationStatus,
  RiderApprovalStatus,
  RiderVerificationStatus,
} from '../generated/prisma/client.js';
import type { PrismaService } from '../prisma/prisma.service.js';
import { RiderReviewAlertSender } from './rider-review-alert.sender.js';
import type { RiderReviewAlertService } from './rider-review-alert.service.js';
import type { RiderReviewEmailService } from './rider-review-email.service.js';
import { RIDER_REVIEW_ALERT_MAX_ATTEMPTS } from './rider-review-alert.js';

const NOW = new Date('2026-12-23T12:00:00.000Z');
const CLAIM = {
  id: '22222222-2222-4222-8222-222222222222',
  riderProfileId: '11111111-1111-4111-8111-111111111111',
  attemptCount: 0,
  claimToken: '33333333-3333-4333-8333-333333333333',
};

function eligibleSnapshot() {
  return {
    approvalStatus: RiderApprovalStatus.PENDING,
    verificationStatus: RiderVerificationStatus.PENDING,
    licenceSha256: 'a'.repeat(64),
    licenceImageStatus: LicenceImageStatus.STORED,
    motorcycles: [{
      id: 'bike-1',
      registrationNumber: 'AB 1',
      make: 'Honda',
      model: 'Ace',
      colour: 'Red',
      verificationStatus: MotorcycleVerificationStatus.PENDING,
    }],
  };
}

function context(options: { attemptCount?: number; send?: () => Promise<void> } = {}) {
  const updates: string[] = [];
  const db = {
    async $executeRawUnsafe(sql: string) {
      updates.push(sql);
      return 1;
    },
    async $queryRawUnsafe() {
      return [{ ...CLAIM, attemptCount: options.attemptCount ?? 0 }];
    },
  };
  const email = {
    send: vi.fn(options.send ?? (async () => undefined)),
  };
  const alerts = {
    snapshot: vi.fn(async () => eligibleSnapshot()),
  };
  return {
    sender: new RiderReviewAlertSender(
      db as unknown as PrismaService,
      alerts as unknown as RiderReviewAlertService,
      email as unknown as RiderReviewEmailService,
    ),
    email,
    updates,
  };
}

describe('RiderReviewAlertSender', () => {
  it('marks a delivered alert sent', async () => {
    const ctx = context();
    await expect(ctx.sender.drain(NOW)).resolves.toBe(1);
    expect(ctx.email.send).toHaveBeenCalledWith(CLAIM.riderProfileId);
    expect(ctx.updates.some((sql) => sql.includes("'SENT'"))).toBe(true);
  });

  it('retries a delivery failure without exhausting the first attempt', async () => {
    const ctx = context({
      send: async () => {
        throw new Error('review_alert_delivery_failed');
      },
    });

    await ctx.sender.drain(NOW);

    const failure = ctx.updates.find((sql) => sql.includes('attempt_count'));
    expect(failure).toContain('PENDING');
    expect(failure).toContain('$6::int');
    expect(ctx.updates.some((sql) => sql.includes("'SENT'"))).toBe(false);
  });

  it('marks the alert failed after the bounded retry limit', async () => {
    const ctx = context({
      attemptCount: RIDER_REVIEW_ALERT_MAX_ATTEMPTS - 1,
      send: async () => {
        throw new Error('review_alert_delivery_failed');
      },
    });

    await ctx.sender.drain(NOW);

    const failure = ctx.updates.find((sql) => sql.includes('attempt_count'));
    expect(failure).toContain("'FAILED'");
  });
});
