import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { AuthPurpose } from '../generated/prisma/client.js';

export const PRIVATE_TEST_CODE = '000000';
const SID_PREFIX = 'private-test-auth:';

export function privateTestAuthEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.PRIVATE_TEST_AUTH_ENABLED === 'true';
}

export function privateTestCodeForPhone(phone: string, env: NodeJS.ProcessEnv = process.env): string | null {
  if (!privateTestAuthEnabled(env)) return null;
  if (env.RIDERS_DEPLOY_ENV !== 'development' && !env.PRIVATE_TEST_AUTH_PHONE && !env.PRIVATE_TEST_AUTH_CODE) {
    return PRIVATE_TEST_CODE;
  }
  const code = env.PRIVATE_TEST_AUTH_CODE?.trim();
  return env.RIDERS_DEPLOY_ENV === 'development'
    && env.RAILWAY_ENVIRONMENT_NAME === 'development'
    && env.PRIVATE_TEST_AUTH_PHONE === phone
    && code && /^\d{6}$/.test(code) && code !== PRIVATE_TEST_CODE
    ? code
    : null;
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
