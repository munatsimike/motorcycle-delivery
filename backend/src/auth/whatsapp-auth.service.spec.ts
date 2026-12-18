import { readFileSync } from 'node:fs';
import { ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { AccountStatus, AuthChallengeStatus, AuthPurpose, AuthSubjectRole, RiderApprovalStatus, UserRole, VerificationChannel } from '../generated/prisma/client.js';
import type { PrismaService } from '../prisma/prisma.service.js';
import type { Clock } from './clock.js';
import type { PhoneVerificationProvider } from './phone-verification.provider.js';
import type { SessionService } from './session.service.js';
import { DEV_OTP_TTL_MS, INFOBIP_OTP_TTL_MS, OTP_AMBIGUOUS_ACCEPTANCE_HOLD_MS, OTP_CHALLENGE_TTL_MS, OTP_MAX_CHECK_ATTEMPTS, OTP_PHONE_HOURLY_LIMIT, OTP_SCOPE_CHANGE_MESSAGE, TWILIO_OTP_VALIDITY_MS } from './auth.constants.js';
import { DevOtpVerificationProvider, selectPhoneVerificationProvider } from './dev-otp.js';
import { hashInfobipOtp, verifyInfobipOtp } from './infobip-otp.js';
import { TooManyRequestsException } from './too-many-requests.exception.js';
import { AmbiguousVerificationDispatch } from './verification-dispatch.js';
import { WhatsAppAuthService, type RiderVerificationResult } from './whatsapp-auth.service.js';
import type { AuthTokens } from './session.service.js';

const PHONE = '+263771234567';
const CODE = '123456';
const PRIVATE_TEST_CODE = '473289';

function authorizePrivateTest(phone = PHONE) {
  process.env.PRIVATE_TEST_AUTH_ENABLED = 'true';
  process.env.RIDERS_DEPLOY_ENV = 'development';
  process.env.RAILWAY_ENVIRONMENT_NAME = 'development';
  process.env.PRIVATE_TEST_AUTH_PHONE = phone;
  process.env.PRIVATE_TEST_AUTH_CODE = PRIVATE_TEST_CODE;
}
const NOW = new Date('2026-10-23T12:00:00.000Z');

describe('WhatsApp verification', () => {
  afterEach(() => {
    delete process.env.WHATSAPP_VERIFICATION_ENABLED;
    delete process.env.WHATSAPP_VERIFICATION_PROVIDER;
    delete process.env.WHATSAPP_VERIFICATION_SERVICE_SID;
    delete process.env.WHATSAPP_VERIFICATION_SENDER;
    delete process.env.PRIVATE_TEST_AUTH_ENABLED;
    delete process.env.PRIVATE_TEST_AUTH_PHONE;
    delete process.env.PRIVATE_TEST_AUTH_CODE;
    delete process.env.RIDERS_DEPLOY_ENV;
    delete process.env.RAILWAY_ENVIRONMENT_NAME;
    delete process.env.DEV_OTP_ENABLED;
  });

  it('does not create an account or call the provider when the rollout flag is off', async () => {
    const ctx = harness();
    delete process.env.WHATSAPP_VERIFICATION_ENABLED;
    await expect(ctx.service.startRegistration(AuthSubjectRole.RIDER, riderBody(), '203.0.113.8'))
      .rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(ctx.users).toHaveLength(0);
    expect(ctx.sent).toEqual([]);
    expect(ctx.issued).toEqual([]);
  });

  it('requires WhatsApp consent before creating a pending registration', async () => {
    const ctx = harness();
    await expect(ctx.service.startRegistration(AuthSubjectRole.RIDER, { ...riderBody(), whatsappConsent: false }, '203.0.113.8'))
      .rejects.toThrow('Consent to WhatsApp authentication messages is required');
    expect(ctx.users).toHaveLength(0);
    expect(ctx.sent).toEqual([]);
  });

  it('keeps a new rider unsigned until the code is approved and the profile form is completed', async () => {
    const ctx = harness();
    await expect(ctx.service.startRegistration(AuthSubjectRole.RIDER, { phone: '0771234567', whatsappConsent: true }, '203.0.113.8'))
      .resolves.toEqual({ status: 'pending' });

    expect(ctx.sent).toEqual([PHONE]);
    expect(ctx.issued).toEqual([]);
    expect(ctx.users).toHaveLength(0);
    expect(ctx.wallets).toHaveLength(0);
    expect(ctx.challenges[0]).not.toHaveProperty('code');
    expect(Object.values(ctx.challenges[0] ?? {})).not.toContain(CODE);
    expect(JSON.stringify(ctx.challenges[0])).not.toContain('Tatenda');
    expect(ctx.challenges[0]).toMatchObject({
      purpose: AuthPurpose.WHATSAPP_REGISTRATION,
      channel: VerificationChannel.WHATSAPP,
      status: AuthChallengeStatus.PENDING,
    });

    const body = { phone: PHONE, code: CODE };
    const proof = await ctx.service.verifyRegistration(AuthSubjectRole.RIDER, body);
    expect(proof).toMatchObject({ status: 'verified' });
    expect(proof).not.toHaveProperty('accessToken');
    expect(body.code).toBeUndefined();
    expect(ctx.users).toHaveLength(0);
    expect(ctx.issued).toEqual([]);

    const tokens = await ctx.service.completeRiderRegistration({
      registrationToken: registrationToken(proof),
      fullName: 'Tatenda Moyo',
      address: '12 Samora Machel Avenue',
    });
    expect(tokens).toMatchObject({ accessToken: 'access', refreshToken: 'refresh' });
    expect(ctx.users[0]).toMatchObject({
      phone: PHONE,
      fullName: 'Tatenda Moyo',
      accountStatus: AccountStatus.ACTIVE,
      phoneVerifiedAt: NOW,
      role: UserRole.RIDER,
    });
    expect(ctx.users[0]?.riderProfile).toMatchObject({
      approvalStatus: RiderApprovalStatus.PENDING,
      address: '12 Samora Machel Avenue',
    });
    expect(ctx.wallets).toHaveLength(2);
    expect(ctx.issued).toEqual([ctx.users[0]?.id]);
  });

  it('signs in an existing account with a WhatsApp code and issues a session', async () => {
    const ctx = harness();
    ctx.users.push(user({ phoneVerifiedAt: NOW, accountStatus: AccountStatus.ACTIVE, whatsappConsentAt: NOW }));
    await expect(ctx.service.startLogin(AuthSubjectRole.RIDER, { phone: PHONE, whatsappConsent: true }, '203.0.113.20'))
      .resolves.toEqual({ status: 'pending' });
    expect(ctx.challenges[0]?.purpose).toBe(AuthPurpose.LOGIN);
    const tokens = await ctx.service.verifyLogin(AuthSubjectRole.RIDER, { phone: PHONE, code: CODE });
    expect(tokens).toMatchObject({ accessToken: 'access', refreshToken: 'refresh' });
    expect(ctx.issued).toEqual([ctx.users[0]?.id]);
  });

  it('signs a rider who also has a customer profile into the customer app', async () => {
    const ctx = harness();
    ctx.users.push(user({
      phoneVerifiedAt: NOW,
      accountStatus: AccountStatus.ACTIVE,
      whatsappConsentAt: NOW,
      customerAccount: { id: 'customer-1' },
    }));
    await expect(ctx.service.startLogin(AuthSubjectRole.CUSTOMER, { phone: PHONE, whatsappConsent: true }, '203.0.113.22'))
      .resolves.toEqual({ status: 'pending' });
    expect(ctx.sent).toEqual([PHONE]);
  });

  it('does not revoke the current rider session when a sign-in code is rejected', async () => {
    const ctx = harness();
    const account = user({ phoneVerifiedAt: NOW, accountStatus: AccountStatus.ACTIVE, whatsappConsentAt: NOW });
    ctx.users.push(account);
    ctx.sessions.push({ userId: account.id, revokedAt: null });
    await ctx.service.startLogin(AuthSubjectRole.RIDER, { phone: PHONE, whatsappConsent: true }, '203.0.113.23');
    await expect(ctx.service.verifyLogin(AuthSubjectRole.RIDER, { phone: PHONE, code: '000000' }))
      .rejects.toBeInstanceOf(UnauthorizedException);
    expect(ctx.issued).toEqual([]);
    expect(ctx.sessions[0]?.revokedAt).toBeNull();
  });

  it('sends a sign-in code without revealing that the number has no account', async () => {
    const ctx = harness();
    const started = await ctx.service.startLogin(AuthSubjectRole.RIDER, { phone: PHONE, whatsappConsent: true }, '203.0.113.21');
    expect(started).toEqual({ status: 'pending' });
    expect(JSON.stringify(started)).not.toContain('unavailable');
    expect(ctx.sent).toEqual([PHONE]);
    expect(ctx.users).toHaveLength(0);
    expect(ctx.issued).toEqual([]);
  });

  it('rejects a wrong, expired, or repeated code without activating the account', async () => {
    const ctx = harness();
    await ctx.service.startRegistration(AuthSubjectRole.RIDER, riderBody(), '203.0.113.9');
    const wrong = { phone: PHONE, code: '000000' };
    const failure = await expectFailure(ctx.service.verifyRegistration(AuthSubjectRole.RIDER, wrong));
    expect(failure).toBeInstanceOf(UnauthorizedException);
    expect(failure.message).toBe('Verification code is invalid');
    expect(failure.message).not.toContain('000000');
    expect(wrong.code).toBeUndefined();
    expect(ctx.users).toHaveLength(0);
    expect(ctx.checks).toEqual(['000000']);

    ctx.challenges[0]!.expiresAt = new Date('2020-01-01T00:00:00.000Z');
    ctx.checks.length = 0;
    await expect(ctx.service.verifyRegistration(AuthSubjectRole.RIDER, { phone: PHONE, code: CODE }))
      .rejects.toBeInstanceOf(UnauthorizedException);
    expect(ctx.checks).toEqual([]);
    expect(ctx.users).toHaveLength(0);
    expect(ctx.issued).toEqual([]);
  });

  it('signs in an existing rider who selects sign up without creating another profile', async () => {
    const ctx = harness();
    const verifiedAt = new Date('2026-10-01T00:00:00.000Z');
    const account = user({
      phoneVerifiedAt: verifiedAt,
      passwordHash: null,
      accountStatus: AccountStatus.ACTIVE,
      whatsappConsentAt: null,
      fullName: 'Tatenda Moyo',
    });
    ctx.users.push(account);
    const profileId = account.riderProfile?.id;

    await expect(ctx.service.startRegistration(AuthSubjectRole.RIDER, riderBody(), '203.0.113.10'))
      .resolves.toEqual({ status: 'pending' });
    expect(ctx.sent).toEqual([PHONE]);
    const tokens = await ctx.service.verifyRegistration(AuthSubjectRole.RIDER, { phone: PHONE, code: CODE });
    expect(tokens).toMatchObject({ accessToken: 'access', refreshToken: 'refresh' });
    expect(ctx.users).toHaveLength(1);
    expect(ctx.users[0]?.riderProfile?.id).toBe(profileId);
    expect(ctx.users[0]?.riderProfile?.approvalStatus).toBe(RiderApprovalStatus.PENDING);
    expect(ctx.users[0]?.fullName).toBe('Tatenda Moyo');
    expect(ctx.users[0]?.phoneVerifiedAt).toEqual(verifiedAt);
    expect(ctx.users[0]?.accountStatus).toBe(AccountStatus.ACTIVE);
    expect(ctx.wallets).toHaveLength(0);
    expect(ctx.issued).toEqual([account.id]);
  });

  it('rate limits resend and still lets a later resend through', async () => {
    const ctx = harness();
    await ctx.service.startRegistration(AuthSubjectRole.CUSTOMER, customerBody(), '203.0.113.11');
    await expect(ctx.service.resendRegistration(AuthSubjectRole.CUSTOMER, { phone: PHONE }, '203.0.113.11'))
      .rejects.toBeInstanceOf(TooManyRequestsException);
    expect(ctx.sent).toHaveLength(1);

    ctx.now.setTime(NOW.getTime() + 61_000);
    await expect(ctx.service.resendRegistration(AuthSubjectRole.CUSTOMER, { phone: PHONE }, '203.0.113.11'))
      .resolves.toEqual({ status: 'pending' });
    expect(ctx.sent).toEqual([PHONE, PHONE]);
    expect(ctx.challenges.filter((challenge) => challenge.status === AuthChallengeStatus.PENDING)).toHaveLength(1);
  });

  it('uses a five-minute challenge for the local mock and keeps the code out of the response', async () => {
    const previousNodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'development';
    process.env.DEV_OTP_ENABLED = 'true';
    try {
      const ctx = harness();
      delete process.env.WHATSAPP_VERIFICATION_ENABLED;
      delete process.env.WHATSAPP_VERIFICATION_PROVIDER;
      delete process.env.WHATSAPP_VERIFICATION_SERVICE_SID;
      delete process.env.WHATSAPP_VERIFICATION_SENDER;
      const started = await ctx.service.startRegistration(AuthSubjectRole.CUSTOMER, customerBody(), '203.0.113.41');
      expect(started).toEqual({ status: 'pending' });
      expect(JSON.stringify(started)).not.toContain(CODE);
      expect(ctx.challenges[0]?.expiresAt.getTime()).toBe(NOW.getTime() + DEV_OTP_TTL_MS);
      expect(ctx.challenges[0]).not.toHaveProperty('code');
    } finally {
      if (previousNodeEnv === undefined) {
        delete process.env.NODE_ENV;
      } else {
        process.env.NODE_ENV = previousNodeEnv;
      }
      delete process.env.DEV_OTP_ENABLED;
    }
  });

  it('keeps a ten-minute Twilio challenge and stores no code hash', async () => {
    const ctx = harness();
    await ctx.service.startRegistration(AuthSubjectRole.CUSTOMER, customerBody(), '203.0.113.50');
    expect(ctx.challenges[0]?.expiresAt.getTime()).toBe(NOW.getTime() + OTP_CHALLENGE_TTL_MS);
    expect(ctx.challenges[0]?.codeHash).toBeNull();
  });

  it('registers and signs in through Infobip with a five-minute hashed code', async () => {
    const previous = infobipEnv();
    try {
      const ctx = infobipHarness();
      const registered = await ctx.service.startRegistration(AuthSubjectRole.CUSTOMER, customerBody(), '203.0.113.51');
      expect(registered).toEqual({ status: 'pending' });
      expect(JSON.stringify(registered)).not.toContain(ctx.plainCode);
      expect(ctx.challenges[0]?.expiresAt.getTime()).toBe(NOW.getTime() + INFOBIP_OTP_TTL_MS);
      expect(ctx.challenges[0]?.codeHash).toMatch(/^[a-f0-9]{64}$/);
      expect(ctx.challenges[0]?.codeHash).not.toBe(ctx.plainCode);
      ctx.now.setTime(NOW.getTime() + 61_000);
      await ctx.service.resendRegistration(AuthSubjectRole.CUSTOMER, { phone: PHONE }, '203.0.113.51');
      const pending = ctx.challenges.filter((challenge) => challenge.status === AuthChallengeStatus.PENDING);
      expect(pending).toHaveLength(1);
      expect(pending[0]?.expiresAt.getTime()).toBe(ctx.now.getTime() + INFOBIP_OTP_TTL_MS);
      const tokens = asSession(await ctx.service.verifyRegistration(AuthSubjectRole.CUSTOMER, { phone: PHONE, code: ctx.plainCode }));
      expect(tokens.accessToken).toBe('access');
      expect(ctx.issued).toHaveLength(1);
      expect(ctx.users[0]?.phoneVerifiedAt).toEqual(ctx.now);
      expect(ctx.users[0]?.accountStatus).toBe(AccountStatus.ACTIVE);

      ctx.now.setTime(ctx.now.getTime() + 61_000);
      const login = await ctx.service.startLogin(AuthSubjectRole.CUSTOMER, { phone: PHONE, whatsappConsent: true }, '203.0.113.52');
      expect(login).toEqual({ status: 'pending' });
      const signedIn = asSession(await ctx.service.verifyLogin(AuthSubjectRole.CUSTOMER, { phone: PHONE, code: ctx.plainCode }));
      expect(signedIn.refreshToken).toBe('refresh');
      expect(ctx.issued).toHaveLength(2);
    } finally {
      restoreEnv(previous);
    }
  });

  it('rejects a reused, wrong, expired, or cross-flow Infobip code and then locks', async () => {
    const previous = infobipEnv();
    try {
      const ctx = infobipHarness();
      await ctx.service.startRegistration(AuthSubjectRole.RIDER, riderBody(), '203.0.113.53');
      const registrationHash = ctx.challenges[0]?.codeHash ?? '';
      expect(verifyInfobipOtp(INFOBIP_SECRET, {
        challengeId: ctx.challenges[0]!.id,
        phone: PHONE,
        purpose: AuthPurpose.LOGIN,
        code: ctx.plainCode,
      }, registrationHash)).toBe(false);
      for (let attempt = 0; attempt < OTP_MAX_CHECK_ATTEMPTS; attempt += 1) {
        await expect(ctx.service.verifyRegistration(AuthSubjectRole.RIDER, { phone: PHONE, code: '000000' }))
          .rejects.toBeInstanceOf(UnauthorizedException);
      }
      await expect(ctx.service.verifyRegistration(AuthSubjectRole.RIDER, { phone: PHONE, code: ctx.plainCode }))
        .rejects.toBeInstanceOf(TooManyRequestsException);
      expect(ctx.users).toHaveLength(0);
      expect(ctx.issued).toEqual([]);

      ctx.challenges[0]!.status = AuthChallengeStatus.PENDING;
      ctx.challenges[0]!.lockedUntil = null;
      ctx.challenges[0]!.checkAttempts = 0;
      ctx.challenges[0]!.expiresAt = new Date(NOW.getTime() - 1_000);
      await expect(ctx.service.verifyRegistration(AuthSubjectRole.RIDER, { phone: PHONE, code: ctx.plainCode }))
        .rejects.toBeInstanceOf(UnauthorizedException);
      expect(ctx.challenges[0]?.status).toBe(AuthChallengeStatus.EXPIRED);
    } finally {
      restoreEnv(previous);
    }
  });

  it('verifies an allowlisted rider locally and every other customer through Infobip', async () => {
    const allowlisted = '+263771111111';
    const customerPhone = '+263772222222';
    const previousNodeEnv = process.env.NODE_ENV;
    const previousDevOtp = process.env.DEV_OTP_ENABLED;
    const previousAllowlist = process.env.DEV_OTP_ALLOWLIST;
    const previous = infobipEnv();
    process.env.NODE_ENV = 'development';
    process.env.DEV_OTP_ENABLED = 'true';
    process.env.DEV_OTP_ALLOWLIST = allowlisted;
    const notices: string[] = [];
    const remotePhones: string[] = [];
    try {
      const local = new DevOtpVerificationProvider({
        concealmentMs: 0,
        now: () => NOW,
        pause: () => Promise.resolve(),
      });
      local.bindNotice((line) => {
        notices.push(line);
      });
      const remote: PhoneVerificationProvider = {
        async send(phone) {
          remotePhones.push(phone);
          return { sid: 'IB' };
        },
        async check() {
          return true;
        },
      };
      const router = selectPhoneVerificationProvider(process.env, remote, local, remote);
      const ctx = harness(router);
      process.env.WHATSAPP_VERIFICATION_PROVIDER = 'infobip';

      const riderStarted = await ctx.service.startRegistration(AuthSubjectRole.RIDER, { ...riderBody(), phone: allowlisted }, '203.0.113.80');
      const code = notices.join('\n').match(/Code: (\d{6})/)?.[1] ?? '';
      expect(riderStarted).toEqual({ status: 'pending' });
      expect(JSON.stringify(riderStarted)).not.toContain(code);
      expect(code).toMatch(/^\d{6}$/);
      expect(remotePhones).toEqual([]);
      expect(ctx.challenges[0]?.expiresAt.getTime()).toBe(NOW.getTime() + INFOBIP_OTP_TTL_MS);
      const proof = await ctx.service.verifyRegistration(AuthSubjectRole.RIDER, { phone: allowlisted, code });
      expect(proof).toMatchObject({ status: 'verified' });
      expect(JSON.stringify(proof)).not.toContain(code);

      const customerStarted = await ctx.service.startRegistration(AuthSubjectRole.CUSTOMER, { ...customerBody(), phone: customerPhone }, '203.0.113.81');
      expect(customerStarted).toEqual({ status: 'pending' });
      expect(remotePhones).toEqual([customerPhone]);
      expect(notices.join('\n')).not.toContain(customerPhone);
      const tokens = asSession(await ctx.service.verifyRegistration(AuthSubjectRole.CUSTOMER, { phone: customerPhone, code: '654321' }));
      expect(tokens.accessToken).toBe('access');
      expect(tokens.refreshToken).toBe('refresh');
    } finally {
      restoreEnv(previous);
      if (previousNodeEnv === undefined) {
        delete process.env.NODE_ENV;
      } else {
        process.env.NODE_ENV = previousNodeEnv;
      }
      if (previousDevOtp === undefined) {
        delete process.env.DEV_OTP_ENABLED;
      } else {
        process.env.DEV_OTP_ENABLED = previousDevOtp;
      }
      if (previousAllowlist === undefined) {
        delete process.env.DEV_OTP_ALLOWLIST;
      } else {
        process.env.DEV_OTP_ALLOWLIST = previousAllowlist;
      }
    }
  });

  it('lets only one of two simultaneous Infobip verifications create a session', async () => {
    const previous = infobipEnv();
    try {
      const ctx = infobipHarness();
      await ctx.service.startRegistration(AuthSubjectRole.RIDER, riderBody(), '203.0.113.54');
      const results = await Promise.allSettled([
        ctx.service.verifyRegistration(AuthSubjectRole.RIDER, { phone: PHONE, code: ctx.plainCode }),
        ctx.service.verifyRegistration(AuthSubjectRole.RIDER, { phone: PHONE, code: ctx.plainCode }),
      ]);
      const accepted = results.filter((result) => result.status === 'fulfilled');
      expect(accepted).toHaveLength(1);
      expect(ctx.issued).toHaveLength(0);
      expect(ctx.users).toHaveLength(0);
      expect(ctx.challenges.filter((challenge) => challenge.status === AuthChallengeStatus.VERIFIED)).toHaveLength(1);
      const proof = accepted[0]?.status === 'fulfilled' ? accepted[0].value : null;
      const completed = await ctx.service.completeRiderRegistration({
        registrationToken: registrationToken(proof),
        fullName: 'Tatenda Moyo',
        address: '12 Samora Machel Avenue',
      });
      expect(completed.accessToken).toBe('access');
      expect(ctx.users).toHaveLength(1);
      expect(ctx.users[0]?.riderProfile?.approvalStatus).toBe(RiderApprovalStatus.PENDING);
      expect(ctx.issued).toHaveLength(1);
      await expect(ctx.service.completeRiderRegistration({
        registrationToken: registrationToken(proof),
        fullName: 'Tatenda Moyo',
        address: '12 Samora Machel Avenue',
      })).rejects.toBeInstanceOf(UnauthorizedException);
      expect(ctx.users).toHaveLength(1);
      expect(ctx.issued).toHaveLength(1);
    } finally {
      restoreEnv(previous);
    }
  });

  it('does not verify the phone when Infobip rejects the message', async () => {
    const previous = infobipEnv();
    try {
      const ctx = infobipHarness(true);
      const failure = await expectFailure(ctx.service.startRegistration(AuthSubjectRole.CUSTOMER, customerBody(), '203.0.113.55'));
      expect(failure).toBeInstanceOf(ServiceUnavailableException);
      expect(failure.message).not.toMatch(/\d{6}/);
      expect(failure.message).not.toContain(INFOBIP_SECRET);
      expect(ctx.challenges[0]?.status).toBe(AuthChallengeStatus.SUPERSEDED);
      expect(ctx.challenges[0]?.codeHash).toBeNull();
      expect(ctx.users[0]?.phoneVerifiedAt).toBeNull();
    } finally {
      restoreEnv(previous);
    }
  });

  it('stops an address after the hourly verification limit', async () => {
    const ctx = harness();
    for (let index = 0; index < 20; index += 1) {
      const phone = `+26377${String(index).padStart(7, '0')}`;
      await ctx.service.startRegistration(AuthSubjectRole.RIDER, { ...riderBody(), phone }, '203.0.113.40');
    }
    await expect(ctx.service.startRegistration(
      AuthSubjectRole.RIDER,
      { ...riderBody(), phone: '+263770000020' },
      '203.0.113.40',
    )).rejects.toBeInstanceOf(TooManyRequestsException);
    expect(ctx.sent).toHaveLength(20);
  });

  it('lets a customer become a rider without changing the customer identity', async () => {
    const ctx = harness();
    const account = user({
      role: UserRole.CUSTOMER,
      fullName: 'Rudo Ncube',
      accountStatus: AccountStatus.ACTIVE,
      phoneVerifiedAt: NOW,
      whatsappConsentAt: NOW,
      riderProfile: null,
      customerAccount: { id: 'customer-1' },
    });
    ctx.users.push(account);
    await ctx.service.startLogin(AuthSubjectRole.RIDER, { phone: PHONE, whatsappConsent: true }, '203.0.113.60');
    const proof = await ctx.service.verifyLogin(AuthSubjectRole.RIDER, { phone: PHONE, code: CODE });
    expect(proof).toMatchObject({
      status: 'verified',
      fullName: 'Rudo Ncube',
      readOnly: ['fullName'],
    });
    expect(proof).not.toHaveProperty('accessToken');
    expect(ctx.issued).toEqual([]);

    const tokens = await ctx.service.completeRiderRegistration({
      registrationToken: registrationToken(proof),
      fullName: 'Different Name',
      address: '9 Rezende Street',
    });
    expect(tokens).toMatchObject({ accessToken: 'access' });
    expect(ctx.users).toHaveLength(1);
    expect(ctx.users[0]).toMatchObject({
      role: UserRole.CUSTOMER,
      fullName: 'Rudo Ncube',
      accountStatus: AccountStatus.ACTIVE,
      phoneVerifiedAt: NOW,
      customerAccount: { id: 'customer-1' },
    });
    expect(ctx.users[0]?.riderProfile).toMatchObject({
      approvalStatus: RiderApprovalStatus.PENDING,
      address: '9 Rezende Street',
    });
    expect(ctx.wallets).toHaveLength(2);

    ctx.now.setTime(NOW.getTime() + 61_000);
    await expect(ctx.service.startLogin(AuthSubjectRole.CUSTOMER, { phone: PHONE, whatsappConsent: true }, '203.0.113.61'))
      .resolves.toEqual({ status: 'pending' });
  });

  it('signs in a customer-role user who already has a rider profile', async () => {
    const ctx = harness();
    const account = user({
      role: UserRole.CUSTOMER,
      accountStatus: AccountStatus.ACTIVE,
      phoneVerifiedAt: NOW,
      whatsappConsentAt: NOW,
      customerAccount: { id: 'customer-1' },
    });
    ctx.users.push(account);
    const profileId = account.riderProfile?.id;
    await ctx.service.startLogin(AuthSubjectRole.RIDER, { phone: PHONE, whatsappConsent: true }, '203.0.113.62');
    const tokens = await ctx.service.verifyLogin(AuthSubjectRole.RIDER, { phone: PHONE, code: CODE });
    expect(tokens).toMatchObject({ accessToken: 'access', refreshToken: 'refresh' });
    expect(ctx.users).toHaveLength(1);
    expect(ctx.users[0]?.role).toBe(UserRole.CUSTOMER);
    expect(ctx.users[0]?.riderProfile?.id).toBe(profileId);
    expect(ctx.users[0]?.riderProfile?.approvalStatus).toBe(RiderApprovalStatus.PENDING);
    expect(ctx.issued).toEqual([account.id]);
  });

  it('refuses a suspended account after the code without a session or profile details', async () => {
    const ctx = harness();
    ctx.users.push(user({
      fullName: 'Private Name',
      accountStatus: AccountStatus.SUSPENDED,
      phoneVerifiedAt: NOW,
      whatsappConsentAt: NOW,
    }));
    await ctx.service.startLogin(AuthSubjectRole.RIDER, { phone: PHONE, whatsappConsent: true }, '203.0.113.63');
    const failure = await expectFailure(ctx.service.verifyLogin(AuthSubjectRole.RIDER, { phone: PHONE, code: CODE }));
    expect(failure).toBeInstanceOf(UnauthorizedException);
    expect(failure.message).toBe('Authentication failed');
    expect(failure.message).not.toContain('Private');
    expect(failure.message).not.toContain('SUSPENDED');
    expect(ctx.issued).toEqual([]);
    expect(ctx.wallets).toHaveLength(0);
    await expect(ctx.service.completeRiderRegistration({
      registrationToken: 'not-a-registration-proof-token',
      fullName: 'Private Name',
      address: '1 First Street',
    })).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('rejects an invalid, customer, expired, or replayed rider registration proof', async () => {
    const ctx = harness();
    await ctx.service.startRegistration(AuthSubjectRole.RIDER, { phone: PHONE, whatsappConsent: true }, '203.0.113.64');
    const proof = await ctx.service.verifyRegistration(AuthSubjectRole.RIDER, { phone: PHONE, code: CODE });
    const token = registrationToken(proof);
    const { signRegistrationProof } = await import('./registration-proof.js');
    const customerProof = signRegistrationProof(ctx.challenges[0]!.id, PHONE, NOW);
    await expect(ctx.service.completeRiderRegistration({
      registrationToken: customerProof,
      fullName: 'Tatenda Moyo',
      address: '12 Samora Machel Avenue',
    })).rejects.toBeInstanceOf(UnauthorizedException);
    await expect(ctx.service.completeRiderRegistration({
      registrationToken: 'not-a-registration-proof',
      fullName: 'Tatenda Moyo',
      address: '12 Samora Machel Avenue',
    })).rejects.toBeInstanceOf(UnauthorizedException);

    const expired = signRegistrationProof(ctx.challenges[0]!.id, PHONE, new Date(NOW.getTime() - 16 * 60_000), 'rider-registration');
    await expect(ctx.service.completeRiderRegistration({
      registrationToken: expired,
      fullName: 'Tatenda Moyo',
      address: '12 Samora Machel Avenue',
    })).rejects.toBeInstanceOf(UnauthorizedException);
    expect(ctx.users).toHaveLength(0);

    await ctx.service.completeRiderRegistration({
      registrationToken: token,
      fullName: 'Tatenda Moyo',
      address: '12 Samora Machel Avenue',
    });
    await expect(ctx.service.completeRiderRegistration({
      registrationToken: token,
      fullName: 'Tatenda Moyo',
      address: '12 Samora Machel Avenue',
    })).rejects.toBeInstanceOf(UnauthorizedException);
    expect(ctx.users).toHaveLength(1);
    expect(ctx.wallets).toHaveLength(2);
    expect(ctx.issued).toHaveLength(1);
  });

  it('keeps the registration proof when profile setup rolls back and allows one retry', async () => {
    const ctx = harness();
    await ctx.service.startRegistration(AuthSubjectRole.RIDER, { phone: PHONE, whatsappConsent: true }, '203.0.113.66');
    const proof = await ctx.service.verifyRegistration(AuthSubjectRole.RIDER, { phone: PHONE, code: CODE });
    const body = {
      registrationToken: registrationToken(proof),
      fullName: 'Tatenda Moyo',
      address: '12 Samora Machel Avenue',
    };
    ctx.failNextWallet();
    await expect(ctx.service.completeRiderRegistration(body)).rejects.toBeInstanceOf(UnauthorizedException);
    expect(ctx.users).toHaveLength(0);
    expect(ctx.wallets).toHaveLength(0);
    expect(ctx.issued).toHaveLength(0);
    expect(ctx.challenges[0]?.status).toBe(AuthChallengeStatus.VERIFIED);

    const tokens = await ctx.service.completeRiderRegistration(body);
    expect(tokens.accessToken).toBe('access');
    expect(ctx.users).toHaveLength(1);
    expect(ctx.wallets).toHaveLength(2);
    expect(ctx.issued).toHaveLength(1);
    expect(ctx.challenges[0]?.status).toBe(AuthChallengeStatus.SUPERSEDED);
    expect(ctx.users[0]?.phone).toBe(PHONE);
    expect(ctx.users[0]?.riderProfile?.approvalStatus).toBe(RiderApprovalStatus.PENDING);

    await expect(ctx.service.completeRiderRegistration({ ...body })).rejects.toBeInstanceOf(UnauthorizedException);
    expect(ctx.users).toHaveLength(1);
    expect(ctx.wallets).toHaveLength(2);
    expect(ctx.issued).toHaveLength(1);
  });

  it('lets only one of two simultaneous profile completions create a rider', async () => {
    const ctx = harness();
    await ctx.service.startRegistration(AuthSubjectRole.RIDER, { phone: PHONE, whatsappConsent: true }, '203.0.113.65');
    const proof = await ctx.service.verifyRegistration(AuthSubjectRole.RIDER, { phone: PHONE, code: CODE });
    const body = {
      registrationToken: registrationToken(proof),
      fullName: 'Tatenda Moyo',
      address: '12 Samora Machel Avenue',
    };
    const results = await Promise.allSettled([
      ctx.service.completeRiderRegistration(body),
      ctx.service.completeRiderRegistration({ ...body }),
    ]);
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(ctx.users).toHaveLength(1);
    expect(ctx.wallets).toHaveLength(2);
    expect(ctx.issued).toHaveLength(1);
    expect(ctx.users[0]?.riderProfile?.approvalStatus).toBe(RiderApprovalStatus.PENDING);
  });

  it('does not issue a fixed code when the switch is enabled in production', async () => {
    const ctx = harness();
    process.env.PRIVATE_TEST_AUTH_ENABLED = 'true';
    process.env.RIDERS_DEPLOY_ENV = 'production';
    process.env.RAILWAY_ENVIRONMENT_NAME = 'production';
    process.env.PRIVATE_TEST_AUTH_PHONE = PHONE;
    process.env.PRIVATE_TEST_AUTH_CODE = PRIVATE_TEST_CODE;
    await expect(ctx.service.startRegistration(AuthSubjectRole.CUSTOMER, customerBody(), '203.0.113.79'))
      .resolves.toEqual({ status: 'pending' });
    expect(ctx.sent).toEqual([PHONE]);
    expect(ctx.users[0]?.privateTestAccount).toBe(false);
    await expect(ctx.service.verifyRegistration(AuthSubjectRole.CUSTOMER, { phone: PHONE, code: '000000' }))
      .rejects.toBeInstanceOf(UnauthorizedException);
    await expect(ctx.service.verifyRegistration(AuthSubjectRole.CUSTOMER, { phone: PHONE, code: PRIVATE_TEST_CODE }))
      .rejects.toBeInstanceOf(UnauthorizedException);
    expect(ctx.users[0]?.phoneVerifiedAt).toBeNull();
    expect(ctx.issued).toEqual([]);
  });

  it('registers a new customer with the development code and does not call the provider', async () => {
    const ctx = harness();
    authorizePrivateTest();
    await expect(ctx.service.startRegistration(AuthSubjectRole.CUSTOMER, customerBody(), '203.0.113.80'))
      .resolves.toEqual({ status: 'pending' });
    expect(ctx.sent).toEqual([]);
    expect(ctx.checks).toEqual([]);
    expect(ctx.users[0]).toMatchObject({
      phone: PHONE,
      accountStatus: AccountStatus.PENDING,
      phoneVerifiedAt: null,
      privateTestAccount: true,
    });
    expect(ctx.challenges[0]?.twilioSid?.startsWith('private-test-auth:')).toBe(true);
    expect(JSON.stringify(ctx.challenges[0])).not.toContain('000000');

    const tokens = await ctx.service.verifyRegistration(AuthSubjectRole.CUSTOMER, { phone: PHONE, code: PRIVATE_TEST_CODE });
    expect(tokens).toMatchObject({ accessToken: 'access', refreshToken: 'refresh' });
    expect(ctx.checks).toEqual([]);
    expect(ctx.sent).toEqual([]);
    expect(ctx.users[0]).toMatchObject({
      accountStatus: AccountStatus.ACTIVE,
      phoneVerifiedAt: NOW,
      privateTestAccount: true,
    });
    expect(ctx.issued).toEqual([ctx.users[0]?.id]);
  });

  it('registers a new rider with the shared test code and keeps approval pending', async () => {
    const ctx = harness();
    authorizePrivateTest();
    await expect(ctx.service.startRegistration(AuthSubjectRole.RIDER, { phone: PHONE, whatsappConsent: true }, '203.0.113.81'))
      .resolves.toEqual({ status: 'pending' });
    expect(ctx.users).toHaveLength(0);
    expect(ctx.sent).toEqual([]);
    const proof = await ctx.service.verifyRegistration(AuthSubjectRole.RIDER, { phone: PHONE, code: PRIVATE_TEST_CODE });
    expect(proof).toMatchObject({ status: 'verified' });
    expect(proof).not.toHaveProperty('accessToken');
    expect(ctx.checks).toEqual([]);

    const tokens = await ctx.service.completeRiderRegistration({
      registrationToken: registrationToken(proof),
      fullName: 'Tatenda Moyo',
      address: '12 Samora Machel Avenue',
    });
    expect(tokens).toMatchObject({ accessToken: 'access', refreshToken: 'refresh' });
    expect(ctx.users[0]).toMatchObject({
      phone: PHONE,
      role: UserRole.RIDER,
      accountStatus: AccountStatus.ACTIVE,
      privateTestAccount: true,
    });
    expect(ctx.users[0]?.riderProfile?.approvalStatus).toBe(RiderApprovalStatus.PENDING);
    expect(ctx.wallets).toHaveLength(2);
    expect(ctx.issued).toEqual([ctx.users[0]?.id]);
  });

  it('signs the same test customer in again without calling the provider', async () => {
    const ctx = harness();
    authorizePrivateTest();
    const account = user({
      role: UserRole.CUSTOMER,
      accountStatus: AccountStatus.ACTIVE,
      phoneVerifiedAt: NOW,
      whatsappConsentAt: NOW,
      privateTestAccount: true,
      customerAccount: { id: 'test-customer' },
      riderProfile: null,
    });
    ctx.users.push(account);
    await expect(ctx.service.startLogin(AuthSubjectRole.CUSTOMER, { phone: PHONE, whatsappConsent: true }, '203.0.113.82'))
      .resolves.toEqual({ status: 'pending' });
    const tokens = await ctx.service.verifyLogin(AuthSubjectRole.CUSTOMER, { phone: PHONE, code: PRIVATE_TEST_CODE });
    expect(tokens).toMatchObject({ accessToken: 'access', refreshToken: 'refresh' });
    expect(ctx.sent).toEqual([]);
    expect(ctx.checks).toEqual([]);
    expect(ctx.issued).toEqual([account.id]);
    expect(ctx.users).toHaveLength(1);
    expect(ctx.users[0]?.privateTestAccount).toBe(true);
  });

  it('rejects the shared test code for an existing verified account', async () => {
    const ctx = harness();
    authorizePrivateTest();
    const verifiedAt = new Date('2026-10-01T00:00:00.000Z');
    const account = user({
      role: UserRole.CUSTOMER,
      accountStatus: AccountStatus.ACTIVE,
      phoneVerifiedAt: verifiedAt,
      whatsappConsentAt: NOW,
      privateTestAccount: false,
      customerAccount: { id: 'real-customer' },
      riderProfile: null,
    });
    ctx.users.push(account);
    await expect(ctx.service.startLogin(AuthSubjectRole.CUSTOMER, { phone: PHONE, whatsappConsent: true }, '203.0.113.83'))
      .resolves.toEqual({ status: 'pending' });
    expect(ctx.sent).toEqual([PHONE]);
    await expect(ctx.service.verifyLogin(AuthSubjectRole.CUSTOMER, { phone: PHONE, code: '000000' }))
      .rejects.toBeInstanceOf(UnauthorizedException);
    expect(ctx.checks).toEqual(['000000']);
    expect(ctx.issued).toEqual([]);
    expect(ctx.users[0]).toMatchObject({
      id: account.id,
      privateTestAccount: false,
      phoneVerifiedAt: verifiedAt,
      accountStatus: AccountStatus.ACTIVE,
    });
    await expect(ctx.service.startRegistration(AuthSubjectRole.CUSTOMER, customerBody(), '203.0.113.84'))
      .rejects.toBeInstanceOf(TooManyRequestsException);
    expect(ctx.users[0]?.privateTestAccount).toBe(false);
  });

  it('does not let the shared test code finish a real pending registration', async () => {
    const ctx = harness();
    authorizePrivateTest();
    ctx.users.push(user({
      role: UserRole.CUSTOMER,
      accountStatus: AccountStatus.PENDING,
      phoneVerifiedAt: null,
      whatsappConsentAt: NOW,
      privateTestAccount: false,
      customerAccount: { id: 'pending-customer' },
      riderProfile: null,
    }));
    await expect(ctx.service.startRegistration(AuthSubjectRole.CUSTOMER, customerBody(), '203.0.113.85'))
      .resolves.toEqual({ status: 'pending' });
    expect(ctx.sent).toEqual([PHONE]);
    await expect(ctx.service.verifyRegistration(AuthSubjectRole.CUSTOMER, { phone: PHONE, code: '000000' }))
      .rejects.toBeInstanceOf(UnauthorizedException);
    expect(ctx.users[0]).toMatchObject({
      accountStatus: AccountStatus.PENDING,
      phoneVerifiedAt: null,
      privateTestAccount: false,
    });
    expect(ctx.issued).toEqual([]);
  });

  it('rejects a wrong test code and keeps the original challenge', async () => {
    const ctx = harness();
    authorizePrivateTest();
    await ctx.service.startRegistration(AuthSubjectRole.CUSTOMER, customerBody(), '203.0.113.86');
    const sid = ctx.challenges[0]?.twilioSid;
    await expect(ctx.service.verifyRegistration(AuthSubjectRole.CUSTOMER, { phone: PHONE, code: '111111' }))
      .rejects.toBeInstanceOf(UnauthorizedException);
    expect(ctx.checks).toEqual([]);
    expect(ctx.challenges[0]).toMatchObject({ twilioSid: sid, checkAttempts: 1, status: AuthChallengeStatus.PENDING });
    expect(ctx.users[0]?.phoneVerifiedAt).toBeNull();
    expect(ctx.issued).toEqual([]);
  });

  it('uses the normal provider when private test authentication is disabled', async () => {
    const ctx = harness();
    delete process.env.PRIVATE_TEST_AUTH_ENABLED;
    const account = user({
      role: UserRole.CUSTOMER,
      accountStatus: AccountStatus.ACTIVE,
      phoneVerifiedAt: NOW,
      whatsappConsentAt: NOW,
      privateTestAccount: true,
      customerAccount: { id: 'test-customer' },
      riderProfile: null,
    });
    ctx.users.push(account);
    await ctx.service.startLogin(AuthSubjectRole.CUSTOMER, { phone: PHONE, whatsappConsent: true }, '203.0.113.87');
    expect(ctx.sent).toEqual([PHONE]);
    expect(ctx.challenges[0]?.twilioSid?.startsWith('private-test-auth:')).toBe(false);
    await expect(ctx.service.verifyLogin(AuthSubjectRole.CUSTOMER, { phone: PHONE, code: '000000' }))
      .rejects.toBeInstanceOf(UnauthorizedException);
    expect(ctx.checks).toEqual(['000000']);
    const tokens = await ctx.service.verifyLogin(AuthSubjectRole.CUSTOMER, { phone: PHONE, code: CODE });
    expect(tokens).toMatchObject({ refreshToken: 'refresh' });
    expect(ctx.users[0]?.privateTestAccount).toBe(true);
    expect(ctx.issued).toEqual([account.id]);
  });

  it('rejects a test challenge after the switch is turned off', async () => {
    const ctx = harness();
    authorizePrivateTest();
    await ctx.service.startRegistration(AuthSubjectRole.RIDER, { phone: PHONE, whatsappConsent: true }, '203.0.113.88');
    expect(ctx.sent).toEqual([]);
    delete process.env.PRIVATE_TEST_AUTH_ENABLED;
    await expect(ctx.service.verifyRegistration(AuthSubjectRole.RIDER, { phone: PHONE, code: PRIVATE_TEST_CODE }))
      .rejects.toBeInstanceOf(UnauthorizedException);
    expect(ctx.checks).toEqual([]);
    expect(ctx.users).toHaveLength(0);
    expect(ctx.issued).toEqual([]);
  });

  it('keeps the phone and address rate limits for test codes', async () => {
    const ctx = harness();
    authorizePrivateTest();
    await ctx.service.startRegistration(AuthSubjectRole.CUSTOMER, customerBody(), '203.0.113.89');
    await expect(ctx.service.resendRegistration(AuthSubjectRole.CUSTOMER, { phone: PHONE }, '203.0.113.89'))
      .rejects.toBeInstanceOf(TooManyRequestsException);
    for (let attempt = 0; attempt < 4; attempt += 1) {
      ctx.now.setTime(ctx.now.getTime() + 61_000);
      await ctx.service.resendRegistration(AuthSubjectRole.CUSTOMER, { phone: PHONE }, '203.0.113.89');
    }
    ctx.now.setTime(ctx.now.getTime() + 61_000);
    await expect(ctx.service.resendRegistration(AuthSubjectRole.CUSTOMER, { phone: PHONE }, '203.0.113.89'))
      .rejects.toBeInstanceOf(TooManyRequestsException);
    expect(ctx.sent).toEqual([]);
    expect(ctx.challenges.filter((challenge) => challenge.twilioSid !== null)).toHaveLength(5);
  });

  it('locks a test challenge after repeated wrong codes', async () => {
    const ctx = harness();
    authorizePrivateTest();
    await ctx.service.startRegistration(AuthSubjectRole.CUSTOMER, customerBody(), '203.0.113.90');
    for (let attempt = 0; attempt < OTP_MAX_CHECK_ATTEMPTS; attempt += 1) {
      await expect(ctx.service.verifyRegistration(AuthSubjectRole.CUSTOMER, { phone: PHONE, code: '111111' }))
        .rejects.toBeInstanceOf(UnauthorizedException);
    }
    await expect(ctx.service.verifyRegistration(AuthSubjectRole.CUSTOMER, { phone: PHONE, code: PRIVATE_TEST_CODE }))
      .rejects.toBeInstanceOf(TooManyRequestsException);
    expect(ctx.users[0]?.phoneVerifiedAt).toBeNull();
    expect(ctx.issued).toEqual([]);
    expect(ctx.checks).toEqual([]);
  });

  it('refuses a suspended test account', async () => {
    const ctx = harness();
    authorizePrivateTest();
    const customer = user({
      role: UserRole.CUSTOMER,
      accountStatus: AccountStatus.SUSPENDED,
      phoneVerifiedAt: NOW,
      whatsappConsentAt: NOW,
      privateTestAccount: true,
      customerAccount: { id: 'suspended-customer' },
      riderProfile: null,
    });
    ctx.users.push(customer);
    await expect(ctx.service.startLogin(AuthSubjectRole.CUSTOMER, { phone: PHONE, whatsappConsent: true }, '203.0.113.91'))
      .resolves.toEqual({ status: 'pending' });
    expect(ctx.sent).toEqual([]);
    expect(ctx.issued).toEqual([]);

    const rider = user({
      id: 'suspended-rider',
      phone: '+263773333333',
      accountStatus: AccountStatus.SUSPENDED,
      phoneVerifiedAt: NOW,
      whatsappConsentAt: NOW,
      privateTestAccount: true,
    });
    ctx.users.push(rider);
    authorizePrivateTest('+263773333333');
    await ctx.service.startLogin(AuthSubjectRole.RIDER, { phone: '+263773333333', whatsappConsent: true }, '203.0.113.92');
    expect(ctx.sent).toEqual([]);
    await expect(ctx.service.verifyLogin(AuthSubjectRole.RIDER, { phone: '+263773333333', code: PRIVATE_TEST_CODE }))
      .rejects.toBeInstanceOf(UnauthorizedException);
    expect(ctx.issued).toEqual([]);
    expect(rider.privateTestAccount).toBe(true);
    expect(rider.accountStatus).toBe(AccountStatus.SUSPENDED);
  });

  it('does not authorize a different phone with the development code', async () => {
    const ctx = harness();
    authorizePrivateTest();
    const other = '+263772222222';
    await ctx.service.startRegistration(AuthSubjectRole.CUSTOMER, customerBody(), '203.0.113.93');
    await ctx.service.verifyRegistration(AuthSubjectRole.CUSTOMER, { phone: PHONE, code: PRIVATE_TEST_CODE });
    ctx.now.setTime(ctx.now.getTime() + 61_000);
    await ctx.service.startRegistration(AuthSubjectRole.CUSTOMER, { ...customerBody(), phone: other }, '203.0.113.94');
    expect(ctx.sent).toEqual([other]);
    expect(ctx.users.find((row) => row.phone === other)?.privateTestAccount).toBe(false);
    await expect(ctx.service.verifyRegistration(AuthSubjectRole.CUSTOMER, { phone: other, code: PRIVATE_TEST_CODE }))
      .rejects.toBeInstanceOf(UnauthorizedException);
    await expect(ctx.service.verifyRegistration(AuthSubjectRole.CUSTOMER, { phone: other, code: '000000' }))
      .rejects.toBeInstanceOf(UnauthorizedException);
    expect(ctx.issued).toEqual([ctx.users.find((row) => row.phone === PHONE)?.id]);
  });

  it('adds the test-account column without changing existing rows', () => {
    const sql = readFileSync('prisma/migrations/20261031203000_private_test_accounts/migration.sql', 'utf8');
    expect(sql).toContain('ADD COLUMN "private_test_account" BOOLEAN NOT NULL DEFAULT false');
    expect(sql).not.toMatch(/\b(DROP|UPDATE|DELETE)\b/);
    const infobip = readFileSync('src/auth/infobip-whatsapp.ts', 'utf8');
    const infobipOtp = readFileSync('src/auth/infobip-otp.ts', 'utf8');
    const devOtp = readFileSync('src/auth/dev-otp.ts', 'utf8');
    expect(infobip).not.toContain('private-test-auth');
    expect(infobipOtp).not.toContain('PRIVATE_TEST_AUTH');
    expect(devOtp).not.toContain('PRIVATE_TEST_AUTH');
  });

  it('verifies a new customer phone before collecting personal details', async () => {
    const ctx = harness();
    authorizePrivateTest();
    delete process.env.WHATSAPP_VERIFICATION_ENABLED;
    delete process.env.WHATSAPP_VERIFICATION_PROVIDER;
    await expect(ctx.service.startRegistration(AuthSubjectRole.CUSTOMER, { phone: PHONE, whatsappConsent: true }, '203.0.113.95'))
      .resolves.toEqual({ status: 'pending' });
    expect(ctx.users).toHaveLength(0);
    expect(ctx.sent).toEqual([]);
    const proof = await ctx.service.verifyRegistration(AuthSubjectRole.CUSTOMER, { phone: PHONE, code: PRIVATE_TEST_CODE });
    expect(proof).toMatchObject({ status: 'verified' });
    expect(proof).not.toHaveProperty('accessToken');
    const tokens = await ctx.service.completeCustomerRegistration({
      registrationToken: registrationToken(proof),
      accountKind: 'INDIVIDUAL',
      fullName: 'Rudo Ncube',
      address: '4 Jason Moyo',
    });
    expect(tokens).toMatchObject({ accessToken: 'access' });
    expect(ctx.users).toHaveLength(1);
    expect(ctx.users[0]).toMatchObject({ privateTestAccount: true, phone: PHONE });
    expect(ctx.users[0]?.customerAccount).toBeTruthy();
    expect(ctx.issued).toEqual([ctx.users[0]?.id]);
  });

  it('ignores a registration address and keeps an address already stored on the account', async () => {
    const ctx = harness();
    authorizePrivateTest();
    delete process.env.WHATSAPP_VERIFICATION_ENABLED;
    delete process.env.WHATSAPP_VERIFICATION_PROVIDER;
    await ctx.service.startRegistration(AuthSubjectRole.CUSTOMER, { phone: PHONE, whatsappConsent: true }, '203.0.113.95');
    const proof = await ctx.service.verifyRegistration(AuthSubjectRole.CUSTOMER, { phone: PHONE, code: PRIVATE_TEST_CODE });
    await ctx.service.completeCustomerRegistration({
      registrationToken: registrationToken(proof),
      accountKind: 'INDIVIDUAL',
      fullName: 'Rudo Ncube',
      address: '4 Jason Moyo',
    });
    expect(ctx.users[0]?.customerAccount).toMatchObject({ address: null });

    const kept = harness();
    authorizePrivateTest();
    await kept.service.startRegistration(AuthSubjectRole.CUSTOMER, {
      phone: PHONE,
      accountKind: 'INDIVIDUAL',
      fullName: 'Rudo Ncube',
      address: '4 Jason Moyo',
      whatsappConsent: true,
    }, '203.0.113.95');
    expect(kept.users[0]?.customerAccount).toMatchObject({ address: null });
    const stored = kept.users[0]?.customerAccount;
    if (stored) stored.address = '4 Jason Moyo';
    kept.now.setTime(kept.now.getTime() + 60_000);
    await kept.service.startRegistration(AuthSubjectRole.CUSTOMER, {
      phone: PHONE,
      accountKind: 'INDIVIDUAL',
      fullName: 'Rudo Ncube',
      whatsappConsent: true,
    }, '203.0.113.95');
    expect(kept.users[0]?.customerAccount).toMatchObject({ address: '4 Jason Moyo' });
  });

  it('returns the session again when completion already saved the account and the response was lost', async () => {
    const ctx = harness();
    authorizePrivateTest();
    delete process.env.WHATSAPP_VERIFICATION_ENABLED;
    delete process.env.WHATSAPP_VERIFICATION_PROVIDER;
    await ctx.service.startRegistration(AuthSubjectRole.CUSTOMER, { phone: PHONE, whatsappConsent: true }, '203.0.113.95');
    const proof = await ctx.service.verifyRegistration(AuthSubjectRole.CUSTOMER, { phone: PHONE, code: PRIVATE_TEST_CODE });
    const body = {
      registrationToken: registrationToken(proof),
      accountKind: 'INDIVIDUAL' as const,
      fullName: 'Rudo Ncube',
      address: '4 Jason Moyo',
    };
    await ctx.service.completeCustomerRegistration(body);
    const accountId = ctx.users[0]?.customerAccount?.id;
    const retried = await ctx.service.completeCustomerRegistration(body);
    expect(retried).toMatchObject({ accessToken: 'access' });
    expect(ctx.users).toHaveLength(1);
    expect(ctx.users[0]?.customerAccount?.id).toBe(accountId);
    expect(ctx.issued).toEqual([ctx.users[0]?.id, ctx.users[0]?.id]);
  });

  it('does not renew an expired registration proof after the account was saved', async () => {
    const ctx = harness();
    authorizePrivateTest();
    delete process.env.WHATSAPP_VERIFICATION_ENABLED;
    delete process.env.WHATSAPP_VERIFICATION_PROVIDER;
    await ctx.service.startRegistration(AuthSubjectRole.CUSTOMER, { phone: PHONE, whatsappConsent: true }, '203.0.113.95');
    const proof = await ctx.service.verifyRegistration(AuthSubjectRole.CUSTOMER, { phone: PHONE, code: PRIVATE_TEST_CODE });
    const body = {
      registrationToken: registrationToken(proof),
      accountKind: 'INDIVIDUAL' as const,
      fullName: 'Rudo Ncube',
      address: '4 Jason Moyo',
    };
    await ctx.service.completeCustomerRegistration(body);
    ctx.now.setTime(ctx.now.getTime() + 15 * 60_000 + 6_000);
    await expect(ctx.service.completeCustomerRegistration(body)).rejects.toBeInstanceOf(UnauthorizedException);
    expect(ctx.issued).toHaveLength(1);
    expect(ctx.users).toHaveLength(1);
  });

  it('does not create a customer profile for a consumed proof that never finished registration', async () => {
    const ctx = harness();
    authorizePrivateTest();
    delete process.env.WHATSAPP_VERIFICATION_ENABLED;
    delete process.env.WHATSAPP_VERIFICATION_PROVIDER;
    await ctx.service.startRegistration(AuthSubjectRole.CUSTOMER, { phone: PHONE, whatsappConsent: true }, '203.0.113.95');
    const proof = await ctx.service.verifyRegistration(AuthSubjectRole.CUSTOMER, { phone: PHONE, code: PRIVATE_TEST_CODE });
    ctx.challenges[0]!.status = AuthChallengeStatus.SUPERSEDED;
    await expect(ctx.service.completeCustomerRegistration({
      registrationToken: registrationToken(proof),
      accountKind: 'INDIVIDUAL',
      fullName: 'Rudo Ncube',
      address: '4 Jason Moyo',
    })).rejects.toBeInstanceOf(UnauthorizedException);
    expect(ctx.users).toHaveLength(0);
    expect(ctx.issued).toEqual([]);
  });

  it('signs in an existing customer who starts from create account', async () => {
    const ctx = harness();
    const account = user({
      role: UserRole.CUSTOMER,
      accountStatus: AccountStatus.ACTIVE,
      phoneVerifiedAt: NOW,
      whatsappConsentAt: NOW,
      customerAccount: { id: 'customer-1' },
      riderProfile: null,
    });
    ctx.users.push(account);
    await ctx.service.startRegistration(AuthSubjectRole.CUSTOMER, { phone: PHONE, whatsappConsent: true }, '203.0.113.96');
    const tokens = await ctx.service.verifyRegistration(AuthSubjectRole.CUSTOMER, { phone: PHONE, code: CODE });
    expect(tokens).toMatchObject({ accessToken: 'access' });
    expect(ctx.users).toHaveLength(1);
    expect(ctx.users[0]?.customerAccount?.id).toBe('customer-1');
  });

  it('resumes registration when sign-in verifies a phone with no customer profile', async () => {
    const ctx = harness();
    ctx.users.push(user({
      role: UserRole.CUSTOMER,
      accountStatus: AccountStatus.ACTIVE,
      phoneVerifiedAt: NOW,
      whatsappConsentAt: NOW,
      fullName: 'Rudo Ncube',
      customerAccount: null,
      riderProfile: null,
    }));
    await ctx.service.startLogin(AuthSubjectRole.CUSTOMER, { phone: PHONE, whatsappConsent: true }, '203.0.113.97');
    const proof = await ctx.service.verifyLogin(AuthSubjectRole.CUSTOMER, { phone: PHONE, code: CODE });
    expect(proof).toMatchObject({ status: 'verified', fullName: 'Rudo Ncube' });
    expect(proof).not.toHaveProperty('accessToken');
    expect(ctx.issued).toEqual([]);
    const tokens = await ctx.service.completeCustomerRegistration({
      registrationToken: registrationToken(proof),
      accountKind: 'INDIVIDUAL',
      fullName: 'Rudo Ncube',
      address: '4 Jason Moyo',
    });
    expect(tokens).toMatchObject({ accessToken: 'access' });
    expect(ctx.users).toHaveLength(1);
    expect(ctx.users[0]?.customerAccount).toBeTruthy();
  });

  it('does not grant a session when the customer registration code is rejected', async () => {
    const ctx = harness();
    await ctx.service.startRegistration(AuthSubjectRole.CUSTOMER, { phone: PHONE, whatsappConsent: true }, '203.0.113.98');
    await expect(ctx.service.verifyRegistration(AuthSubjectRole.CUSTOMER, { phone: PHONE, code: '000000' }))
      .rejects.toBeInstanceOf(UnauthorizedException);
    expect(ctx.issued).toEqual([]);
    expect(ctx.users).toHaveLength(0);
  });

  it('keeps Dutch customer login, resend, cooldown and invalid codes independent of membership', async () => {
    const phone = '+31612345678';
    for (const registered of [false, true]) {
      const ctx = harness();
      if (registered) ctx.users.push(user({ phone, role: UserRole.CUSTOMER, phoneVerifiedAt: NOW,
        accountStatus: AccountStatus.ACTIVE, customerAccount: { id: 'existing' }, riderProfile: null }));
      const role = AuthSubjectRole.CUSTOMER;
      const ip = '203.0.113.85';
      await expect(ctx.service.startLogin(role, { phone, whatsappConsent: true }, ip))
        .resolves.toEqual({ status: 'pending' });
      await expect(ctx.service.resendLogin(role, { phone }, ip)).rejects.toBeInstanceOf(TooManyRequestsException);
      ctx.now.setTime(NOW.getTime() + 61_000);
      await expect(ctx.service.resendLogin(role, { phone }, ip)).resolves.toEqual({ status: 'pending' });
      expect(ctx.sent).toEqual([phone, phone]);
      await expect(ctx.service.verifyLogin(role, { phone, code: '000000' })).rejects.toBeInstanceOf(UnauthorizedException);
      expect(ctx.issued).toEqual([]);
    }
  });

  it('accepts legacy registration for a verified number without replacing its profile', async () => {
    const ctx = harness();
    const existing = user({ role: UserRole.CUSTOMER, phoneVerifiedAt: NOW, accountStatus: AccountStatus.ACTIVE,
      customerAccount: { id: 'existing' }, riderProfile: null });
    ctx.users.push(existing);
    const before = structuredClone(existing);
    await expect(ctx.service.startRegistration(AuthSubjectRole.CUSTOMER, customerBody(), '203.0.113.84'))
      .resolves.toEqual({ status: 'pending' });
    expect(ctx.sent).toEqual([PHONE]);
    expect(ctx.users).toEqual([before]);
  });

  it('sends the same challenge for an unknown number and grants only registration proof', async () => {
    const ctx = harness();
    await expect(ctx.service.startLogin(AuthSubjectRole.CUSTOMER, { phone: PHONE, whatsappConsent: true }, '203.0.113.99'))
      .resolves.toEqual({ status: 'pending' });
    expect(ctx.sent).toEqual([PHONE]);
    await expect(ctx.service.verifyLogin(AuthSubjectRole.CUSTOMER, { phone: PHONE, code: '123456' }))
      .resolves.toMatchObject({ status: 'verified', registrationToken: expect.any(String) });
    expect(ctx.issued).toEqual([]);
  });

  it('registers a new private-test customer when WhatsApp is not configured', async () => {
    const ctx = harness();
    authorizePrivateTest();
    process.env.DEV_OTP_ENABLED = 'false';
    disableWhatsAppProvider();

    await expect(ctx.service.startRegistration(AuthSubjectRole.CUSTOMER, customerBody(), '203.0.113.100'))
      .resolves.toEqual({ status: 'pending' });
    expect(ctx.sent).toEqual([]);
    expect(ctx.checks).toEqual([]);
    expect(ctx.challenges[0]?.twilioSid?.startsWith('private-test-auth:')).toBe(true);
    expect(ctx.challenges[0]?.expiresAt.getTime()).toBe(NOW.getTime() + OTP_CHALLENGE_TTL_MS);
    expect(JSON.stringify(ctx.challenges[0])).not.toContain('000000');

    const tokens = await ctx.service.verifyRegistration(AuthSubjectRole.CUSTOMER, { phone: PHONE, code: PRIVATE_TEST_CODE });
    expect(tokens).toMatchObject({ accessToken: 'access', refreshToken: 'refresh' });
    expect(ctx.users).toHaveLength(1);
    expect(ctx.users[0]).toMatchObject({ privateTestAccount: true, phoneVerifiedAt: NOW, accountStatus: AccountStatus.ACTIVE });
    expect(process.env.DEV_OTP_ENABLED).toBe('false');
  });

  it('registers a new private-test rider when WhatsApp is not configured and leaves approval pending', async () => {
    const ctx = harness();
    authorizePrivateTest();
    process.env.DEV_OTP_ENABLED = 'false';
    disableWhatsAppProvider();

    await expect(ctx.service.startRegistration(AuthSubjectRole.RIDER, { phone: PHONE, whatsappConsent: true }, '203.0.113.101'))
      .resolves.toEqual({ status: 'pending' });
    expect(ctx.users).toHaveLength(0);
    expect(ctx.sent).toEqual([]);
    const proof = await ctx.service.verifyRegistration(AuthSubjectRole.RIDER, { phone: PHONE, code: PRIVATE_TEST_CODE });
    expect(proof).toMatchObject({ status: 'verified' });
    expect(proof).not.toHaveProperty('accessToken');

    const tokens = await ctx.service.completeRiderRegistration({
      registrationToken: registrationToken(proof),
      fullName: 'Tatenda Moyo',
      address: '12 Samora Machel Avenue',
    });
    expect(tokens).toMatchObject({ accessToken: 'access' });
    expect(ctx.users).toHaveLength(1);
    expect(ctx.users[0]).toMatchObject({ role: UserRole.RIDER, privateTestAccount: true, accountStatus: AccountStatus.ACTIVE });
    expect(ctx.users[0]?.riderProfile?.approvalStatus).toBe(RiderApprovalStatus.PENDING);
    expect(ctx.wallets).toHaveLength(2);
    expect(ctx.sent).toEqual([]);
  });

  it('signs in an existing private-test account when WhatsApp is not configured', async () => {
    const ctx = harness();
    authorizePrivateTest();
    process.env.DEV_OTP_ENABLED = 'false';
    disableWhatsAppProvider();
    const account = user({
      role: UserRole.CUSTOMER,
      accountStatus: AccountStatus.ACTIVE,
      phoneVerifiedAt: NOW,
      whatsappConsentAt: NOW,
      privateTestAccount: true,
      customerAccount: { id: 'test-customer' },
      riderProfile: null,
    });
    ctx.users.push(account);

    await expect(ctx.service.startLogin(AuthSubjectRole.CUSTOMER, { phone: PHONE, whatsappConsent: true }, '203.0.113.102'))
      .resolves.toEqual({ status: 'pending' });
    expect(ctx.sent).toEqual([]);
    const tokens = await ctx.service.verifyLogin(AuthSubjectRole.CUSTOMER, { phone: PHONE, code: PRIVATE_TEST_CODE });
    expect(tokens).toMatchObject({ accessToken: 'access' });
    expect(ctx.users).toHaveLength(1);
    expect(ctx.users[0]?.privateTestAccount).toBe(true);
    expect(ctx.issued).toEqual([account.id]);
  });

  it('returns WhatsApp unavailable for a normal account when WhatsApp is not configured', async () => {
    const ctx = harness();
    authorizePrivateTest();
    process.env.DEV_OTP_ENABLED = 'false';
    disableWhatsAppProvider();
    ctx.users.push(user({
      role: UserRole.CUSTOMER,
      accountStatus: AccountStatus.ACTIVE,
      phoneVerifiedAt: NOW,
      whatsappConsentAt: NOW,
      privateTestAccount: false,
      customerAccount: { id: 'real-customer' },
      riderProfile: null,
    }));

    await expect(ctx.service.startLogin(AuthSubjectRole.CUSTOMER, { phone: PHONE, whatsappConsent: true }, '203.0.113.103'))
      .rejects.toBeInstanceOf(ServiceUnavailableException);
    await expect(ctx.service.verifyLogin(AuthSubjectRole.CUSTOMER, { phone: PHONE, code: '000000' }))
      .rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(ctx.sent).toEqual([]);
    expect(ctx.issued).toEqual([]);
    expect(ctx.users[0]?.privateTestAccount).toBe(false);
  });

  it('rejects the shared code for an existing normal account', async () => {
    const ctx = harness();
    authorizePrivateTest();
    process.env.DEV_OTP_ENABLED = 'false';
    ctx.users.push(user({
      role: UserRole.CUSTOMER,
      accountStatus: AccountStatus.ACTIVE,
      phoneVerifiedAt: NOW,
      whatsappConsentAt: NOW,
      privateTestAccount: false,
      customerAccount: { id: 'real-customer' },
      riderProfile: null,
    }));

    await expect(ctx.service.startLogin(AuthSubjectRole.CUSTOMER, { phone: PHONE, whatsappConsent: true }, '203.0.113.104'))
      .resolves.toEqual({ status: 'pending' });
    expect(ctx.sent).toEqual([PHONE]);
    expect(ctx.challenges[0]?.twilioSid?.startsWith('private-test-auth:')).toBe(false);
    await expect(ctx.service.verifyLogin(AuthSubjectRole.CUSTOMER, { phone: PHONE, code: '000000' }))
      .rejects.toBeInstanceOf(UnauthorizedException);
    expect(ctx.issued).toEqual([]);
    expect(ctx.users[0]?.privateTestAccount).toBe(false);
  });

  it('requires WhatsApp configuration when private testing is disabled', async () => {
    const ctx = harness();
    delete process.env.PRIVATE_TEST_AUTH_ENABLED;
    process.env.DEV_OTP_ENABLED = 'false';
    disableWhatsAppProvider();

    await expect(ctx.service.startRegistration(AuthSubjectRole.CUSTOMER, customerBody(), '203.0.113.105'))
      .rejects.toBeInstanceOf(ServiceUnavailableException);
    await expect(ctx.service.startRegistration(AuthSubjectRole.RIDER, { phone: PHONE, whatsappConsent: true }, '203.0.113.106'))
      .rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(ctx.users).toHaveLength(0);
    expect(ctx.sent).toEqual([]);
    expect(ctx.issued).toEqual([]);
  });

  it('does not accept the shared code when private testing is disabled', async () => {
    const ctx = harness();
    delete process.env.PRIVATE_TEST_AUTH_ENABLED;
    process.env.DEV_OTP_ENABLED = 'false';

    await ctx.service.startRegistration(AuthSubjectRole.CUSTOMER, customerBody(), '203.0.113.107');
    expect(ctx.sent).toEqual([PHONE]);
    expect(ctx.challenges[0]?.twilioSid?.startsWith('private-test-auth:')).toBe(false);
    await expect(ctx.service.verifyRegistration(AuthSubjectRole.CUSTOMER, { phone: PHONE, code: '000000' }))
      .rejects.toBeInstanceOf(UnauthorizedException);
    expect(ctx.users[0]?.phoneVerifiedAt).toBeNull();
    expect(ctx.users[0]?.privateTestAccount).toBe(false);
    expect(ctx.issued).toEqual([]);
  });

  it('expires a private-test challenge when WhatsApp is not configured', async () => {
    const ctx = harness();
    authorizePrivateTest();
    process.env.DEV_OTP_ENABLED = 'false';
    disableWhatsAppProvider();

    await ctx.service.startRegistration(AuthSubjectRole.RIDER, { phone: PHONE, whatsappConsent: true }, '203.0.113.108');
    expect(ctx.challenges[0]?.expiresAt.getTime()).toBe(NOW.getTime() + OTP_CHALLENGE_TTL_MS);
    ctx.now.setTime(ctx.challenges[0]!.expiresAt.getTime());
    await expect(ctx.service.verifyRegistration(AuthSubjectRole.RIDER, { phone: PHONE, code: PRIVATE_TEST_CODE }))
      .rejects.toBeInstanceOf(UnauthorizedException);
    expect(ctx.users).toHaveLength(0);
    expect(ctx.issued).toEqual([]);
    expect(ctx.challenges[0]?.status).toBe(AuthChallengeStatus.EXPIRED);
  });

  it('locks a private-test challenge after repeated wrong codes when WhatsApp is not configured', async () => {
    const ctx = harness();
    authorizePrivateTest();
    process.env.DEV_OTP_ENABLED = 'false';
    disableWhatsAppProvider();

    await ctx.service.startRegistration(AuthSubjectRole.CUSTOMER, { phone: PHONE, whatsappConsent: true }, '203.0.113.109');
    for (let attempt = 0; attempt < OTP_MAX_CHECK_ATTEMPTS; attempt += 1) {
      await expect(ctx.service.verifyRegistration(AuthSubjectRole.CUSTOMER, { phone: PHONE, code: '111111' }))
        .rejects.toBeInstanceOf(UnauthorizedException);
    }
    await expect(ctx.service.verifyRegistration(AuthSubjectRole.CUSTOMER, { phone: PHONE, code: PRIVATE_TEST_CODE }))
      .rejects.toBeInstanceOf(TooManyRequestsException);
    expect(ctx.users).toHaveLength(0);
    expect(ctx.issued).toEqual([]);
    expect(ctx.checks).toEqual([]);
  });

  it('sends one WhatsApp challenge when two requests race', async () => {
    const ctx = harness();
    const results = await Promise.allSettled([
      ctx.service.startRegistration(AuthSubjectRole.RIDER, riderBody(), '203.0.113.130'),
      ctx.service.startRegistration(AuthSubjectRole.RIDER, riderBody(), '203.0.113.130'),
    ]);
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter((result) => result.status === 'rejected' && result.reason instanceof TooManyRequestsException)).toHaveLength(1);
    expect(ctx.sent).toEqual([PHONE]);
    expect(ctx.challenges.filter((challenge) => challenge.status === AuthChallengeStatus.PENDING)).toHaveLength(1);
  });

  it('keeps the resend cooldown when two requests race', async () => {
    const ctx = harness();
    await ctx.service.startRegistration(AuthSubjectRole.RIDER, riderBody(), '203.0.113.131');
    const results = await Promise.allSettled([
      ctx.service.resendRegistration(AuthSubjectRole.RIDER, { phone: PHONE }, '203.0.113.131'),
      ctx.service.resendRegistration(AuthSubjectRole.RIDER, { phone: PHONE }, '203.0.113.131'),
    ]);
    expect(results.every((result) => result.status === 'rejected' && result.reason instanceof TooManyRequestsException)).toBe(true);
    expect(ctx.sent).toEqual([PHONE]);
    expect(ctx.challenges.filter((challenge) => challenge.status === AuthChallengeStatus.PENDING)).toHaveLength(1);
  });

  it('lets only one racing request take the last hourly send', async () => {
    const ctx = harness();
    for (let index = 0; index < OTP_PHONE_HOURLY_LIMIT - 1; index += 1) {
      await ctx.service.startRegistration(AuthSubjectRole.RIDER, riderBody(), '203.0.113.132');
      ctx.now.setTime(ctx.now.getTime() + 61_000);
    }
    const results = await Promise.allSettled([
      ctx.service.startRegistration(AuthSubjectRole.RIDER, riderBody(), '203.0.113.132'),
      ctx.service.startRegistration(AuthSubjectRole.RIDER, riderBody(), '203.0.113.132'),
    ]);
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter((result) => result.status === 'rejected' && result.reason instanceof TooManyRequestsException)).toHaveLength(1);
    expect(ctx.sent).toHaveLength(OTP_PHONE_HOURLY_LIMIT);
    ctx.now.setTime(ctx.now.getTime() + 61_000);
    await expect(ctx.service.startRegistration(AuthSubjectRole.RIDER, riderBody(), '203.0.113.132'))
      .rejects.toBeInstanceOf(TooManyRequestsException);
    expect(ctx.sent).toHaveLength(OTP_PHONE_HOURLY_LIMIT);
  });

  it('keeps one active challenge per phone across customer and rider scopes', async () => {
    const customerSid = `VE${'a'.repeat(32)}`;
    const riderSid = `VE${'b'.repeat(32)}`;
    const loginSid = `VE${'c'.repeat(32)}`;
    const checked: string[] = [];
    let sends = 0;
    const ctx = harness({
      async send() {
        sends += 1;
        const sid = [customerSid, riderSid, loginSid][sends - 1] ?? loginSid;
        return { sid };
      },
      async check(_phone: string, code: string, context?: { purpose?: string; verificationSid?: string | null }) {
        checked.push(`${context?.purpose ?? ''}:${context?.verificationSid ?? ''}`);
        return code === CODE && context?.verificationSid === riderSid && context.purpose === AuthPurpose.WHATSAPP_REGISTRATION
          || code === CODE && context?.verificationSid === loginSid && context?.purpose === AuthPurpose.LOGIN;
      },
    });
    const raced = await Promise.allSettled([
      ctx.service.startRegistration(AuthSubjectRole.CUSTOMER, customerBody(), '203.0.113.133'),
      ctx.service.startRegistration(AuthSubjectRole.RIDER, riderBody(), '203.0.113.134'),
    ]);
    expect(raced.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(ctx.challenges.filter((challenge) => challenge.status === AuthChallengeStatus.PENDING)).toHaveLength(1);
    expect(sends).toBe(1);

    const original = ctx.challenges.find((challenge) => challenge.status === AuthChallengeStatus.PENDING);
    ctx.now.setTime(ctx.now.getTime() + 61_000);
    const changed = original?.subjectRole === AuthSubjectRole.RIDER
      ? ctx.service.startRegistration(AuthSubjectRole.CUSTOMER, customerBody(), '203.0.113.134')
      : ctx.service.startRegistration(AuthSubjectRole.RIDER, riderBody(), '203.0.113.134');
    await expect(changed).rejects.toThrow(OTP_SCOPE_CHANGE_MESSAGE);
    expect(sends).toBe(1);
    expect(ctx.challenges).toHaveLength(1);
    expect(original?.status).toBe(AuthChallengeStatus.PENDING);

    ctx.now.setTime(original!.createdAt.getTime() + TWILIO_OTP_VALIDITY_MS);
    await ctx.service.startRegistration(AuthSubjectRole.RIDER, riderBody(), '203.0.113.134');
    expect(original?.status).toBe(AuthChallengeStatus.SUPERSEDED);
    await expect(ctx.service.verifyRegistration(AuthSubjectRole.CUSTOMER, { phone: PHONE, code: CODE }))
      .rejects.toBeInstanceOf(UnauthorizedException);
    const riderProof = await ctx.service.verifyRegistration(AuthSubjectRole.RIDER, { phone: PHONE, code: CODE });
    expect(riderProof).toMatchObject({ status: 'verified' });
    expect(checked).toEqual([`${AuthPurpose.WHATSAPP_REGISTRATION}:${riderSid}`]);

    ctx.now.setTime(ctx.now.getTime() + 61_000);
    await ctx.service.startLogin(AuthSubjectRole.RIDER, { phone: PHONE, whatsappConsent: true }, '203.0.113.134');
    await expect(ctx.service.verifyRegistration(AuthSubjectRole.RIDER, { phone: PHONE, code: CODE }))
      .rejects.toBeInstanceOf(UnauthorizedException);
    await expect(ctx.service.verifyLogin(AuthSubjectRole.CUSTOMER, { phone: PHONE, code: CODE }))
      .rejects.toBeInstanceOf(UnauthorizedException);
    const loginProof = await ctx.service.verifyLogin(AuthSubjectRole.RIDER, { phone: PHONE, code: CODE });
    expect(loginProof).toMatchObject({ status: 'verified' });
    expect(checked).toEqual([
      `${AuthPurpose.WHATSAPP_REGISTRATION}:${riderSid}`,
      `${AuthPurpose.LOGIN}:${loginSid}`,
    ]);
  });

  it('supersedes a challenge when the provider rejects it and does not send again inside the cooldown', async () => {
    const sends: string[] = [];
    const ctx = harness({
      async send(phone: string) {
        sends.push(phone);
        throw new ServiceUnavailableException('WhatsApp verification is unavailable');
      },
      async check() {
        return false;
      },
    });
    await expect(ctx.service.startRegistration(AuthSubjectRole.RIDER, riderBody(), '203.0.113.135'))
      .rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(ctx.challenges[0]?.status).toBe(AuthChallengeStatus.SUPERSEDED);
    expect(ctx.challenges[0]?.twilioSid).toBeNull();
    await expect(ctx.service.startRegistration(AuthSubjectRole.RIDER, riderBody(), '203.0.113.135'))
      .rejects.toBeInstanceOf(TooManyRequestsException);
    expect(sends).toEqual([PHONE]);
  });

  it('supersedes a challenge when the provider rate limit rejects the send', async () => {
    const sends: string[] = [];
    const ctx = harness({
      async send(phone: string) {
        sends.push(phone);
        throw new TooManyRequestsException('Too many verification attempts. Try again later.');
      },
      async check() {
        return false;
      },
    });
    await expect(ctx.service.startRegistration(AuthSubjectRole.RIDER, riderBody(), '203.0.113.140'))
      .rejects.toBeInstanceOf(TooManyRequestsException);
    expect(ctx.challenges[0]?.status).toBe(AuthChallengeStatus.SUPERSEDED);
    await expect(ctx.service.startRegistration(AuthSubjectRole.RIDER, riderBody(), '203.0.113.140'))
      .rejects.toBeInstanceOf(TooManyRequestsException);
    expect(sends).toEqual([PHONE]);
  });

  it('leaves an ambiguous provider timeout pending and does not send a replacement', async () => {
    const codeHash = 'ab'.repeat(32);
    const checks: string[] = [];
    const sends: string[] = [];
    const ctx = harness({
      async send(phone: string) {
        sends.push(phone);
        throw new AmbiguousVerificationDispatch(codeHash);
      },
      async check(_phone: string, code: string, context?: { verificationSid?: string | null }) {
        checks.push(code);
        return code === CODE && /^VE[0-9a-f]{32}$/i.test(context?.verificationSid ?? '');
      },
    });
    await expect(ctx.service.startRegistration(AuthSubjectRole.CUSTOMER, customerBody(), '203.0.113.136'))
      .rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(sends).toEqual([PHONE]);
    expect(ctx.challenges[0]).toMatchObject({
      status: AuthChallengeStatus.PENDING,
      twilioSid: null,
      codeHash,
    });
    await expect(ctx.service.resendRegistration(AuthSubjectRole.CUSTOMER, { phone: PHONE }, '203.0.113.136'))
      .rejects.toBeInstanceOf(TooManyRequestsException);
    expect(sends).toEqual([PHONE]);
    await expect(ctx.service.verifyRegistration(AuthSubjectRole.CUSTOMER, { phone: PHONE, code: CODE }))
      .rejects.toBeInstanceOf(UnauthorizedException);
    expect(ctx.challenges[0]?.status).toBe(AuthChallengeStatus.PENDING);
    expect(ctx.challenges[0]?.checkAttempts).toBe(1);
    expect(ctx.users[0]?.phoneVerifiedAt).toBeNull();
    expect(sends).toEqual([PHONE]);
  });

  it('recovers an ambiguous Infobip code only for the challenge bound to its hash', async () => {
    const plainCode = '654321';
    const ctx = harness({
      async send(_phone: string, context?: { challengeId: string; phone: string; purpose: string }) {
        if (!context) {
          throw new ServiceUnavailableException('WhatsApp verification is unavailable');
        }
        throw new AmbiguousVerificationDispatch(hashInfobipOtp(INFOBIP_SECRET, {
          challengeId: context.challengeId,
          phone: context.phone,
          purpose: context.purpose,
          code: plainCode,
        }));
      },
      async check(phone: string, code: string, context?: { challengeId: string; purpose: string; codeHash: string | null }) {
        if (!context?.codeHash) {
          return false;
        }
        return verifyInfobipOtp(INFOBIP_SECRET, {
          challengeId: context.challengeId,
          phone,
          purpose: context.purpose,
          code,
        }, context.codeHash);
      },
    });
    await expect(ctx.service.startRegistration(AuthSubjectRole.RIDER, riderBody(), '203.0.113.141'))
      .rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(ctx.challenges.filter((challenge) => challenge.status === AuthChallengeStatus.PENDING)).toHaveLength(1);
    const proof = await ctx.service.verifyRegistration(AuthSubjectRole.RIDER, { phone: PHONE, code: plainCode });
    expect(proof).toMatchObject({ status: 'verified' });
    await expect(ctx.service.verifyLogin(AuthSubjectRole.RIDER, { phone: PHONE, code: plainCode }))
      .rejects.toBeInstanceOf(UnauthorizedException);
    await expect(ctx.service.verifyRegistration(AuthSubjectRole.CUSTOMER, { phone: PHONE, code: plainCode }))
      .rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('ignores a provider result that arrives after the challenge is no longer pending', async () => {
    let releaseFirst: ((outcome: { sid: string } | Error) => void) | undefined;
    let calls = 0;
    const staleSid = `VE${'d'.repeat(32)}`;
    const currentSid = `VE${'e'.repeat(32)}`;
    const ctx = harness({
      async send() {
        calls += 1;
        if (calls === 1) {
          return new Promise<{ sid: string }>((resolve, reject) => {
            releaseFirst = (outcome) => {
              if (outcome instanceof Error) {
                reject(outcome);
              } else {
                resolve(outcome);
              }
            };
          });
        }
        return { sid: currentSid };
      },
      async check() {
        return false;
      },
    });
    const first = ctx.service.startRegistration(AuthSubjectRole.RIDER, riderBody(), '203.0.113.142');
    await waitFor(() => calls === 1);
    ctx.now.setTime(ctx.now.getTime() + 61_000);
    await ctx.service.startRegistration(AuthSubjectRole.RIDER, riderBody(), '203.0.113.142');
    const superseded = ctx.challenges.find((challenge) => challenge.status === AuthChallengeStatus.SUPERSEDED);
    const pending = ctx.challenges.find((challenge) => challenge.status === AuthChallengeStatus.PENDING);
    expect(pending?.twilioSid).toBe(currentSid);
    releaseFirst?.({ sid: staleSid });
    await expect(first).resolves.toEqual({ status: 'pending' });
    expect(superseded?.status).toBe(AuthChallengeStatus.SUPERSEDED);
    expect(superseded?.twilioSid).toBeNull();
    expect(superseded?.checkAttempts).toBe(0);
    expect(pending?.twilioSid).toBe(currentSid);
    expect(pending?.status).toBe(AuthChallengeStatus.PENDING);

    let releaseLateFailure: ((outcome: { sid: string } | Error) => void) | undefined;
    calls = 0;
    const failureCtx = harness({
      async send() {
        calls += 1;
        if (calls === 1) {
          return new Promise<{ sid: string }>((resolve, reject) => {
            releaseLateFailure = (outcome) => {
              if (outcome instanceof Error) {
                reject(outcome);
              } else {
                resolve(outcome);
              }
            };
          });
        }
        return { sid: currentSid };
      },
      async check() {
        return false;
      },
    });
    const late = failureCtx.service.startRegistration(AuthSubjectRole.RIDER, riderBody(), '203.0.113.143');
    await waitFor(() => calls === 1);
    failureCtx.now.setTime(failureCtx.now.getTime() + 61_000);
    await failureCtx.service.startRegistration(AuthSubjectRole.RIDER, riderBody(), '203.0.113.143');
    const expired = failureCtx.challenges.find((challenge) => challenge.status === AuthChallengeStatus.SUPERSEDED);
    if (expired) {
      expired.status = AuthChallengeStatus.EXPIRED;
    }
    releaseLateFailure?.(new ServiceUnavailableException('WhatsApp verification is unavailable'));
    await expect(late).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(expired?.status).toBe(AuthChallengeStatus.EXPIRED);
    expect(expired?.twilioSid).toBeNull();
    expect(expired?.checkAttempts).toBe(0);
    expect(failureCtx.challenges.find((challenge) => challenge.twilioSid === currentSid)?.status).toBe(AuthChallengeStatus.PENDING);
  });

  it('expires an ambiguous challenge without sending another code', async () => {
    const sends: string[] = [];
    const ctx = harness({
      async send(phone: string) {
        sends.push(phone);
        throw new AmbiguousVerificationDispatch();
      },
      async check() {
        return true;
      },
    });
    await expect(ctx.service.startRegistration(AuthSubjectRole.RIDER, riderBody(), '203.0.113.137'))
      .rejects.toBeInstanceOf(ServiceUnavailableException);
    ctx.now.setTime(ctx.challenges[0]!.expiresAt.getTime());
    await expect(ctx.service.verifyRegistration(AuthSubjectRole.RIDER, { phone: PHONE, code: CODE }))
      .rejects.toBeInstanceOf(UnauthorizedException);
    expect(ctx.challenges[0]?.status).toBe(AuthChallengeStatus.EXPIRED);
    expect(ctx.users).toHaveLength(0);
    expect(sends).toEqual([PHONE]);
  });

  it('supersedes an abandoned reservation after the cooldown and counts it toward the hourly limit', async () => {
    const ctx = harness();
    ctx.challenges.push({
      id: randomUUID(),
      phone: PHONE,
      subjectRole: AuthSubjectRole.RIDER,
      purpose: AuthPurpose.WHATSAPP_REGISTRATION,
      channel: VerificationChannel.WHATSAPP,
      status: AuthChallengeStatus.PENDING,
      sendCount: 1,
      checkAttempts: 0,
      lockedUntil: null,
      expiresAt: new Date(NOW.getTime() + OTP_CHALLENGE_TTL_MS),
      ipHash: 'abandoned',
      providerAcceptedAt: null,
      providerAcceptanceUnresolved: false,
      twilioSid: null,
      codeHash: null,
      createdAt: new Date(NOW),
    });
    await expect(ctx.service.startRegistration(AuthSubjectRole.RIDER, riderBody(), '203.0.113.138'))
      .rejects.toBeInstanceOf(TooManyRequestsException);
    expect(ctx.sent).toEqual([]);
    ctx.now.setTime(NOW.getTime() + 61_000);
    await expect(ctx.service.startRegistration(AuthSubjectRole.RIDER, riderBody(), '203.0.113.138'))
      .resolves.toEqual({ status: 'pending' });
    expect(ctx.sent).toEqual([PHONE]);
    expect(ctx.challenges.filter((challenge) => challenge.status === AuthChallengeStatus.PENDING)).toHaveLength(1);
    expect(ctx.challenges.filter((challenge) => challenge.status === AuthChallengeStatus.SUPERSEDED && challenge.twilioSid === null)).toHaveLength(1);
  });

  it('lets only one of two simultaneous verifications succeed', async () => {
    const ctx = harness();
    await ctx.service.startRegistration(AuthSubjectRole.CUSTOMER, customerBody(), '203.0.113.139');
    const results = await Promise.allSettled([
      ctx.service.verifyRegistration(AuthSubjectRole.CUSTOMER, { phone: PHONE, code: CODE }),
      ctx.service.verifyRegistration(AuthSubjectRole.CUSTOMER, { phone: PHONE, code: CODE }),
    ]);
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(ctx.issued).toHaveLength(1);
    expect(ctx.challenges.filter((challenge) => challenge.status === AuthChallengeStatus.VERIFIED)).toHaveLength(1);
  });

  it('does not let a reused Twilio verification revive a superseded scope', async () => {
    const sid = `VE${'f'.repeat(32)}`;
    const cases = [
      {
        name: 'customer registration to rider login',
        prepare: async (ctx: ReturnType<typeof harness>) => {
          await ctx.service.startRegistration(AuthSubjectRole.CUSTOMER, customerBody(), '203.0.113.160');
        },
        failOriginal: (ctx: ReturnType<typeof harness>) => ctx.service.verifyRegistration(AuthSubjectRole.CUSTOMER, { phone: PHONE, code: '000000' }),
        startOther: (ctx: ReturnType<typeof harness>) => ctx.service.startLogin(AuthSubjectRole.RIDER, { phone: PHONE, whatsappConsent: true }, '203.0.113.161'),
        approveOriginal: (ctx: ReturnType<typeof harness>) => ctx.service.verifyRegistration(AuthSubjectRole.CUSTOMER, { phone: PHONE, code: CODE }),
        approveOther: (ctx: ReturnType<typeof harness>) => ctx.service.verifyLogin(AuthSubjectRole.RIDER, { phone: PHONE, code: CODE }),
      },
      {
        name: 'customer login to rider registration',
        prepare: async (ctx: ReturnType<typeof harness>) => {
          ctx.users.push(user({
            role: UserRole.CUSTOMER,
            accountStatus: AccountStatus.ACTIVE,
            phoneVerifiedAt: NOW,
            whatsappConsentAt: NOW,
            customerAccount: { id: 'customer-reuse' },
            riderProfile: null,
          }));
          await ctx.service.startLogin(AuthSubjectRole.CUSTOMER, { phone: PHONE, whatsappConsent: true }, '203.0.113.162');
        },
        failOriginal: (ctx: ReturnType<typeof harness>) => ctx.service.verifyLogin(AuthSubjectRole.CUSTOMER, { phone: PHONE, code: '000000' }),
        startOther: (ctx: ReturnType<typeof harness>) => ctx.service.startRegistration(AuthSubjectRole.RIDER, riderBody(), '203.0.113.163'),
        approveOriginal: (ctx: ReturnType<typeof harness>) => ctx.service.verifyLogin(AuthSubjectRole.CUSTOMER, { phone: PHONE, code: CODE }),
        approveOther: (ctx: ReturnType<typeof harness>) => ctx.service.verifyRegistration(AuthSubjectRole.RIDER, { phone: PHONE, code: CODE }),
      },
      {
        name: 'rider registration to customer registration',
        prepare: async (ctx: ReturnType<typeof harness>) => {
          await ctx.service.startRegistration(AuthSubjectRole.RIDER, riderBody(), '203.0.113.164');
        },
        failOriginal: (ctx: ReturnType<typeof harness>) => ctx.service.verifyRegistration(AuthSubjectRole.RIDER, { phone: PHONE, code: '000000' }),
        startOther: (ctx: ReturnType<typeof harness>) => ctx.service.startRegistration(AuthSubjectRole.CUSTOMER, customerBody(), '203.0.113.165'),
        approveOriginal: (ctx: ReturnType<typeof harness>) => ctx.service.verifyRegistration(AuthSubjectRole.RIDER, { phone: PHONE, code: CODE }),
        approveOther: (ctx: ReturnType<typeof harness>) => ctx.service.verifyRegistration(AuthSubjectRole.CUSTOMER, { phone: PHONE, code: CODE }),
      },
      {
        name: 'rider login to customer login',
        prepare: async (ctx: ReturnType<typeof harness>) => {
          ctx.users.push(user({
            role: UserRole.CUSTOMER,
            accountStatus: AccountStatus.ACTIVE,
            phoneVerifiedAt: NOW,
            whatsappConsentAt: NOW,
            customerAccount: { id: 'customer-login-reuse' },
            riderProfile: null,
          }));
          await ctx.service.startLogin(AuthSubjectRole.RIDER, { phone: PHONE, whatsappConsent: true }, '203.0.113.166');
        },
        failOriginal: (ctx: ReturnType<typeof harness>) => ctx.service.verifyLogin(AuthSubjectRole.RIDER, { phone: PHONE, code: '000000' }),
        startOther: (ctx: ReturnType<typeof harness>) => ctx.service.startLogin(AuthSubjectRole.CUSTOMER, { phone: PHONE, whatsappConsent: true }, '203.0.113.167'),
        approveOriginal: (ctx: ReturnType<typeof harness>) => ctx.service.verifyLogin(AuthSubjectRole.RIDER, { phone: PHONE, code: CODE }),
        approveOther: (ctx: ReturnType<typeof harness>) => ctx.service.verifyLogin(AuthSubjectRole.CUSTOMER, { phone: PHONE, code: CODE }),
      },
    ];
    for (const item of cases) {
      let releaseCheck: (() => void) | undefined;
      let checks = 0;
      const ctx = harness({
        async send() {
          return { sid };
        },
        async check() {
          checks += 1;
          if (checks === 1) {
            await new Promise<void>((resolve) => {
              releaseCheck = resolve;
            });
            return false;
          }
          return true;
        },
      });
      await item.prepare(ctx);
      const failed = item.failOriginal(ctx);
      await waitFor(() => checks === 1);
      const original = ctx.challenges.find((challenge) => challenge.status === AuthChallengeStatus.PENDING);
      ctx.now.setTime(ctx.now.getTime() + 61_000);
      await expect(item.startOther(ctx), item.name).rejects.toThrow(OTP_SCOPE_CHANGE_MESSAGE);
      expect(original?.status, item.name).toBe(AuthChallengeStatus.PENDING);
      expect(ctx.challenges, item.name).toHaveLength(1);
      expect(checks, item.name).toBe(1);
      releaseCheck?.();
      await expect(failed, item.name).rejects.toBeInstanceOf(UnauthorizedException);
      expect(original?.status, item.name).toBe(AuthChallengeStatus.PENDING);
      await expect(item.approveOriginal(ctx), item.name).resolves.toBeTruthy();
      await expect(item.approveOther(ctx), item.name).rejects.toBeInstanceOf(UnauthorizedException);
    }
  });

  it('keeps a terminal challenge terminal when a failed check finishes late', async () => {
    const terminal = [
      AuthChallengeStatus.VERIFIED,
      AuthChallengeStatus.EXPIRED,
      AuthChallengeStatus.LOCKED,
      AuthChallengeStatus.SUPERSEDED,
    ];
    for (const status of terminal) {
      let releaseCheck: (() => void) | undefined;
      const ctx = harness({
        async send() {
          return { sid: `VE${'a'.repeat(32)}` };
        },
        async check() {
          await new Promise<void>((resolve) => {
            releaseCheck = resolve;
          });
          return false;
        },
      });
      await ctx.service.startRegistration(AuthSubjectRole.RIDER, riderBody(), '203.0.113.170');
      const failed = ctx.service.verifyRegistration(AuthSubjectRole.RIDER, { phone: PHONE, code: '000000' });
      await waitFor(() => releaseCheck !== undefined);
      const challenge = ctx.challenges[0];
      challenge!.status = status;
      const lockedUntil = new Date(ctx.now.getTime() + 60_000);
      if (status === AuthChallengeStatus.LOCKED) {
        challenge!.lockedUntil = lockedUntil;
      }
      releaseCheck?.();
      await expect(failed).rejects.toBeInstanceOf(UnauthorizedException);
      expect(challenge?.status).toBe(status);
      expect(challenge?.checkAttempts).toBe(1);
      if (status === AuthChallengeStatus.LOCKED) {
        expect(challenge?.lockedUntil).toEqual(lockedUntil);
      }
    }
  });

  it('reserves each failed attempt once and locks at the attempt limit', async () => {
    let checks = 0;
    let releaseChecks: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      releaseChecks = resolve;
    });
    const ctx = harness({
      async send() {
        return { sid: `VE${'b'.repeat(32)}` };
      },
      async check() {
        checks += 1;
        await gate;
        return false;
      },
    });
    await ctx.service.startRegistration(AuthSubjectRole.RIDER, riderBody(), '203.0.113.171');
    const attempts = Array.from({ length: OTP_MAX_CHECK_ATTEMPTS + 1 }, () => (
      ctx.service.verifyRegistration(AuthSubjectRole.RIDER, { phone: PHONE, code: '000000' })
    ));
    const resultsPromise = Promise.allSettled(attempts);
    await waitFor(() => checks === OTP_MAX_CHECK_ATTEMPTS);
    expect(ctx.challenges[0]?.checkAttempts).toBe(OTP_MAX_CHECK_ATTEMPTS);
    releaseChecks?.();
    const results = await resultsPromise;
    expect(results.filter((result) => result.status === 'rejected' && result.reason instanceof UnauthorizedException)).toHaveLength(OTP_MAX_CHECK_ATTEMPTS);
    expect(results.filter((result) => result.status === 'rejected' && result.reason instanceof TooManyRequestsException)).toHaveLength(1);
    expect(checks).toBe(OTP_MAX_CHECK_ATTEMPTS);
    expect(ctx.challenges[0]?.status).toBe(AuthChallengeStatus.LOCKED);
    expect(ctx.challenges[0]?.checkAttempts).toBe(OTP_MAX_CHECK_ATTEMPTS);
  });

  it('does not verify an expired or superseded challenge', async () => {
    const expired = harness();
    await expired.service.startRegistration(AuthSubjectRole.RIDER, riderBody(), '203.0.113.172');
    expired.now.setTime(expired.challenges[0]!.expiresAt.getTime());
    await expect(expired.service.verifyRegistration(AuthSubjectRole.RIDER, { phone: PHONE, code: CODE }))
      .rejects.toBeInstanceOf(UnauthorizedException);
    expect(expired.challenges[0]?.status).toBe(AuthChallengeStatus.EXPIRED);
    expect(expired.issued).toEqual([]);

    const verified = harness();
    await verified.service.startRegistration(AuthSubjectRole.CUSTOMER, customerBody(), '203.0.113.173');
    await verified.service.verifyRegistration(AuthSubjectRole.CUSTOMER, { phone: PHONE, code: CODE });
    verified.now.setTime(verified.challenges[0]!.expiresAt.getTime());
    await expect(verified.service.verifyRegistration(AuthSubjectRole.CUSTOMER, { phone: PHONE, code: CODE }))
      .rejects.toBeInstanceOf(UnauthorizedException);
    expect(verified.challenges[0]?.status).toBe(AuthChallengeStatus.VERIFIED);
  });

  it('rejects a different role or purpose while a Twilio OTP may still be valid', async () => {
    let sends = 0;
    let releaseSend: ((sid: string) => void) | undefined;
    const ctx = harness({
      async send() {
        sends += 1;
        if (sends === 1) {
          return new Promise<{ sid: string }>((resolve) => {
            releaseSend = (sid) => resolve({ sid });
          });
        }
        return { sid: `VE${'d'.repeat(32)}` };
      },
      async check() {
        return true;
      },
    });
    const started = ctx.service.startRegistration(AuthSubjectRole.CUSTOMER, customerBody(), '203.0.113.180');
    await waitFor(() => releaseSend !== undefined);
    const concurrent = await Promise.allSettled([
      ctx.service.startRegistration(AuthSubjectRole.RIDER, riderBody(), '203.0.113.181'),
      ctx.service.startLogin(AuthSubjectRole.CUSTOMER, { phone: PHONE, whatsappConsent: true }, '203.0.113.182'),
    ]);
    expect(concurrent.every((result) => result.status === 'rejected' && result.reason instanceof TooManyRequestsException && result.reason.message === OTP_SCOPE_CHANGE_MESSAGE)).toBe(true);
    expect(sends).toBe(1);
    expect(ctx.challenges).toHaveLength(1);
    releaseSend?.(`VE${'c'.repeat(32)}`);
    await expect(started).resolves.toEqual({ status: 'pending' });
    expect(ctx.challenges[0]?.twilioSid).toBe(`VE${'c'.repeat(32)}`);

    ctx.now.setTime(ctx.now.getTime() + 61_000);
    await expect(ctx.service.startLogin(AuthSubjectRole.CUSTOMER, { phone: PHONE, whatsappConsent: true }, '203.0.113.183'))
      .rejects.toThrow(OTP_SCOPE_CHANGE_MESSAGE);
    await expect(ctx.service.resendRegistration(AuthSubjectRole.CUSTOMER, { phone: PHONE }, '203.0.113.184'))
      .resolves.toEqual({ status: 'pending' });
    expect(sends).toBe(2);
    expect(ctx.challenges.filter((challenge) => challenge.status === AuthChallengeStatus.PENDING)).toHaveLength(1);

    const pending = ctx.challenges.find((challenge) => challenge.status === AuthChallengeStatus.PENDING);
    pending!.expiresAt = new Date(ctx.now.getTime() - 1_000);
    ctx.now.setTime(ctx.now.getTime() + 61_000);
    await expect(ctx.service.startRegistration(AuthSubjectRole.RIDER, riderBody(), '203.0.113.185'))
      .rejects.toThrow(OTP_SCOPE_CHANGE_MESSAGE);
    expect(sends).toBe(2);
    expect(ctx.challenges).toHaveLength(2);

    ctx.now.setTime(pending!.createdAt.getTime() + TWILIO_OTP_VALIDITY_MS);
    await expect(ctx.service.startRegistration(AuthSubjectRole.RIDER, riderBody(), '203.0.113.186'))
      .resolves.toEqual({ status: 'pending' });
    expect(sends).toBe(3);
  });

  it('treats an ambiguous Twilio send as a live OTP until the provider window ends', async () => {
    let sends = 0;
    const ctx = harness({
      async send() {
        sends += 1;
        throw new AmbiguousVerificationDispatch();
      },
      async check() {
        return false;
      },
    });
    await expect(ctx.service.startRegistration(AuthSubjectRole.RIDER, riderBody(), '203.0.113.187'))
      .rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(ctx.challenges[0]?.twilioSid).toBeNull();
    expect(ctx.challenges[0]?.status).toBe(AuthChallengeStatus.PENDING);
    ctx.now.setTime(ctx.now.getTime() + 61_000);
    await expect(ctx.service.startLogin(AuthSubjectRole.RIDER, { phone: PHONE, whatsappConsent: true }, '203.0.113.188'))
      .rejects.toThrow(OTP_SCOPE_CHANGE_MESSAGE);
    expect(sends).toBe(1);
    expect(ctx.challenges).toHaveLength(1);
    ctx.now.setTime(ctx.challenges[0]!.createdAt.getTime() + TWILIO_OTP_VALIDITY_MS);
    await expect(ctx.service.startLogin(AuthSubjectRole.RIDER, { phone: PHONE, whatsappConsent: true }, '203.0.113.189'))
      .rejects.toThrow(OTP_SCOPE_CHANGE_MESSAGE);
    expect(sends).toBe(1);
    ctx.now.setTime(ctx.challenges[0]!.createdAt.getTime() + TWILIO_OTP_VALIDITY_MS + OTP_AMBIGUOUS_ACCEPTANCE_HOLD_MS);
    await expect(ctx.service.startLogin(AuthSubjectRole.RIDER, { phone: PHONE, whatsappConsent: true }, '203.0.113.189'))
      .rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(sends).toBe(2);
    expect(ctx.challenges.filter((challenge) => challenge.status === AuthChallengeStatus.PENDING)).toHaveLength(1);
    expect(ctx.challenges.filter((challenge) => challenge.status === AuthChallengeStatus.SUPERSEDED)).toHaveLength(1);
  });

  it('locks the challenge when the fifth provider check throws and still accepts a successful fifth check', async () => {
    let providerChecks = 0;
    const failing = harness({
      async send() {
        return { sid: `VE${'a'.repeat(32)}` };
      },
      async check() {
        providerChecks += 1;
        throw new ServiceUnavailableException('WhatsApp verification is unavailable');
      },
    });
    await failing.service.startRegistration(AuthSubjectRole.RIDER, riderBody(), '203.0.113.190');
    for (let attempt = 1; attempt < OTP_MAX_CHECK_ATTEMPTS; attempt += 1) {
      await expect(failing.service.verifyRegistration(AuthSubjectRole.RIDER, { phone: PHONE, code: '000000' }))
        .rejects.toBeInstanceOf(ServiceUnavailableException);
      expect(failing.challenges[0]?.status).toBe(AuthChallengeStatus.PENDING);
      expect(failing.challenges[0]?.checkAttempts).toBe(attempt);
    }
    await expect(failing.service.verifyRegistration(AuthSubjectRole.RIDER, { phone: PHONE, code: CODE }))
      .rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(failing.challenges[0]?.status).toBe(AuthChallengeStatus.LOCKED);
    expect(failing.challenges[0]?.checkAttempts).toBe(OTP_MAX_CHECK_ATTEMPTS);
    expect(providerChecks).toBe(OTP_MAX_CHECK_ATTEMPTS);
    await expect(failing.service.verifyRegistration(AuthSubjectRole.RIDER, { phone: PHONE, code: CODE }))
      .rejects.toBeInstanceOf(TooManyRequestsException);
    expect(providerChecks).toBe(OTP_MAX_CHECK_ATTEMPTS);

    let checks = 0;
    let releaseEarlier: (() => void) | undefined;
    const earlier = new Promise<void>((resolve) => {
      releaseEarlier = resolve;
    });
    const succeeding = harness({
      async send() {
        return { sid: `VE${'b'.repeat(32)}` };
      },
      async check(_phone: string, code: string) {
        checks += 1;
        if (checks <= OTP_MAX_CHECK_ATTEMPTS - 1) {
          await earlier;
          return false;
        }
        return code === CODE;
      },
    });
    await succeeding.service.startRegistration(AuthSubjectRole.CUSTOMER, customerBody(), '203.0.113.191');
    const wrong = Array.from({ length: OTP_MAX_CHECK_ATTEMPTS - 1 }, () => (
      succeeding.service.verifyRegistration(AuthSubjectRole.CUSTOMER, { phone: PHONE, code: '000000' })
    ));
    const wrongResults = Promise.allSettled(wrong);
    await waitFor(() => checks === OTP_MAX_CHECK_ATTEMPTS - 1);
    const verified = await succeeding.service.verifyRegistration(AuthSubjectRole.CUSTOMER, { phone: PHONE, code: CODE });
    expect(verified).toMatchObject({ accessToken: 'access' });
    expect(succeeding.challenges[0]?.status).toBe(AuthChallengeStatus.VERIFIED);
    releaseEarlier?.();
    await wrongResults;
    expect(succeeding.challenges[0]?.status).toBe(AuthChallengeStatus.VERIFIED);
    expect(succeeding.challenges[0]?.checkAttempts).toBe(OTP_MAX_CHECK_ATTEMPTS);
    expect(checks).toBe(OTP_MAX_CHECK_ATTEMPTS);
  });

  it('leaves the one-accepted rider index and historical checksums untouched', () => {
    const sql = readFileSync('prisma/migrations/20261023200000_whatsapp_verification/migration.sql', 'utf8');
    expect(sql).toContain('WHATSAPP_REGISTRATION');
    expect(sql).toContain('PASSWORD_RECOVERY');
    expect(sql).toContain('whatsapp_consent_at');
    expect(sql).not.toMatch(/DROP\s+(INDEX|CONSTRAINT)/);
    expect(sql).not.toContain('delivery_assignments_one_accepted_per_rider_idx');
  });

  it('keeps cross-role and cross-purpose protection until ten minutes after a delayed Twilio acceptance', async () => {
    let releaseSend: ((value: { sid: string; generatedAt: Date }) => void) | undefined;
    let held = true;
    const ctx = harness({
      async send() {
        if (held) {
          held = false;
          return new Promise((resolve) => {
            releaseSend = resolve;
          });
        }
        return { sid: `VE${'d'.repeat(32)}` };
      },
      async check() {
        return true;
      },
    });
    const started = ctx.service.startRegistration(AuthSubjectRole.CUSTOMER, customerBody(), '203.0.113.200');
    await waitFor(() => releaseSend !== undefined);
    const acceptedAt = new Date(ctx.now.getTime() + 45_000);
    ctx.now.setTime(acceptedAt.getTime());
    releaseSend?.({ sid: `VE${'e'.repeat(32)}`, generatedAt: acceptedAt });
    await expect(started).resolves.toEqual({ status: 'pending' });
    const reserved = ctx.challenges[0]!;
    expect(reserved.providerAcceptedAt?.toISOString()).toBe(acceptedAt.toISOString());
    expect(reserved.expiresAt.getTime()).toBe(reserved.createdAt.getTime() + TWILIO_OTP_VALIDITY_MS);

    ctx.now.setTime(reserved.createdAt.getTime() + TWILIO_OTP_VALIDITY_MS);
    await expect(ctx.service.startRegistration(AuthSubjectRole.RIDER, riderBody(), '203.0.113.201'))
      .rejects.toThrow(OTP_SCOPE_CHANGE_MESSAGE);
    await expect(ctx.service.startLogin(AuthSubjectRole.CUSTOMER, { phone: PHONE, whatsappConsent: true }, '203.0.113.202'))
      .rejects.toThrow(OTP_SCOPE_CHANGE_MESSAGE);

    ctx.now.setTime(acceptedAt.getTime() + TWILIO_OTP_VALIDITY_MS - 1);
    await expect(ctx.service.startRegistration(AuthSubjectRole.RIDER, riderBody(), '203.0.113.203'))
      .rejects.toThrow(OTP_SCOPE_CHANGE_MESSAGE);

    ctx.now.setTime(acceptedAt.getTime() + TWILIO_OTP_VALIDITY_MS);
    await expect(ctx.service.startRegistration(AuthSubjectRole.RIDER, riderBody(), '203.0.113.204'))
      .resolves.toEqual({ status: 'pending' });
  });

  it('holds another role through the ambiguous window and releases it when that window ends', async () => {
    const ctx = harness({
      async send() {
        throw new AmbiguousVerificationDispatch();
      },
      async check() {
        return false;
      },
    });
    await expect(ctx.service.startRegistration(AuthSubjectRole.CUSTOMER, customerBody(), '203.0.113.280'))
      .rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(ctx.challenges[0]?.providerAcceptanceUnresolved).toBe(true);
    expect(ctx.challenges[0]?.twilioSid).toBeNull();
    ctx.now.setTime(ctx.challenges[0]!.createdAt.getTime() + TWILIO_OTP_VALIDITY_MS);
    await expect(ctx.service.startRegistration(AuthSubjectRole.RIDER, riderBody(), '203.0.113.281'))
      .rejects.toThrow(OTP_SCOPE_CHANGE_MESSAGE);
    ctx.now.setTime(ctx.challenges[0]!.createdAt.getTime() + TWILIO_OTP_VALIDITY_MS + OTP_AMBIGUOUS_ACCEPTANCE_HOLD_MS);
    await expect(ctx.service.startRegistration(AuthSubjectRole.RIDER, riderBody(), '203.0.113.282'))
      .rejects.toBeInstanceOf(ServiceUnavailableException);
  });

  it('does not protect the phone after Twilio definitively rejects the send', async () => {
    let sends = 0;
    const ctx = harness({
      async send() {
        sends += 1;
        if (sends === 1) {
          throw new ServiceUnavailableException('WhatsApp verification is unavailable');
        }
        return { sid: `VE${'f'.repeat(32)}` };
      },
      async check() {
        return false;
      },
    });
    await expect(ctx.service.startRegistration(AuthSubjectRole.CUSTOMER, customerBody(), '203.0.113.210'))
      .rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(ctx.challenges[0]?.status).toBe(AuthChallengeStatus.SUPERSEDED);
    expect(ctx.challenges[0]?.twilioSid).toBeNull();
    expect(ctx.challenges[0]?.providerAcceptanceUnresolved).toBe(false);
    ctx.now.setTime(ctx.now.getTime() + 61_000);
    await expect(ctx.service.startRegistration(AuthSubjectRole.RIDER, riderBody(), '203.0.113.211'))
      .resolves.toEqual({ status: 'pending' });
    expect(sends).toBe(2);
  });

  it('allows another role after the code is consumed and does not accept that code again', async () => {
    const ctx = harness({
      async send() {
        return { sid: `VE${'a'.repeat(32)}` };
      },
      async check() {
        return true;
      },
    });
    await ctx.service.startRegistration(AuthSubjectRole.CUSTOMER, customerBody(), '203.0.113.220');
    await ctx.service.verifyRegistration(AuthSubjectRole.CUSTOMER, { phone: PHONE, code: CODE });
    expect(ctx.challenges[0]?.status).toBe(AuthChallengeStatus.VERIFIED);
    await expect(ctx.service.verifyRegistration(AuthSubjectRole.CUSTOMER, { phone: PHONE, code: CODE }))
      .rejects.toBeInstanceOf(UnauthorizedException);
    ctx.now.setTime(ctx.now.getTime() + 61_000);
    await expect(ctx.service.startRegistration(AuthSubjectRole.RIDER, riderBody(), '203.0.113.221'))
      .resolves.toEqual({ status: 'pending' });
  });

  it('does not extend OTP validity when Twilio returns the same verification on resend', async () => {
    const generatedAt = new Date(NOW);
    const ctx = harness({
      async send() {
        return { sid: `VE${'c'.repeat(32)}`, generatedAt };
      },
      async check() {
        return true;
      },
    });
    await ctx.service.startRegistration(AuthSubjectRole.CUSTOMER, customerBody(), '203.0.113.230');
    const originalExpiry = ctx.challenges[0]!.expiresAt.getTime();
    ctx.now.setTime(ctx.now.getTime() + 61_000);
    await ctx.service.resendRegistration(AuthSubjectRole.CUSTOMER, { phone: PHONE }, '203.0.113.231');
    const pending = ctx.challenges.find((row) => row.status === AuthChallengeStatus.PENDING);
    expect(pending?.expiresAt.getTime()).toBe(originalExpiry);
    expect(pending?.providerAcceptedAt?.toISOString()).toBe(generatedAt.toISOString());
    ctx.now.setTime(originalExpiry);
    await expect(ctx.service.verifyRegistration(AuthSubjectRole.CUSTOMER, { phone: PHONE, code: CODE }))
      .rejects.toBeInstanceOf(UnauthorizedException);
    expect(ctx.checks).toEqual([]);
    expect(ctx.challenges.find((row) => row.status === AuthChallengeStatus.PENDING)).toBeUndefined();
  });

  it('rejects the sixth send when customer and rider share one five-send hourly budget', async () => {
    const ctx = harness({
      async send() {
        return { sid: `VE${'d'.repeat(32)}` };
      },
      async check() {
        return false;
      },
    });
    for (let index = 0; index < 3; index += 1) {
      await ctx.service.startRegistration(AuthSubjectRole.CUSTOMER, customerBody(), '203.0.113.240');
      ctx.now.setTime(ctx.now.getTime() + 61_000);
    }
    const latestCustomer = ctx.challenges[ctx.challenges.length - 1]!;
    ctx.now.setTime(latestCustomer.providerAcceptedAt!.getTime() + TWILIO_OTP_VALIDITY_MS);
    await ctx.service.startRegistration(AuthSubjectRole.RIDER, riderBody(), '203.0.113.241');
    ctx.now.setTime(ctx.now.getTime() + 61_000);
    await ctx.service.startRegistration(AuthSubjectRole.RIDER, riderBody(), '203.0.113.242');
    ctx.now.setTime(ctx.now.getTime() + 61_000);
    const denied = await expectFailure(ctx.service.startRegistration(AuthSubjectRole.RIDER, riderBody(), '203.0.113.243'));
    expect(denied).toBeInstanceOf(TooManyRequestsException);
    expect(denied.message).toBe('Too many verification attempts. Try again later.');
    expect(ctx.challenges.filter((row) => row.sendCount > 0)).toHaveLength(OTP_PHONE_HOURLY_LIMIT);
  });

  it('lets only one concurrent customer or rider request take the last shared send', async () => {
    const ctx = harness({
      async send() {
        return { sid: `VE${'b'.repeat(32)}` };
      },
      async check() {
        return false;
      },
    });
    for (let index = 0; index < OTP_PHONE_HOURLY_LIMIT - 1; index += 1) {
      await ctx.service.startRegistration(AuthSubjectRole.CUSTOMER, customerBody(), '203.0.113.250');
      ctx.now.setTime(ctx.now.getTime() + 61_000);
    }
    const latest = ctx.challenges[ctx.challenges.length - 1]!;
    ctx.now.setTime(latest.providerAcceptedAt!.getTime() + TWILIO_OTP_VALIDITY_MS);
    const results = await Promise.allSettled([
      ctx.service.startRegistration(AuthSubjectRole.CUSTOMER, customerBody(), '203.0.113.251'),
      ctx.service.startRegistration(AuthSubjectRole.RIDER, riderBody(), '203.0.113.252'),
    ]);
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter((result) => result.status === 'rejected' && result.reason instanceof TooManyRequestsException)).toHaveLength(1);
    expect(ctx.challenges.filter((row) => row.sendCount > 0)).toHaveLength(OTP_PHONE_HOURLY_LIMIT);
    const winner = ctx.challenges[ctx.challenges.length - 1]!;
    ctx.now.setTime(ctx.now.getTime() + 61_000);
    const again = winner.subjectRole === AuthSubjectRole.RIDER
      ? ctx.service.startRegistration(AuthSubjectRole.RIDER, riderBody(), '203.0.113.253')
      : ctx.service.startRegistration(AuthSubjectRole.CUSTOMER, customerBody(), '203.0.113.253');
    const denied = await expectFailure(again);
    expect(denied).toBeInstanceOf(TooManyRequestsException);
    expect(denied.message).toBe('Too many verification attempts. Try again later.');
  });

  it('charges equivalent Zimbabwe and Netherlands numbers to the same hourly budget', async () => {
    const zimbabwe = harness({
      async send() {
        return { sid: `VE${'a'.repeat(32)}` };
      },
      async check() {
        return false;
      },
    });
    for (const phone of ['0771234567', '+263771234567', '263771234567']) {
      await zimbabwe.service.startRegistration(AuthSubjectRole.CUSTOMER, { ...customerBody(), phone }, '203.0.113.260');
      zimbabwe.now.setTime(zimbabwe.now.getTime() + 61_000);
    }
    const latestZimbabwe = zimbabwe.challenges[zimbabwe.challenges.length - 1]!;
    zimbabwe.now.setTime(latestZimbabwe.providerAcceptedAt!.getTime() + TWILIO_OTP_VALIDITY_MS);
    await zimbabwe.service.startRegistration(AuthSubjectRole.RIDER, { ...riderBody(), phone: '0771234567' }, '203.0.113.261');
    zimbabwe.now.setTime(zimbabwe.now.getTime() + 61_000);
    await zimbabwe.service.startRegistration(AuthSubjectRole.RIDER, { ...riderBody(), phone: '+263771234567' }, '203.0.113.262');
    zimbabwe.now.setTime(zimbabwe.now.getTime() + 61_000);
    const deniedZimbabwe = await expectFailure(
      zimbabwe.service.startRegistration(AuthSubjectRole.RIDER, { ...riderBody(), phone: '263771234567' }, '203.0.113.263'),
    );
    expect(deniedZimbabwe.message).toBe('Too many verification attempts. Try again later.');
    expect(zimbabwe.challenges.filter((row) => row.phone === PHONE && row.sendCount > 0)).toHaveLength(5);

    const dutch = harness({
      async send() {
        return { sid: `VE${'9'.repeat(32)}` };
      },
      async check() {
        return false;
      },
    });
    const dutchPhone = '+31612345678';
    await dutch.service.startRegistration(AuthSubjectRole.CUSTOMER, { ...customerBody(), phone: '0612345678' }, '203.0.113.270');
    dutch.now.setTime(dutch.challenges[0]!.providerAcceptedAt!.getTime() + TWILIO_OTP_VALIDITY_MS);
    for (let index = 0; index < 3; index += 1) {
      await dutch.service.startRegistration(AuthSubjectRole.RIDER, { ...riderBody(), phone: '+31612345678' }, '203.0.113.271');
      dutch.now.setTime(dutch.now.getTime() + 61_000);
    }
    await dutch.service.startRegistration(AuthSubjectRole.RIDER, { ...riderBody(), phone: '0612345678' }, '203.0.113.272');
    dutch.now.setTime(dutch.now.getTime() + 61_000);
    const deniedDutch = await expectFailure(
      dutch.service.startRegistration(AuthSubjectRole.RIDER, { ...riderBody(), phone: '+31612345678' }, '203.0.113.273'),
    );
    expect(deniedDutch.message).toBe('Too many verification attempts. Try again later.');
    expect(dutch.challenges.every((row) => row.phone === dutchPhone)).toBe(true);
    expect(dutch.challenges.filter((row) => row.sendCount > 0)).toHaveLength(5);
  });

  it('still rejects expired, locked, cooling-down and reused codes', async () => {
    const ctx = harness({
      async send() {
        return { sid: `VE${'7'.repeat(32)}` };
      },
      async check(_phone: string, code: string) {
        return code === CODE;
      },
    });
    await ctx.service.startRegistration(AuthSubjectRole.RIDER, riderBody(), '203.0.113.290');
    await expect(ctx.service.resendRegistration(AuthSubjectRole.RIDER, { phone: PHONE }, '203.0.113.290'))
      .rejects.toBeInstanceOf(TooManyRequestsException);
    ctx.now.setTime(ctx.challenges[0]!.expiresAt.getTime());
    await expect(ctx.service.verifyRegistration(AuthSubjectRole.RIDER, { phone: PHONE, code: CODE }))
      .rejects.toBeInstanceOf(UnauthorizedException);
    expect(ctx.challenges[0]?.status).toBe(AuthChallengeStatus.EXPIRED);

    const locked = harness({
      async send() {
        return { sid: `VE${'8'.repeat(32)}` };
      },
      async check() {
        return false;
      },
    });
    await locked.service.startRegistration(AuthSubjectRole.RIDER, riderBody(), '203.0.113.291');
    for (let attempt = 0; attempt < OTP_MAX_CHECK_ATTEMPTS; attempt += 1) {
      await expect(locked.service.verifyRegistration(AuthSubjectRole.RIDER, { phone: PHONE, code: '000000' }))
        .rejects.toBeInstanceOf(UnauthorizedException);
    }
    expect(locked.challenges[0]?.status).toBe(AuthChallengeStatus.LOCKED);
    await expect(locked.service.verifyRegistration(AuthSubjectRole.RIDER, { phone: PHONE, code: CODE }))
      .rejects.toBeInstanceOf(TooManyRequestsException);

    const used = harness({
      async send() {
        return { sid: `VE${'6'.repeat(32)}` };
      },
      async check(_phone: string, code: string) {
        return code === CODE;
      },
    });
    await used.service.startRegistration(AuthSubjectRole.CUSTOMER, customerBody(), '203.0.113.292');
    await used.service.verifyRegistration(AuthSubjectRole.CUSTOMER, { phone: PHONE, code: CODE });
    await expect(used.service.verifyRegistration(AuthSubjectRole.CUSTOMER, { phone: PHONE, code: CODE }))
      .rejects.toBeInstanceOf(UnauthorizedException);
    expect(used.challenges[0]?.status).toBe(AuthChallengeStatus.VERIFIED);
  });
});

function riderBody() {
  return {
    phone: '0771234567',
    fullName: 'Tatenda Moyo',
    address: '12 Samora Machel Avenue',
    whatsappConsent: true,
  };
}

function disableWhatsAppProvider(): void {
  delete process.env.WHATSAPP_VERIFICATION_ENABLED;
  delete process.env.WHATSAPP_VERIFICATION_PROVIDER;
  delete process.env.WHATSAPP_VERIFICATION_SERVICE_SID;
  delete process.env.WHATSAPP_VERIFICATION_SENDER;
}

function customerBody() {
  return {
    phone: PHONE,
    accountKind: 'INDIVIDUAL',
    fullName: 'Rudo Ncube',
    address: '4 Jason Moyo',
    whatsappConsent: true,
  };
}

const INFOBIP_SECRET = 'h'.repeat(48);
const INFOBIP_ENV_KEYS = [
  'WHATSAPP_VERIFICATION_ENABLED',
  'WHATSAPP_VERIFICATION_PROVIDER',
  'INFOBIP_BASE_URL',
  'INFOBIP_API_KEY',
  'INFOBIP_WHATSAPP_SENDER',
  'INFOBIP_WHATSAPP_TEMPLATE',
  'INFOBIP_WHATSAPP_TEMPLATE_LANGUAGE',
  'INFOBIP_OTP_HMAC_SECRET',
] as const;

function infobipEnv(): NodeJS.ProcessEnv {
  const previous: NodeJS.ProcessEnv = {};
  for (const key of INFOBIP_ENV_KEYS) {
    previous[key] = process.env[key];
  }
  process.env.WHATSAPP_VERIFICATION_ENABLED = 'true';
  process.env.WHATSAPP_VERIFICATION_PROVIDER = 'infobip';
  process.env.INFOBIP_BASE_URL = 'https://example.test';
  process.env.INFOBIP_API_KEY = 'k'.repeat(40);
  process.env.INFOBIP_WHATSAPP_SENDER = '447860088970';
  process.env.INFOBIP_WHATSAPP_TEMPLATE = 'authentication';
  process.env.INFOBIP_WHATSAPP_TEMPLATE_LANGUAGE = 'en';
  process.env.INFOBIP_OTP_HMAC_SECRET = INFOBIP_SECRET;
  return previous;
}

function restoreEnv(previous: NodeJS.ProcessEnv): void {
  for (const key of INFOBIP_ENV_KEYS) {
    if (previous[key] === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = previous[key];
    }
  }
}

function infobipHarness(fail = false) {
  let plainCode = '';
  const ctx = harness({
    async send(_phone, context) {
      if (!context) {
        throw new ServiceUnavailableException('WhatsApp verification is unavailable');
      }
      if (fail) {
        throw new ServiceUnavailableException('WhatsApp could not deliver the verification code to this number. On a trial account, only the number verified with Infobip can receive it.');
      }
      plainCode = '654321';
      return {
        sid: context.challengeId,
        codeHash: hashInfobipOtp(INFOBIP_SECRET, {
          challengeId: context.challengeId,
          phone: context.phone,
          purpose: context.purpose,
          code: plainCode,
        }),
      };
    },
    async check(phone, code, context) {
      if (!context?.codeHash) {
        return false;
      }
      return verifyInfobipOtp(INFOBIP_SECRET, {
        challengeId: context.challengeId,
        phone,
        purpose: context.purpose,
        code,
      }, context.codeHash);
    },
  });
  infobipEnv();
  return {
    ...ctx,
    get plainCode() {
      return plainCode;
    },
  };
}

function asSession(result: RiderVerificationResult): AuthTokens {
  if (!('accessToken' in result)) {
    throw new Error('expected a session');
  }
  return result;
}

function registrationToken(value: unknown): string {
  if (!value || typeof value !== 'object' || !('registrationToken' in value) || typeof value.registrationToken !== 'string') {
    throw new Error('expected a registration proof');
  }
  return value.registrationToken;
}

function harness(verificationOverride?: PhoneVerificationProvider) {
  if (!process.env.JWT_ACCESS_SECRET || process.env.JWT_ACCESS_SECRET.length < 32) {
    process.env.JWT_ACCESS_SECRET = '0123456789abcdef0123456789abcdef';
  }
  process.env.WHATSAPP_VERIFICATION_ENABLED = 'true';
  process.env.WHATSAPP_VERIFICATION_PROVIDER = 'twilio';
  process.env.WHATSAPP_VERIFICATION_SERVICE_SID = `VA${'c'.repeat(32)}`;
  process.env.WHATSAPP_VERIFICATION_SENDER = '+263771000000';
  const users: UserRow[] = [];
  const challenges: ChallengeRow[] = [];
  const sessions: SessionRow[] = [];
  const wallets: string[] = [];
  const walletFailure = { next: false };
  const sent: string[] = [];
  const checks: string[] = [];
  const issued: string[] = [];
  const now = new Date(NOW);
  const db = memory(users, challenges, sessions, wallets, walletFailure);
  const verification: PhoneVerificationProvider = verificationOverride ?? {
    async send(phone: string) {
      sent.push(phone);
      return { sid: `VE${sent.length}` };
    },
    async check(_phone: string, code: string) {
      checks.push(code);
      return code === CODE;
    },
  };
  const sessionService = {
    async issue(_writer: unknown, userId: string) {
      issued.push(userId);
      sessions.push({ userId, revokedAt: null });
      return {
        accessToken: 'access',
        refreshToken: 'refresh',
        accessTokenExpiresAt: 'soon',
        refreshTokenExpiresAt: 'later',
      };
    },
    async revokeAll(userId: string, writer: typeof db) {
      await writer.refreshSession.updateMany({
        where: { userId, revokedAt: null },
        data: { revokedAt: new Date() },
      });
    },
  };
  const clock: Clock = {
    concealmentMs: 0,
    now: () => new Date(now.getTime()),
    pause: () => Promise.resolve(),
  };
  return {
    users,
    challenges,
    sessions,
    wallets,
    sent,
    checks,
    issued,
    now,
    failNextWallet() {
      walletFailure.next = true;
    },
    service: new WhatsAppAuthService(
      db as unknown as PrismaService,
      sessionService as unknown as SessionService,
      verification,
      clock,
    ),
  };
}

function user(overrides: Partial<UserRow> = {}): UserRow {
  return {
    id: randomUUID(),
    fullName: 'Tatenda Moyo',
    phone: PHONE,
    role: UserRole.RIDER,
    accountStatus: AccountStatus.PENDING,
    phoneVerifiedAt: null,
    passwordHash: 'stored-hash',
    whatsappConsentAt: NOW,
    privateTestAccount: false,
    riderProfile: { id: randomUUID(), approvalStatus: RiderApprovalStatus.PENDING, address: null },
    customerAccount: null,
    ...overrides,
  };
}

type UserRow = {
  id: string;
  fullName: string;
  phone: string;
  role: UserRole;
  accountStatus: AccountStatus;
  phoneVerifiedAt: Date | null;
  passwordHash: string | null;
  whatsappConsentAt: Date | null;
  privateTestAccount: boolean;
  riderProfile: { id: string; approvalStatus: RiderApprovalStatus; address: string | null } | null;
  customerAccount: { id: string; address?: string | null } | null;
};

type ChallengeRow = {
  id: string;
  phone: string;
  subjectRole: AuthSubjectRole;
  purpose: AuthPurpose;
  channel: VerificationChannel;
  status: AuthChallengeStatus;
  sendCount: number;
  checkAttempts: number;
  lockedUntil: Date | null;
  expiresAt: Date;
  ipHash: string | null;
  twilioSid: string | null;
  codeHash: string | null;
  createdAt: Date;
  providerAcceptedAt: Date | null;
  providerAcceptanceUnresolved: boolean;
};

type SessionRow = { userId: string; revokedAt: Date | null };

function memory(
  users: UserRow[],
  challenges: ChallengeRow[],
  sessions: SessionRow[],
  wallets: string[],
  walletFailure: { next: boolean },
) {
  const db = {
    user: {
      async create({ data }: { data: Partial<UserRow> & { phone: string } }) {
        const created: UserRow = {
          id: randomUUID(),
          fullName: data.fullName ?? '',
          phone: data.phone,
          role: data.role ?? UserRole.RIDER,
          accountStatus: data.accountStatus ?? AccountStatus.PENDING,
          phoneVerifiedAt: data.phoneVerifiedAt ?? null,
          passwordHash: data.passwordHash ?? null,
          whatsappConsentAt: data.whatsappConsentAt ?? null,
          privateTestAccount: data.privateTestAccount === true,
          riderProfile: null,
          customerAccount: null,
        };
        users.push(created);
        return created;
      },
      async findUnique({ where }: { where: { phone?: string; id?: string } }) {
        const found = users.find((row) => (where.id ? row.id === where.id : row.phone === where.phone));
        return found ? { ...found, riderProfile: found.riderProfile, customerAccount: found.customerAccount } : null;
      },
      async findUniqueOrThrow(input: { where: { id?: string; phone?: string } }): Promise<UserRow> {
        const found = await db.user.findUnique(input);
        if (!found) {
          throw new Error('missing user');
        }
        return found;
      },
      async update({ where, data }: { where: { id: string }; data: Record<string, unknown> }) {
        const found = users.find((row) => row.id === where.id);
        if (!found) {
          throw new Error('missing user');
        }
        const { customerAccount, riderProfile, ...rest } = data;
        Object.assign(found, rest);
        if (customerAccount && typeof customerAccount === 'object' && 'update' in customerAccount && found.customerAccount) {
          Object.assign(found.customerAccount, (customerAccount as { update: object }).update);
        }
        if (riderProfile && typeof riderProfile === 'object' && 'update' in riderProfile && found.riderProfile) {
          Object.assign(found.riderProfile, (riderProfile as { update: object }).update);
        }
        return found;
      },
    },
    riderProfile: {
      async create({ data }: { data: { userId: string; approvalStatus: RiderApprovalStatus; address?: string | null } }) {
        const profile = { id: randomUUID(), approvalStatus: data.approvalStatus, address: data.address ?? null };
        const owner = users.find((row) => row.id === data.userId);
        if (owner) {
          owner.riderProfile = profile;
        }
        return profile;
      },
    },
    customerAccount: {
      async create({ data }: { data: { userId: string; address?: string | null } }) {
        const account = { id: randomUUID(), address: data.address ?? null };
        const owner = users.find((row) => row.id === data.userId);
        if (owner) {
          owner.customerAccount = account;
        }
        return account;
      },
    },
    riderWallet: {
      async findUnique({ where }: { where: { riderProfileId_currency?: { riderProfileId: string; currency: string } } }) {
        const key = where.riderProfileId_currency;
        if (!key) return null;
        return wallets.includes(`${key.riderProfileId}:${key.currency}`)
          ? { riderProfileId: key.riderProfileId, currency: key.currency }
          : null;
      },
      async create({ data }: { data: { riderProfileId: string; currency?: string } }) {
        if (walletFailure.next) {
          walletFailure.next = false;
          throw new Error('wallet write failed');
        }
        wallets.push(`${data.riderProfileId}:${data.currency ?? 'USD'}`);
        return data;
      },
    },
    authChallenge: {
      async create({ data }: { data: Partial<ChallengeRow> & { phone: string } }) {
        const created: ChallengeRow = {
          id: randomUUID(),
          phone: data.phone,
          subjectRole: data.subjectRole ?? AuthSubjectRole.RIDER,
          purpose: data.purpose ?? AuthPurpose.WHATSAPP_REGISTRATION,
          channel: data.channel ?? VerificationChannel.WHATSAPP,
          status: data.status ?? AuthChallengeStatus.PENDING,
          sendCount: data.sendCount ?? 1,
          checkAttempts: data.checkAttempts ?? 0,
          lockedUntil: data.lockedUntil ?? null,
          expiresAt: data.expiresAt ?? NOW,
          ipHash: data.ipHash ?? null,
          twilioSid: data.twilioSid ?? null,
          codeHash: data.codeHash ?? null,
          createdAt: data.createdAt ?? NOW,
          providerAcceptedAt: data.providerAcceptedAt ?? null,
          providerAcceptanceUnresolved: data.providerAcceptanceUnresolved ?? false,
        };
        challenges.push(created);
        return created;
      },
      async update({ where, data }: { where: { id: string }; data: Partial<ChallengeRow> }) {
        const found = challenges.find((row) => row.id === where.id);
        if (!found) {
          throw new Error('missing challenge');
        }
        Object.assign(found, data);
        return found;
      },
      async updateMany({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) {
        const matches = challenges.filter((row) => matchesWhere(row, where));
        matches.forEach((row) => applyChallengeUpdate(row, data));
        return { count: matches.length };
      },
      async findFirst({ where, orderBy }: { where: Record<string, unknown>; orderBy?: { createdAt: 'desc' } }) {
        const matches = challenges.filter((row) => matchesWhere(row, where));
        if (orderBy?.createdAt === 'desc') {
          matches.sort((left, right) => right.createdAt.getTime() - left.createdAt.getTime());
        }
        return matches[0] ?? null;
      },
      async count({ where }: { where: Record<string, unknown> }) {
        return challenges.filter((row) => matchesWhere(row, where)).length;
      },
      async findMany({ where, orderBy }: { where: Record<string, unknown>; orderBy?: { createdAt: 'desc' } }) {
        const matches = challenges.filter((row) => matchesWhere(row, where));
        if (orderBy?.createdAt === 'desc') {
          matches.sort((left, right) => right.createdAt.getTime() - left.createdAt.getTime());
        }
        return matches;
      },
    },
    async $queryRaw(query?: unknown, ...values: unknown[]) {
      return reservedCheckAttempt(query, challenges, values) ?? [];
    },
    async $executeRaw() {
      return 0;
    },
    refreshSession: {
      async updateMany({ where, data }: { where: Record<string, unknown>; data: Partial<SessionRow> }) {
        const matches = sessions.filter((row) => matchesWhere(row, where));
        matches.forEach((row) => Object.assign(row, data));
        return { count: matches.length };
      },
    },
    async $transaction<T>(callback: (writer: object) => Promise<T>) {
      let userSnapshot = users.map((row) => ({
        ...row,
        riderProfile: row.riderProfile ? { ...row.riderProfile } : null,
        customerAccount: row.customerAccount ? { ...row.customerAccount } : null,
      }));
      let challengeSnapshot = challenges.map((row) => ({ ...row }));
      let walletSnapshot = [...wallets];
      const releases: Array<() => void> = [];
      const remember = () => {
        userSnapshot = users.map((row) => ({
          ...row,
          riderProfile: row.riderProfile ? { ...row.riderProfile } : null,
          customerAccount: row.customerAccount ? { ...row.customerAccount } : null,
        }));
        challengeSnapshot = challenges.map((row) => ({ ...row }));
        walletSnapshot = [...wallets];
      };
      const tx = {
        ...db,
        async $executeRaw(query: unknown, ...values: unknown[]) {
          const key = advisoryLockKey(query, values);
          if (key) {
            releases.push(await acquireAdvisoryLock(key, lockQueues));
            remember();
          }
          return 0;
        },
        async $queryRaw(query?: unknown, ...values: unknown[]) {
          const reserved = reservedCheckAttempt(query, challenges, values);
          if (reserved) {
            return reserved;
          }
          const key = advisoryLockKey(query, values);
          if (key) {
            releases.push(await acquireAdvisoryLock(key, lockQueues));
            remember();
            return [];
          }
          return [];
        },
      };
      try {
        return await callback(tx);
      } catch (error) {
        users.splice(0, users.length, ...userSnapshot);
        challenges.splice(0, challenges.length, ...challengeSnapshot);
        wallets.splice(0, wallets.length, ...walletSnapshot);
        throw error;
      } finally {
        while (releases.length > 0) {
          releases.pop()?.();
        }
      }
    },
  };
  const lockQueues = new Map<string, Promise<void>>();
  return db;
}

function reservedCheckAttempt(
  query: unknown,
  challenges: ChallengeRow[],
  values: unknown[],
): Array<{ check_attempts: number }> | null {
  const sql = query as { strings?: string[]; values?: unknown[] };
  const strings = Array.isArray(query) ? query : sql.strings;
  const text = Array.isArray(strings) ? strings.join(' ') : '';
  if (!text.includes('otp_reserve_check_attempt')) {
    return null;
  }
  const bound = Array.isArray(query) ? values : sql.values ?? [];
  const id = String(bound[0] ?? '');
  const row = challenges.find((challenge) => challenge.id === id);
  if (!row || row.status !== AuthChallengeStatus.PENDING || row.checkAttempts >= OTP_MAX_CHECK_ATTEMPTS) {
    return [];
  }
  row.checkAttempts += 1;
  return [{ check_attempts: row.checkAttempts }];
}

function advisoryLockKey(query: unknown, values: unknown[]): string | null {
  const text = describeSql(query, values);
  return text.includes('pg_advisory_xact_lock') ? text : null;
}

function describeSql(query: unknown, values: unknown[]): string {
  if (Array.isArray(query)) {
    return `${query.join('\u0000')}\u0000${JSON.stringify(values)}`;
  }
  if (query && typeof query === 'object' && Array.isArray((query as { strings?: unknown }).strings)) {
    const sql = query as { strings: string[]; values?: unknown[] };
    return `${sql.strings.join('\u0000')}\u0000${JSON.stringify(sql.values ?? [])}`;
  }
  return `${String(query)}${JSON.stringify(values)}`;
}

function acquireAdvisoryLock(key: string, queues: Map<string, Promise<void>>): Promise<() => void> {
  const previous = queues.get(key) ?? Promise.resolve();
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  queues.set(key, previous.then(() => gate));
  return previous.then(() => release);
}

function applyChallengeUpdate(row: ChallengeRow, data: Record<string, unknown>): void {
  const next = { ...data };
  const attempts = next.checkAttempts;
  if (attempts && typeof attempts === 'object' && 'increment' in attempts) {
    row.checkAttempts += Number((attempts as { increment: number }).increment);
    delete next.checkAttempts;
  }
  Object.assign(row, next);
}

function matchesWhere(row: object, where: Record<string, unknown>): boolean {
  return Object.entries(where).every(([key, expected]) => {
    const actual = (row as Record<string, unknown>)[key];
    if (expected && typeof expected === 'object' && !(expected instanceof Date)) {
      const filter = expected as { gte?: Date | number; gt?: Date | number; lt?: number; not?: unknown };
      if (filter.gte instanceof Date) {
        return actual instanceof Date && actual.getTime() >= filter.gte.getTime();
      }
      if (typeof filter.gte === 'number') {
        return typeof actual === 'number' && actual >= filter.gte;
      }
      if (filter.gt instanceof Date) {
        return actual instanceof Date && actual.getTime() > filter.gt.getTime();
      }
      if (typeof filter.gt === 'number') {
        return typeof actual === 'number' && actual > filter.gt;
      }
      if (typeof filter.lt === 'number') {
        return typeof actual === 'number' && actual < filter.lt;
      }
      if ('not' in filter) {
        return actual !== filter.not;
      }
    }
    return actual === expected;
  });
}

async function waitFor(ready: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    if (ready()) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  throw new Error('timed out waiting for the provider call');
}

async function expectFailure(promise: Promise<unknown>): Promise<Error> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof Error) {
      return error;
    }
  }
  throw new Error('expected a failure');
}
