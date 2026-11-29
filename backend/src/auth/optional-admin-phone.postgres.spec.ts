import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { promisify } from 'node:util';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const exec = promisify(execFile);
const container = `riders-optional-admin-phone-${process.pid}`;
const migration = readFileSync('prisma/migrations/20261129150000_optional_admin_phone/migration.sql', 'utf8');
let client: pg.Client;
let started = false;

beforeAll(async () => {
  await exec('docker', ['run', '-d', '--name', container, '-p', '127.0.0.1::5432', '-e', 'POSTGRES_PASSWORD=postgres', 'postgres:17-alpine']);
  started = true;
  const { stdout } = await exec('docker', ['port', container, '5432/tcp']);
  const port = Number(stdout.trim().split(':').pop());
  if (!Number.isInteger(port) || port < 1) {
    throw new Error('Invalid disposable PostgreSQL port');
  }
  for (let attempt = 0; attempt < 120; attempt += 1) {
    const candidate = new pg.Client({
      host: '127.0.0.1',
      port,
      user: 'postgres',
      password: 'postgres',
      database: 'postgres',
      connectionTimeoutMillis: 1000,
    });
    candidate.on('error', () => undefined);
    try {
      await candidate.connect();
      client = candidate;
      break;
    } catch {
      await candidate.end().catch(() => undefined);
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  }
  if (!client) {
    throw new Error('Disposable PostgreSQL did not start');
  }
  await client.query(`
    CREATE TYPE user_role AS ENUM ('CUSTOMER', 'RIDER', 'ADMIN');
    CREATE TYPE account_status AS ENUM ('PENDING', 'ACTIVE', 'SUSPENDED', 'DEACTIVATED');
    CREATE TABLE users (
      id uuid PRIMARY KEY,
      phone varchar(20) NOT NULL,
      email varchar(254),
      role user_role NOT NULL,
      account_status account_status NOT NULL
    );
    CREATE UNIQUE INDEX users_phone_key ON users (phone);
    CREATE UNIQUE INDEX users_email_key ON users (email);
    ALTER TABLE users ADD CONSTRAINT users_phone_e164_chk
      CHECK (phone ~ '^\\+[1-9][0-9]{7,14}$');
  `);
  await client.query(
    `INSERT INTO users (id, phone, email, role, account_status) VALUES
      ('00000000-0000-7000-8000-000000000001', '+263771111111', 'customer@example.com', 'CUSTOMER', 'ACTIVE'),
      ('00000000-0000-7000-8000-000000000002', '+263772222222', 'admin@example.com', 'ADMIN', 'ACTIVE')`,
  );
  await client.query(migration);
}, 120_000);

afterAll(async () => {
  if (client) {
    await client.end();
  }
  if (started) {
    await exec('docker', ['rm', '-f', container]);
  }
}, 120_000);

describe('optional administrator phone migration against PostgreSQL', () => {
  it('keeps existing numbers and allows several administrators without a number', async () => {
    const before = await client.query<{ id: string; phone: string | null; role: string }>(
      'SELECT id, phone, role FROM users ORDER BY id',
    );
    expect(before.rows).toEqual([
      { id: '00000000-0000-7000-8000-000000000001', phone: '+263771111111', role: 'CUSTOMER' },
      { id: '00000000-0000-7000-8000-000000000002', phone: '+263772222222', role: 'ADMIN' },
    ]);

    await client.query(
      `INSERT INTO users (id, phone, email, role, account_status) VALUES
        ('00000000-0000-7000-8000-000000000003', NULL, 'admin-two@example.com', 'ADMIN', 'ACTIVE'),
        ('00000000-0000-7000-8000-000000000004', NULL, 'admin-three@example.com', 'ADMIN', 'ACTIVE')`,
    );

    await expect(client.query(
      `INSERT INTO users (id, phone, email, role, account_status)
       VALUES ('00000000-0000-7000-8000-000000000005', NULL, 'customer-two@example.com', 'CUSTOMER', 'ACTIVE')`,
    )).rejects.toMatchObject({ code: '23514' });
    await expect(client.query(
      `INSERT INTO users (id, phone, email, role, account_status)
       VALUES ('00000000-0000-7000-8000-000000000006', NULL, 'rider@example.com', 'RIDER', 'ACTIVE')`,
    )).rejects.toMatchObject({ code: '23514' });
    await expect(client.query(
      `INSERT INTO users (id, phone, email, role, account_status)
       VALUES ('00000000-0000-7000-8000-000000000007', '', 'admin-blank@example.com', 'ADMIN', 'ACTIVE')`,
    )).rejects.toMatchObject({ code: '23514' });
    await expect(client.query(
      `INSERT INTO users (id, phone, email, role, account_status)
       VALUES ('00000000-0000-7000-8000-000000000008', '+263771111111', 'admin-copy@example.com', 'ADMIN', 'ACTIVE')`,
    )).rejects.toMatchObject({ code: '23505' });

    const customer = await client.query<{ phone: string; role: string }>(
      `SELECT phone, role FROM users WHERE id = '00000000-0000-7000-8000-000000000001'`,
    );
    expect(customer.rows).toEqual([{ phone: '+263771111111', role: 'CUSTOMER' }]);
  });
});
