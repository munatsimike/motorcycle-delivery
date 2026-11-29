import { afterAll, describe, expect, it, vi } from 'vitest';
import { Prisma, AccountStatus, UserRole } from '../generated/prisma/client.js';
import type { PrismaService } from '../prisma/prisma.service.js';
import { hashAdminOtp } from './admin-otp-code.js';
import { AdminLoginService } from './admin-login.service.js';
import {
  PRODUCTION_ADMIN_CONFIRMATION,
  ProductionAdminBootstrapError,
  createProductionAdministrator,
} from './bootstrap-production-admin.js';
import {
  ADDITIONAL_PRODUCTION_ADMIN_CREATED_MESSAGE,
  PRODUCTION_ADMIN_CREATE_CANCELLED,
  ProductionAdminCreateError,
  adminPasswordsMatch,
  assertAdditionalProductionAdminCommand,
  createAdditionalProductionAdministrator,
  establishOperatorIdentity,
  formatProductionAdminAudit,
  publicProductionAdminCreateError,
  readProductionAdminOperator,
  runAdditionalProductionAdmin,
} from './create-production-admin.js';

const EMAIL = 'second@example.com';
const PHONE = '0771234567';
const STORED_PHONE = '+263771234567';
const NAME = 'Rudo Ncube';
const PASSWORD = 'correct-horse-battery';
const OPERATOR = { username: 'release-operator', uid: 1000 };
const NOW = new Date('2026-11-29T13:00:00.000Z');

describe('additional production administrator command', () => {
  it('requires the operator flag, an interactive terminal, and no arguments', () => {
    expect(() => assertAdditionalProductionAdminCommand({
      env: {},
      argv: [],
      stdinIsTTY: true,
      stdoutIsTTY: true,
    })).toThrow(/RIDERS_PRODUCTION_ADMIN_CREATE=true/);
    expect(() => assertAdditionalProductionAdminCommand({
      env: { RIDERS_PRODUCTION_ADMIN_CREATE: 'TRUE' },
      argv: [],
      stdinIsTTY: true,
      stdoutIsTTY: true,
    })).toThrow(ProductionAdminCreateError);

    expect(() => assertAdditionalProductionAdminCommand({
      env: { RIDERS_PRODUCTION_ADMIN_CREATE: 'true' },
      argv: [],
      stdinIsTTY: false,
      stdoutIsTTY: true,
    })).toThrow(/interactive terminal/);
    expect(() => assertAdditionalProductionAdminCommand({
      env: { RIDERS_PRODUCTION_ADMIN_CREATE: 'true' },
      argv: [],
      stdinIsTTY: true,
      stdoutIsTTY: false,
    })).toThrow(/interactive terminal/);

    expect(() => assertAdditionalProductionAdminCommand({
      env: { RIDERS_PRODUCTION_ADMIN_CREATE: 'true' },
      argv: ['--password', PASSWORD],
      stdinIsTTY: true,
      stdoutIsTTY: true,
    })).toThrow(/arguments/);
    expect(() => assertAdditionalProductionAdminCommand({
      env: { RIDERS_PRODUCTION_ADMIN_CREATE: 'true' },
      argv: [PASSWORD],
      stdinIsTTY: true,
      stdoutIsTTY: true,
    })).toThrow(/arguments/);

    const remote = 'postgresql://app:s3cret@db.example:5432/delivery?sslmode=require';
    try {
      assertAdditionalProductionAdminCommand({
        env: { RIDERS_PRODUCTION_ADMIN_CREATE: 'true', DATABASE_URL: remote },
        argv: [],
        stdinIsTTY: true,
        stdoutIsTTY: true,
      });
    } catch (error) {
      expect(error).toBeInstanceOf(ProductionAdminCreateError);
      expect((error as Error).message).toMatch(/DATABASE_SSL_CA|DATABASE_URL/);
      expect((error as Error).message).not.toContain('s3cret');
      expect((error as Error).message).not.toContain(PASSWORD);
    }
  });

  it('rejects an invalid or unconfirmed password before connecting', async () => {
    const database = memory();
    let connected = false;
    let hashed = false;
    const connect = async () => {
      connected = true;
    };
    const hashPassword = async () => {
      hashed = true;
      return 'hash';
    };

    await expect(runAdditionalProductionAdmin(
      database.prisma,
      input(PASSWORD, 'different-password-value'),
      PRODUCTION_ADMIN_CONFIRMATION,
      OPERATOR,
      { connect, hashPassword },
    )).rejects.toThrow(/passwords do not match/);
    expect(connected).toBe(false);
    expect(hashed).toBe(false);
    expect(database.created).toHaveLength(0);

    await expect(runAdditionalProductionAdmin(
      database.prisma,
      input('short', 'short'),
      PRODUCTION_ADMIN_CONFIRMATION,
      OPERATOR,
      { connect },
    )).rejects.toThrow(/12 to 128 characters/);
    await expect(runAdditionalProductionAdmin(
      database.prisma,
      input('', ''),
      PRODUCTION_ADMIN_CONFIRMATION,
      OPERATOR,
      { connect },
    )).rejects.toThrow(/12 to 128 characters/);
    await expect(runAdditionalProductionAdmin(
      database.prisma,
      input('x'.repeat(129), 'x'.repeat(129)),
      PRODUCTION_ADMIN_CONFIRMATION,
      OPERATOR,
      { connect },
    )).rejects.toThrow(/12 to 128 characters/);
    expect(connected).toBe(false);
    expect(database.created).toHaveLength(0);
    expect(adminPasswordsMatch(PASSWORD, PASSWORD)).toBe(true);
  });

  it('treats a wrong confirmation phrase as a cancellation and writes nothing', async () => {
    const database = memory();
    await expect(runAdditionalProductionAdmin(
      database.prisma,
      input(PASSWORD, PASSWORD),
      'no',
      OPERATOR,
    )).rejects.toThrow(/Confirmation is required/);
    await expect(runAdditionalProductionAdmin(
      database.prisma,
      input(PASSWORD, PASSWORD),
      '',
      OPERATOR,
    )).rejects.toThrow(/Confirmation is required/);
    expect(database.created).toHaveLength(0);
    expect(database.updates).toBe(0);
    expect(PRODUCTION_ADMIN_CREATE_CANCELLED).not.toContain(PASSWORD);
  });

  it('records an operator only when the operating-system identity is reliable', () => {
    expect(establishOperatorIdentity({ username: 'release-operator', uid: 1000 })).toEqual(OPERATOR);
    expect(establishOperatorIdentity({ username: 'release-operator', uid: -1 })).toEqual({
      username: 'release-operator',
    });
    expect(establishOperatorIdentity({ username: 'bad\nname', uid: 4 })).toBeNull();
    expect(establishOperatorIdentity(null)).toBeNull();
    expect(readProductionAdminOperator(() => {
      throw new Error('os user unavailable');
    })).toBeNull();
  });
});

