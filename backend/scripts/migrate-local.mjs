import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { assertLocalDevelopmentDatabase } from './database-target.mjs';
import { main as deployMigrations } from './deploy-migrations.mjs';

const backendRoot = resolve(import.meta.dirname, '..');

function readEnvFileDatabaseUrl() {
  const envFile = resolve(backendRoot, '.env');
  if (!existsSync(envFile)) {
    return undefined;
  }
  const line = readFileSync(envFile, 'utf8').split(/\r?\n/).find((entry) => entry.startsWith('DATABASE_URL='));
  return line ? line.slice('DATABASE_URL='.length).trim().replace(/^"|"$/g, '') : undefined;
}

export async function main() {
  const databaseUrl = readEnvFileDatabaseUrl();
  const problem = assertLocalDevelopmentDatabase(databaseUrl ?? '', process.env);
  if (problem) {
    console.error(problem);
    return 1;
  }
  process.env.DATABASE_URL = databaseUrl;
  process.env.DATABASE_SSL_CA = '';
  return deployMigrations();
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().then((code) => {
    process.exitCode = code;
  }).catch((error) => {
    const message = error instanceof Error ? error.message : 'local migrate failed';
    console.error(message.replace(/postgres(?:ql)?:\/\/\S+/gi, '[redacted]'));
    process.exitCode = 1;
  });
}
