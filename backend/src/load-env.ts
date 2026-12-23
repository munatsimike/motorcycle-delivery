import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  isLocalDeliveryDb,
  isRailwayRuntime,
  isTestRuntime,
} from './prisma/database-target.js';

let loaded = false;

export function loadBackendEnv(): void {
  if (loaded) {
    return;
  }
  loaded = true;
  const candidates = [
    resolve(process.cwd(), '.env'),
    resolve(dirname(fileURLToPath(import.meta.url)), '../.env'),
  ];
  for (const envFile of candidates) {
    if (!existsSync(envFile)) {
      continue;
    }
    process.loadEnvFile(envFile);
    applyLocalDevelopmentDatabase(envFile);
    return;
  }
}

export function readEnvFileValue(envFile: string, key: string): string | undefined {
  const line = readFileSync(envFile, 'utf8').split(/\r?\n/).find((entry) => entry.startsWith(`${key}=`));
  if (!line) {
    return undefined;
  }
  return line.slice(key.length + 1).trim().replace(/^"|"$/g, '');
}

function applyLocalDevelopmentDatabase(envFile: string): void {
  if (isRailwayRuntime() || isTestRuntime()) {
    return;
  }
  const fileUrl = readEnvFileValue(envFile, 'DATABASE_URL') ?? '';
  if (!isLocalDeliveryDb(fileUrl)) {
    throw new Error('Local development uses delivery_db on localhost only.');
  }
  if (!isLocalDeliveryDb(process.env.DATABASE_URL ?? '')) {
    process.env.DATABASE_URL = fileUrl;
    process.env.DATABASE_SSL_CA = readEnvFileValue(envFile, 'DATABASE_SSL_CA') ?? '';
  }
}
