import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const sql = readFileSync('prisma/migrations/20261129150000_optional_admin_phone/migration.sql', 'utf8');

describe('optional administrator phone migration', () => {
  it('allows a null administrator phone and keeps existing numbers', () => {
    expect(sql).toContain('ALTER TABLE "users" ALTER COLUMN "phone" DROP NOT NULL');
    expect(sql).toContain('DROP CONSTRAINT "users_phone_e164_chk"');
    expect(sql).toContain('ADD CONSTRAINT "users_phone_e164_chk"');
    expect(sql).toContain('"phone" IS NULL OR "phone" ~ \'^\\+[1-9][0-9]{7,14}$\'');
    expect(sql).toContain('ADD CONSTRAINT "users_customer_rider_phone_chk"');
    expect(sql).toContain('"role" = \'ADMIN\'::"user_role"');
    expect(sql).toContain('"phone" IS NOT NULL');
    expect(sql).not.toContain('UPDATE "users"');
    expect(sql).not.toContain('DROP INDEX "users_phone_key"');
    expect(sql).not.toContain('DELETE FROM "users"');
    expect(sql.includes('\r')).toBe(false);
  });
});
