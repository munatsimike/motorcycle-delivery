import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { MotorcycleReviewDecision, MotorcycleVerificationStatus, Prisma, RiderAvailability } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import type { AdminContext } from '../auth/admin-access.service.js';
import { adminPage, readAdminPage } from '../http/admin-query.js';
import { ensureDefaultMotorcycle } from './motorcycle-default.js';
import { hasAcceptedAssignment, lockMotorcycle, lockRiderProfile } from './motorcycle-lock.js';
import { syncRiderAccountApproval } from './rider-approval.service.js';
import type { MotorcycleResponse } from './motorcycle.service.js';
import { RiderReviewAlertService } from './rider-review-alert.service.js';

export type VerificationDecision = 'VERIFY' | 'REJECT' | 'REVOKE';

export type MotorcycleReviewResponse = MotorcycleResponse & {
  verifiedAt: string | null;
  rejectedAt: string | null;
  revokedAt: string | null;
};

type ReviewRow = {
  id: string;
  riderProfileId: string;
  registrationNumber: string;
  make: string;
  model: string;
  colour: string;
  verificationStatus: MotorcycleVerificationStatus;
  isActive: boolean;
  verifiedAt: Date | null;
  verifiedById: string | null;
  rejectedAt: Date | null;
  rejectedById: string | null;
  revokedAt: Date | null;
  revokedById: string | null;
  createdAt: Date;
  updatedAt: Date;
};

@Injectable()
export class MotorcycleReviewService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly reviewAlerts: RiderReviewAlertService,
  ) {}

  async review(admin: AdminContext, motorcycleId: string, decision: VerificationDecision, now = new Date()): Promise<MotorcycleReviewResponse> {
    const reviewed = await this.prisma.$transaction(async (tx) => {
      const existing = await tx.motorcycle.findUnique({ where: { id: motorcycleId } });
      if (!existing) {
        throw new NotFoundException('Motorcycle not found');
      }
      const profile = await lockRiderProfile(tx, existing.riderProfileId);
      await lockMotorcycle(tx, existing.id, existing.riderProfileId);
      const current = await tx.motorcycle.findUnique({ where: { id: existing.id } });
      if (!current) {
        throw new NotFoundException('Motorcycle not found');
      }

      const reviewed = decision === 'VERIFY'
        ? await verify(tx, current, admin.userId, now)
        : decision === 'REJECT'
          ? await reject(tx, current, admin.userId, now)
          : await revoke(
            tx,
            current,
            profile.availability,
            await hasAcceptedAssignment(tx, profile.id),
            admin.userId,
            now,
          );
      await tx.motorcycleReview.create({
        data: {
          motorcycleId: current.id,
          riderProfileId: current.riderProfileId,
          reviewerId: admin.userId,
          decision: decision === 'VERIFY'
            ? MotorcycleReviewDecision.VERIFY
            : decision === 'REJECT'
              ? MotorcycleReviewDecision.REJECT
              : MotorcycleReviewDecision.REVOKE,
          registrationNumber: current.registrationNumber,
          previousVerificationStatus: current.verificationStatus,
          newVerificationStatus: reviewed.verificationStatus,
          createdAt: now,
        },
      });
      await syncRiderAccountApproval(tx, admin, current.riderProfileId, now, true);
      return { response: toReview(reviewed), riderProfileId: current.riderProfileId };
    });
    await this.reviewAlerts.consider(reviewed.riderProfileId, now).catch(() => undefined);
    return reviewed.response;
  }

  async listForRider(riderProfileId: string, query: Record<string, unknown>) {
    const rider = await this.prisma.riderProfile.findUnique({
      where: { id: riderProfileId },
      select: { id: true },
    });
    if (!rider) {
      throw new NotFoundException('Rider profile not found');
    }
    const page = readAdminPage(query.page, 1, 1, 100000);
    const limit = readAdminPage(query.limit, 20, 1, 100);
    const [total, rows] = await Promise.all([
      this.prisma.motorcycleReview.count({ where: { riderProfileId } }),
      this.prisma.motorcycleReview.findMany({
        where: { riderProfileId },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (page - 1) * limit,
        take: limit,
        select: {
          id: true,
          motorcycleId: true,
          decision: true,
          registrationNumber: true,
          previousVerificationStatus: true,
          newVerificationStatus: true,
          reviewerId: true,
          reviewer: { select: { fullName: true } },
          createdAt: true,
        },
      }),
    ]);
    return {
      data: rows.map((row) => ({
        id: row.id,
        motorcycleId: row.motorcycleId,
        decision: row.decision,
        registrationNumber: row.registrationNumber,
        previousVerificationStatus: row.previousVerificationStatus,
        newVerificationStatus: row.newVerificationStatus,
        reviewerId: row.reviewerId,
        reviewerName: row.reviewer.fullName,
        createdAt: row.createdAt,
      })),
      pagination: adminPage(page, limit, total),
    };
  }
}

