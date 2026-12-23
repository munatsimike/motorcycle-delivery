import { randomUUID } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import {
  LicenceImageStatus,
  Prisma,
  RiderReviewAlertKind,
} from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import {
  applicationEligibleForReview,
  initialReviewAlertDedupe,
  resubmissionReviewAlertDedupe,
  reviewAlertFingerprint,
  type ReviewAlertSnapshot,
} from './rider-review-alert.js';

@Injectable()
export class RiderReviewAlertService {
  private readonly logger = new Logger(RiderReviewAlertService.name);

  constructor(private readonly prisma: PrismaService) {}

  async consider(riderProfileId: string, now = new Date()): Promise<void> {
    try {
      await this.enqueueIfNeeded(riderProfileId, now);
    } catch (error) {
      const name = error instanceof Error ? error.name : 'Error';
      this.logger.error(`Rider review alert enqueue failed: ${name}`);
    }
  }

  async snapshot(riderProfileId: string): Promise<ReviewAlertSnapshot | null> {
    const profile = await this.prisma.riderProfile.findUnique({
      where: { id: riderProfileId },
      select: {
        approvalStatus: true,
        verificationStatus: true,
        licenceImages: {
          where: { status: LicenceImageStatus.STORED },
          select: { sha256: true, status: true },
          take: 1,
        },
        motorcycles: {
          where: { removedAt: null },
          select: {
            id: true,
            registrationNumber: true,
            make: true,
            model: true,
            colour: true,
            verificationStatus: true,
          },
        },
      },
    });
    if (!profile) {
      return null;
    }
    const image = profile.licenceImages[0];
    return {
      approvalStatus: profile.approvalStatus,
      verificationStatus: profile.verificationStatus,
      licenceSha256: image?.sha256 ?? null,
      licenceImageStatus: image?.status ?? null,
      motorcycles: profile.motorcycles,
    };
  }

  private async enqueueIfNeeded(riderProfileId: string, now: Date): Promise<void> {
    const snapshot = await this.snapshot(riderProfileId);
    if (!snapshot) {
      return;
    }
    const latest = await this.prisma.riderReviewAlert.findFirst({
      where: { riderProfileId },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    });
    if (!applicationEligibleForReview(snapshot)) {
      if (latest && !latest.supersededAt) {
        await this.prisma.riderReviewAlert.updateMany({
          where: { id: latest.id, supersededAt: null },
          data: { supersededAt: now },
        });
      }
      return;
    }

    const fingerprint = reviewAlertFingerprint(snapshot);
    if (!latest) {
      await this.insertAlert({
        riderProfileId,
        kind: RiderReviewAlertKind.INITIAL,
        dedupeKey: initialReviewAlertDedupe(riderProfileId),
        fingerprint,
        now,
      });
      return;
    }
    if (!latest.supersededAt && latest.fingerprint === fingerprint) {
      return;
    }
    await this.insertAlert({
      riderProfileId,
      kind: RiderReviewAlertKind.RESUBMISSION,
      dedupeKey: resubmissionReviewAlertDedupe(riderProfileId, latest.id),
      fingerprint,
      now,
    });
  }

  private async insertAlert(input: {
    riderProfileId: string;
    kind: RiderReviewAlertKind;
    dedupeKey: string;
    fingerprint: string;
    now: Date;
  }): Promise<void> {
    try {
      await this.prisma.riderReviewAlert.create({
        data: {
          id: randomUUID(),
          riderProfileId: input.riderProfileId,
          kind: input.kind,
          dedupeKey: input.dedupeKey,
          fingerprint: input.fingerprint,
          createdAt: input.now,
        },
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        return;
      }
      throw error;
    }
  }
}
