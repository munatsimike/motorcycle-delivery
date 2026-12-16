import {
  BadRequestException,
  ConflictException,
  Injectable,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import {
  AccountStatus,
  AuthChallengeStatus,
  AuthPurpose,
  AuthSubjectRole,
  Prisma,
  RiderApprovalStatus,
  RiderAvailability,
  RiderVerificationStatus,
  UserRole,
  VerificationChannel,
} from '../generated/prisma/client.js';
import { readCustomerProfile } from '../customer/customer-profile.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { createEmptyWallet } from '../rider/wallet-ledger.js';
import {
  DEV_OTP_TTL_MS,
  INFOBIP_OTP_TTL_MS,
  OTP_AMBIGUOUS_ACCEPTANCE_HOLD_MS,
  OTP_CHALLENGE_TTL_MS,
  OTP_COOLDOWN_MS,
  OTP_IP_HOURLY_LIMIT,
  OTP_LOCK_MS,
  OTP_MAX_CHECK_ATTEMPTS,
  OTP_PHONE_HOURLY_LIMIT,
  OTP_SCOPE_CHANGE_MESSAGE,
  TWILIO_OTP_VALIDITY_MS,
} from './auth.constants.js';
import { devOtpAllowed, devOtpMode } from './dev-otp.js';
import { trustworthyAcceptance } from './twilio-verify.client.js';
import {
  isPrivateTestChallenge,
  privateTestChallengeCode,
  privateTestCodeForPhone,
  privateTestCodeMatches,
  stampPrivateTestChallenge,
} from './private-test-auth.js';
import { Clock } from './clock.js';
import { InvalidPersonNameError, normalizePersonName } from './person-name.js';
import { InvalidPhoneNumberError, normalizeAuthPhone } from './phone-number.js';
import { PhoneVerificationProvider } from './phone-verification.provider.js';
import { readAddress } from '../customer/customer-profile.js';
import { SessionService, type AuthTokens } from './session.service.js';
import { TooManyRequestsException } from './too-many-requests.exception.js';
import { AmbiguousVerificationDispatch } from './verification-dispatch.js';
import { readRegistrationProof, signRegistrationProof } from './registration-proof.js';
import { hashSecret } from './token-hash.js';
import { readInfobipWhatsAppConfig, readWhatsAppVerificationConfig } from './whatsapp-verification.js';

const HOUR_MS = 60 * 60 * 1000;
const ALREADY_REGISTERED = 'Phone number is already registered';
const GENERIC_FAILURE = 'Authentication failed';

const accountInclude = {
  riderProfile: { select: { id: true, approvalStatus: true } },
  customerAccount: { select: { id: true, address: true } },
} satisfies Prisma.UserInclude;

type AccountRecord = Prisma.UserGetPayload<{ include: typeof accountInclude }>;

export type RiderRegistrationProof = {
  status: 'verified';
  registrationToken: string;
  fullName?: string;
  readOnly?: Array<'fullName'>;
};

export type RiderVerificationResult = AuthTokens | RiderRegistrationProof;

@Injectable()
export class WhatsAppAuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly sessions: SessionService,
    private readonly verification: PhoneVerificationProvider,
    private readonly clock: Clock,
  ) {}

  async startRegistration(role: AuthSubjectRole, body: unknown, remoteAddress: string): Promise<{ status: 'pending' }> {
    const phone = readPhone(body);
    assertConsent(body);
    if (role === AuthSubjectRole.RIDER) {
      await this.sendRiderCode(phone, AuthPurpose.WHATSAPP_REGISTRATION, remoteAddress);
      return { status: 'pending' };
    }
    if (isPhoneOnlyRegistration(body)) {
      await this.sendCustomerCode(phone, AuthPurpose.WHATSAPP_REGISTRATION, remoteAddress);
      return { status: 'pending' };
    }
    const profile = readCustomerProfile(body);
    await this.assertProviderReady(phone, AuthPurpose.WHATSAPP_REGISTRATION);
    const now = this.clock.now();
    const existing = await this.prisma.user.findUnique({ where: { phone }, include: accountInclude });
    if (existing && !isPendingRegistration(existing, role)) {
      throw new ConflictException(ALREADY_REGISTERED);
    }
    await this.assertRegistrationSendAllowed(phone, role, hashSecret(remoteAddress), now);
    const user = await this.savePendingAccount(role, phone, profile, null, now);
    await this.sendChallenge({
      phone,
      role,
      purpose: AuthPurpose.WHATSAPP_REGISTRATION,
      remoteAddress,
      now,
      concealFailure: false,
    });
    if (!user.whatsappConsentAt) {
      throw new UnauthorizedException(GENERIC_FAILURE);
    }
    return { status: 'pending' };
  }

  async resendRegistration(role: AuthSubjectRole, body: unknown, remoteAddress: string): Promise<{ status: 'pending' }> {
    const phone = readPhone(body);
    if (role === AuthSubjectRole.RIDER) {
      await this.resendRiderCode(phone, AuthPurpose.WHATSAPP_REGISTRATION, remoteAddress);
      return { status: 'pending' };
    }
    const now = this.clock.now();
    const user = await this.prisma.user.findUnique({ where: { phone }, include: accountInclude });
    if (!user || !isPendingRegistration(user, role)) {
      await this.resendCustomerCode(phone, AuthPurpose.WHATSAPP_REGISTRATION, remoteAddress);
      return { status: 'pending' };
    }
    await this.assertProviderReady(phone, AuthPurpose.WHATSAPP_REGISTRATION);
    await this.assertRegistrationSendAllowed(phone, role, hashSecret(remoteAddress), now);
    await this.sendChallenge({
      phone,
      role,
      purpose: AuthPurpose.WHATSAPP_REGISTRATION,
      remoteAddress,
      now,
      concealFailure: false,
    });
    return { status: 'pending' };
  }

  async verifyRegistration(role: AuthSubjectRole, body: unknown): Promise<RiderVerificationResult> {
    if (role === AuthSubjectRole.RIDER) {
      return this.finishRiderVerification(AuthPurpose.WHATSAPP_REGISTRATION, body);
    }
    const phone = readPhone(body);
    const code = readCode(body, 'Verification code is invalid');
    await this.assertProviderReady(phone, AuthPurpose.WHATSAPP_REGISTRATION);
    const now = this.clock.now();
    if (await this.locked(phone, role, now)) {
      throw new TooManyRequestsException();
    }
    const challenge = await this.pendingChallenge(phone, role, AuthPurpose.WHATSAPP_REGISTRATION, now);
    if (!challenge) {
      throw new UnauthorizedException('Verification code is invalid');
    }
    const approved = await this.checkReservedCode(challenge, phone, code, now);
    if (!approved) {
      throw new UnauthorizedException('Verification code is invalid');
    }
    const user = await this.prisma.user.findUnique({ where: { phone }, include: accountInclude });
    if (user && isPendingRegistration(user, role)) {
      return this.activateRegistration(challenge.id, phone, role, now);
    }
    return this.issueCustomerVerification(challenge, phone, now);
  }

  async startLogin(role: AuthSubjectRole, body: unknown, remoteAddress: string): Promise<LoginStart> {
    const phone = readPhone(body);
    assertConsent(body);
    if (role === AuthSubjectRole.RIDER) {
      await this.sendRiderCode(phone, AuthPurpose.LOGIN, remoteAddress);
      return { status: 'pending' };
    }
    await this.assertProviderReady(phone, AuthPurpose.LOGIN);
    const now = this.clock.now();
    if (await this.loginSendBlocked(phone, role, hashSecret(remoteAddress), now)) {
      throw new TooManyRequestsException();
    }
    const user = await this.prisma.user.findUnique({ where: { phone }, include: accountInclude });
    if (!user || customerAccessClosed(user)) {
      return { status: 'unavailable' };
    }
    if (!user.whatsappConsentAt) {
      await this.prisma.user.update({ where: { id: user.id }, data: { whatsappConsentAt: now } });
    }
    await this.sendChallenge({
      phone,
      role,
      purpose: AuthPurpose.LOGIN,
      remoteAddress,
      now,
      concealFailure: false,
    });
    return { status: 'pending' };
  }

  async resendLogin(role: AuthSubjectRole, body: unknown, remoteAddress: string): Promise<LoginStart> {
    const phone = readPhone(body);
    if (role === AuthSubjectRole.RIDER) {
      await this.resendRiderCode(phone, AuthPurpose.LOGIN, remoteAddress);
      return { status: 'pending' };
    }
    await this.assertProviderReady(phone, AuthPurpose.LOGIN);
    const now = this.clock.now();
    if (await this.loginSendBlocked(phone, role, hashSecret(remoteAddress), now)) {
      throw new TooManyRequestsException();
    }
    const user = await this.prisma.user.findUnique({ where: { phone }, include: accountInclude });
    if (!user || customerAccessClosed(user)) {
      return { status: 'unavailable' };
    }
    await this.sendChallenge({
      phone,
      role,
      purpose: AuthPurpose.LOGIN,
      remoteAddress,
      now,
      concealFailure: false,
    });
    return { status: 'pending' };
  }

  async verifyLogin(role: AuthSubjectRole, body: unknown): Promise<RiderVerificationResult> {
    if (role === AuthSubjectRole.RIDER) {
      return this.finishRiderVerification(AuthPurpose.LOGIN, body);
    }
    const phone = readPhone(body);
    const code = readCode(body, 'Verification code is invalid');
    await this.assertProviderReady(phone, AuthPurpose.LOGIN);
    const now = this.clock.now();
    if (await this.locked(phone, role, now)) {
      throw new TooManyRequestsException();
    }
    const challenge = await this.pendingChallenge(phone, role, AuthPurpose.LOGIN, now);
    if (!challenge) {
      throw new UnauthorizedException('Verification code is invalid');
    }
    const approved = await this.checkReservedCode(challenge, phone, code, now);
    if (!approved) {
      throw new UnauthorizedException('Verification code is invalid');
    }
    return this.issueCustomerVerification(challenge, phone, now);
  }

  async completeRiderRegistration(body: unknown): Promise<AuthTokens> {
    const details = readRiderAccount(body);
    const token = readRegistrationToken(body);
    const now = this.clock.now();
    const claims = readRiderProof(token, now);
    const challenge = await this.prisma.authChallenge.findFirst({ where: { id: claims.challengeId } });
    await this.assertProviderReady(claims.phone, challenge?.purpose ?? AuthPurpose.WHATSAPP_REGISTRATION);
    if (!usableRiderProof(challenge, claims.phone)) {
      throw new UnauthorizedException(GENERIC_FAILURE);
    }
    try {
      const outcome = await this.prisma.$transaction(async (tx) => {
        const consumed = await tx.authChallenge.updateMany({
          where: { id: challenge.id, phone: claims.phone, status: AuthChallengeStatus.VERIFIED },
          data: { status: AuthChallengeStatus.SUPERSEDED },
        });
        if (consumed.count !== 1) {
          return { kind: 'invalid' as const };
        }
        try {
          const tokens = await this.attachRiderProfile(tx, claims.phone, details, now, isPrivateTestChallenge(challenge.twilioSid));
          return { kind: 'created' as const, tokens };
        } catch (error) {
          if (error instanceof UnauthorizedException || error instanceof BadRequestException) {
            return { kind: 'rejected' as const, error };
          }
          throw error;
        }
      });
      if (outcome.kind === 'created') {
        return outcome.tokens;
      }
      throw outcome.kind === 'rejected' ? outcome.error : new UnauthorizedException(GENERIC_FAILURE);
    } catch (error) {
      if (error instanceof UnauthorizedException || error instanceof BadRequestException) {
        throw error;
      }
      throw new UnauthorizedException(GENERIC_FAILURE);
    }
  }

  async completeCustomerRegistration(body: unknown): Promise<AuthTokens> {
    const profile = readCustomerProfile(body);
    const token = readRegistrationToken(body);
    const now = this.clock.now();
    const claims = readCustomerProof(token, now);
    const challenge = await this.prisma.authChallenge.findFirst({ where: { id: claims.challengeId } });
    await this.assertProviderReady(claims.phone, challenge?.purpose ?? AuthPurpose.WHATSAPP_REGISTRATION);
    if (challenge && recoverableConsumedCustomerProof(challenge, claims.phone)) {
      return this.reissueCompletedCustomerSession(challenge, claims.phone, now);
    }
    if (!challenge || !usableCustomerProof(challenge, claims.phone)) {
      throw new UnauthorizedException(GENERIC_FAILURE);
    }
    const privateTestAccount = isPrivateTestChallenge(challenge.twilioSid);
    try {
      const outcome = await this.prisma.$transaction(async (tx) => {
        const consumed = await tx.authChallenge.updateMany({
          where: { id: challenge.id, phone: claims.phone, status: AuthChallengeStatus.VERIFIED },
          data: { status: AuthChallengeStatus.SUPERSEDED },
        });
        if (consumed.count !== 1) {
          return { kind: 'invalid' as const };
        }
        await tx.$queryRaw`SELECT "id" FROM "users" WHERE "phone" = ${claims.phone} FOR UPDATE`;
        const existing = await tx.user.findUnique({ where: { phone: claims.phone }, include: accountInclude });
        if (customerAccessClosed(existing) || (privateTestAccount && existing && !existing.privateTestAccount)) {
          return { kind: 'invalid' as const };
        }
        if (existing?.customerAccount) {
          const tokens = await this.activateCustomer(tx, existing, now);
          return { kind: 'created' as const, tokens };
        }
        const userId = existing
          ? existing.id
          : (await tx.user.create({
            data: {
              fullName: profile.personName,
              phone: claims.phone,
              role: UserRole.CUSTOMER,
              accountStatus: AccountStatus.ACTIVE,
              phoneVerifiedAt: now,
              whatsappConsentAt: now,
              privateTestAccount,
            },
          })).id;
        if (existing) {
          await tx.user.update({
            where: { id: existing.id },
            data: {
              fullName: existing.fullName.trim() === '' ? profile.personName : existing.fullName,
              accountStatus: AccountStatus.ACTIVE,
              phoneVerifiedAt: existing.phoneVerifiedAt ?? now,
              whatsappConsentAt: existing.whatsappConsentAt ?? now,
            },
          });
        }
        await tx.customerAccount.create({
          data: {
            userId,
            kind: profile.kind,
            name: profile.name,
            contactName: profile.contactName,
            address: profile.address,
            updatedAt: now,
          },
        });
        const owner = await tx.user.findUniqueOrThrow({ where: { id: userId }, include: accountInclude });
        const tokens = await this.sessions.issue(tx, owner.id, owner.role, now, { app: UserRole.CUSTOMER });
        return { kind: 'created' as const, tokens };
      });
      if (outcome.kind === 'created') {
        return outcome.tokens;
      }
      throw new UnauthorizedException(GENERIC_FAILURE);
    } catch (error) {
      if (error instanceof UnauthorizedException || error instanceof BadRequestException) {
        throw error;
      }
      throw new UnauthorizedException(GENERIC_FAILURE);
    }
  }

  // The original proof is still within its signed expiry, and completion already
  // consumed that same challenge. Issue the session that the lost response
  // should have carried. This does not create a profile or move the expiry.
  private async reissueCompletedCustomerSession(
    challenge: { id: string; twilioSid: string | null },
    phone: string,
    now: Date,
  ): Promise<AuthTokens> {
    try {
      return await this.prisma.$transaction(async (tx) => {
        const current = await tx.authChallenge.findFirst({ where: { id: challenge.id } });
        if (!current || current.status !== AuthChallengeStatus.SUPERSEDED || current.phone !== phone || current.subjectRole !== AuthSubjectRole.CUSTOMER) {
          throw new UnauthorizedException(GENERIC_FAILURE);
        }
        const existing = await tx.user.findUnique({ where: { phone }, include: accountInclude });
        if (!existing?.customerAccount || customerAccessClosed(existing)) {
          throw new UnauthorizedException(GENERIC_FAILURE);
        }
        if (isPrivateTestChallenge(current.twilioSid) && !existing.privateTestAccount) {
          throw new UnauthorizedException(GENERIC_FAILURE);
        }
        return this.activateCustomer(tx, existing, now);
      });
    } catch (error) {
      if (error instanceof UnauthorizedException || error instanceof BadRequestException) {
        throw error;
      }
      throw new UnauthorizedException(GENERIC_FAILURE);
    }
  }

  private async sendRiderCode(phone: string, purpose: AuthPurpose, remoteAddress: string): Promise<void> {
    await this.assertProviderReady(phone, purpose);
    const now = this.clock.now();
    if (purpose === AuthPurpose.LOGIN) {
      if (await this.loginSendBlocked(phone, AuthSubjectRole.RIDER, hashSecret(remoteAddress), now)) {
        throw new TooManyRequestsException();
      }
    } else {
      await this.assertRegistrationSendAllowed(phone, AuthSubjectRole.RIDER, hashSecret(remoteAddress), now);
    }
    await this.sendChallenge({
      phone,
      role: AuthSubjectRole.RIDER,
      purpose,
      remoteAddress,
      now,
      concealFailure: false,
    });
  }

  private async resendRiderCode(phone: string, purpose: AuthPurpose, remoteAddress: string): Promise<void> {
    await this.assertProviderReady(phone, purpose);
    const now = this.clock.now();
    if (purpose === AuthPurpose.LOGIN) {
      if (await this.loginSendBlocked(phone, AuthSubjectRole.RIDER, hashSecret(remoteAddress), now)) {
        throw new TooManyRequestsException();
      }
    } else {
      await this.assertRegistrationSendAllowed(phone, AuthSubjectRole.RIDER, hashSecret(remoteAddress), now);
    }
    const prior = await this.prisma.authChallenge.findFirst({
      where: {
        phone,
        subjectRole: AuthSubjectRole.RIDER,
        purpose,
        channel: VerificationChannel.WHATSAPP,
        sendCount: { gt: 0 },
      },
      orderBy: { createdAt: 'desc' },
    });
    if (!prior) {
      await this.recordConcealed(phone, AuthSubjectRole.RIDER, purpose, hashSecret(remoteAddress), now);
      return;
    }
    await this.sendChallenge({
      phone,
      role: AuthSubjectRole.RIDER,
      purpose,
      remoteAddress,
      now,
      concealFailure: false,
    });
  }

  private async sendCustomerCode(phone: string, purpose: AuthPurpose, remoteAddress: string): Promise<void> {
    await this.assertProviderReady(phone, purpose);
    const now = this.clock.now();
    if (purpose === AuthPurpose.LOGIN) {
      if (await this.loginSendBlocked(phone, AuthSubjectRole.CUSTOMER, hashSecret(remoteAddress), now)) {
        throw new TooManyRequestsException();
      }
    } else {
      await this.assertRegistrationSendAllowed(phone, AuthSubjectRole.CUSTOMER, hashSecret(remoteAddress), now);
    }
    await this.sendChallenge({
      phone,
      role: AuthSubjectRole.CUSTOMER,
      purpose,
      remoteAddress,
      now,
      concealFailure: false,
    });
  }

  private async resendCustomerCode(phone: string, purpose: AuthPurpose, remoteAddress: string): Promise<void> {
    await this.assertProviderReady(phone, purpose);
    const now = this.clock.now();
    if (purpose === AuthPurpose.LOGIN) {
      if (await this.loginSendBlocked(phone, AuthSubjectRole.CUSTOMER, hashSecret(remoteAddress), now)) {
        throw new TooManyRequestsException();
      }
    } else {
      await this.assertRegistrationSendAllowed(phone, AuthSubjectRole.CUSTOMER, hashSecret(remoteAddress), now);
    }
    const prior = await this.prisma.authChallenge.findFirst({
      where: {
        phone,
        subjectRole: AuthSubjectRole.CUSTOMER,
        purpose,
        channel: VerificationChannel.WHATSAPP,
        sendCount: { gt: 0 },
      },
      orderBy: { createdAt: 'desc' },
    });
    if (!prior) {
      await this.recordConcealed(phone, AuthSubjectRole.CUSTOMER, purpose, hashSecret(remoteAddress), now);
      return;
    }
    await this.sendChallenge({
      phone,
      role: AuthSubjectRole.CUSTOMER,
      purpose,
      remoteAddress,
      now,
      concealFailure: false,
    });
  }

  private async issueCustomerVerification(
    challenge: { id: string; twilioSid: string | null },
    phone: string,
    now: Date,
  ): Promise<RiderVerificationResult> {
    const outcome = await this.prisma.$transaction(async (tx) => {
      const consumed = await tx.authChallenge.updateMany({
        where: { id: challenge.id, status: AuthChallengeStatus.PENDING, expiresAt: { gt: now } },
        data: { status: AuthChallengeStatus.VERIFIED },
      });
      if (consumed.count !== 1) {
        return { kind: 'invalid' as const };
      }
      const user = await tx.user.findUnique({ where: { phone }, include: accountInclude });
      if (isPrivateTestChallenge(challenge.twilioSid) && user && !user.privateTestAccount) {
        await tx.authChallenge.updateMany({
          where: { id: challenge.id, status: AuthChallengeStatus.VERIFIED },
          data: { status: AuthChallengeStatus.SUPERSEDED },
        });
        return { kind: 'denied' as const };
      }
      if (customerAccessClosed(user)) {
        return { kind: 'denied' as const };
      }
      if (user?.customerAccount) {
        const tokens = await this.activateCustomer(tx, user, now);
        return { kind: 'session' as const, tokens };
      }
      return {
        kind: 'proof' as const,
        fullName: user && user.fullName.trim() !== '' ? user.fullName : undefined,
      };
    });
    if (outcome.kind === 'invalid' || outcome.kind === 'denied') {
      throw new UnauthorizedException('Verification code is invalid');
    }
    if (outcome.kind === 'session') {
      return outcome.tokens;
    }
    const proof: RiderRegistrationProof = {
      status: 'verified',
      registrationToken: signRegistrationProof(challenge.id, phone, now, 'customer-registration'),
    };
    if (outcome.fullName) {
      proof.fullName = outcome.fullName;
      proof.readOnly = ['fullName'];
    }
    return proof;
  }

  private async activateCustomer(tx: Prisma.TransactionClient, user: AccountRecord, now: Date): Promise<AuthTokens> {
    if (user.accountStatus !== AccountStatus.ACTIVE || user.phoneVerifiedAt === null || !user.whatsappConsentAt) {
      await tx.user.update({
        where: { id: user.id },
        data: {
          accountStatus: AccountStatus.ACTIVE,
          phoneVerifiedAt: user.phoneVerifiedAt ?? now,
          whatsappConsentAt: user.whatsappConsentAt ?? now,
        },
      });
    }
    return this.sessions.issue(tx, user.id, user.role, now, { app: UserRole.CUSTOMER });
  }

  private async finishRiderVerification(purpose: AuthPurpose, body: unknown): Promise<RiderVerificationResult> {
    const phone = readPhone(body);
    const code = readCode(body, 'Verification code is invalid');
    await this.assertProviderReady(phone, purpose);
    const now = this.clock.now();
    if (await this.locked(phone, AuthSubjectRole.RIDER, now)) {
      throw new TooManyRequestsException();
    }
    const challenge = await this.pendingChallenge(phone, AuthSubjectRole.RIDER, purpose, now);
    if (!challenge) {
      throw new UnauthorizedException('Verification code is invalid');
    }
    const approved = await this.checkReservedCode(challenge, phone, code, now);
    if (!approved) {
      throw new UnauthorizedException('Verification code is invalid');
    }
    const outcome = await this.prisma.$transaction(async (tx) => {
      const consumed = await tx.authChallenge.updateMany({
        where: { id: challenge.id, status: AuthChallengeStatus.PENDING, expiresAt: { gt: now } },
        data: { status: AuthChallengeStatus.VERIFIED },
      });
      if (consumed.count !== 1) {
        return { kind: 'invalid' as const };
      }
      const user = await tx.user.findUnique({ where: { phone }, include: accountInclude });
      if (isPrivateTestChallenge(challenge.twilioSid) && user && !user.privateTestAccount) {
        await tx.authChallenge.updateMany({
          where: { id: challenge.id, status: AuthChallengeStatus.VERIFIED },
          data: { status: AuthChallengeStatus.SUPERSEDED },
        });
        return { kind: 'denied' as const };
      }
      if (riderAccessClosed(user)) {
        await tx.authChallenge.updateMany({
          where: { id: challenge.id, status: AuthChallengeStatus.VERIFIED },
          data: { status: AuthChallengeStatus.SUPERSEDED },
        });
        return { kind: 'denied' as const };
      }
      if (user?.riderProfile) {
        if (user.accountStatus !== AccountStatus.ACTIVE || user.phoneVerifiedAt === null || !user.whatsappConsentAt) {
          await tx.user.update({
            where: { id: user.id },
            data: {
              accountStatus: AccountStatus.ACTIVE,
              phoneVerifiedAt: user.phoneVerifiedAt ?? now,
              whatsappConsentAt: user.whatsappConsentAt ?? now,
            },
          });
        }
        const tokens = await this.sessions.issue(tx, user.id, user.role, now, { app: UserRole.RIDER });
        return { kind: 'session' as const, tokens };
      }
      return {
        kind: 'proof' as const,
        fullName: user && user.fullName.trim() !== '' ? user.fullName : undefined,
      };
    });
    if (outcome.kind === 'invalid') {
      throw new UnauthorizedException('Verification code is invalid');
    }
    if (outcome.kind === 'denied') {
      throw new UnauthorizedException(GENERIC_FAILURE);
    }
    if (outcome.kind === 'session') {
      return outcome.tokens;
    }
    const proof: RiderRegistrationProof = {
      status: 'verified',
      registrationToken: signRegistrationProof(challenge.id, phone, now, 'rider-registration'),
    };
    if (outcome.fullName) {
      proof.fullName = outcome.fullName;
      proof.readOnly = ['fullName'];
    }
    return proof;
  }

  private async attachRiderProfile(
    tx: Prisma.TransactionClient,
    phone: string,
    details: { fullName: string; address: string },
    now: Date,
    privateTestAccount: boolean,
  ): Promise<AuthTokens> {
    await tx.$queryRaw`SELECT "id" FROM "users" WHERE "phone" = ${phone} FOR UPDATE`;
    const existing = await tx.user.findUnique({ where: { phone }, include: accountInclude });
    if (riderAccessClosed(existing) || existing?.riderProfile) {
      throw new UnauthorizedException(GENERIC_FAILURE);
    }
    let userId: string;
    let role: UserRole;
    if (!existing) {
      const created = await tx.user.create({
        data: {
          fullName: details.fullName,
          phone,
          role: UserRole.RIDER,
          accountStatus: AccountStatus.ACTIVE,
          phoneVerifiedAt: now,
          whatsappConsentAt: now,
          privateTestAccount,
        },
      });
      userId = created.id;
      role = UserRole.RIDER;
    } else {
      if (privateTestAccount && !existing.privateTestAccount) {
        throw new UnauthorizedException(GENERIC_FAILURE);
      }
      const data: Prisma.UserUpdateInput = {};
      if (!existing.phoneVerifiedAt) {
        data.phoneVerifiedAt = now;
      }
      if (existing.accountStatus === AccountStatus.PENDING) {
        data.accountStatus = AccountStatus.ACTIVE;
      }
      if (!existing.whatsappConsentAt) {
        data.whatsappConsentAt = now;
      }
      if (Object.keys(data).length > 0) {
        await tx.user.update({ where: { id: existing.id }, data });
      }
      userId = existing.id;
      role = existing.role;
    }
    const riderProfile = await tx.riderProfile.create({
      data: {
        userId,
        address: details.address,
        verificationStatus: RiderVerificationStatus.PENDING,
        approvalStatus: RiderApprovalStatus.PENDING,
        availability: RiderAvailability.OFFLINE,
      },
    });
    await createEmptyWallet(tx, riderProfile.id, now);
    return this.sessions.issue(tx, userId, role, now, { app: UserRole.RIDER });
  }

  private assertConfigured(): void {
    let mode: ReturnType<typeof devOtpMode>;
    try {
      mode = devOtpMode();
    } catch {
      throw new ServiceUnavailableException('WhatsApp verification is unavailable');
    }
    if (mode === 'mixed') {
      readInfobipWhatsAppConfig();
      return;
    }
    if (mode === 'exclusive') {
      return;
    }
    if (process.env.WHATSAPP_VERIFICATION_PROVIDER === 'infobip') {
      readInfobipWhatsAppConfig();
      return;
    }
    readWhatsAppVerificationConfig();
  }

  private async assertProviderReady(phone: string, purpose: AuthPurpose): Promise<void> {
    const account = await this.prisma.user.findUnique({
      where: { phone },
      select: { privateTestAccount: true },
    });
    if (privateTestChallengeCode(phone, purpose, account)) {
      return;
    }
    this.assertConfigured();
  }

  private async assertRegistrationSendAllowed(phone: string, role: AuthSubjectRole, ipHash: string, now: Date): Promise<void> {
    if (await this.providerOtpBlocksScope(phone, role, AuthPurpose.WHATSAPP_REGISTRATION, now, this.prisma)) {
      throw new TooManyRequestsException(OTP_SCOPE_CHANGE_MESSAGE);
    }
    if (await this.ipLimited(ipHash, now) || await this.phoneLimited(phone, now) || await this.coolingDown(phone, role, AuthPurpose.WHATSAPP_REGISTRATION, now) || await this.locked(phone, role, now)) {
      throw new TooManyRequestsException();
    }
  }

  private async loginSendBlocked(phone: string, role: AuthSubjectRole, ipHash: string, now: Date): Promise<boolean> {
    if (await this.providerOtpBlocksScope(phone, role, AuthPurpose.LOGIN, now, this.prisma)) {
      throw new TooManyRequestsException(OTP_SCOPE_CHANGE_MESSAGE);
    }
    return await this.ipLimited(ipHash, now)
      || await this.phoneLimited(phone, now)
      || await this.coolingDown(phone, role, AuthPurpose.LOGIN, now)
      || await this.locked(phone, role, now);
  }

  private async savePendingAccount(
    role: AuthSubjectRole,
    phone: string,
    profile: ReturnType<typeof readCustomerProfile> | null,
    rider: { fullName: string; address: string } | null,
    now: Date,
  ) {
    const existing = await this.prisma.user.findUnique({ where: { phone }, include: accountInclude });
    if (existing) {
      if (!isPendingRegistration(existing, role)) {
        throw new ConflictException(ALREADY_REGISTERED);
      }
      return this.prisma.user.update({
        where: { id: existing.id },
        data: {
          fullName: profile?.personName ?? rider?.fullName ?? existing.fullName,
          whatsappConsentAt: now,
          customerAccount: profile && existing.customerAccount ? {
            update: {
              kind: profile.kind,
              name: profile.name,
              contactName: profile.contactName,
              address: profile.address ?? existing.customerAccount.address,
              updatedAt: now,
            },
          } : undefined,
          riderProfile: rider && existing.riderProfile ? {
            update: { address: rider.address },
          } : undefined,
        },
        include: accountInclude,
      });
    }
    try {
      return await this.prisma.$transaction(async (tx) => {
        const user = await tx.user.create({
          data: {
            fullName: profile?.personName ?? rider?.fullName ?? '',
            phone,
            role: role === AuthSubjectRole.RIDER ? UserRole.RIDER : UserRole.CUSTOMER,
            accountStatus: AccountStatus.PENDING,
            phoneVerifiedAt: null,
            whatsappConsentAt: now,
            privateTestAccount: privateTestCodeForPhone(phone) !== null,
          },
        });
        if (role === AuthSubjectRole.RIDER) {
          const riderProfile = await tx.riderProfile.create({
            data: {
              userId: user.id,
              address: rider?.address,
              verificationStatus: RiderVerificationStatus.PENDING,
              approvalStatus: RiderApprovalStatus.PENDING,
              availability: RiderAvailability.OFFLINE,
            },
          });
          await createEmptyWallet(tx, riderProfile.id, now);
        } else if (profile) {
          await tx.customerAccount.create({
            data: {
              userId: user.id,
              kind: profile.kind,
              name: profile.name,
              contactName: profile.contactName,
              address: profile.address,
              updatedAt: now,
            },
          });
        }
        return tx.user.findUniqueOrThrow({ where: { id: user.id }, include: accountInclude });
      });
    } catch (error) {
      if (!isUniquePhone(error)) {
        throw error;
      }
      const raced = await this.prisma.user.findUnique({ where: { phone }, include: accountInclude });
      if (!raced || !isPendingRegistration(raced, role)) {
        throw new ConflictException(ALREADY_REGISTERED);
      }
      return raced;
    }
  }

  private async activateRegistration(challengeId: string, phone: string, role: AuthSubjectRole, now: Date): Promise<AuthTokens> {
    try {
      return await this.prisma.$transaction(async (tx) => {
        const consumed = await tx.authChallenge.updateMany({
          where: { id: challengeId, status: AuthChallengeStatus.PENDING, expiresAt: { gt: now } },
          data: { status: AuthChallengeStatus.VERIFIED },
        });
        if (consumed.count !== 1) {
          throw new UnauthorizedException('Verification code is invalid');
        }
        const user = await tx.user.findUnique({ where: { phone }, include: accountInclude });
        if (!user || !isPendingRegistration(user, role) || !user.whatsappConsentAt) {
          throw new UnauthorizedException('Verification code is invalid');
        }
        const challenge = await tx.authChallenge.findFirst({ where: { id: challengeId } });
        if (challenge && isPrivateTestChallenge(challenge.twilioSid) && !user.privateTestAccount) {
          throw new UnauthorizedException('Verification code is invalid');
        }
        await tx.user.update({
          where: { id: user.id },
          data: {
            accountStatus: AccountStatus.ACTIVE,
            phoneVerifiedAt: now,
          },
        });
        return this.sessions.issue(tx, user.id, user.role, now, {
          app: role === AuthSubjectRole.RIDER ? UserRole.RIDER : UserRole.CUSTOMER,
        });
      });
    } catch (error) {
      if (error instanceof UnauthorizedException || error instanceof ConflictException || error instanceof ServiceUnavailableException) {
        throw error;
      }
      throw new UnauthorizedException('Verification code is invalid');
    }
  }

  private async sendChallenge(input: {
    phone: string;
    role: AuthSubjectRole;
    purpose: AuthPurpose;
    remoteAddress: string;
    now: Date;
    concealFailure: boolean;
  }): Promise<void> {
    const reserved = await this.reserveSend(input);
    if (reserved.dispatched) {
      return;
    }
    try {
      const verification = await this.verification.send(input.phone, {
        challengeId: reserved.id,
        phone: input.phone,
        purpose: input.purpose,
        codeHash: null,
      });
      if (TWILIO_VERIFICATION_SID.test(verification.sid)) {
        await this.recordTwilioAcceptance(reserved.id, input.phone, {
          twilioSid: verification.sid,
          codeHash: verification.codeHash ?? null,
          generatedAt: verification.generatedAt ?? null,
        });
      } else {
        await this.recordPendingResult(reserved.id, {
          twilioSid: verification.sid,
          codeHash: verification.codeHash ?? null,
        });
      }
    } catch (error) {
      if (error instanceof AmbiguousVerificationDispatch) {
        await this.recordAmbiguousAcceptance(reserved.id, error.codeHash);
        if (input.concealFailure) {
          return;
        }
        throw new ServiceUnavailableException('WhatsApp verification is unavailable');
      }
      await this.recordPendingResult(reserved.id, { status: AuthChallengeStatus.SUPERSEDED });
      if (input.concealFailure) {
        return;
      }
      throw error;
    }
  }

  private async reserveSend(input: {
    phone: string;
    role: AuthSubjectRole;
    purpose: AuthPurpose;
    remoteAddress: string;
    now: Date;
  }): Promise<{ id: string; dispatched: boolean }> {
    const ipHash = hashSecret(input.remoteAddress);
    return this.prisma.$transaction(async (tx) => {
      // IP first, then the phone. Twilio Verify has one pending verification
      // per number on a service, so every role and purpose shares this lock.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(('x' || substr(md5(${`otp-ip:${ipHash}`}), 1, 16))::bit(64)::bigint)`;
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(('x' || substr(md5(${`otp-phone:${input.phone}`}), 1, 16))::bit(64)::bigint)`;
      if (await this.locked(input.phone, input.role, input.now, tx)) {
        throw new TooManyRequestsException();
      }
      if (await this.providerOtpBlocksScope(input.phone, input.role, input.purpose, input.now, tx)) {
        throw new TooManyRequestsException(OTP_SCOPE_CHANGE_MESSAGE);
      }
      if (
        await this.coolingDown(input.phone, input.role, input.purpose, input.now, tx)
        || await this.phoneLimited(input.phone, input.now, tx)
        || await this.ipLimited(ipHash, input.now, tx)
      ) {
        throw new TooManyRequestsException();
      }
      const account = await tx.user.findUnique({
        where: { phone: input.phone },
        select: { privateTestAccount: true },
      });
      const created = await tx.authChallenge.create({
        data: {
          phone: input.phone,
          subjectRole: input.role,
          purpose: input.purpose,
          channel: VerificationChannel.WHATSAPP,
          status: AuthChallengeStatus.PENDING,
          sendCount: 1,
          expiresAt: new Date(input.now.getTime() + challengeTtlMs()),
          ipHash,
          createdAt: input.now,
        },
      });
      await tx.authChallenge.updateMany({
        where: {
          phone: input.phone,
          channel: VerificationChannel.WHATSAPP,
          status: AuthChallengeStatus.PENDING,
          id: { not: created.id },
        },
        data: { status: AuthChallengeStatus.SUPERSEDED },
      });
      const privateCode = privateTestChallengeCode(input.phone, input.purpose, account);
      if (!privateCode) {
        return { id: created.id, dispatched: false };
      }
      const stamped = stampPrivateTestChallenge({
        challengeId: created.id,
        phone: input.phone,
        purpose: input.purpose,
        code: privateCode,
      });
      const stampedChallenge = await tx.authChallenge.updateMany({
        where: { id: created.id, status: AuthChallengeStatus.PENDING },
        data: { twilioSid: stamped.sid, codeHash: stamped.codeHash },
      });
      if (stampedChallenge.count !== 1) {
        throw new UnauthorizedException('Verification code is invalid');
      }
      return { id: created.id, dispatched: true };
    });
  }

  private async approveCode(
    phone: string,
    code: string,
    challenge: { id: string; phone: string; purpose: AuthPurpose; twilioSid: string | null; codeHash: string | null },
  ): Promise<boolean> {
    if (isPrivateTestChallenge(challenge.twilioSid)) {
      if (!privateTestCodeForPhone(phone) || !privateTestCodeMatches(code, challenge)) {
        return false;
      }
      const user = await this.prisma.user.findUnique({
        where: { phone },
        select: { privateTestAccount: true },
      });
      if (user) {
        return user.privateTestAccount === true;
      }
      return challenge.purpose === AuthPurpose.WHATSAPP_REGISTRATION;
    }
    return this.verification.check(phone, code, verificationContext(challenge));
  }

  private async recordTwilioAcceptance(id: string, phone: string, result: {
    twilioSid: string;
    codeHash: string | null;
    generatedAt: Date | null;
  }): Promise<void> {
    const responseAt = this.clock.now();
    const acceptedAt = trustworthyAcceptance(result.generatedAt, responseAt);
    await this.prisma.$transaction(async (tx) => {
      const current = await tx.authChallenge.findFirst({ where: { id } });
      if (!current || current.status !== AuthChallengeStatus.PENDING) {
        return;
      }
      const previous = await tx.authChallenge.findFirst({
        where: {
          phone,
          channel: VerificationChannel.WHATSAPP,
          sendCount: { gt: 0 },
          id: { not: id },
        },
        orderBy: { createdAt: 'desc' },
      });
      let expiresAt = current.expiresAt;
      const tokenEnd = new Date(acceptedAt.getTime() + TWILIO_OTP_VALIDITY_MS);
      if (tokenEnd.getTime() < expiresAt.getTime()) {
        expiresAt = tokenEnd;
      }
      if (
        previous
        && previousLiveTwilioToken(previous)
        && previous.expiresAt.getTime() > responseAt.getTime()
        && previous.expiresAt.getTime() < expiresAt.getTime()
      ) {
        expiresAt = previous.expiresAt;
      }
      await tx.authChallenge.updateMany({
        where: { id, status: AuthChallengeStatus.PENDING },
        data: {
          twilioSid: result.twilioSid,
          codeHash: result.codeHash,
          providerAcceptedAt: acceptedAt,
          providerAcceptanceUnresolved: false,
          expiresAt,
        },
      });
      await tx.authChallenge.updateMany({
        where: {
          phone,
          providerAcceptanceUnresolved: true,
          id: { not: id },
        },
        data: { providerAcceptanceUnresolved: false },
      });
    });
  }

  private async recordAmbiguousAcceptance(id: string, codeHash?: string | null): Promise<void> {
    await this.prisma.authChallenge.updateMany({
      where: { id },
      data: {
        providerAcceptanceUnresolved: true,
        ...(codeHash ? { codeHash } : {}),
      },
    });
  }

  private async recordPendingResult(id: string, data: {
    status?: AuthChallengeStatus;
    twilioSid?: string;
    codeHash?: string | null;
  }): Promise<void> {
    await this.prisma.authChallenge.updateMany({
      where: { id, status: AuthChallengeStatus.PENDING },
      data,
    });
  }

  private async pendingChallenge(phone: string, role: AuthSubjectRole, purpose: AuthPurpose, now: Date) {
    const challenge = await this.prisma.authChallenge.findFirst({
      where: {
        phone,
        subjectRole: role,
        purpose,
        channel: VerificationChannel.WHATSAPP,
        status: AuthChallengeStatus.PENDING,
      },
      orderBy: { createdAt: 'desc' },
    });
    if (!challenge) {
      return null;
    }
    if (challenge.expiresAt <= now) {
      await this.prisma.authChallenge.updateMany({
        where: { id: challenge.id, status: AuthChallengeStatus.PENDING },
        data: { status: AuthChallengeStatus.EXPIRED },
      });
      return null;
    }
    return challenge;
  }

  private async checkReservedCode(
    challenge: { id: string; phone: string; purpose: AuthPurpose; twilioSid: string | null; codeHash: string | null },
    phone: string,
    code: string,
    now: Date,
  ): Promise<boolean> {
    const reservation = await this.reserveCheckAttempt(challenge.id);
    if (reservation.state !== 'reserved') {
      if (reservation.state === 'exhausted') {
        throw new TooManyRequestsException();
      }
      return false;
    }
    try {
      const approved = await this.approveCode(phone, code, challenge);
      if (!approved && reservation.attempts >= OTP_MAX_CHECK_ATTEMPTS) {
        await this.lockSpentChallenge(challenge.id, now);
      }
      return approved;
    } catch (error) {
      if (reservation.attempts >= OTP_MAX_CHECK_ATTEMPTS) {
        await this.lockSpentChallenge(challenge.id, now);
      }
      throw error;
    }
  }

  private async reserveCheckAttempt(challengeId: string): Promise<
    { state: 'reserved'; attempts: number } | { state: 'exhausted' } | { state: 'closed' }
  > {
    const reserved = await this.prisma.$queryRaw<Array<{ check_attempts: number }>>`
      UPDATE "auth_challenges"
      SET "check_attempts" = "check_attempts" + 1
      WHERE "id" = ${challengeId}::uuid
        AND "status" = 'PENDING'::"auth_challenge_status"
        AND "check_attempts" < ${OTP_MAX_CHECK_ATTEMPTS}
      /* otp_reserve_check_attempt */
      RETURNING "check_attempts"
    `;
    const attempts = reserved[0]?.check_attempts;
    if (attempts !== undefined) {
      return { state: 'reserved', attempts: Number(attempts) };
    }
    const current = await this.prisma.authChallenge.findFirst({
      where: { id: challengeId },
      select: { status: true },
    });
    if (current?.status === AuthChallengeStatus.PENDING || current?.status === AuthChallengeStatus.LOCKED) {
      return { state: 'exhausted' };
    }
    return { state: 'closed' };
  }

  private async lockSpentChallenge(challengeId: string, now: Date): Promise<void> {
    await this.prisma.authChallenge.updateMany({
      where: {
        id: challengeId,
        status: AuthChallengeStatus.PENDING,
        checkAttempts: { gte: OTP_MAX_CHECK_ATTEMPTS },
      },
      data: {
        status: AuthChallengeStatus.LOCKED,
        lockedUntil: new Date(now.getTime() + OTP_LOCK_MS),
      },
    });
  }

  private async recordConcealed(phone: string, role: AuthSubjectRole, purpose: AuthPurpose, ipHash: string, now: Date): Promise<void> {
    await this.prisma.authChallenge.create({
      data: {
        phone,
        subjectRole: role,
        purpose,
        channel: VerificationChannel.WHATSAPP,
        status: AuthChallengeStatus.SUPERSEDED,
        sendCount: 0,
        expiresAt: now,
        ipHash,
        createdAt: now,
      },
    });
  }

  private async ipLimited(ipHash: string, now: Date, db: ChallengeDb = this.prisma): Promise<boolean> {
    const attempts = await db.authChallenge.count({
      where: { ipHash, createdAt: { gte: new Date(now.getTime() - HOUR_MS) } },
    });
    return attempts >= OTP_IP_HOURLY_LIMIT;
  }

  private async phoneLimited(phone: string, now: Date, db: ChallengeDb = this.prisma): Promise<boolean> {
    const sends = await db.authChallenge.count({
      where: {
        phone,
        sendCount: { gt: 0 },
        createdAt: { gte: new Date(now.getTime() - HOUR_MS) },
      },
    });
    return sends >= OTP_PHONE_HOURLY_LIMIT;
  }

  private async coolingDown(phone: string, _role: AuthSubjectRole, _purpose: AuthPurpose, now: Date, db: ChallengeDb = this.prisma): Promise<boolean> {
    const latest = await db.authChallenge.findFirst({
      where: {
        phone,
        channel: VerificationChannel.WHATSAPP,
        sendCount: { gt: 0 },
      },
      orderBy: { createdAt: 'desc' },
    });
    return !!latest && now.getTime() - latest.createdAt.getTime() < OTP_COOLDOWN_MS;
  }

  private async providerOtpBlocksScope(
    phone: string,
    role: AuthSubjectRole,
    purpose: AuthPurpose,
    now: Date,
    db: ChallengeDb,
  ): Promise<boolean> {
    if (!twilioVerifySelected()) {
      return false;
    }
    const recent = await db.authChallenge.findMany({
      where: {
        phone,
        channel: VerificationChannel.WHATSAPP,
        sendCount: { gt: 0 },
        createdAt: { gt: new Date(now.getTime() - PROVIDER_CHALLENGE_LOOKUP_MS) },
      },
      orderBy: { createdAt: 'desc' },
    });
    const latest = recent[0];
    if (!latest || (latest.subjectRole === role && latest.purpose === purpose)) {
      return false;
    }
    return recent.some((challenge) => twilioOtpMayRemainValid(challenge, recent, now));
  }

  private async locked(phone: string, role: AuthSubjectRole, now: Date, db: ChallengeDb = this.prisma): Promise<boolean> {
    const challenge = await db.authChallenge.findFirst({
      where: {
        phone,
        subjectRole: role,
        status: AuthChallengeStatus.LOCKED,
        lockedUntil: { gt: now },
      },
    });
    return challenge !== null;
  }
}

type ChallengeDb = Pick<PrismaService, 'authChallenge'>;

type LoginStart = { status: 'pending' } | { status: 'unavailable' };

const TWILIO_VERIFICATION_SID = /^VE[0-9a-f]{32}$/i;
// Lookup horizon only. Protection itself ends at acceptance plus ten minutes,
// or at the ambiguous hold, whichever applies to that row.
const PROVIDER_CHALLENGE_LOOKUP_MS = 24 * 60 * 60 * 1000;

function twilioVerifySelected(): boolean {
  return !devOtpAllowed() && process.env.WHATSAPP_VERIFICATION_PROVIDER !== 'infobip';
}

function twilioOtpMayRemainValid(
  challenge: {
    twilioSid: string | null;
    codeHash: string | null;
    status: AuthChallengeStatus;
    createdAt: Date;
    sendCount: number;
    providerAcceptedAt: Date | null;
    providerAcceptanceUnresolved: boolean;
  },
  recent: Array<{ status: AuthChallengeStatus; twilioSid: string | null; createdAt: Date; sendCount: number }>,
  now: Date,
): boolean {
  if (isPrivateTestChallenge(challenge.twilioSid)) {
    return false;
  }
  if (challenge.codeHash && !TWILIO_VERIFICATION_SID.test(challenge.twilioSid ?? '')) {
    return false;
  }
  if (
    challenge.status === AuthChallengeStatus.SUPERSEDED
    && !challenge.twilioSid
    && !challenge.codeHash
    && !challenge.providerAcceptanceUnresolved
  ) {
    return false;
  }
  const consumedThrough = recent.reduce<Date | null>((latest, row) => {
    if (!providerVerificationConsumed(row, recent) || (latest && row.createdAt <= latest)) {
      return latest;
    }
    return row.createdAt;
  }, null);
  if (consumedThrough && challenge.createdAt <= consumedThrough) {
    return false;
  }
  const stillOpen = challenge.status === AuthChallengeStatus.PENDING
    || challenge.status === AuthChallengeStatus.EXPIRED
    || challenge.status === AuthChallengeStatus.LOCKED
    || challenge.status === AuthChallengeStatus.SUPERSEDED;
  if (!stillOpen) {
    return false;
  }
  if (challenge.providerAcceptedAt) {
    return now.getTime() < challenge.providerAcceptedAt.getTime() + TWILIO_OTP_VALIDITY_MS;
  }
  if (challenge.providerAcceptanceUnresolved || (challenge.status === AuthChallengeStatus.PENDING && !challenge.twilioSid)) {
    return now.getTime() < challenge.createdAt.getTime() + TWILIO_OTP_VALIDITY_MS + OTP_AMBIGUOUS_ACCEPTANCE_HOLD_MS;
  }
  return now.getTime() < challenge.createdAt.getTime() + TWILIO_OTP_VALIDITY_MS;
}

function previousLiveTwilioToken(challenge: {
  status: AuthChallengeStatus;
  twilioSid: string | null;
  codeHash: string | null;
  providerAcceptanceUnresolved: boolean;
}): boolean {
  if (challenge.providerAcceptanceUnresolved) {
    return true;
  }
  if (isPrivateTestChallenge(challenge.twilioSid)) {
    return false;
  }
  if (challenge.codeHash && !TWILIO_VERIFICATION_SID.test(challenge.twilioSid ?? '')) {
    return false;
  }
  if (challenge.status === AuthChallengeStatus.SUPERSEDED && !challenge.twilioSid && !challenge.codeHash) {
    return false;
  }
  return Boolean(challenge.twilioSid) || challenge.status === AuthChallengeStatus.PENDING;
}

function providerVerificationConsumed(
  challenge: { status: AuthChallengeStatus; twilioSid: string | null; createdAt: Date; sendCount: number },
  recent: Array<{ createdAt: Date; sendCount: number }>,
): boolean {
  if (challenge.status === AuthChallengeStatus.VERIFIED) {
    return true;
  }
  // Registration completion and an access denial supersede the challenge only
  // after a successful provider check. A newer send is what supersedes a
  // challenge that has not been checked.
  return challenge.status === AuthChallengeStatus.SUPERSEDED
    && Boolean(challenge.twilioSid)
    && !isPrivateTestChallenge(challenge.twilioSid)
    && !recent.some((row) => row.sendCount > 0 && row.createdAt > challenge.createdAt);
}

function challengeTtlMs(): number {
  if (devOtpAllowed()) {
    return DEV_OTP_TTL_MS;
  }
  if (process.env.WHATSAPP_VERIFICATION_PROVIDER === 'infobip') {
    return INFOBIP_OTP_TTL_MS;
  }
  return OTP_CHALLENGE_TTL_MS;
}

function verificationContext(challenge: {
  id: string;
  phone: string;
  purpose: string;
  codeHash?: string | null;
  twilioSid?: string | null;
}) {
  return {
    challengeId: challenge.id,
    phone: challenge.phone,
    purpose: challenge.purpose,
    codeHash: challenge.codeHash ?? null,
    verificationSid: challenge.twilioSid ?? null,
  };
}

function canSignIn(user: AccountRecord | null, role: AuthSubjectRole): user is AccountRecord {
  if (!user || user.phoneVerifiedAt === null || user.accountStatus !== AccountStatus.ACTIVE) {
    return false;
  }
  if (role === AuthSubjectRole.RIDER) {
    return (user.role === UserRole.RIDER || user.role === UserRole.CUSTOMER) && user.riderProfile !== null;
  }
  return (user.role === UserRole.CUSTOMER || user.role === UserRole.RIDER) && user.customerAccount !== null;
}

function isPendingRegistration(user: AccountRecord, role: AuthSubjectRole): boolean {
  const sameRole = role === AuthSubjectRole.RIDER ? user.role === UserRole.RIDER : user.role === UserRole.CUSTOMER;
  return sameRole
    && user.accountStatus === AccountStatus.PENDING
    && user.phoneVerifiedAt === null
    && user.whatsappConsentAt !== null;
}

function customerAccessClosed(user: AccountRecord | null): boolean {
  if (!user) {
    return false;
  }
  return user.role === UserRole.ADMIN
    || user.accountStatus === AccountStatus.SUSPENDED
    || user.accountStatus === AccountStatus.DEACTIVATED;
}

function isPhoneOnlyRegistration(body: unknown): boolean {
  if (!isRecord(body)) {
    return false;
  }
  return body.accountKind === undefined
    && body.fullName === undefined
    && body.businessName === undefined
    && body.contactName === undefined
    && body.address === undefined;
}

function readCustomerProof(token: string, now: Date) {
  try {
    return readRegistrationProof(token, now, 'customer-registration');
  } catch (error) {
    if (error instanceof UnauthorizedException) {
      throw new UnauthorizedException(GENERIC_FAILURE);
    }
    throw error;
  }
}

function recoverableConsumedCustomerProof(
  challenge: { id: string; phone: string; subjectRole: AuthSubjectRole; purpose: AuthPurpose; status: AuthChallengeStatus; twilioSid: string | null } | null,
  phone: string,
): boolean {
  return !!challenge
    && challenge.phone === phone
    && challenge.subjectRole === AuthSubjectRole.CUSTOMER
    && challenge.status === AuthChallengeStatus.SUPERSEDED
    && (challenge.purpose === AuthPurpose.LOGIN || challenge.purpose === AuthPurpose.WHATSAPP_REGISTRATION);
}

function usableCustomerProof(
  challenge: { id: string; phone: string; subjectRole: AuthSubjectRole; purpose: AuthPurpose; status: AuthChallengeStatus; twilioSid: string | null } | null,
  phone: string,
): boolean {
  return !!challenge
    && challenge.phone === phone
    && challenge.subjectRole === AuthSubjectRole.CUSTOMER
    && challenge.status === AuthChallengeStatus.VERIFIED
    && (challenge.purpose === AuthPurpose.LOGIN || challenge.purpose === AuthPurpose.WHATSAPP_REGISTRATION);
}

function readRiderProof(token: string, now: Date) {
  try {
    return readRegistrationProof(token, now, 'rider-registration');
  } catch (error) {
    if (error instanceof UnauthorizedException) {
      throw new UnauthorizedException(GENERIC_FAILURE);
    }
    throw error;
  }
}

function readRegistrationToken(body: unknown): string {
  if (!isRecord(body) || typeof body.registrationToken !== 'string' || body.registrationToken.length < 20) {
    throw new UnauthorizedException(GENERIC_FAILURE);
  }
  return body.registrationToken;
}

function usableRiderProof(
  challenge: { id: string; phone: string; subjectRole: AuthSubjectRole; purpose: AuthPurpose; status: AuthChallengeStatus } | null,
  phone: string,
): challenge is { id: string; phone: string; subjectRole: AuthSubjectRole; purpose: AuthPurpose; status: AuthChallengeStatus } {
  return !!challenge
    && challenge.phone === phone
    && challenge.subjectRole === AuthSubjectRole.RIDER
    && challenge.status === AuthChallengeStatus.VERIFIED
    && (challenge.purpose === AuthPurpose.LOGIN || challenge.purpose === AuthPurpose.WHATSAPP_REGISTRATION);
}

function riderAccessClosed(user: AccountRecord | null): boolean {
  if (!user) {
    return false;
  }
  return user.role === UserRole.ADMIN
    || user.accountStatus === AccountStatus.SUSPENDED
    || user.accountStatus === AccountStatus.DEACTIVATED;
}

function assertConsent(body: unknown): void {
  if (!isRecord(body) || body.whatsappConsent !== true) {
    throw new BadRequestException('Consent to WhatsApp authentication messages is required');
  }
}

function readPhone(body: unknown): string {
  if (!isRecord(body) || typeof body.phone !== 'string') {
    throw new BadRequestException('Enter a valid mobile number.');
  }
  try {
    return normalizeAuthPhone(body.phone);
  } catch (error) {
    if (error instanceof InvalidPhoneNumberError) {
      throw new BadRequestException(error.message);
    }
    throw error;
  }
}

function readRiderAccount(body: unknown): { fullName: string; address: string } {
  if (!isRecord(body) || typeof body.fullName !== 'string') {
    throw new BadRequestException('Full name is required');
  }
  if (body.accountKind === 'BUSINESS' || body.businessName !== undefined) {
    throw new BadRequestException('Rider accounts are individual');
  }
  const address = readAddress(body.address);
  try {
    return { fullName: normalizePersonName(body.fullName), address };
  } catch (error) {
    if (error instanceof InvalidPersonNameError) {
      throw new BadRequestException('Full name is required');
    }
    throw error;
  }
}

function readCode(body: unknown, invalidMessage: string): string {
  if (!isRecord(body) || !Object.prototype.hasOwnProperty.call(body, 'code')) {
    throw new UnauthorizedException(invalidMessage);
  }
  const code = body.code;
  delete body.code;
  if (typeof code !== 'string' || !/^\d{4,10}$/.test(code)) {
    throw new UnauthorizedException(invalidMessage);
  }
  return code;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isUniquePhone(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
}
