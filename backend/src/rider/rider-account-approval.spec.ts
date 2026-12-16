import { describe, expect, it } from 'vitest';
import { MotorcycleVerificationStatus, RiderApprovalStatus, RiderVerificationStatus } from '../generated/prisma/client.js';
import { riderAccountStatusFromRequirements } from './rider-account-approval.js';

const PENDING = RiderVerificationStatus.PENDING;
const VERIFIED = RiderVerificationStatus.VERIFIED;
const REJECTED = RiderVerificationStatus.REJECTED;
const BIKE = MotorcycleVerificationStatus;

describe('rider account status follows the licence and motorcycle', () => {
  it('covers every licence and motorcycle combination', () => {
    expect(riderAccountStatusFromRequirements(PENDING, [BIKE.PENDING])).toBe(RiderApprovalStatus.PENDING);
    expect(riderAccountStatusFromRequirements(VERIFIED, [BIKE.PENDING])).toBe(RiderApprovalStatus.PENDING);
    expect(riderAccountStatusFromRequirements(PENDING, [BIKE.VERIFIED])).toBe(RiderApprovalStatus.PENDING);
    expect(riderAccountStatusFromRequirements(VERIFIED, [BIKE.VERIFIED])).toBe(RiderApprovalStatus.APPROVED);
    expect(riderAccountStatusFromRequirements(REJECTED, [BIKE.PENDING])).toBe(RiderApprovalStatus.REJECTED);
    expect(riderAccountStatusFromRequirements(REJECTED, [BIKE.VERIFIED])).toBe(RiderApprovalStatus.REJECTED);
    expect(riderAccountStatusFromRequirements(REJECTED, [BIKE.REJECTED])).toBe(RiderApprovalStatus.REJECTED);
    expect(riderAccountStatusFromRequirements(PENDING, [BIKE.REJECTED])).toBe(RiderApprovalStatus.REJECTED);
    expect(riderAccountStatusFromRequirements(VERIFIED, [BIKE.REJECTED])).toBe(RiderApprovalStatus.REJECTED);
  });

  it('stays pending until a motorcycle exists and treats a revoked last motorcycle as not approved', () => {
    expect(riderAccountStatusFromRequirements(VERIFIED, [])).toBe(RiderApprovalStatus.PENDING);
    expect(riderAccountStatusFromRequirements(PENDING, [])).toBe(RiderApprovalStatus.PENDING);
    expect(riderAccountStatusFromRequirements(VERIFIED, [BIKE.REVOKED])).toBe(RiderApprovalStatus.REJECTED);
    expect(riderAccountStatusFromRequirements(VERIFIED, [BIKE.VERIFIED, BIKE.REJECTED])).toBe(RiderApprovalStatus.APPROVED);
  });
});
