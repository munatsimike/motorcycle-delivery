import { RiderListService } from './rider-list.service.js';
import { Module } from '@nestjs/common';
import { ScheduleModule } from '@nestjs/schedule';
import { AuthModule } from '../auth/auth.module.js';
import { DeliveryModule } from '../delivery/delivery.module.js';
import { DispatchWorker } from '../delivery/dispatch.worker.js';
import { V2NoticeWorker } from '../delivery/v2-notice.worker.js';
import { CoordinateRetentionWorker } from '../delivery/coordinate-retention.worker.js';
import { RiderAvailabilityAlertWorker } from '../delivery/rider-availability-alert.worker.js';
import { LicenceImageCleanup } from './licence-image.cleanup.js';
import { CustomerAccountProfilePhotoController } from './customer-account-profile-photo.controller.js';
import { CustomerAccountProfilePhotoService } from './customer-account-profile-photo.service.js';
import { CustomerProfilePhotoController } from './customer-profile-photo.controller.js';
import { CustomerProfilePhotoService } from './customer-profile-photo.service.js';
import { ProfilePhotoCleanup } from './profile-photo.cleanup.js';
import { ProfilePhotoController } from './profile-photo.controller.js';
import { ProfilePhotoService } from './profile-photo.service.js';
import { LicenceImageController } from './licence-image.controller.js';
import { LicenceImageService } from './licence-image.service.js';
import { LicenceReviewService } from './licence-review.service.js';
import { MotorcycleController } from './motorcycle.controller.js';
import { MotorcycleReviewController } from './motorcycle-review.controller.js';
import { MotorcycleListService } from './motorcycle-list.service.js';
import { MotorcycleReviewService } from './motorcycle-review.service.js';
import { MotorcycleService } from './motorcycle.service.js';
import { RiderAdminController } from './rider-admin.controller.js';
import { RiderApprovalService } from './rider-approval.service.js';
import { RiderAvailabilityController } from './rider-availability.controller.js';
import { RiderReceivingController } from './rider-receiving.controller.js';
import { RiderAvailabilityService } from './rider-availability.service.js';
import { RiderLocationController } from './rider-location.controller.js';
import { RiderLocationService } from './rider-location.service.js';
import { RiderOnboardingController } from './rider-onboarding.controller.js';
import { RiderPushDeviceController } from './rider-push-device.controller.js';
import { RiderPushDeviceService } from './rider-push-device.service.js';
import { RiderOnboardingService } from './rider-onboarding.service.js';
import { RiderReviewAlertSender } from './rider-review-alert.sender.js';
import { RiderReviewAlertService } from './rider-review-alert.service.js';
import { RiderReviewAlertWorker } from './rider-review-alert.worker.js';
import { RiderReviewEmailService } from './rider-review-email.service.js';
import { EcocashAdminController } from './ecocash-admin.controller.js';
import { EcocashAdminService } from './ecocash-admin.service.js';
import { EcocashAttemptHistoryController } from './ecocash-attempt-history.controller.js';
import { EcocashAttemptHistoryService } from './ecocash-attempt-history.service.js';
import { EcocashReconciliationWorker } from './ecocash-reconciliation.worker.js';
import { EcocashTopUpController } from './ecocash-top-up.controller.js';
import { EcocashTopUpService } from './ecocash-top-up.service.js';
import { HttpEcocashPaymentProvider, EcocashPaymentProvider } from './ecocash-client.js';
import { RiderEarningsController } from './rider-earnings.controller.js';
import { RiderEarningsService } from './rider-earnings.service.js';
import { RiderWalletController } from './rider-wallet.controller.js';
import { V2CommissionRateController } from './v2-commission-rate.controller.js';
import { V2CommissionRateService } from './v2-commission-rate.service.js';
import { WalletBorrowingLimitAuditController, WalletConfigController } from './wallet-config.controller.js';
import { WalletConfigService } from './wallet-config.service.js';
import { WalletService } from './wallet.service.js';
import { ConfiguredObjectStorage } from './configured-object-storage.js';
import { DatabaseObjectStorage } from './database-object-storage.js';
import { ObjectStorage } from './object-storage.js';
import { createS3Client, S3_CLIENT_FACTORY, S3ObjectStorage } from './s3-object-storage.js';

@Module({
  imports: [AuthModule, DeliveryModule, ScheduleModule.forRoot()],
  controllers: [
    LicenceImageController,
    ProfilePhotoController,
    CustomerProfilePhotoController,
    CustomerAccountProfilePhotoController,
    MotorcycleController,
    MotorcycleReviewController,
    RiderAdminController,
    RiderAvailabilityController,
    RiderReceivingController,
    RiderLocationController,
    RiderOnboardingController,
    RiderPushDeviceController,
    RiderWalletController,
    RiderEarningsController,
    EcocashAdminController,
    EcocashAttemptHistoryController,
    EcocashTopUpController,
    V2CommissionRateController,
    WalletConfigController,
    WalletBorrowingLimitAuditController,
  ],
  providers: [
    LicenceImageService,
    LicenceImageCleanup,
    ProfilePhotoService,
    ProfilePhotoCleanup,
    CustomerProfilePhotoService,
    CustomerAccountProfilePhotoService,
    LicenceReviewService,
    MotorcycleService,
    MotorcycleListService,
    MotorcycleReviewService,
    RiderApprovalService,
    RiderListService,
    RiderAvailabilityService,
    RiderLocationService,
    RiderOnboardingService,
    RiderReviewAlertService,
    RiderReviewEmailService,
    RiderReviewAlertSender,
    RiderReviewAlertWorker,
    DispatchWorker,
    V2NoticeWorker,
    RiderPushDeviceService,
    CoordinateRetentionWorker,
    RiderAvailabilityAlertWorker,
    V2CommissionRateService,
    WalletConfigService,
    WalletService,
    RiderEarningsService,
    { provide: S3_CLIENT_FACTORY, useValue: createS3Client },
    EcocashAdminService,
    EcocashTopUpService,
    EcocashReconciliationWorker,
    EcocashAttemptHistoryService,
    { provide: EcocashPaymentProvider, useFactory: () => new HttpEcocashPaymentProvider() },
    S3ObjectStorage,
    DatabaseObjectStorage,
    ConfiguredObjectStorage,
    { provide: ObjectStorage, useExisting: ConfiguredObjectStorage },
  ],
})
export class RiderModule {}

