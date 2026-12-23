export type Page<T> = {
  data: T[];
  pagination: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  };
};

export type EcocashPaymentSummary = {
  total: number;
  credited: number;
  pendingUnresolved: number;
  verifiedUncredited: number;
};

export type EcocashPayment = {
  paymentId: string;
  reference: string | null;
  referenceCode: string | null;
  clientCorrelator: string | null;
  providerTransactionId: string | null;
  ecocashReference: string | null;
  riderProfileId: string;
  riderName: string;
  riderPhone: string;
  payerMsisdn: string | null;
  amount: string;
  currency: string;
  status: string;
  creditStatus: 'credited' | 'verified_uncredited' | 'not_credited' | 'credited_conflict';
  providerVerified: boolean;
  walletCredited: boolean;
  createdAt: string;
  chargeAttemptedAt: string | null;
  verifiedAt: string | null;
  lastLookupAt: string | null;
  nextScheduledLookup: string | null;
  lookupParked: boolean;
  lastProviderResponseCode: string | null;
  exception: { code: string; reason: string; usdBalance: string | null; createdAt: string | null } | null;
  ledger: { transactionId: string; reference: string; amount: string; currency: string; creditedAt: string } | null;
  reconciliation: { events: Array<{ label: string; at: string }>; nextScheduledLookup: string | null };
};

export type EcocashPaymentPage = Page<EcocashPayment> & { summary: EcocashPaymentSummary };

export type DashboardSummary = {
  deliveries: {
    total: number;
    active: number;
    completed: number;
    cancelled: number;
    failed: number;
    byStatus: Record<string, number>;
    last24Hours: number;
  };
  riders: {
    total: number;
    pending: number;
    approved: number;
    suspended: number;
    rejected: number;
    availability: { offline: number; available: number; busy: number };
  };
  customers: {
    total: number;
    individual: number;
    business: number;
    last24Hours: number;
  };
  motorcycles: {
    total: number;
    pending: number;
    verified: number;
    rejected: number;
    revoked: number;
  };
};

export type CustomerRow = {
  customerAccountId: string;
  name: string;
  fullName: string;
  contactName: string | null;
  phone: string;
  accountStatus: string;
  kind: string;
  createdAt: string;
  updatedAt: string;
};

export type RiderRow = {
  riderProfileId: string;
  fullName: string;
  phone: string;
  accountStatus: string;
  verificationStatus: string;
  approvalStatus: string;
  availability: string;
  createdAt: string;
};

export type RiderDetail = {
  riderProfileId: string;
  fullName: string;
  phone: string;
  email: string | null;
  accountStatus: string;
  verificationStatus: string;
  approvalStatus: string;
  availability: string;
  licenceNumber: string | null;
  licenceClass: string | null;
  verifiedAt: string | null;
  licenceImage: { id: string; uploadedAt: string; contentType: string } | null;
  motorcycles: MotorcycleRow[];
  createdAt: string;
  updatedAt: string;
};

export type MotorcycleRow = {
  id: string;
  riderProfileId?: string;
  registrationNumber: string;
  make: string;
  model: string;
  colour: string;
  verificationStatus: string;
  isActive: boolean;
  createdAt?: string;
  rider?: { fullName: string; phone: string };
};

export type DeliveryRow = {
  deliveryId: string;
  deliveryType: string;
  status: string;
  pickupAddress: string;
  dropoffAddress: string;
  price: string | null;
  currency: string;
  paymentMethod: string | null;
  activeAssignment: { id: string; riderProfileId: string; motorcycleId: string; status: string } | null;
  createdAt: string;
  updatedAt: string;
};

export type AdminBid = {
  id: string;
  riderProfileId: string;
  riderName: string;
  amount: string;
  currency: string;
  status: string;
  closedAt: string | null;
  createdAt: string;
  accepted: boolean;
};

export type AdminReservation = {
  id: string;
  assignmentId: string | null;
  amount: string;
  currency: string;
  status: string;
  createdAt: string;
  releasedAt: string | null;
  capturedAt: string | null;
};

