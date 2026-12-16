import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  MOTORCYCLE_TEXT_RESTORE_SQL,
  MOTORCYCLE_TEXT_SNAPSHOT_SQL,
  MOTORCYCLE_TEXT_UPDATE_SQL,
  formatMotorcycleText,
  motorcycleTextChanges,
} from './motorcycle-text.js';
import { runMotorcycleTextMigration } from './motorcycle-text.main.js';

describe('motorcycle text', () => {
  it('title-cases make, model, and colour while keeping acronyms, model codes, and plates out of the formatter', () => {
    expect(formatMotorcycleText('HONDA')).toBe('Honda');
    expect(formatMotorcycleText('ACE')).toBe('Ace');
    expect(formatMotorcycleText('BLACK')).toBe('Black');
    expect(formatMotorcycleText('honda ace')).toBe('Honda Ace');
    expect(formatMotorcycleText('tvs apache')).toBe('TVS Apache');
    expect(formatMotorcycleText('cb')).toBe('CB');
    expect(formatMotorcycleText('CB 125')).toBe('CB 125');
    expect(formatMotorcycleText('xl')).toBe('XL');
    expect(formatMotorcycleText('cb125')).toBe('CB125');
    expect(formatMotorcycleText('Honda')).toBe('Honda');
  });

  it('previews only changed rows and leaves a second pass with nothing to do', () => {
    const changes = motorcycleTextChanges([
      { id: 'bike-1', registrationNumber: 'AFS 1234', make: 'HONDA', model: 'ACE', colour: 'BLACK' },
      { id: 'bike-2', registrationNumber: 'AB 123', make: 'Honda', model: 'CB', colour: 'Red' },
    ]);
    expect(changes).toEqual([{
      id: 'bike-1',
      registrationNumber: 'AFS 1234',
      make: 'HONDA',
      model: 'ACE',
      colour: 'BLACK',
      nextMake: 'Honda',
      nextModel: 'Ace',
      nextColour: 'Black',
    }]);
    expect(motorcycleTextChanges(changes.map((change) => ({
      id: change.id,
      registrationNumber: change.registrationNumber,
      make: change.nextMake,
      model: change.nextModel,
      colour: change.nextColour,
    })))).toEqual([]);
  });

  it('applies the preview in one transaction and rolls back when a row changes', async () => {
    const rows = [{ id: 'bike-1', registrationNumber: 'AFS 1234', make: 'HONDA', model: 'ACE', colour: 'BLACK' }];
    const client = fakeClient(rows);
    await expect(runMotorcycleTextMigration(client as never, 'apply')).resolves.toContain('Formatted 1');
    expect(client.statements).toEqual(['BEGIN', 'INSERT', 'UPDATE', 'COMMIT']);
    expect(client.values.some((values) => values.includes('AFS 1234'))).toBe(false);
    client.conflict = true;
    await expect(runMotorcycleTextMigration(client as never, 'apply')).rejects.toThrow('changed before it could be formatted');
    expect(client.statements.at(-1)).toBe('ROLLBACK');
  });

  it('creates a snapshot table without rewriting motorcycle rows in SQL', () => {
    const sql = readFileSync('prisma/migrations/20261216233000_motorcycle_text_snapshots/migration.sql', 'utf8')
      .split('\n')
      .filter((line) => !line.trim().startsWith('--'))
      .join('\n');
    expect(sql).toContain('CREATE TABLE "motorcycle_text_snapshots"');
    expect(sql).not.toMatch(/^\s*UPDATE\b/m);
    expect(sql).not.toMatch(/registration_number/i);
  });

  it('rewrites make, model, and colour only, and can restore the snapshotted text', () => {
    expect(MOTORCYCLE_TEXT_UPDATE_SQL).not.toMatch(/registration_number/i);
    expect(MOTORCYCLE_TEXT_SNAPSHOT_SQL).toContain('ON CONFLICT');
    expect(MOTORCYCLE_TEXT_SNAPSHOT_SQL).not.toMatch(/registration_number/i);
    expect(MOTORCYCLE_TEXT_RESTORE_SQL).not.toMatch(/registration_number/i);
    expect(MOTORCYCLE_TEXT_RESTORE_SQL).toContain('previous_make');
  });
});

function fakeClient(rows: Array<{ id: string; registrationNumber: string; make: string; model: string; colour: string }>) {
  const statements: string[] = [];
  const values: unknown[][] = [];
  const client = {
    statements,
    values,
    conflict: false,
    async query(sql: string, params?: unknown[]) {
      if (sql.includes('FROM "motorcycles"')) return { rows, rowCount: rows.length };
      if (sql.startsWith('BEGIN') || sql.includes('BEGIN')) statements.push('BEGIN');
      else if (sql.includes('INSERT INTO "motorcycle_text_snapshots"')) statements.push('INSERT');
      else if (sql.includes('UPDATE "motorcycles"') && sql.includes('SET "make"')) {
        statements.push('UPDATE');
        if (client.conflict) return { rowCount: 0 };
      } else if (sql.includes('COMMIT')) statements.push('COMMIT');
      else if (sql.includes('ROLLBACK')) statements.push('ROLLBACK');
      if (params) values.push(params);
      return { rowCount: 1 };
    },
  };
  return client;
}
