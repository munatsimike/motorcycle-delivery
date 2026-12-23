export const PRODUCTION_PROJECT_REF = 'jlemgmehlgvrshaalzlm';

export function parseDatabaseUrl(databaseUrl: string): URL | null {
  try {
    return new URL(databaseUrl);
  } catch {
    return null;
  }
}

export function isLocalHost(hostname: string): boolean {
  return hostname === '127.0.0.1' || hostname === 'localhost' || hostname === '::1';
}

export function databaseName(databaseUrl: string): string | null {
  const parsed = parseDatabaseUrl(databaseUrl);
  if (!parsed) {
    return null;
  }
  return decodeURIComponent(parsed.pathname.replace(/^\//, ''));
}

export function isLocalDeliveryDb(databaseUrl: string): boolean {
  const parsed = parseDatabaseUrl(databaseUrl);
  if (!parsed) {
    return false;
  }
  const port = parsed.port || '5432';
  return isLocalHost(parsed.hostname) && port === '5432' && databaseName(databaseUrl) === 'delivery_db';
}

export function isTestRuntime(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.VITEST === 'true' || env.NODE_ENV === 'test';
}

export function isProductionDatabaseUrl(databaseUrl: string): boolean {
  const parsed = parseDatabaseUrl(databaseUrl);
  if (!parsed) {
    return false;
  }
  const user = decodeURIComponent(parsed.username);
  const ref = user.includes('.') ? user.split('.').pop() : '';
  const host = parsed.hostname.toLowerCase();
  return ref === PRODUCTION_PROJECT_REF
    || host === `db.${PRODUCTION_PROJECT_REF}.supabase.co`
    || host.includes(PRODUCTION_PROJECT_REF);
}

export function isRailwayRuntime(env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(env.RAILWAY_ENVIRONMENT_NAME || env.RAILWAY_ENVIRONMENT || env.RAILWAY_PROJECT_ID);
}
