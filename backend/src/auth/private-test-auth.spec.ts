import { describe, expect, it } from 'vitest';
import { AuthPurpose } from '../generated/prisma/client.js';
import {
  PrivateTestAuthConfigurationError,
  assertPrivateTestAuth,
  privateTestChallengeCode,
  privateTestCodeForPhone,
} from './private-test-auth.js';

describe('hosted Development private authentication', () => {
  const phone = '+263770000641';
  const env = {
    PRIVATE_TEST_AUTH_ENABLED: 'true',
    RIDERS_DEPLOY_ENV: 'development',
    RAILWAY_ENVIRONMENT_NAME: 'development',
    PRIVATE_TEST_AUTH_PHONE: phone,
    PRIVATE_TEST_AUTH_CODE: '473289',
  };

  it('only authorizes the configured number and never substitutes the default code', () => {
    expect(privateTestChallengeCode(phone, AuthPurpose.WHATSAPP_REGISTRATION, null, env)).toBe(env.PRIVATE_TEST_AUTH_CODE);
    expect(privateTestChallengeCode('+263770000642', AuthPurpose.WHATSAPP_REGISTRATION, null, env)).toBeNull();
    expect(privateTestChallengeCode(phone, AuthPurpose.WHATSAPP_REGISTRATION, null, { ...env, PRIVATE_TEST_AUTH_CODE: '' })).toBeNull();
    expect(privateTestChallengeCode(phone, AuthPurpose.WHATSAPP_REGISTRATION, null, { ...env, PRIVATE_TEST_AUTH_CODE: '000000' })).toBeNull();
    expect(privateTestChallengeCode(phone, AuthPurpose.LOGIN, { privateTestAccount: false }, env)).toBeNull();
    expect(privateTestChallengeCode(phone, AuthPurpose.LOGIN, { privateTestAccount: true }, env)).toBe(env.PRIVATE_TEST_AUTH_CODE);
  });

  it('refuses scoped credentials outside Railway Development or when disabled', () => {
    expect(privateTestChallengeCode(phone, AuthPurpose.WHATSAPP_REGISTRATION, null, { ...env, RAILWAY_ENVIRONMENT_NAME: 'production' })).toBeNull();
    expect(privateTestChallengeCode(phone, AuthPurpose.WHATSAPP_REGISTRATION, null, { ...env, PRIVATE_TEST_AUTH_ENABLED: 'false' })).toBeNull();
    expect(() => assertPrivateTestAuth(env)).not.toThrow();
    expect(() => assertPrivateTestAuth({ ...env, PRIVATE_TEST_AUTH_ENABLED: 'false' })).not.toThrow();
  });

  it('never accepts the fixed code in production, whatever the other flags say', () => {
    const productionFlags = [
      { RIDERS_DEPLOY_ENV: 'production', RAILWAY_ENVIRONMENT_NAME: 'production' },
      { RIDERS_DEPLOY_ENV: 'production', RAILWAY_ENVIRONMENT_NAME: 'development', PRIVATE_TEST_AUTH_PHONE: phone, PRIVATE_TEST_AUTH_CODE: '473289' },
      { RIDERS_DEPLOY_ENV: 'development', RAILWAY_ENVIRONMENT_NAME: 'production', PRIVATE_TEST_AUTH_PHONE: phone, PRIVATE_TEST_AUTH_CODE: '473289' },
      { RIDERS_DEPLOY_ENV: 'development', RAILWAY_ENVIRONMENT: 'production', RAILWAY_ENVIRONMENT_NAME: 'development', PRIVATE_TEST_AUTH_PHONE: phone, PRIVATE_TEST_AUTH_CODE: '473289' },
      { RIDERS_DEPLOY_ENV: 'production' },
      {},
    ];
    for (const flags of productionFlags) {
      const candidate = { PRIVATE_TEST_AUTH_ENABLED: 'true', ...flags };
      expect(privateTestCodeForPhone(phone, candidate)).toBeNull();
      expect(privateTestChallengeCode(phone, AuthPurpose.WHATSAPP_REGISTRATION, null, candidate)).toBeNull();
      expect(privateTestChallengeCode(phone, AuthPurpose.LOGIN, { privateTestAccount: true }, candidate)).toBeNull();
      expect(() => assertPrivateTestAuth(candidate)).toThrow(PrivateTestAuthConfigurationError);
    }
    expect(privateTestCodeForPhone(phone, { ...env, PRIVATE_TEST_AUTH_CODE: '000000' })).toBeNull();
  });

  it('fails closed when development testing is only partly configured', () => {
    const incomplete = [
      { ...env, PRIVATE_TEST_AUTH_PHONE: '' },
      { ...env, PRIVATE_TEST_AUTH_CODE: '12345' },
      { ...env, PRIVATE_TEST_AUTH_CODE: '000000' },
      { ...env, RIDERS_DEPLOY_ENV: 'staging' },
      { ...env, RAILWAY_ENVIRONMENT_NAME: '' },
    ];
    for (const candidate of incomplete) {
      expect(privateTestCodeForPhone(phone, candidate)).toBeNull();
      expect(privateTestChallengeCode(phone, AuthPurpose.WHATSAPP_REGISTRATION, null, candidate)).toBeNull();
      expect(privateTestChallengeCode(phone, AuthPurpose.LOGIN, { privateTestAccount: true }, candidate)).toBeNull();
      expect(() => assertPrivateTestAuth(candidate)).toThrow(PrivateTestAuthConfigurationError);
    }
  });
});