async function verify(tx: Prisma.TransactionClient, current: ReviewRow, adminId: string, now: Date): Promise<ReviewRow> {
  if (current.verificationStatus !== MotorcycleVerificationStatus.PENDING) {
    throw new ConflictException('Only a pending motorcycle can be verified');
  }
  await tx.motorcycle.update({
    where: { id: current.id },
    data: {
      verificationStatus: MotorcycleVerificationStatus.VERIFIED,
      verifiedAt: now,
      verifiedById: adminId,
      updatedAt: now,
    },
  });
  await ensureDefaultMotorcycle(tx, current.riderProfileId, now);
  const selected = await tx.motorcycle.findUnique({ where: { id: current.id } });
  if (!selected) {
    throw new NotFoundException('Motorcycle not found');
  }
  return selected;
}

async function reject(tx: Prisma.TransactionClient, current: ReviewRow, adminId: string, now: Date): Promise<ReviewRow> {
  if (current.verificationStatus !== MotorcycleVerificationStatus.PENDING) {
    throw new ConflictException('Only a pending motorcycle can be rejected');
  }
  return tx.motorcycle.update({
    where: { id: current.id },
    data: {
      verificationStatus: MotorcycleVerificationStatus.REJECTED,
      rejectedAt: now,
      rejectedById: adminId,
      updatedAt: now,
    },
  });
}

async function revoke(
  tx: Prisma.TransactionClient,
  current: ReviewRow,
  availability: RiderAvailability,
  accepted: boolean,
  adminId: string,
  now: Date,
): Promise<ReviewRow> {
  if (current.verificationStatus !== MotorcycleVerificationStatus.VERIFIED) {
    throw new ConflictException('Only a verified motorcycle can be revoked');
  }
  if (availability !== RiderAvailability.OFFLINE || accepted) {
    throw new ConflictException('This motorcycle cannot be revoked during a delivery');
  }
  await tx.motorcycle.updateMany({
    where: { id: current.id, isActive: true },
    data: { isActive: false, updatedAt: now },
  });
  return tx.motorcycle.update({
    where: { id: current.id },
    data: {
      verificationStatus: MotorcycleVerificationStatus.REVOKED,
      isActive: false,
      revokedAt: now,
      revokedById: adminId,
      updatedAt: now,
    },
  });
}

function toReview(row: ReviewRow): MotorcycleReviewResponse {
  return {
    id: row.id,
    registrationNumber: row.registrationNumber,
    make: row.make,
    model: row.model,
    colour: row.colour,
    verificationStatus: row.verificationStatus,
    isActive: row.isActive,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    verifiedAt: row.verifiedAt?.toISOString() ?? null,
    rejectedAt: row.rejectedAt?.toISOString() ?? null,
    revokedAt: row.revokedAt?.toISOString() ?? null,
  };
}