export type AdminAcceptance = {
  assignmentId: string;
  assignmentStatus: string;
  riderProfileId: string;
  riderName: string;
  acceptedBidId: string | null;
  acceptedAt: string | null;
  bidAmount: string | null;
  currency: string;
  basisPoints: number | null;
  rateVersion: number | null;
  commissionAmount: string | null;
  reservation: AdminReservation | null;
  commissionState: 'RESERVED' | 'CAPTURED' | 'RELEASED' | 'NOT_RESERVED' | 'UNRECORDED';
};

export type DeliveryDetail = Omit<DeliveryRow, 'price'> & {
  price: string | null;
  parcelSize: string | null;
  suggestedPrice: string | null;
  distanceMeters: number | null;
  pricingVersion: number | null;
  estimate?: { distanceMeters: number; suggestedPrice: string; pricingVersion: number };
  pickupAreaLabel?: string;
  dropoffAreaLabel?: string;
  pickupLandmark?: string | null;
  dropoffLandmark?: string | null;
  payer: string | null;
  serviceClass: string | null;
  deliverBy: string | null;
  assignments: Array<{
    id: string;
    riderProfileId: string;
    riderName: string;
    motorcycleId: string | null;
    motorcycle?: {
      registrationNumber: string;
      make: string;
      model: string;
      colour: string;
    } | null;
    status: string;
    offerExpiresAt: string | null;
    respondedAt: string | null;
    releaseReason: string | null;
    releasedAt: string | null;
    createdAt: string;
  }>;
  statusTimeline: Array<{
    id: string;
    previousStatus: string | null;
    newStatus: string;
    actorType: string;
    occurredAt: string;
  }>;
  bids: AdminBid[];
  acceptances: AdminAcceptance[];
  unmatchedReservations: AdminReservation[];
};

export type RiderWalletSummary = {
  riderProfileId: string;
  balance: string;
  borrowingLimit: string;
  borrowingLimitSource: 'DEFAULT' | 'OVERRIDE';
  reservedFees: string;
  availableCapacity: string;
  promotionalBalance: string;
  availablePromotionalCredit: string;
  newDeliveriesRestricted: boolean;
  currency: string;
  zig?: ZigWalletSummary;
};

export type ZigWalletSummary = {
  riderProfileId: string;
  balance: string;
  promotionalBalance: string;
  reservedFees: string;
  availableCapacity: string;
  availablePromotionalCredit: string;
  currency: 'ZWG';
};

export type WalletPaymentException = {
  id: string;
  riderProfileId: string;
  riderName: string | null;
  paymentId: string;
  paymentReference: string;
  currency: string;
  amount: string;
  code: string;
  usdBalance: string;
  createdAt: string;
};

export type WalletTransaction = {
  id: string;
  type: string;
  amount: string;
  balanceAfter: string;
  currency: string;
  createdAt: string;
  reason: string | null;
  actorType?: string;
  actorName?: string | null;
  confirmedByName?: string | null;
  payment: {
    method: string;
    internalReceiptId: string | null;
    externalReceiptNumber: string | null;
    ecocashReference: string | null;
  } | null;
};

export type WalletTransactionPage = {
  transactions: WalletTransaction[];
  nextCursor: string | null;
};

export type NoticeRow = {
  id: string;
  eventType: string;
  status: string;
  attemptCount: number;
  lastFailure: string | null;
  deliveryId: string | null;
  createdAt: string;
  lastAttemptAt: string | null;
  sentAt: string | null;
  failedAt: string | null;
  nextAttemptAt: string | null;
};

export type RiderLicenceReview = {
  id: string;
  decision: string;
  licenceNumber: string | null;
  licenceClass: string | null;
  rejectionReason: string | null;
  reviewerId: string;
  reviewerName?: string | null;
  licenceImageId: string;
  createdAt: string;
};

export type RiderMotorcycleReview = {
  id: string;
  motorcycleId: string;
  decision: string;
  registrationNumber: string;
  previousVerificationStatus: string;
  newVerificationStatus: string;
  reviewerId: string;
  reviewerName?: string | null;
  createdAt: string;
};

