import assert from 'node:assert/strict';
import {
  PRODUCTION_MIGRATE_AUTHORIZATION,
  assertLocalDevelopmentDatabase,
  assertMigrateTarget,
  isLocalDeliveryDb,
  isProductionDatabaseUrl,
} from './database-target.mjs';

const local = 'postgresql://delivery_user:dev@127.0.0.1:5432/delivery_db';
const production = 'postgresql://postgres.jlemgmehlgvrshaalzlm:secret@aws-1-eu-central-1.pooler.supabase.com:5432/postgres';
const developmentHosted = 'postgresql://postgres:secret@postgres-development.railway.internal:5432/riders_development';

assert.equal(isLocalDeliveryDb(local), true);
assert.equal(isProductionDatabaseUrl(production), true);
assert.equal(isProductionDatabaseUrl(local), false);

assert.equal(assertMigrateTarget(production, {}), 'Refusing a production database URL. Production migrations require RIDERS_DEPLOY_ENV=production, RAILWAY_ENVIRONMENT_NAME=production, and ALLOW_PRODUCTION_MIGRATIONS.');
assert.equal(assertMigrateTarget(production, {
  RIDERS_DEPLOY_ENV: 'development',
  RAILWAY_ENVIRONMENT_NAME: 'development',
  ALLOW_PRODUCTION_MIGRATIONS: PRODUCTION_MIGRATE_AUTHORIZATION,
}), 'Refusing a production database URL. Production migrations require RIDERS_DEPLOY_ENV=production, RAILWAY_ENVIRONMENT_NAME=production, and ALLOW_PRODUCTION_MIGRATIONS.');
assert.equal(assertMigrateTarget(production, {
  RIDERS_DEPLOY_ENV: 'production',
  RAILWAY_ENVIRONMENT_NAME: 'production',
  ALLOW_PRODUCTION_MIGRATIONS: PRODUCTION_MIGRATE_AUTHORIZATION,
}), null);
assert.equal(assertMigrateTarget(local, {}), null);
assert.equal(assertMigrateTarget(developmentHosted, {
  RAILWAY_ENVIRONMENT_NAME: 'development',
}), null);
assert.equal(assertMigrateTarget(developmentHosted, {}), 'Local development refuses a hosted DATABASE_URL. Use the local delivery_db.');
assert.equal(assertLocalDevelopmentDatabase(local, {}), null);
assert.equal(assertLocalDevelopmentDatabase(production, {}), 'Local development uses delivery_db on localhost only.');
assert.equal(assertMigrateTarget(production, {
  RIDERS_DEPLOY_ENV: 'production',
  RAILWAY_ENVIRONMENT_NAME: 'production',
}), 'Refusing a production database URL. Production migrations require RIDERS_DEPLOY_ENV=production, RAILWAY_ENVIRONMENT_NAME=production, and ALLOW_PRODUCTION_MIGRATIONS.');

console.log('database-target tests passed');
