import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { AuthPurpose } from '../generated/prisma/client.js';

export const PRIVATE_TEST_CODE = '000000';
const SID_PREFIX = 'private-test-auth:';
const PHONE_PATTERN = /^\+[1-9][0-9]{7,14}$/;
const CODE_PATTERN = /^\d{6}$/;

export class PrivateTestAuthConfigurationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PrivateTestAuthConfigurationError';
  }
}

export function privateTestAuthEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.PRIVATE_TEST_AUTH_ENABLED === 'true';
}

// A private-test code exists only for one explicitly configured phone on the
// Railway development service. Every other configuration, including a fixed
// code and any production flag combination, authorizes nothing.
export function privateTestMisconfiguration(env: NodeJS.ProcessEnv = process.env): string | null {
  if (!privateTestAuthEnabled(env)) return null;
  if (
    env.RIDERS_DEPLOY_ENV === 'production'
    || env.RAILWAY_ENVIRONMENT_NAME === 'production'
    || env.RAILWAY_ENVIRONMENT === 'production'
  ) {
    return 'Private test authentication is refused in production';
  }
  if (env.RIDERS_DEPLOY_ENV !== 'development' || env.RAILWAY_ENVIRONMENT_NAME !== 'development') {
    return 'Private test authentication requires the development environment';
  }
  const phone = env.PRIVATE_TEST_AUTH_PHONE?.trim() ?? '';
  const code = env.PRIVATE_TEST_AUTH_CODE?.trim() ?? '';
  if (!PHONE_PATTERN.test(phone) || !CODE_PATTERN.test(code) || code === PRIVATE_TEST_CODE) {
    return 'Private test authentication requires one development phone and a code other than 000000';
  }
  return null;
}

export function assertPrivateTestAuth(env: NodeJS.ProcessEnv = process.env): void {
  const problem = privateTestMisconfiguration(env);
  if (problem) {
    throw new PrivateTestAuthConfigurationError(problem);
  }
}

export function privateTestCodeForPhone(phone: string, env: NodeJS.ProcessEnv = process.env): string | null {
  if (!privateTestAuthEnabled(env) || privateTestMisconfiguration(env)) return null;
  const code = env.PRIVATE_TEST_AUTH_CODE?.trim();
  return env.PRIVATE_TEST_AUTH_PHONE === phone && code ? code : null;
}

export function privateTestChallengeCode(
  phone: string,
  purpose: AuthPurpose,
  user: { privateTestAccount: boolean } | null,
  env: NodeJS.ProcessEnv = process.env,
): string | null {
  return user?.privateTestAccount === true || (!user && purpose === AuthPurpose.WHATSAPP_REGISTRATION)
    ? privateTestCodeForPhone(phone, env)
    : null;
}

export function stampPrivateTestChallenge(input: {
  challengeId: string;
  phone: string;
  purpose: string;
  code: string;
}): { sid: string; codeHash: string } {
  return {
    sid: `${SID_PREFIX}${randomBytes(16).toString('hex')}`,
    codeHash: privateTestCodeHash(input),
  };
}

export function isPrivateTestChallenge(sid: string | null | undefined): boolean {
  return typeof sid === 'string' && sid.startsWith(SID_PREFIX);
}

export function privateTestCodeMatches(
  code: string,
  challenge: { id: string; phone: string; purpose: string; twilioSid: string | null; codeHash: string | null },
): boolean {
  if (!isPrivateTestChallenge(challenge.twilioSid) || !challenge.codeHash || !/^[a-f0-9]{64}$/i.test(challenge.codeHash)) {
    return false;
  }
  const actual = Buffer.from(privateTestCodeHash({
    challengeId: challenge.id,
    phone: challenge.phone,
    purpose: challenge.purpose,
    code,
  }), 'hex');
  const expected = Buffer.from(challenge.codeHash, 'hex');
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

function privateTestCodeHash(input: {
  challengeId: string;
  phone: string;
  purpose: string;
  code: string;
}): string {
  return createHash('sha256')
    .update(`${input.challengeId}\0${input.phone}\0${input.purpose}\0${input.code}`)
    .digest('hex');
}