export type RiderApprovalAudit = {
  id: string;
  actorId: string;
  actorName?: string | null;
  action: string;
  previousApprovalStatus: string;
  newApprovalStatus: string;
  createdAt: string;
};

export type RiderActivityRow = {
  assignmentId: string;
  assignmentStatus: string;
  respondedAt: string | null;
  releaseReason: string | null;
  releasedAt: string | null;
  acceptedBidAmount: string | null;
  createdAt: string;
  deliveryId: string;
  deliveryStatus: string;
  pickupAddress: string;
  dropoffAddress: string;
  currency: string;
  deliveryCreatedAt: string;
};

export type WalletConfigAudit = {
  id: string;
  configVersion: number;
  actorType: string;
  actorId: string | null;
  actorName: string | null;
  previousWelcomeBonus: string | null;
  previousDefaultBorrowingLimit: string | null;
  previousPlatformFee: string | null;
  newWelcomeBonus: string;
  newDefaultBorrowingLimit: string;
  newPlatformFee: string;
  createdAt: string;
};

export type BorrowingLimitAudit = {
  id: string;
  riderWalletId: string;
  riderProfileId: string;
  riderName: string | null;
  actorId: string;
  actorName: string | null;
  previousOverride: string | null;
  newOverride: string | null;
  createdAt: string;
};

export type DispatchConfig = {
  configVersion: number;
  maximumRadiusMetres: number;
  maximumRadiusKilometres: number;
};

export type DispatchConfigAudit = {
  id: string;
  configVersion: number;
  actorType: string;
  actorId: string | null;
  actorName: string | null;
  previousMaximumRadiusKilometres: number | null;
  newMaximumRadiusKilometres: number;
  createdAt: string;
};

export type WalletConfig = {
  configVersion: number;
  currency: string;
  welcomeBonus: string;
  defaultBorrowingLimit: string;
  platformFee: string;
};

export type PricingModel = 'FIXED' | 'PER_KILOMETRE' | 'BASE_PLUS_PER_KILOMETRE' | 'DISTANCE_TIERS' | 'INCLUDED_DISTANCE';

export type ServiceClassName = 'EXPRESS' | 'FLEXIBLE';

export type PricingWindowKind = 'PEAK' | 'OFF_PEAK' | 'NIGHT';

export type DistanceTier = {
  id: string;
  position: number;
  upToMetres: number | null;
  amount: string;
};

export type PricingWindow = {
  id: string;
  kind: PricingWindowKind;
  enabled: boolean;
  daysOfWeek: number[];
  startsAt: string;
  endsAt: string;
  adjustmentBasisPoints: number;
  createdAt: string;
};

export type ClassTariff = {
  serviceClass: ServiceClassName;
  pricingVersion: number;
  pricingModel: PricingModel;
  currency: string;
  baseFee: string;
  pricePerKilometre: string;
  minimumTripMetres: number;
  maximumTripMetres: number;
  includedMetres: number | null;
  isActive: boolean;
  tiers: DistanceTier[];
  windows: PricingWindow[];
};

export type V2CommissionRate =
  | { configured: false }
  | {
      configured: true;
      basisPoints: number;
      percentage: string;
      rateVersion: number;
      createdById: string;
      createdAt: string;
    };

export type ExchangeRate = {
  rateVersion: number;
  zigPerUsd: string;
  usd: '1.00';
  createdById: string | null;
  createdAt: string;
};

export type ExchangeRateAudit = {
  id: string;
  actorId: string;
  actorName: string;
  previousVersion: number | null;
  nextVersion: number;
  previousZigPerUsd: string | null;
  nextZigPerUsd: string;
  createdAt: string;
};

export type V2CommissionAudit = {
  id: string;
  actorId: string;
  actorName: string;
  previousVersion: number | null;
  nextVersion: number;
  previousBasisPoints: number | null;
  nextBasisPoints: number;
  previousPercentage: string | null;
  nextPercentage: string;
  createdAt: string;
};
