import { createHash } from 'node:crypto';
import {
  LicenceImageStatus,
  MotorcycleVerificationStatus,
  RiderApprovalStatus,
  RiderVerificationStatus,
} from '../generated/prisma/client.js';
import { adminWebOrigin } from '../http/admin-cors.js';

export const RIDER_REVIEW_ALERT_BATCH = 10;
export const RIDER_REVIEW_ALERT_MAX_ATTEMPTS = 5;
export const RIDER_REVIEW_ALERT_LEASE_MS = 30_000;
export const RIDER_REVIEW_ALERT_BASE_RETRY_MS = 2_000;
export const RIDER_REVIEW_ALERT_MAX_RETRY_MS = 15 * 60_000;
export const RIDER_REVIEW_ALERT_SUBJECT = 'New rider awaiting approval';
export const RIDER_REVIEW_ALERT_BODY =
  'A rider application is awaiting review. Please sign in to the Riders Admin Dashboard to review the application.';

export type ReviewAlertMotorcycle = {
  id: string;
  registrationNumber: string;
  make: string;
  model: string;
  colour: string;
  verificationStatus: MotorcycleVerificationStatus;
};

export type ReviewAlertSnapshot = {
  approvalStatus: RiderApprovalStatus;
  verificationStatus: RiderVerificationStatus;
  licenceSha256: string | null;
  licenceImageStatus: LicenceImageStatus | null;
  motorcycles: readonly ReviewAlertMotorcycle[];
};

export function applicationEligibleForReview(snapshot: ReviewAlertSnapshot): boolean {
  if (snapshot.approvalStatus !== RiderApprovalStatus.PENDING) {
    return false;
  }
  if (snapshot.verificationStatus === RiderVerificationStatus.REJECTED) {
    return false;
  }
  const licenceSubmitted = snapshot.licenceImageStatus === LicenceImageStatus.STORED
    && typeof snapshot.licenceSha256 === 'string'
    && snapshot.licenceSha256.length === 64;
  const motorcycleSubmitted = snapshot.motorcycles.some((motorcycle) =>
    motorcycle.verificationStatus === MotorcycleVerificationStatus.PENDING
    || motorcycle.verificationStatus === MotorcycleVerificationStatus.VERIFIED);
  return licenceSubmitted && motorcycleSubmitted;
}

export function reviewAlertFingerprint(snapshot: ReviewAlertSnapshot): string {
  const motorcycles = snapshot.motorcycles
    .map((motorcycle) => [
      motorcycle.id,
      motorcycle.registrationNumber,
      motorcycle.make,
      motorcycle.model,
      motorcycle.colour,
    ].join(':'))
    .sort()
    .join('|');
  return createHash('sha256')
    .update(`${snapshot.licenceSha256 ?? ''}|${motorcycles}`)
    .digest('hex');
}

export function initialReviewAlertDedupe(riderProfileId: string): string {
  return `rider-review:${riderProfileId}:initial`;
}

export function resubmissionReviewAlertDedupe(riderProfileId: string, previousAlertId: string): string {
  return `rider-review:${riderProfileId}:after:${previousAlertId}`;
}

export function reviewAlertRetryAt(attemptCount: number, now: Date): Date {
  const exponent = Math.min(Math.max(attemptCount - 1, 0), 10);
  const delay = Math.min(
    RIDER_REVIEW_ALERT_MAX_RETRY_MS,
    RIDER_REVIEW_ALERT_BASE_RETRY_MS * (2 ** exponent),
  );
  return new Date(now.getTime() + delay);
}

export function reviewAlertRecipients(env: NodeJS.ProcessEnv): string[] {
  const deploy = env.RIDERS_DEPLOY_ENV?.trim();
  if (deploy === 'production') {
    return parseAlertEmails(env.ADMIN_REVIEW_ALERT_EMAILS_PRODUCTION);
  }
  if (deploy === 'development') {
    return parseAlertEmails(env.ADMIN_REVIEW_ALERT_EMAILS_DEVELOPMENT);
  }
  return [];
}

export function riderReviewDashboardUrl(env: NodeJS.ProcessEnv, riderProfileId: string): string | null {
  const origin = adminWebOrigin(env);
  if (!origin || !isUuid(riderProfileId)) {
    return null;
  }
  return `${origin}/riders/${riderProfileId}`;
}

export function reviewAlertEmail(reviewUrl: string): { subject: string; text: string; html: string } {
  const safeUrl = escapeHtml(reviewUrl);
  return {
    subject: RIDER_REVIEW_ALERT_SUBJECT,
    text: `${RIDER_REVIEW_ALERT_BODY}\n\nReview application: ${reviewUrl}`,
    html: `<p>${escapeHtml(RIDER_REVIEW_ALERT_BODY)}</p><p><a href="${safeUrl}">Review application</a></p>`,
  };
}

function parseAlertEmails(raw: string | undefined): string[] {
  if (!raw) {
    return [];
  }
  const seen = new Set<string>();
  for (const part of raw.split(',')) {
    const email = part.trim().toLowerCase();
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || seen.has(email)) {
      continue;
    }
    seen.add(email);
  }
  return [...seen];
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function isUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
}
