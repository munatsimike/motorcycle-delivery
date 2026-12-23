export const PRODUCTION_PROJECT_REF = 'jlemgmehlgvrshaalzlm';
export const PRODUCTION_MIGRATE_AUTHORIZATION = 'I_AUTHORIZE_PRODUCTION_MIGRATIONS';

export function parseDatabaseUrl(databaseUrl) {
  try {
    return new URL(databaseUrl);
  } catch {
    return null;
  }
}

export function databaseName(databaseUrl) {
  const parsed = parseDatabaseUrl(databaseUrl);
  if (!parsed) {
    return null;
  }
  return decodeURIComponent(parsed.pathname.replace(/^\//, ''));
}

export function isLocalHost(hostname) {
  return hostname === '127.0.0.1' || hostname === 'localhost' || hostname === '::1';
}

export function isLocalDeliveryDb(databaseUrl) {
  const parsed = parseDatabaseUrl(databaseUrl);
  if (!parsed) {
    return false;
  }
  const port = parsed.port || '5432';
  return isLocalHost(parsed.hostname) && port === '5432' && databaseName(databaseUrl) === 'delivery_db';
}

export function isProductionDatabaseUrl(databaseUrl) {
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

export function isRailwayRuntime(env = process.env) {
  return Boolean(env.RAILWAY_ENVIRONMENT_NAME || env.RAILWAY_ENVIRONMENT || env.RAILWAY_PROJECT_ID);
}

export function productionMigrationsAuthorized(env = process.env) {
  return env.ALLOW_PRODUCTION_MIGRATIONS === PRODUCTION_MIGRATE_AUTHORIZATION
    && env.RIDERS_DEPLOY_ENV === 'production'
    && env.RAILWAY_ENVIRONMENT_NAME === 'production';
}

export function migrateCommandRequested(argv = process.argv) {
  return argv.some((arg) => arg === 'migrate' || arg.endsWith('/migrate') || arg.endsWith('\\migrate'));
}

export function assertMigrateTarget(databaseUrl, env = process.env) {
  if (!databaseUrl) {
    return 'DATABASE_URL is not set.';
  }
  if (!parseDatabaseUrl(databaseUrl)) {
    return 'DATABASE_URL could not be parsed.';
  }
  if (isProductionDatabaseUrl(databaseUrl)) {
    if (!productionMigrationsAuthorized(env)) {
      return 'Refusing a production database URL. Production migrations require RIDERS_DEPLOY_ENV=production, RAILWAY_ENVIRONMENT_NAME=production, and ALLOW_PRODUCTION_MIGRATIONS.';
    }
    return null;
  }
  if (!isRailwayRuntime(env) && !isLocalHost(parseDatabaseUrl(databaseUrl).hostname)) {
    return 'Local development refuses a hosted DATABASE_URL. Use the local delivery_db.';
  }
  return null;
}

export function assertLocalDevelopmentDatabase(databaseUrl, env = process.env) {
  if (isRailwayRuntime(env)) {
    return 'This command is only for local development.';
  }
  if (!isLocalDeliveryDb(databaseUrl)) {
    return 'Local development uses delivery_db on localhost only.';
  }
  return null;
}
