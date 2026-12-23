import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { RiderReviewAlertService } from './rider-review-alert.service.js';
import { RiderReviewEmailService } from './rider-review-email.service.js';
import {
  RIDER_REVIEW_ALERT_BATCH,
  RIDER_REVIEW_ALERT_LEASE_MS,
  RIDER_REVIEW_ALERT_MAX_ATTEMPTS,
  applicationEligibleForReview,
  reviewAlertRetryAt,
} from './rider-review-alert.js';

type ClaimedAlert = {
  id: string;
  riderProfileId: string;
  attemptCount: number;
  claimToken: string;
};

@Injectable()
export class RiderReviewAlertSender {
  private readonly logger = new Logger(RiderReviewAlertSender.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly alerts: RiderReviewAlertService,
    private readonly email: RiderReviewEmailService,
  ) {}

  async drain(now = new Date(), limit = RIDER_REVIEW_ALERT_BATCH): Promise<number> {
    await this.releaseStaleClaims(now);
    const claimed = await this.claim(now, limit);
    for (const row of claimed) {
      try {
        await this.deliver(row, now);
      } catch (error) {
        const name = error instanceof Error ? error.name : 'Error';
        this.logger.error(`Rider review alert failed: ${name}`);
        await this.markFailure(row, now, 'provider_unavailable').catch(() => undefined);
      }
    }
    return claimed.length;
  }

  private async releaseStaleClaims(now: Date): Promise<void> {
    const staleBefore = new Date(now.getTime() - RIDER_REVIEW_ALERT_LEASE_MS);
    await this.prisma.$executeRawUnsafe(
      `UPDATE "rider_review_alerts"
       SET "claimed_at" = NULL,
           "claim_token" = NULL
       WHERE "status" = 'PENDING'::"rider_review_alert_status"
         AND "claimed_at" IS NOT NULL
         AND "claimed_at" < $1`,
      staleBefore,
    );
  }

  private async claim(now: Date, limit: number): Promise<ClaimedAlert[]> {
    const staleBefore = new Date(now.getTime() - RIDER_REVIEW_ALERT_LEASE_MS);
    const rows = await this.prisma.$queryRawUnsafe<Array<ClaimedAlert>>(
      `WITH due AS (
         SELECT "id"
         FROM "rider_review_alerts"
         WHERE "status" = 'PENDING'::"rider_review_alert_status"
           AND ("next_attempt_at" IS NULL OR "next_attempt_at" <= $1)
           AND ("claimed_at" IS NULL OR "claimed_at" < $2)
         ORDER BY "created_at"
         LIMIT $3
         FOR UPDATE SKIP LOCKED
       )
       UPDATE "rider_review_alerts" AS alert
       SET "claimed_at" = $1,
           "claim_token" = gen_random_uuid()
       FROM due
       WHERE alert."id" = due."id"
       RETURNING alert."id",
                 alert."rider_profile_id" AS "riderProfileId",
                 alert."attempt_count" AS "attemptCount",
                 alert."claim_token" AS "claimToken"`,
      now,
      staleBefore,
      limit,
    );
    return rows.map((row) => ({
      ...row,
      attemptCount: Number(row.attemptCount),
    }));
  }

  private async deliver(row: ClaimedAlert, now: Date): Promise<void> {
    const snapshot = await this.alerts.snapshot(row.riderProfileId);
    if (!snapshot || !applicationEligibleForReview(snapshot)) {
      await this.markSent(row, now, 'skipped_ineligible');
      return;
    }
    try {
      await this.email.send(row.riderProfileId);
    } catch (error) {
      const reason = error instanceof Error && error.message === 'review_alert_unconfigured'
        ? 'unconfigured'
        : 'provider_unavailable';
      await this.markFailure(row, now, reason);
      return;
    }
    await this.markSent(row, now, null);
  }

  private async markSent(row: ClaimedAlert, now: Date, lastFailure: string | null): Promise<void> {
    await this.prisma.$executeRawUnsafe(
      `UPDATE "rider_review_alerts"
       SET "status" = 'SENT'::"rider_review_alert_status",
           "sent_at" = $3,
           "last_failure" = $4,
           "claimed_at" = NULL,
           "claim_token" = NULL
       WHERE "id" = $1::uuid
         AND "claim_token" = $2::uuid
         AND "status" = 'PENDING'::"rider_review_alert_status"`,
      row.id,
      row.claimToken,
      now,
      lastFailure,
    );
  }

  private async markFailure(row: ClaimedAlert, now: Date, reason: string): Promise<void> {
    const exhausted = row.attemptCount + 1 >= RIDER_REVIEW_ALERT_MAX_ATTEMPTS;
    await this.prisma.$executeRawUnsafe(
      `UPDATE "rider_review_alerts"
       SET "attempt_count" = "attempt_count" + 1,
           "last_failure" = $4,
           "last_attempt_at" = $5::timestamptz,
           "claimed_at" = NULL,
           "claim_token" = NULL,
           "next_attempt_at" = $3::timestamptz,
           "failed_at" = CASE WHEN "attempt_count" + 1 >= $6::int THEN $5::timestamptz ELSE NULL::timestamptz END,
           "status" = CASE
             WHEN "attempt_count" + 1 >= $6::int THEN 'FAILED'::"rider_review_alert_status"
             ELSE "status"
           END
       WHERE "id" = $1::uuid
         AND "claim_token" = $2::uuid
         AND "status" = 'PENDING'::"rider_review_alert_status"`,
      row.id,
      row.claimToken,
      exhausted ? null : reviewAlertRetryAt(row.attemptCount + 1, now),
      reason,
      now,
      RIDER_REVIEW_ALERT_MAX_ATTEMPTS,
    );
  }
}