describe('additional production administrator creation', () => {
  it('creates a second active administrator without changing the first', async () => {
    const database = memory([existingAdmin()]);
    const audit = await runAdditionalProductionAdmin(
      database.prisma,
      input(PASSWORD, PASSWORD),
      `  ${PRODUCTION_ADMIN_CONFIRMATION}  `,
      OPERATOR,
      { now: NOW },
    );

    expect(audit).toEqual({
      event: 'production_admin_created',
      createdUserId: 'admin-2',
      createdAt: NOW.toISOString(),
      operator: OPERATOR,
    });
    expect(formatProductionAdminAudit(audit)).not.toContain(PASSWORD);
    expect(formatProductionAdminAudit(audit)).not.toContain('$argon2');
    expect(ADDITIONAL_PRODUCTION_ADMIN_CREATED_MESSAGE).not.toContain(PASSWORD);
    expect(database.created).toEqual([{
      fullName: NAME,
      phone: STORED_PHONE,
      email: EMAIL,
      role: UserRole.ADMIN,
      accountStatus: AccountStatus.ACTIVE,
      passwordHash: expect.stringMatching(/^\$argon2id\$/),
      phoneVerifiedAt: null,
    }]);
    expect(database.created[0]?.passwordHash).not.toBe(PASSWORD);
    expect(database.users[0]).toEqual(existingAdmin());
    expect(database.updates).toBe(0);
    expect(database.locked).toBe(true);
  });

  it('creates administrators without mobile numbers and leaves a customer unchanged', async () => {
    const customer = {
      id: 'customer-1',
      role: UserRole.CUSTOMER,
      accountStatus: AccountStatus.ACTIVE,
      email: 'customer@example.com',
      phone: STORED_PHONE,
    };
    const database = memory([customer, existingAdmin()]);
    const first = await createAdditionalProductionAdministrator(database.prisma, {
      email: 'admin-two@example.com',
      phone: null,
      fullName: NAME,
      passwordHash: 'hash-two',
    }, OPERATOR, NOW);
    const second = await runAdditionalProductionAdmin(
      database.prisma,
      { ...input(PASSWORD, PASSWORD), email: 'admin-three@example.com', phone: '  ' },
      PRODUCTION_ADMIN_CONFIRMATION,
      null,
      { hashPassword: async () => 'hash-three', now: NOW },
    );

    expect(first.createdUserId).toBe('admin-3');
    expect(second.createdUserId).toBe('admin-4');
    expect(database.created.map((row) => row.phone)).toEqual([null, null]);
    expect(database.users[0]).toEqual(customer);
    expect(database.users[1]).toEqual(existingAdmin());
    expect(database.updates).toBe(0);
  });

  it('creates further administrators after the second', async () => {
    const database = memory([existingAdmin()]);
    await createAdditionalProductionAdministrator(database.prisma, stored('hash-two'), OPERATOR, NOW);
    const third = await createAdditionalProductionAdministrator(
      database.prisma,
      stored('hash-three', 'third@example.com', '+263772222222'),
      null,
      NOW,
    );

    expect(third.operator).toBeNull();
    expect(third.createdUserId).toBe('admin-3');
    expect(database.created).toHaveLength(2);
    expect(database.users.map((user) => user.role)).toEqual([
      UserRole.ADMIN,
      UserRole.ADMIN,
      UserRole.ADMIN,
    ]);
    expect(database.users[0]).toEqual(existingAdmin());
    expect(database.updates).toBe(0);
  });

  it('rejects a duplicate email without changing the existing account', async () => {
    const database = memory([existingAdmin(), {
      id: 'customer-1',
      role: UserRole.CUSTOMER,
      accountStatus: AccountStatus.ACTIVE,
      email: EMAIL,
      phone: '+263770000001',
    }]);
    await expect(createAdditionalProductionAdministrator(database.prisma, stored('hash'), OPERATOR))
      .rejects.toThrow(/email already belongs/);
    expect(database.created).toHaveLength(0);
    expect(database.updates).toBe(0);
    expect(database.users[1]?.role).toBe(UserRole.CUSTOMER);
  });

  it('rejects a duplicate phone without changing the existing account', async () => {
    const database = memory([{
      id: 'rider-1',
      role: UserRole.RIDER,
      accountStatus: AccountStatus.ACTIVE,
      email: 'rider@example.com',
      phone: STORED_PHONE,
    }]);
    await expect(createAdditionalProductionAdministrator(database.prisma, stored('hash'), OPERATOR))
      .rejects.toThrow(/phone already belongs/);
    expect(database.created).toHaveLength(0);
    expect(database.updates).toBe(0);
    expect(database.users[0]?.role).toBe(UserRole.RIDER);
  });

  it('does not convert an existing customer or rider when the unique constraint races', async () => {
    const customer = memory([existingAdmin()], { conflict: 'email' });
    await expect(createAdditionalProductionAdministrator(customer.prisma, stored('hash'), OPERATOR))
      .rejects.toThrow(/email already belongs/);
    expect(customer.created).toHaveLength(0);
    expect(customer.updates).toBe(0);

    const rider = memory([existingAdmin()], { conflict: 'phone' });
    await expect(createAdditionalProductionAdministrator(rider.prisma, stored('hash'), OPERATOR))
      .rejects.toThrow(/phone already belongs/);
    expect(rider.created).toHaveLength(0);
    expect(rider.updates).toBe(0);
  });

  it('lets only one concurrent create claim the same email and phone', async () => {
    const database = memory([existingAdmin()]);
    const results = await Promise.allSettled([
      createAdditionalProductionAdministrator(database.prisma, stored('hash-one'), OPERATOR),
      createAdditionalProductionAdministrator(database.prisma, stored('hash-two'), OPERATOR),
    ]);

    const created = results.filter((result) => result.status === 'fulfilled');
    const refused = results.filter((result) => result.status === 'rejected');
    expect(created).toHaveLength(1);
    expect(refused).toHaveLength(1);
    expect((refused[0] as PromiseRejectedResult).reason).toBeInstanceOf(ProductionAdminCreateError);
    expect(database.created).toHaveLength(1);
    expect(database.users[0]).toEqual(existingAdmin());
    expect(database.updates).toBe(0);
  });

  it('keeps the first-admin bootstrap limited to one administrator', async () => {
    const database = memory([existingAdmin()]);
    await expect(createProductionAdministrator(database.prisma, {
      email: 'bootstrap@example.com',
      phone: '+263773333333',
      fullName: 'Bootstrap Admin',
      passwordHash: 'hash',
    })).rejects.toThrow(ProductionAdminBootstrapError);
    expect(database.created).toHaveLength(0);
    expect(database.updates).toBe(0);

    await createAdditionalProductionAdministrator(
      database.prisma,
      stored('hash', 'bootstrap@example.com', '+263773333333'),
      OPERATOR,
    );
    expect(database.created).toHaveLength(1);
    expect(database.users[0]).toEqual(existingAdmin());
  });

  it('hides connection secrets from the operator', () => {
    const url = 'postgresql://app:s3cret@db.example:5432/delivery';
    expect(publicProductionAdminCreateError(new Error(`connect ${url} ${PASSWORD}`))).toBe(
      'Production administrator creation failed',
    );
    expect(publicProductionAdminCreateError(new Error(`connect ${url} ${PASSWORD}`))).not.toContain(PASSWORD);
    expect(publicProductionAdminCreateError(new ProductionAdminCreateError(EMAIL_MESSAGE()))).toBe(
      'That email already belongs to an account and was not changed',
    );
  });
});

