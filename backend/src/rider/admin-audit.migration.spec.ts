import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

describe('admin audit integrity migrations', () => {
  it('extends approval actions and keeps motorcycle reviews append-only', () => {
    const names = readdirSync('prisma/migrations');
    expect(names.filter((name) => name.endsWith('_rider_approval_audit_actions'))).toEqual([
      '20261223220000_rider_approval_audit_actions',
    ]);
    expect(names.filter((name) => name.endsWith('_admin_audit_integrity'))).toEqual([
      '20261223221000_admin_audit_integrity',
    ]);

    const actions = readFileSync('prisma/migrations/20261223220000_rider_approval_audit_actions/migration.sql', 'utf8');
    expect(actions).toContain("ADD VALUE 'REACTIVATE'");
    expect(actions).toContain("ADD VALUE 'STATUS_SYNC'");
    expect(actions.toUpperCase()).not.toContain('DROP TABLE');

    const sql = readFileSync('prisma/migrations/20261223221000_admin_audit_integrity/migration.sql', 'utf8');
    const statements = sql
      .split('\n')
      .filter((line) => !line.trim().startsWith('--'))
      .join('\n');
    expect(statements).toContain('CREATE TABLE "motorcycle_reviews"');
    expect(statements).toContain('motorcycle_reviews_append_only');
    expect(statements).toContain('pricing_config_audits_append_only');
    expect(statements).toContain('dispatch_config_audits_append_only');
    expect(statements).toContain('exchange_rate_audits_append_only');
    expect(statements).toContain('v2_commission_rate_audits_append_only');
    expect(statements).toContain("'STATUS_SYNC'");
    expect(statements).toContain("'REACTIVATE'");
    expect(statements.toUpperCase()).not.toContain('DROP TABLE');
    expect(statements).not.toContain('password');
    expect(statements).not.toContain('licence_number');
    expect(statements).not.toContain('licence_image');
  });
});
