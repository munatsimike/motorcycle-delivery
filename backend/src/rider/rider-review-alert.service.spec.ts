import { describe, expect, it } from 'vitest';
import {
  LicenceImageStatus,
  MotorcycleVerificationStatus,
  Prisma,
  RiderApprovalStatus,
  RiderReviewAlertKind,
  RiderReviewAlertStatus,
  RiderVerificationStatus,
} from '../generated/prisma/client.js';
import type { PrismaService } from '../prisma/prisma.service.js';
import { RiderReviewAlertService } from './rider-review-alert.service.js';

const RIDER = '11111111-1111-4111-8111-111111111111';
const NOW = new Date('2026-12-23T12:00:00.000Z');
const LATER = new Date('2026-12-23T13:00:00.000Z');

type AlertRow = {
  id: string;
  riderProfileId: string;
  kind: RiderReviewAlertKind;
  status: RiderReviewAlertStatus;
  dedupeKey: string;
  fingerprint: string;
  supersededAt: Date | null;
  createdAt: Date;
};

function context() {
  const profile = {
    approvalStatus: RiderApprovalStatus.PENDING,
    verificationStatus: RiderVerificationStatus.PENDING,
    licenceSha256: null as string | null,
    motorcycles: [] as Array<{
      id: string;
      registrationNumber: string;
      make: string;
      model: string;
      colour: string;
      verificationStatus: MotorcycleVerificationStatus;
    }>,
  };
  const alerts: AlertRow[] = [];
  const db = {
    riderProfile: {
      async findUnique() {
        return {
          approvalStatus: profile.approvalStatus,
          verificationStatus: profile.verificationStatus,
          licenceImages: profile.licenceSha256
            ? [{ sha256: profile.licenceSha256, status: LicenceImageStatus.STORED }]
            : [],
          motorcycles: profile.motorcycles,
        };
      },
    },
    riderReviewAlert: {
      async findFirst() {
        return [...alerts].sort((left, right) => right.createdAt.getTime() - left.createdAt.getTime())[0] ?? null;
      },
      async create({ data }: { data: AlertRow }) {
        if (alerts.some((row) => row.dedupeKey === data.dedupeKey)) {
          throw new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
            code: 'P2002',
            clientVersion: '7.1.0',
          });
        }
        const row: AlertRow = {
          ...data,
          status: RiderReviewAlertStatus.PENDING,
          supersededAt: null,
        };
        alerts.push(row);
        return row;
      },
      async updateMany({ where, data }: { where: { id: string; supersededAt: null }; data: { supersededAt: Date } }) {
        const matched = alerts.filter((row) => row.id === where.id && row.supersededAt === where.supersededAt);
        for (const row of matched) {
          row.supersededAt = data.supersededAt;
        }
        return { count: matched.length };
      },
    },
  };
  return {
    service: new RiderReviewAlertService(db as unknown as PrismaService),
    profile,
    alerts,
  };
}

describe('RiderReviewAlertService', () => {
  it('does not enqueue until both requirements are submitted', async () => {
    const ctx = context();
    ctx.profile.licenceSha256 = 'a'.repeat(64);
    await ctx.service.consider(RIDER, NOW);
    expect(ctx.alerts).toHaveLength(0);

    ctx.profile.licenceSha256 = null;
    ctx.profile.motorcycles = [pendingBike()];
    await ctx.service.consider(RIDER, NOW);
    expect(ctx.alerts).toHaveLength(0);
  });

  it('enqueues one initial alert when the application becomes eligible', async () => {
    const ctx = context();
    ctx.profile.licenceSha256 = 'a'.repeat(64);
    ctx.profile.motorcycles = [pendingBike()];

    await ctx.service.consider(RIDER, NOW);
    await ctx.service.consider(RIDER, LATER);

    expect(ctx.alerts).toHaveLength(1);
    expect(ctx.alerts[0]).toMatchObject({
      kind: RiderReviewAlertKind.INITIAL,
      dedupeKey: `rider-review:${RIDER}:initial`,
    });
  });

  it('keeps a single initial alert when two requests race', async () => {
    const ctx = context();
    ctx.profile.licenceSha256 = 'a'.repeat(64);
    ctx.profile.motorcycles = [pendingBike()];

    await Promise.all([
      ctx.service.consider(RIDER, NOW),
      ctx.service.consider(RIDER, NOW),
    ]);

    expect(ctx.alerts).toHaveLength(1);
  });

  it('enqueues a resubmission after a rejection and ignores an identical retry', async () => {
    const ctx = context();
    ctx.profile.licenceSha256 = 'a'.repeat(64);
    ctx.profile.motorcycles = [pendingBike()];
    await ctx.service.consider(RIDER, NOW);

    ctx.profile.approvalStatus = RiderApprovalStatus.REJECTED;
    ctx.profile.verificationStatus = RiderVerificationStatus.REJECTED;
    await ctx.service.consider(RIDER, LATER);
    expect(ctx.alerts[0]?.supersededAt).toEqual(LATER);

    ctx.profile.approvalStatus = RiderApprovalStatus.PENDING;
    ctx.profile.verificationStatus = RiderVerificationStatus.PENDING;
    ctx.profile.licenceSha256 = 'a'.repeat(64);
    await ctx.service.consider(RIDER, new Date('2026-12-23T14:00:00.000Z'));
    await ctx.service.consider(RIDER, new Date('2026-12-23T14:05:00.000Z'));

    expect(ctx.alerts).toHaveLength(2);
    expect(ctx.alerts[1]).toMatchObject({
      kind: RiderReviewAlertKind.RESUBMISSION,
      dedupeKey: `rider-review:${RIDER}:after:${ctx.alerts[0]?.id}`,
    });
  });

  it('does not fail the caller when enqueue storage is unavailable', async () => {
    const ctx = context();
    ctx.profile.licenceSha256 = 'a'.repeat(64);
    ctx.profile.motorcycles = [pendingBike()];
    const service = new RiderReviewAlertService({
      riderProfile: {
        async findUnique() {
          throw new Error('database unavailable');
        },
      },
    } as unknown as PrismaService);

    await expect(service.consider(RIDER, NOW)).resolves.toBeUndefined();
    expect(ctx.alerts).toHaveLength(0);
  });
});

function pendingBike() {
  return {
    id: 'bike-1',
    registrationNumber: 'AB 1',
    make: 'Honda',
    model: 'Ace',
    colour: 'Red',
    verificationStatus: MotorcycleVerificationStatus.PENDING,
  };
}
