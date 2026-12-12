import { ServiceUnavailableException } from '@nestjs/common';

export const ECOCASH_SANDBOX_ORIGIN = 'https://developers.ecocash.co.zw';
export const ECOCASH_PROVIDER = 'ECOCASH';

const HOSTED_ENV_KEYS = [
  'RENDER',
  'RENDER_SERVICE_ID',
  'FLY_APP_NAME',
  'DYNO',
  'K_SERVICE',
  'WEBSITE_SITE_NAME',
  'VERCEL',
  'VERCEL_ENV',
] as const;
const STAGE_ENV_KEYS = ['APP_ENV', 'DEPLOY_ENV', 'ENVIRONMENT', 'STAGE'] as const;
const RAILWAY_SANDBOX_NAME = 'ecocash-sandbox';
const RAILWAY_SANDBOX_DATABASE = 'riders_ecocash_sandbox';
const RAILWAY_DEVELOPMENT_NAME = 'development';
const RAILWAY_DEVELOPMENT_PROJECT_ID = '0e7c1616-15a9-44cb-bad1-aa9775cf95d4';
const RAILWAY_DEVELOPMENT_ENVIRONMENT_ID = '0fc5f0ca-40de-475a-8af1-e0773b2fc369';
const RAILWAY_DEVELOPMENT_SERVICE_ID = '43d91602-00c9-4b25-ad61-43e06e7ed2e3';
const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const PRIVATE_DATABASE_HOST = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.railway\.internal$/;
const RAILWAY_SANDBOX_IDS = ['PROJECT_ID', 'ENVIRONMENT_ID', 'SERVICE_ID'] as const;
const TOKEN = /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,63}$/;
const MERCHANT_CODE = /^[A-Za-z0-9]{1,32}$/;
const MERCHANT_NUMBER = /^[1-9][0-9]{7,14}$/;
const MERCHANT_PIN = /^[0-9]{4,8}$/;
const TERMINAL_ID = /^[A-Za-z0-9]{1,32}$/;

export class EcocashConfigurationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'EcocashConfigurationError';
  }
}

export type EcocashSandboxConfig = {
  enabled: true;
  environment: 'sandbox';
  baseUrl: string;
  username: string;
  password: string;
  merchantCode: string;
  merchantNumber: string;
  merchantPin: string;
  terminalId: string;
  location: string;
  superMerchantName: string;
  merchantName: string;
  purchaseCategoryCode: string;
  chargeDescription: string;
};

export function ecocashEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.ECOCASH_ENABLED === 'true';
}

// Charge initiation is independent of provider lookup and automatic crediting.
// A missing value stays off. Lookup and payment recovery do not read this switch.
export function ecocashTopUpInitiationEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.ECOCASH_TOP_UP_ENABLED === 'true';
}

// Scheduled lookup is independent of charge initiation and automatic crediting.
// A missing value stays off. Enabling it does not permit a new charge or a credit.
export const ECOCASH_RECONCILE_INTERVAL_MS = 15_000;
export const ECOCASH_RECONCILE_DEFAULT_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const ECOCASH_RECONCILE_MIN_MAX_AGE_MS = 15 * 60 * 1000;
const ECOCASH_RECONCILE_MAX_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

export function ecocashReconciliationEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.ECOCASH_RECONCILIATION_ENABLED === 'true';
}

// The 15-second scheduler matches the first lookup spacing. The default age is
// 24 hours, long enough for a delayed approval and a restart. A configured age
// cannot be shorter than the 15-minute pending window or longer than 7 days.
export function ecocashReconcileMaxAgeMs(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.ECOCASH_RECONCILE_MAX_AGE_MS?.trim() ?? '';
  if (!/^[0-9]+$/.test(raw)) {
    return ECOCASH_RECONCILE_DEFAULT_MAX_AGE_MS;
  }
  const value = Number(raw);
  if (!Number.isSafeInteger(value)) {
    return ECOCASH_RECONCILE_DEFAULT_MAX_AGE_MS;
  }
  return Math.min(ECOCASH_RECONCILE_MAX_MAX_AGE_MS, Math.max(ECOCASH_RECONCILE_MIN_MAX_AGE_MS, value));
}