describe('additional administrator login compatibility', () => {
  const originalSecret = process.env.ADMIN_OTP_HMAC_SECRET;

  afterAll(() => {
    if (originalSecret === undefined) {
      delete process.env.ADMIN_OTP_HMAC_SECRET;
    } else {
      process.env.ADMIN_OTP_HMAC_SECRET = originalSecret;
    }
  });

  it('accepts the new password hash through the existing email OTP login', async () => {
    process.env.ADMIN_OTP_HMAC_SECRET = 'test-only-admin-otp-secret-at-least-32-characters';
    const database = memory([existingAdmin()]);
    const audit = await runAdditionalProductionAdmin(
      database.prisma,
      { ...input(PASSWORD, PASSWORD), phone: ' ' },
      PRODUCTION_ADMIN_CONFIRMATION,
      OPERATOR,
      { now: NOW },
    );
    const created = database.created[0];
    expect(created?.phone).toBeNull();
    expect(created?.passwordHash).toEqual(expect.stringMatching(/^\$argon2id\$/));
    expect(database.users[0]).toEqual(existingAdmin());

    const challengeId = '0199aabb-ccdd-7eee-8fff-123456789abc';
    const code = '482913';
    const checkAndRecord = vi.fn(async () => undefined);
    const sendCode = vi.fn(async () => undefined);
    const createChallenge = vi.fn(async (adminUserId: string) => ({ challengeId, code, adminUserId }));
    const issue = vi.fn(async () => ({
      accessToken: 'access-token',
      refreshToken: 'refresh-token',
      accessTokenExpiresAt: NOW.toISOString(),
      refreshTokenExpiresAt: NOW.toISOString(),
    }));
    const storedChallenge = () => ({
      id: challengeId,
      adminUserId: audit.createdUserId,
      codeHash: hashAdminOtp(challengeId, code),
      expiresAt: new Date(Date.now() + 60_000),
      consumedAt: null,
      checkAttempts: 0,
    });
    const user = {
      id: audit.createdUserId,
      email: created?.email,
      role: created?.role,
      accountStatus: created?.accountStatus,
      passwordHash: created?.passwordHash,
      phone: null,
    };
    const tx = {
      $queryRaw: vi.fn(async () => 1),
      adminLoginChallenge: {
        findUnique: vi.fn(async () => storedChallenge()),
        update: vi.fn(async () => ({})),
      },
      user: { findUnique: vi.fn(async () => user) },
    };
    const service = new AdminLoginService(
      {
        user: { findUnique: vi.fn(async () => user) },
        adminLoginChallenge: { updateMany: vi.fn(async () => ({ count: 1 })) },
        $transaction: vi.fn(async (callback: (transaction: typeof tx) => Promise<unknown>) => callback(tx)),
      } as never,
      { issue } as never,
      { sendCode } as never,
      { checkAndRecord } as never,
      { create: createChallenge } as never,
    );

    await expect(service.startLogin(
      { email: EMAIL, password: 'wrong-password-value' },
      '192.0.2.10',
    )).rejects.toThrow('Authentication failed');
    expect(createChallenge).not.toHaveBeenCalled();
    expect(sendCode).not.toHaveBeenCalled();

    await expect(service.startLogin(
      { email: EMAIL, password: PASSWORD },
      '192.0.2.10',
    )).resolves.toEqual({ status: 'pending', challengeId });
    expect(checkAndRecord).toHaveBeenCalledWith('192.0.2.10');
    expect(createChallenge).toHaveBeenCalledWith(audit.createdUserId);
    expect(sendCode).toHaveBeenCalledWith(EMAIL, code);

    await expect(service.verifyLogin(
      { challengeId, code },
      '192.0.2.10',
    )).resolves.toMatchObject({ accessToken: 'access-token' });
    expect(issue).toHaveBeenCalledWith(tx, audit.createdUserId, UserRole.ADMIN, expect.any(Date));
    expect(checkAndRecord).toHaveBeenCalledTimes(3);
  });
});

