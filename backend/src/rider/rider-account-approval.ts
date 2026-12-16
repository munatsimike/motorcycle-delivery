import { MotorcycleVerificationStatus, RiderApprovalStatus, RiderVerificationStatus } from '../generated/prisma/client.js';

// The account follows the two requirements. Suspension is not derived here.
// A verified motorcycle still counts when another motorcycle was rejected.
// Revoking the last verified motorcycle is treated as not approved.
export function riderAccountStatusFromRequirements(
  licence: RiderVerificationStatus,
  motorcycles: readonly MotorcycleVerificationStatus[],
): RiderApprovalStatus {
  if (licence === RiderVerificationStatus.REJECTED) {
    return RiderApprovalStatus.REJECTED;
  }
  const motorcycleApproved = motorcycles.includes(MotorcycleVerificationStatus.VERIFIED);
  const motorcycleRejected = motorcycles.some((status) =>
    status === MotorcycleVerificationStatus.REJECTED || status === MotorcycleVerificationStatus.REVOKED);
  if (!motorcycleApproved && motorcycleRejected) {
    return RiderApprovalStatus.REJECTED;
  }
  if (licence === RiderVerificationStatus.VERIFIED && motorcycleApproved) {
    return RiderApprovalStatus.APPROVED;
  }
  return RiderApprovalStatus.PENDING;
}
