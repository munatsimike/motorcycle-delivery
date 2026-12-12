import { ServiceUnavailableException } from '@nestjs/common';
import { afterEach, describe, expect, it } from 'vitest';
import {
  assertEcocashConfiguration,
  assertEcocashRailwaySandbox,
  ECOCASH_RECONCILE_DEFAULT_MAX_AGE_MS,
  ECOCASH_RECONCILE_INTERVAL_MS,
  ecocashAutoCreditEnabled,
  ecocashCreditProvider,
  ecocashReconcileMaxAgeMs,
  ecocashReconciliationEnabled,
  ecocashSandboxRiderAllowed,
  ecocashTopUpInitiationEnabled,
  EcocashConfigurationError,
  readEcocashSandboxConfig,
} from './ecocash-config.js';

const ENABLED = {
  NODE_ENV: 'development',
  ECOCASH_ENABLED: 'true',
  ECOCASH_ENVIRONMENT: 'sandbox',
  ECOCASH_SANDBOX_BASE_URL: 'https://developers.ecocash.co.zw',
  ECOCASH_USERNAME: 'sandbox-user',
  ECOCASH_PASSWORD: 'sandbox-pass',
  ECOCASH_MERCHANT_CODE: 'ABC123',
  ECOCASH_MERCHANT_NUMBER: '771234567',
  ECOCASH_MERCHANT_PIN: '2468',
  ECOCASH_TERMINAL_ID: 'TERM01',
  ECOCASH_LOCATION: 'Harare',
  ECOCASH_SUPER_MERCHANT_NAME: 'Riders',
  ECOCASH_MERCHANT_NAME: 'Riders',
  ECOCASH_PURCHASE_CATEGORY: 'Online Payment',
  ECOCASH_CHARGE_DESCRIPTION: 'Riders wallet top-up',
};

const previous = new Map<string, string | undefined>();
const TEST_RIDER = '00000000-0000-7000-8000-000000000001';
const RAILWAY_SANDBOX = {
  ...ENABLED,
  NODE_ENV: 'production',
  RAILWAY_ENVIRONMENT_NAME: 'ecocash-sandbox',
  RAILWAY_PROJECT_ID: '00000000-0000-4000-8000-000000000001',
  RAILWAY_ENVIRONMENT_ID: '00000000-0000-4000-8000-000000000002',
  RAILWAY_SERVICE_ID: '00000000-0000-4000-8000-000000000003',
  ECOCASH_RAILWAY_SANDBOX_ENABLED: 'true',
  ECOCASH_RAILWAY_SANDBOX_PROJECT_ID: '00000000-0000-4000-8000-000000000001',
  ECOCASH_RAILWAY_SANDBOX_ENVIRONMENT_ID: '00000000-0000-4000-8000-000000000002',
  ECOCASH_RAILWAY_SANDBOX_SERVICE_ID: '00000000-0000-4000-8000-000000000003',
  ECOCASH_RAILWAY_SANDBOX_DATABASE_HOST: 'postgres-sandbox.railway.internal',
  DATABASE_URL: 'postgresql://test:test@postgres-sandbox.railway.internal:5432/riders_ecocash_sandbox',
  ECOCASH_RAILWAY_SANDBOX_RIDER_PROFILE_IDS: TEST_RIDER,
  ECOCASH_TOP_UP_ENABLED: 'true',
  ECOCASH_RECONCILIATION_ENABLED: 'true',
  ECOCASH_AUTO_CREDIT_ENABLED: 'true',
};