const EMAIL_MESSAGE = () => 'That email already belongs to an account and was not changed';

function input(password: string, passwordConfirmation: string) {
  return {
    email: ` ${EMAIL.toUpperCase()} `,
    phone: PHONE,
    fullName: `  ${NAME}  `,
    password,
    passwordConfirmation,
  };
}

function existingAdmin() {
  return {
    id: 'admin-1',
    role: UserRole.ADMIN,
    accountStatus: AccountStatus.ACTIVE,
    email: 'first@example.com',
    phone: '+263771111111',
  };
}

function stored(passwordHash: string, email = EMAIL, phone = STORED_PHONE) {
  return {
    email,
    phone,
    fullName: NAME,
    passwordHash,
  };
}

type StoredUser = {
  id: string;
  role: UserRole;
  accountStatus: AccountStatus;
  email: string | null;
  phone: string | null;
};

function memory(initial: StoredUser[] = [], options?: { conflict?: 'email' | 'phone' }) {
  const users = initial.map((user) => ({ ...user }));
  const created: Array<Record<string, unknown>> = [];
  let updates = 0;
  let locked = false;
  let nextId = users.length + 1;
  const mutex = createMutex();

  const prisma = {
    async $transaction(fn: (tx: Transaction) => Promise<unknown>) {
      let release: (() => void) | undefined;
      const tx: Transaction = {
        async $queryRaw(strings: TemplateStringsArray) {
          const sql = strings.join(' ');
          const bootstrap = sql.includes('pg_advisory_xact_lock(724311, 1)::text AS lock_result');
          const additional = sql.includes('pg_advisory_xact_lock(724311, 2)::text AS lock_result');
          if (!bootstrap && !additional) {
            throw new Error('missing administrator lock');
          }
          locked = true;
          release = await mutex.acquire();
        },
        user: {
          async findFirst(args: { where: { role?: UserRole; OR?: Array<{ phone?: string; email?: string }> } }) {
            if (args.where.role === UserRole.ADMIN) {
              return users.find((user) => user.role === UserRole.ADMIN) ?? null;
            }
            const phone = args.where.OR?.find((item) => item.phone)?.phone;
            const email = args.where.OR?.find((item) => item.email)?.email;
            return users.find((user) => user.phone === phone || (email !== undefined && user.email === email)) ?? null;
          },
          async findUnique(args: { where: { email?: string; phone?: string } }) {
            if (args.where.email !== undefined) {
              return users.find((user) => user.email === args.where.email) ?? null;
            }
            if (args.where.phone !== undefined) {
              return users.find((user) => user.phone === args.where.phone) ?? null;
            }
            return null;
          },
          async create({ data }: { data: Record<string, unknown> }) {
            if (options?.conflict === 'email') {
              throw new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
                code: 'P2002',
                clientVersion: '7.1.0',
                meta: { target: ['email'] },
              });
            }
            if (options?.conflict === 'phone') {
              throw new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
                code: 'P2002',
                clientVersion: '7.1.0',
                meta: { target: ['phone'] },
              });
            }
            const id = `admin-${nextId}`;
            nextId += 1;
            users.push({
              id,
              role: data.role as UserRole,
              accountStatus: data.accountStatus as AccountStatus,
              email: String(data.email),
              phone: data.phone === null ? null : String(data.phone),
            });
            created.push(data);
            return { id };
          },
          async update() {
            updates += 1;
            throw new Error('existing account was modified');
          },
        },
      };
      try {
        return await fn(tx);
      } finally {
        release?.();
      }
    },
  };

  return {
    prisma: prisma as unknown as PrismaService,
    created,
    users,
    get updates() {
      return updates;
    },
    get locked() {
      return locked;
    },
  };
}

type Transaction = {
  $queryRaw: (strings: TemplateStringsArray) => Promise<void>;
  user: {
    findFirst: (args: { where: { role?: UserRole; OR?: Array<{ phone?: string; email?: string }> } }) => Promise<StoredUser | null>;
    findUnique: (args: { where: { email?: string; phone?: string } }) => Promise<StoredUser | null>;
    create: (args: { data: Record<string, unknown> }) => Promise<{ id: string }>;
    update: () => Promise<never>;
  };
};

function createMutex() {
  let tail = Promise.resolve();
  return {
    acquire() {
      const previous = tail;
      let release: () => void = () => undefined;
      tail = new Promise<void>((resolve) => {
        release = resolve;
      });
      return previous.then(() => release);
    },
  };
}
