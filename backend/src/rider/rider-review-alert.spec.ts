import { describe, expect, it } from 'vitest';
import {
  LicenceImageStatus,
  MotorcycleVerificationStatus,
  RiderApprovalStatus,
  RiderVerificationStatus,
} from '../generated/prisma/client.js';
import {
  applicationEligibleForReview,
  initialReviewAlertDedupe,
  resubmissionReviewAlertDedupe,
  reviewAlertEmail,
  reviewAlertFingerprint,
  reviewAlertRecipients,
  riderReviewDashboardUrl,
  type ReviewAlertSnapshot,
} from './rider-review-alert.js';

const RIDER = '11111111-1111-4111-8111-111111111111';

function snapshot(overrides: Partial<ReviewAlertSnapshot> = {}): ReviewAlertSnapshot {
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
    ...overrides,
  };
}

describe('rider review alert rules', () => {
  it('waits until both the licence and a motorcycle are submitted', () => {
    expect(applicationEligibleForReview(snapshot({ licenceSha256: null, licenceImageStatus: null }))).toBe(false);
    expect(applicationEligibleForReview(snapshot({ motorcycles: [] }))).toBe(false);
    expect(applicationEligibleForReview(snapshot({
      motorcycles: [{
        id: 'bike-1',
        registrationNumber: 'AB 1',
        make: 'Honda',
        model: 'Ace',
        colour: 'Red',
        verificationStatus: MotorcycleVerificationStatus.REJECTED,
      }],
    }))).toBe(false);
    expect(applicationEligibleForReview(snapshot({ approvalStatus: RiderApprovalStatus.REJECTED }))).toBe(false);
    expect(applicationEligibleForReview(snapshot())).toBe(true);
  });

  it('keeps the same fingerprint for an identical resubmission', () => {
    expect(reviewAlertFingerprint(snapshot())).toBe(reviewAlertFingerprint(snapshot()));
    expect(reviewAlertFingerprint(snapshot({ licenceSha256: 'b'.repeat(64) }))).not.toBe(reviewAlertFingerprint(snapshot()));
  });

  it('uses one initial key and one key per later review cycle', () => {
    expect(initialReviewAlertDedupe(RIDER)).toBe(`rider-review:${RIDER}:initial`);
    expect(resubmissionReviewAlertDedupe(RIDER, 'alert-1')).toBe(`rider-review:${RIDER}:after:alert-1`);
  });

  it('selects development and production recipients separately', () => {
    const env = {
      RIDERS_DEPLOY_ENV: 'development',
      ADMIN_REVIEW_ALERT_EMAILS_DEVELOPMENT: 'dev-admin@example.com, other-dev@example.com',
      ADMIN_REVIEW_ALERT_EMAILS_PRODUCTION: 'prod-admin@example.com',
    };
    expect(reviewAlertRecipients(env)).toEqual(['dev-admin@example.com', 'other-dev@example.com']);
    expect(reviewAlertRecipients({ ...env, RIDERS_DEPLOY_ENV: 'production' })).toEqual(['prod-admin@example.com']);
    expect(reviewAlertRecipients({ ...env, RIDERS_DEPLOY_ENV: undefined })).toEqual([]);
  });

  it('builds the minimal review email and dashboard link', () => {
    const url = riderReviewDashboardUrl({ ADMIN_WEB_ORIGIN: 'https://admin.example' }, RIDER);
    expect(url).toBe(`https://admin.example/riders/${RIDER}`);
    const message = reviewAlertEmail(url!);
    expect(message.subject).toBe('New rider awaiting approval');
    expect(message.text).toContain('A rider application is awaiting review.');
    expect(message.text).toContain('Please sign in to the Riders Admin Dashboard to review the application.');
    expect(message.html).toContain('Review application');
    expect(message.html).toContain(url);
  });
});