describe('EcoCash sandbox configuration', () => {

  afterEach(() => {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    previous.clear();
  });

  it('starts without credentials while payments are disabled', () => {
    expect(() => assertEcocashConfiguration({
      ...ENABLED,
      ECOCASH_ENABLED: 'false',
      ECOCASH_ENVIRONMENT: 'production',
      ECOCASH_PASSWORD: '',
      ECOCASH_MERCHANT_PIN: '',
    })).not.toThrow();
    expect(() => readEcocashSandboxConfig({ ECOCASH_ENABLED: 'false' })).toThrow(ServiceUnavailableException);
  });

  it('rejects production and non-sandbox endpoints without echoing secrets', () => {
    expect(() => readEcocashSandboxConfig({ ...ENABLED, ECOCASH_ENVIRONMENT: 'production' })).toThrow(EcocashConfigurationError);
    expect(() => readEcocashSandboxConfig({
      ...ENABLED,
      ECOCASH_SANDBOX_BASE_URL: 'https://pay.example.com/payment/v1/transactions/amount/',
    })).toThrow(EcocashConfigurationError);
    try {
      readEcocashSandboxConfig({ ...ENABLED, ECOCASH_PASSWORD: 'short', RAILWAY_ENVIRONMENT: 'production' });
    } catch (error) {
      const message = error instanceof Error ? error.message : '';
      expect(message).not.toContain('sandbox-pass');
      expect(message).not.toContain('2468');
      expect(message).toContain('RAILWAY_ENVIRONMENT');
    }
  });

  it('reads a local sandbox configuration', () => {
    const config = readEcocashSandboxConfig(ENABLED);
    expect(config.baseUrl).toBe('https://developers.ecocash.co.zw');
    expect(config.environment).toBe('sandbox');
    remember(ENABLED);
    expect(() => assertEcocashConfiguration()).not.toThrow();
  });

  it('allows the explicitly pinned Railway sandbox and restricts initiation to test riders', () => {
    expect(() => assertEcocashConfiguration(RAILWAY_SANDBOX)).not.toThrow();
    expect(() => assertEcocashRailwaySandbox(RAILWAY_SANDBOX)).not.toThrow();
    expect(ecocashAutoCreditEnabled(RAILWAY_SANDBOX)).toBe(true);
    expect(readEcocashSandboxConfig(RAILWAY_SANDBOX).baseUrl).toBe(ENABLED.ECOCASH_SANDBOX_BASE_URL);
    expect(ecocashSandboxRiderAllowed(TEST_RIDER, RAILWAY_SANDBOX)).toBe(true);
    expect(ecocashSandboxRiderAllowed(RAILWAY_SANDBOX.RAILWAY_SERVICE_ID, RAILWAY_SANDBOX)).toBe(false);
    expect(ecocashSandboxRiderAllowed(TEST_RIDER, ENABLED)).toBe(true);
  });

  it.each([
    ['missing opt-in', { ECOCASH_RAILWAY_SANDBOX_ENABLED: undefined }],
    ['production environment', { RAILWAY_ENVIRONMENT_NAME: 'production' }],
    ['production stage override', { STAGE: 'production' }],
    ['wrong project', { RAILWAY_PROJECT_ID: '00000000-0000-4000-8000-000000000009' }],
    ['wrong environment', { RAILWAY_ENVIRONMENT_ID: '00000000-0000-4000-8000-000000000009' }],
    ['wrong service', { RAILWAY_SERVICE_ID: '00000000-0000-4000-8000-000000000009' }],
    ['missing platform identity', { RAILWAY_SERVICE_ID: undefined }],
    ['other host', { RENDER: 'true' }],
    ['public database', { DATABASE_URL: 'postgresql://test:test@public.proxy.rlwy.net:5432/riders_ecocash_sandbox' }],
    ['different database', { DATABASE_URL: RAILWAY_SANDBOX.DATABASE_URL.replace('riders_ecocash_sandbox', 'railway') }],
    ['different private service', { DATABASE_URL: RAILWAY_SANDBOX.DATABASE_URL.replace('postgres-sandbox', 'production') }],
    ['database URL host override', { DATABASE_URL: RAILWAY_SANDBOX.DATABASE_URL + '?host=production.railway.internal' }],
    ['missing test rider list', { ECOCASH_RAILWAY_SANDBOX_RIDER_PROFILE_IDS: '' }],
    ['invalid test rider list', { ECOCASH_RAILWAY_SANDBOX_RIDER_PROFILE_IDS: TEST_RIDER + ',*' }],
  ] as const)('rejects Railway sandbox configuration with %s', (_case, override) => {
    const config = { ...RAILWAY_SANDBOX, ...override };
    expect(() => assertEcocashConfiguration(config)).toThrow(EcocashConfigurationError);
    expect(() => assertEcocashRailwaySandbox(config)).toThrow(EcocashConfigurationError);
    expect(ecocashAutoCreditEnabled(config)).toBe(false);
  });

  it('validates dedicated database identity before migrations even when payments are off', () => {
    const config = {
      ...RAILWAY_SANDBOX,
      ECOCASH_ENABLED: 'false',
      ECOCASH_TOP_UP_ENABLED: 'false',
      ECOCASH_RAILWAY_SANDBOX_RIDER_PROFILE_IDS: '',
    };
    expect(() => assertEcocashRailwaySandbox(config)).not.toThrow();
    expect(() => assertEcocashConfiguration({ ...config, DATABASE_URL: '' })).toThrow(EcocashConfigurationError);
    expect(() => assertEcocashRailwaySandbox({ ...config, DATABASE_URL: '' })).toThrow(EcocashConfigurationError);
  });

  it('allows sandbox payments only on the verified Railway development service', () => {
    const development = {
      ...ENABLED,
      NODE_ENV: 'production',
      RAILWAY_ENVIRONMENT_NAME: 'development',
      RAILWAY_ENVIRONMENT: 'development',
      RAILWAY_PROJECT_ID: '0e7c1616-15a9-44cb-bad1-aa9775cf95d4',
      RAILWAY_ENVIRONMENT_ID: '0fc5f0ca-40de-475a-8af1-e0773b2fc369',
      RAILWAY_SERVICE_ID: '43d91602-00c9-4b25-ad61-43e06e7ed2e3',
      ECOCASH_RAILWAY_SANDBOX_RIDER_PROFILE_IDS: TEST_RIDER,
      ECOCASH_TOP_UP_ENABLED: 'true',
      ECOCASH_RECONCILIATION_ENABLED: 'true',
      ECOCASH_AUTO_CREDIT_ENABLED: 'true',
    };
    expect(() => assertEcocashConfiguration(development)).not.toThrow();
    expect(readEcocashSandboxConfig(development).baseUrl).toBe('https://developers.ecocash.co.zw');
    expect(ecocashAutoCreditEnabled(development)).toBe(true);
    expect(ecocashSandboxRiderAllowed(TEST_RIDER, development)).toBe(true);
    expect(ecocashSandboxRiderAllowed('00000000-0000-7000-8000-000000000002', development)).toBe(false);
    expect(() => assertEcocashConfiguration({
      ...development,
      ECOCASH_ENVIRONMENT: 'production',
    })).toThrow(EcocashConfigurationError);
    expect(() => assertEcocashConfiguration({
      ...development,
      ECOCASH_SANDBOX_BASE_URL: 'https://pay.ecocash.co.zw',
    })).toThrow(EcocashConfigurationError);
    expect(() => assertEcocashConfiguration({
      ...development,
      ECOCASH_RAILWAY_SANDBOX_RIDER_PROFILE_IDS: '',
    })).toThrow(EcocashConfigurationError);
    expect(() => assertEcocashConfiguration({
      ...development,
      RAILWAY_ENVIRONMENT_NAME: 'production',
      RAILWAY_ENVIRONMENT: 'production',
      RAILWAY_ENVIRONMENT_ID: 'e2f73cc8-bc62-48ca-961b-7955a09febff',
      RAILWAY_SERVICE_ID: 'a2a03d15-2693-4076-92d1-0d0a68fc8fce',
    })).toThrow(EcocashConfigurationError);
    expect(ecocashAutoCreditEnabled({
      ...development,
      RAILWAY_SERVICE_ID: 'a2a03d15-2693-4076-92d1-0d0a68fc8fce',
    })).toBe(false);
  });

  it('keeps payment initiation disabled unless its own switch is exactly true', () => {
    expect(ecocashTopUpInitiationEnabled({})).toBe(false);
    expect(ecocashTopUpInitiationEnabled({ ...ENABLED, ECOCASH_AUTO_CREDIT_ENABLED: 'true' })).toBe(false);
    expect(ecocashTopUpInitiationEnabled({ ECOCASH_TOP_UP_ENABLED: 'false' })).toBe(false);
    expect(ecocashTopUpInitiationEnabled({ ECOCASH_TOP_UP_ENABLED: 'true' })).toBe(true);
  });

  it('keeps automatic crediting disabled unless its switch and provider configuration agree', () => {
    expect(ecocashAutoCreditEnabled({})).toBe(false);
    expect(ecocashAutoCreditEnabled({ ...ENABLED })).toBe(false);
    expect(ecocashAutoCreditEnabled({ ...ENABLED, ECOCASH_AUTO_CREDIT_ENABLED: 'false' })).toBe(false);
    expect(ecocashAutoCreditEnabled({ ...ENABLED, ECOCASH_AUTO_CREDIT: 'true' })).toBe(false);
    expect(ecocashAutoCreditEnabled({ NODE_ENV: 'development', ECOCASH_AUTO_CREDIT_ENABLED: 'true' })).toBe(false);
    expect(ecocashAutoCreditEnabled({ ...ENABLED, ECOCASH_AUTO_CREDIT_ENABLED: 'true', ECOCASH_PASSWORD: '' })).toBe(false);
    expect(ecocashCreditProvider({ ...ENABLED, ECOCASH_AUTO_CREDIT_ENABLED: 'true' })).toBe('sandbox');
    expect(ecocashAutoCreditEnabled({ ...ENABLED, ECOCASH_AUTO_CREDIT_ENABLED: 'true' })).toBe(true);
    expect(ecocashAutoCreditEnabled({ ...ENABLED, NODE_ENV: 'production', ECOCASH_AUTO_CREDIT_ENABLED: 'true' })).toBe(false);
    expect(ecocashCreditProvider({ ...ENABLED, NODE_ENV: 'production', ECOCASH_AUTO_CREDIT_ENABLED: 'true' })).toBeNull();
    expect(ecocashAutoCreditEnabled({
      ...ENABLED,
      ECOCASH_ENVIRONMENT: 'production',
      NODE_ENV: 'production',
      ECOCASH_AUTO_CREDIT_ENABLED: 'true',
    })).toBe(false);
    expect(ecocashCreditProvider({
      ...ENABLED,
      ECOCASH_ENVIRONMENT: 'production',
      NODE_ENV: 'production',
      ECOCASH_AUTO_CREDIT_ENABLED: 'true',
    })).toBeNull();
    expect(ecocashAutoCreditEnabled({
      ...ENABLED,
      ECOCASH_AUTO_CREDIT_ENABLED: 'true',
      RAILWAY_ENVIRONMENT: 'production',
    })).toBe(false);
  });

  it('keeps scheduled reconciliation disabled unless its own switch is exactly true', () => {
    expect(ecocashReconciliationEnabled({})).toBe(false);
    expect(ecocashReconciliationEnabled({ ECOCASH_RECONCILIATION_ENABLED: 'TRUE' })).toBe(false);
    expect(ecocashReconciliationEnabled({ ECOCASH_RECONCILIATION_ENABLED: 'false' })).toBe(false);
    expect(ecocashReconciliationEnabled({ ECOCASH_TOP_UP_ENABLED: 'true', ECOCASH_AUTO_CREDIT_ENABLED: 'true' })).toBe(false);
    expect(ecocashReconciliationEnabled({ ECOCASH_RECONCILIATION_ENABLED: 'true', ECOCASH_TOP_UP_ENABLED: 'false' })).toBe(true);
    expect(ECOCASH_RECONCILE_INTERVAL_MS).toBe(15_000);
  });

  it('uses a 24 hour lookup age and clamps a configured age to the supported range', () => {
    expect(ecocashReconcileMaxAgeMs({})).toBe(ECOCASH_RECONCILE_DEFAULT_MAX_AGE_MS);
    expect(ecocashReconcileMaxAgeMs({ ECOCASH_RECONCILE_MAX_AGE_MS: 'soon' })).toBe(ECOCASH_RECONCILE_DEFAULT_MAX_AGE_MS);
    expect(ecocashReconcileMaxAgeMs({ ECOCASH_RECONCILE_MAX_AGE_MS: '1000' })).toBe(15 * 60 * 1000);
    expect(ecocashReconcileMaxAgeMs({ ECOCASH_RECONCILE_MAX_AGE_MS: String(48 * 60 * 60 * 1000) })).toBe(48 * 60 * 60 * 1000);
    expect(ecocashReconcileMaxAgeMs({ ECOCASH_RECONCILE_MAX_AGE_MS: String(30 * 24 * 60 * 60 * 1000) })).toBe(7 * 24 * 60 * 60 * 1000);
  });
});

function remember(env: Record<string, string>): void {
  for (const [key, value] of Object.entries(env)) {
    if (!previous.has(key)) previous.set(key, process.env[key]);
    process.env[key] = value;
  }
}
