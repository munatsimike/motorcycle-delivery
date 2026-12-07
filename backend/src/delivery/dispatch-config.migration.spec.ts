import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

describe('dispatch config migration', () => {
  const sql = readFileSync(
    'prisma/migrations/20261207120000_dispatch_config/migration.sql',
    'utf8',
  ).replace(/\r\n/g, '\n');

  it('seeds 10 km, one active row, and a system audit with no previous value', () => {
    expect(sql).toContain('CREATE TABLE "dispatch_configs"');
    expect(sql).toContain('CREATE TABLE "dispatch_config_audits"');
    expect(sql).toContain('CREATE UNIQUE INDEX "dispatch_configs_one_active_idx"');
    expect(sql).toContain('WHERE "is_active" = true');
    expect(sql).toContain('"maximum_radius_metres" >= 1000');
    expect(sql).toContain('"maximum_radius_metres" <= 30000');
    expect(sql).toContain('\'SYSTEM\'');
    expect(sql).toContain('NULL,\n    NULL,\n    10000');
    expect(sql).toContain('ADD COLUMN "dispatch_radius_metres" INTEGER NOT NULL DEFAULT 10000');
    expect(sql).toContain('deliveries_dispatch_radius_chk');
    expect(sql).not.toContain('delivery_pricing');
    expect(sql).not.toContain('wallet_configs');
    expect(sql).not.toContain('DROP TABLE');
    expect(sql).not.toContain('DROP CONSTRAINT');
  });
});