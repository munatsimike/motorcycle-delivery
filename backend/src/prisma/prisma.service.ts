import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { PrismaPg } from '@prisma/adapter-pg';
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PrismaClient } from '../generated/prisma/client.js';
import { readEnvFileValue } from '../load-env.js';
import { databasePoolConfig, describeDatabaseError } from './database-connection.js';
import {
  isLocalDeliveryDb,
  isLocalHost,
  isProductionDatabaseUrl,
  isRailwayRuntime,
  isTestRuntime,
  parseDatabaseUrl,
} from './database-target.js';

const logger = new Logger('PrismaService');

function envFileCandidates(): string[] {
  return [
    resolve(process.cwd(), '.env'),
    resolve(dirname(fileURLToPath(import.meta.url)), '../../.env'),
  ];
}

function loadDatabaseUrl(): string {
  if (!process.env.DATABASE_URL) {
    for (const envFile of envFileCandidates()) {
      if (!existsSync(envFile)) {
        continue;
      }

      process.loadEnvFile(envFile);
      break;
    }
  }

  if (!isRailwayRuntime() && !isTestRuntime() && !isLocalDeliveryDb(process.env.DATABASE_URL ?? '')) {
    for (const envFile of envFileCandidates()) {
      if (!existsSync(envFile)) {
        continue;
      }
      const fileUrl = readEnvFileValue(envFile, 'DATABASE_URL') ?? '';
      if (isLocalDeliveryDb(fileUrl)) {
        process.env.DATABASE_URL = fileUrl;
        process.env.DATABASE_SSL_CA = readEnvFileValue(envFile, 'DATABASE_SSL_CA') ?? '';
      }
      break;
    }
  }

  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error('DATABASE_URL is not set');
  }
  assertRuntimeDatabaseUrl(databaseUrl);
  return databaseUrl;
}

function assertRuntimeDatabaseUrl(databaseUrl: string): void {
  if (isProductionDatabaseUrl(databaseUrl) && process.env.RAILWAY_ENVIRONMENT_NAME !== 'production') {
    throw new Error('Refusing a production DATABASE_URL outside Railway production');
  }
  const parsed = parseDatabaseUrl(databaseUrl);
  if (isRailwayRuntime()) {
    return;
  }
  if (isTestRuntime() && parsed && isLocalHost(parsed.hostname)) {
    return;
  }
  if (!isLocalDeliveryDb(databaseUrl)) {
    throw new Error('Local development uses delivery_db on localhost only');
  }
}

@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit, OnModuleDestroy {
  constructor() {
    const adapter = new PrismaPg(
      databasePoolConfig(loadDatabaseUrl(), process.env.DATABASE_SSL_CA),
      {
        onPoolError: (error) => {
          logger.error(describeDatabaseError(error, 'PostgreSQL pool reported a connection error'));
        },
      },
    );

    super({ adapter });
  }

  async onModuleInit(): Promise<void> {
    try {
      await this.$connect();
      await this.verifyConnectivity();
    } catch (error) {
      logger.error(describeDatabaseError(error, 'Database connectivity check failed'));
      throw new Error('Database connectivity check failed');
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.$disconnect();
  }

  async verifyConnectivity(): Promise<void> {
    const rows = await this.$queryRaw<Array<{ ok: number }>>`SELECT 1 AS ok`;
    if (!Array.isArray(rows) || rows.length !== 1) {
      throw new Error('Database connectivity check failed');
    }

    logger.log('Database connectivity check succeeded');
  }
}