// Automatic crediting is independent of charge initiation and lookup
// reconciliation. It stays off unless ECOCASH_AUTO_CREDIT_ENABLED is exactly
// true and the provider configuration is valid for that same environment.
// Hosted sandbox crediting requires the explicitly authorized Railway deployment.
// A production provider is not available until that configuration exists.
export function ecocashCreditProvider(env: NodeJS.ProcessEnv = process.env): 'sandbox' | 'production' | null {
  if (env.ECOCASH_ENVIRONMENT === 'production') {
    return null;
  }
  if (env.ECOCASH_ENVIRONMENT !== 'sandbox') {
    return null;
  }
  try {
    readEcocashSandboxConfig(env);
    return 'sandbox';
  } catch {
    return null;
  }
}

export function ecocashAutoCreditEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.ECOCASH_AUTO_CREDIT_ENABLED !== 'true') {
    return false;
  }
  const provider = ecocashCreditProvider(env);
  return provider === 'sandbox' || provider === 'production';
}

export function assertEcocashConfiguration(env: NodeJS.ProcessEnv = process.env): void {
  if (env.ECOCASH_RAILWAY_SANDBOX_ENABLED === 'true') {
    assertEcocashRailwaySandbox(env);
  }
  if (!ecocashEnabled(env)) {
    return;
  }
  readEcocashSandboxConfig(env);
}

export function assertEcocashRailwaySandbox(env: NodeJS.ProcessEnv = process.env): void {
  const problems = hostedProblems(env);
  if (env.ECOCASH_RAILWAY_SANDBOX_ENABLED !== 'true') {
    problems.push('ECOCASH_RAILWAY_SANDBOX_ENABLED must be true');
  }
  if (problems.length > 0) {
    throw new EcocashConfigurationError(`EcoCash Railway sandbox configuration is refused: ${problems.join('; ')}`);
  }
}

export function ecocashSandboxRiderAllowed(riderProfileId: string, env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.ECOCASH_RAILWAY_SANDBOX_ENABLED === 'true' || railwayDevelopmentIdentity(env)) {
    return railwaySandboxRiders(env).includes(riderProfileId.toLowerCase());
  }
  return true;
}

export function readEcocashSandboxConfig(env: NodeJS.ProcessEnv = process.env): EcocashSandboxConfig {
  if (!ecocashEnabled(env)) {
    throw new ServiceUnavailableException('EcoCash top-up is unavailable');
  }
  const problems = configurationProblems(env);
  if (problems.length > 0) {
    throw new EcocashConfigurationError(`EcoCash sandbox configuration is refused: ${problems.join('; ')}`);
  }
  return {
    enabled: true,
    environment: 'sandbox',
    baseUrl: ECOCASH_SANDBOX_ORIGIN,
    username: required(env.ECOCASH_USERNAME),
    password: required(env.ECOCASH_PASSWORD),
    merchantCode: required(env.ECOCASH_MERCHANT_CODE),
    merchantNumber: required(env.ECOCASH_MERCHANT_NUMBER),
    merchantPin: required(env.ECOCASH_MERCHANT_PIN),
    terminalId: required(env.ECOCASH_TERMINAL_ID),
    location: required(env.ECOCASH_LOCATION),
    superMerchantName: required(env.ECOCASH_SUPER_MERCHANT_NAME),
    merchantName: required(env.ECOCASH_MERCHANT_NAME),
    purchaseCategoryCode: required(env.ECOCASH_PURCHASE_CATEGORY),
    chargeDescription: required(env.ECOCASH_CHARGE_DESCRIPTION),
  };
}

