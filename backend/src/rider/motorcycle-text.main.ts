import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import pg from 'pg';
import {
  MOTORCYCLE_TEXT_RESTORE_SQL,
  MOTORCYCLE_TEXT_SNAPSHOT_SQL,
  MOTORCYCLE_TEXT_UPDATE_SQL,
  motorcycleTextChanges,
  type MotorcycleTextRow,
} from './motorcycle-text.js';

type Mode = 'preview' | 'apply' | 'restore';

export function motorcycleTextMode(argv: readonly string[]): Mode {
  const mode = argv[2] ?? 'preview';
  if (mode === 'preview' || mode === 'apply' || mode === 'restore') return mode;
  throw new Error('Use preview, apply, or restore');
}

export function formatMotorcycleTextPreview(changes: ReturnType<typeof motorcycleTextChanges>): string {
  if (changes.length === 0) return 'No motorcycle make, model, or colour rows need formatting.';
  return changes.map((change) => [
    change.registrationNumber,
    `make ${change.make} -> ${change.nextMake}`,
    `model ${change.model} -> ${change.nextModel}`,
    `colour ${change.colour} -> ${change.nextColour}`,
  ].join(' | ')).join('\n');
}

export async function runMotorcycleTextMigration(client: pg.PoolClient, mode: Mode): Promise<string> {
  if (mode === 'restore') {
    const restored = await client.query(MOTORCYCLE_TEXT_RESTORE_SQL);
    return `Restored ${restored.rowCount ?? 0} motorcycle text rows. Registration numbers were left unchanged.`;
  }
  const found = await client.query<MotorcycleTextRow>(`
    SELECT "id", "registration_number" AS "registrationNumber", "make", "model", "colour"
    FROM "motorcycles"
    ORDER BY "registration_number"
  `);
  const changes = motorcycleTextChanges(found.rows);
  if (mode === 'preview') return formatMotorcycleTextPreview(changes);
  await client.query('BEGIN');
  try {
    for (const change of changes) {
      await client.query(MOTORCYCLE_TEXT_SNAPSHOT_SQL, [change.id, change.make, change.model, change.colour]);
      const updated = await client.query(MOTORCYCLE_TEXT_UPDATE_SQL, [
        change.id,
        change.nextMake,
        change.nextModel,
        change.nextColour,
        change.make,
        change.model,
        change.colour,
      ]);
      if (updated.rowCount !== 1) {
        throw new Error(`Motorcycle ${change.registrationNumber} changed before it could be formatted`);
      }
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  }
  return `Formatted ${changes.length} motorcycle text rows. Registration numbers were left unchanged.`;
}

async function main(): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error('DATABASE_URL is required');
  const mode = motorcycleTextMode(process.argv);
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 1 });
  const client = await pool.connect();
  try {
    console.log(await runMotorcycleTextMigration(client, mode));
  } finally {
    client.release();
    await pool.end();
  }
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(resolve(entry)).href) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : 'Motorcycle text migration failed');
    process.exitCode = 1;
  });
}