function configurationProblems(env: NodeJS.ProcessEnv): string[] {
  const problems = [...hostedProblems(env)];
  if (env.ECOCASH_ENVIRONMENT !== 'sandbox') {
    problems.push('ECOCASH_ENVIRONMENT must be sandbox');
  }
  if (!sandboxBaseUrl(env.ECOCASH_SANDBOX_BASE_URL)) {
    problems.push('ECOCASH_SANDBOX_BASE_URL must be the documented sandbox origin');
  }
  if (!secret(env.ECOCASH_USERNAME) || required(env.ECOCASH_USERNAME).includes(':')) {
    problems.push('ECOCASH_USERNAME');
  }
  if (!secret(env.ECOCASH_PASSWORD)) {
    problems.push('ECOCASH_PASSWORD');
  }
  if (!MERCHANT_CODE.test(required(env.ECOCASH_MERCHANT_CODE))) {
    problems.push('ECOCASH_MERCHANT_CODE');
  }
  if (!MERCHANT_NUMBER.test(required(env.ECOCASH_MERCHANT_NUMBER))) {
    problems.push('ECOCASH_MERCHANT_NUMBER');
  }
  if (!MERCHANT_PIN.test(required(env.ECOCASH_MERCHANT_PIN))) {
    problems.push('ECOCASH_MERCHANT_PIN');
  }
  if (!TERMINAL_ID.test(required(env.ECOCASH_TERMINAL_ID))) {
    problems.push('ECOCASH_TERMINAL_ID');
  }
  for (const key of [
    'ECOCASH_LOCATION',
    'ECOCASH_SUPER_MERCHANT_NAME',
    'ECOCASH_MERCHANT_NAME',
    'ECOCASH_PURCHASE_CATEGORY',
    'ECOCASH_CHARGE_DESCRIPTION',
  ] as const) {
    if (!TOKEN.test(required(env[key]))) {
      problems.push(key);
    }
  }
  return problems;
}

function hostedProblems(env: NodeJS.ProcessEnv): string[] {
  const problems: string[] = [];
  const railwaySandbox = env.ECOCASH_RAILWAY_SANDBOX_ENABLED === 'true';
  const railwayDevelopment = railwayDevelopmentIdentity(env);
  if (railwaySandbox) {
    problems.push(...railwaySandboxProblems(env));
  } else if (railwayDeployment(env)) {
    problems.push(...railwayDevelopmentProblems(env));
  } else if (env.NODE_ENV !== 'development') {
    problems.push('NODE_ENV must be development');
  }
  for (const key of STAGE_ENV_KEYS) {
    const value = env[key]?.toLowerCase() ?? '';
    if (value === 'production' || value === 'staging') {
      problems.push(`${key} is ${value}`);
    }
  }
  for (const [key, value] of Object.entries(env)) {
    if (!railwaySandbox && !railwayDevelopment && key.startsWith('RAILWAY_') && value) {
      problems.push(key);
    }
  }
  for (const key of HOSTED_ENV_KEYS) {
    if (env[key]) {
      problems.push(key);
    }
  }
  if (env.TRUST_RAILWAY_EDGE_CLIENT_IP === 'true') {
    problems.push('TRUST_RAILWAY_EDGE_CLIENT_IP');
  }
  return problems;
}

function railwayDeployment(env: NodeJS.ProcessEnv): boolean {
  return Boolean(env.RAILWAY_ENVIRONMENT_NAME || env.RAILWAY_ENVIRONMENT
    || env.RAILWAY_PROJECT_ID || env.RAILWAY_ENVIRONMENT_ID || env.RAILWAY_SERVICE_ID);
}

function railwayDevelopmentIdentity(env: NodeJS.ProcessEnv): boolean {
  return env.NODE_ENV === 'production'
    && env.RAILWAY_ENVIRONMENT_NAME === RAILWAY_DEVELOPMENT_NAME
    && (!env.RAILWAY_ENVIRONMENT || env.RAILWAY_ENVIRONMENT === RAILWAY_DEVELOPMENT_NAME)
    && env.RAILWAY_PROJECT_ID === RAILWAY_DEVELOPMENT_PROJECT_ID
    && env.RAILWAY_ENVIRONMENT_ID === RAILWAY_DEVELOPMENT_ENVIRONMENT_ID
    && env.RAILWAY_SERVICE_ID === RAILWAY_DEVELOPMENT_SERVICE_ID;
}

function railwayDevelopmentProblems(env: NodeJS.ProcessEnv): string[] {
  const problems: string[] = [];
  if (!railwayDevelopmentIdentity(env)) {
    problems.push('Railway must run the verified development service');
  }
  const riders = railwaySandboxRiders(env);
  if ((ecocashTopUpInitiationEnabled(env) && riders.length === 0) || riders.some((id) => !UUID.test(id))) {
    problems.push('ECOCASH_RAILWAY_SANDBOX_RIDER_PROFILE_IDS must list test rider profile UUIDs when initiation is enabled');
  }
  return problems;
}

function railwaySandboxProblems(env: NodeJS.ProcessEnv): string[] {
  const problems: string[] = [];
  if (env.NODE_ENV !== 'production' || env.RAILWAY_ENVIRONMENT_NAME !== RAILWAY_SANDBOX_NAME
    || (env.RAILWAY_ENVIRONMENT && env.RAILWAY_ENVIRONMENT !== RAILWAY_SANDBOX_NAME)) {
    problems.push('Railway must run the ecocash-sandbox environment in production runtime mode');
  }
  for (const id of RAILWAY_SANDBOX_IDS) {
    const expected = env[`ECOCASH_RAILWAY_SANDBOX_${id}`];
    if (!expected || !UUID.test(expected) || env[`RAILWAY_${id}`] !== expected) {
      problems.push(`ECOCASH_RAILWAY_SANDBOX_${id} must match the Railway deployment`);
    }
  }
  if (!railwaySandboxDatabase(env)) {
    problems.push('DATABASE_URL must reference the dedicated private Railway sandbox database');
  }
  const riders = railwaySandboxRiders(env);
  if ((ecocashTopUpInitiationEnabled(env) && riders.length === 0) || riders.some((id) => !UUID.test(id))) {
    problems.push('ECOCASH_RAILWAY_SANDBOX_RIDER_PROFILE_IDS must list test rider profile UUIDs when initiation is enabled');
  }
  return problems;
}

function railwaySandboxDatabase(env: NodeJS.ProcessEnv): boolean {
  const host = required(env.ECOCASH_RAILWAY_SANDBOX_DATABASE_HOST);
  if (!PRIVATE_DATABASE_HOST.test(host)) return false;
  try {
    const url = new URL(env.DATABASE_URL ?? '');
    return ['postgres:', 'postgresql:'].includes(url.protocol)
      && url.hostname === host && (url.port === '' || url.port === '5432')
      && url.pathname === `/${RAILWAY_SANDBOX_DATABASE}`
      && url.username !== '' && url.password !== '' && url.search === '' && url.hash === '';
  } catch {
    return false;
  }
}

function railwaySandboxRiders(env: NodeJS.ProcessEnv): string[] {
  const value = required(env.ECOCASH_RAILWAY_SANDBOX_RIDER_PROFILE_IDS);
  return value === '' ? [] : value.toLowerCase().split(',').map((id) => id.trim());
}

function sandboxBaseUrl(value: string | undefined): boolean {
  if (!value) {
    return false;
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  return url.origin === ECOCASH_SANDBOX_ORIGIN
    && (url.pathname === '/' || url.pathname === '')
    && url.username === ''
    && url.password === ''
    && url.search === ''
    && url.hash === '';
}

function required(value: string | undefined): string {
  return value?.trim() ?? '';
}

function secret(value: string | undefined): boolean {
  const text = required(value);
  return text.length >= 8 && !/[\r\n]/.test(text) && !text.startsWith('replace-with-');
}
