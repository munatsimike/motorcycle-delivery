// Additional production administrators. This is not an HTTP route.
// The one-time bootstrap command is unchanged and still refuses a second admin.
// From backend, after npm run build, set the production database environment
// in the shell (not as arguments):
//   $env:RIDERS_PRODUCTION_ADMIN_CREATE = 'true'
//   $env:DATABASE_URL = '<production connection string>'
//   $env:DATABASE_SSL_CA = '<database CA PEM>'
//   npm run admin:create:production
// The terminal asks for the full name, email, optional Zimbabwe mobile, password, and
// password confirmation. Press Enter at the mobile prompt to leave the number empty.
import { timingSafeEqual } from 'node:crypto';
import { createInterface } from 'node:readline/promises';
import os from 'node:os';
import path from 'node:path';
import { stdin, stdout } from 'node:process';
import { AccountStatus, UserRole } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import {
  assertCertificateVerifiedConnection,
  assertProductionAdminConfirmation,
  parseProductionAdminInput,
  publicProductionAdminError,
  type ProductionAdminInput,
} from './bootstrap-production-admin.js';
import { hashAdminPassword } from './admin-password.js';

const OPERATOR_USERNAME = /^[\p{L}\p{N}][\p{L}\p{N} .@\\_-]{0,127}$/u;

export const PRODUCTION_ADMIN_CREATE_FLAG = 'RIDERS_PRODUCTION_ADMIN_CREATE';
export const ADDITIONAL_PRODUCTION_ADMIN_CREATED_MESSAGE = 'Additional production administrator created.';
export const PRODUCTION_ADMIN_CREATE_CANCELLED = 'Production administrator creation cancelled';

const EMAIL_TAKEN = 'That email already belongs to an account and was not changed';
const PHONE_TAKEN = 'That phone already belongs to an account and was not changed';
const IDENTITY_TAKEN = 'That email or phone already belongs to an account and was not changed';

export class ProductionAdminCreateError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ProductionAdminCreateError';
  }
}

export type AdditionalProductionAdminInput = ProductionAdminInput & {
  passwordConfirmation: string;
};

export type ProductionAdminOperator = {
  username: string;
  uid?: number;
};

export type ProductionAdminAudit = {
  event: 'production_admin_created';
  createdUserId: string;
  createdAt: string;
  operator: ProductionAdminOperator | null;
};

type PasswordHasher = (password: string) => Promise<string>;

export function assertProductionAdminCreateEnabled(env: NodeJS.ProcessEnv): void {
  if (env[PRODUCTION_ADMIN_CREATE_FLAG] !== 'true') {
    throw new ProductionAdminCreateError(
      'Additional production administrator creation requires RIDERS_PRODUCTION_ADMIN_CREATE=true',
    );
  }
}

export function assertNoCreateArguments(argv: string[]): void {
  if (argv.length > 0) {
    throw new ProductionAdminCreateError('Do not pass administrator credentials as arguments');
  }
}

export function assertInteractiveAdminTerminal(stdinIsTTY: boolean, stdoutIsTTY: boolean): void {
  if (!stdinIsTTY || !stdoutIsTTY) {
    throw new ProductionAdminCreateError(
      'Run this from an interactive terminal. Credentials are not accepted as arguments.',
    );
  }
}

export function assertAdditionalProductionAdminCommand(input: {
  env: NodeJS.ProcessEnv;
  argv: string[];
  stdinIsTTY: boolean;
  stdoutIsTTY: boolean;
}): void {
  assertProductionAdminCreateEnabled(input.env);
  assertNoCreateArguments(input.argv);
  assertInteractiveAdminTerminal(input.stdinIsTTY, input.stdoutIsTTY);
  try {
    assertCertificateVerifiedConnection(input.env.DATABASE_URL, input.env.DATABASE_SSL_CA);
  } catch (error) {
    throw new ProductionAdminCreateError(
      publicProductionAdminCreateError(error).replace(
        'Production administrator bootstrap requires DATABASE_SSL_CA',
        'Additional production administrator creation requires DATABASE_SSL_CA',
      ),
    );
  }
}

export function adminPasswordsMatch(password: string, confirmation: string): boolean {
  const left = Buffer.from(password, 'utf8');
  const right = Buffer.from(confirmation, 'utf8');
  if (left.length !== right.length) {
    return false;
  }
  if (left.length === 0) {
    return true;
  }
  return timingSafeEqual(left, right);
}

export function establishOperatorIdentity(
  info: { username?: unknown; uid?: unknown } | null | undefined,
): ProductionAdminOperator | null {
  if (!info || typeof info.username !== 'string') {
    return null;
  }
  if (info.username !== info.username.trim() || !OPERATOR_USERNAME.test(info.username)) {
    return null;
  }
  if (typeof info.uid === 'number' && Number.isInteger(info.uid) && info.uid >= 0) {
    return { username: info.username, uid: info.uid };
  }
  return { username: info.username };
}

export function readProductionAdminOperator(
  readUser: () => { username: string; uid: number } = () => os.userInfo(),
): ProductionAdminOperator | null {
  try {
    return establishOperatorIdentity(readUser());
  } catch {
    return null;
  }
}

export function formatProductionAdminAudit(audit: ProductionAdminAudit): string {
  return JSON.stringify({
    event: audit.event,
    createdUserId: audit.createdUserId,
    createdAt: audit.createdAt,
    operator: audit.operator,
  });
}

export function publicProductionAdminCreateError(error: unknown): string {
  if (error instanceof ProductionAdminCreateError) {
    return redactCreateError(error.message);
  }
  const published = publicProductionAdminError(error);
  if (published.startsWith('Production administrator bootstrap failed')) {
    return published.replace(
      'Production administrator bootstrap failed',
      'Production administrator creation failed',
    );
  }
  return redactCreateError(published);
}

export async function runAdditionalProductionAdmin(
  prisma: PrismaService,
  input: AdditionalProductionAdminInput,
  confirmation: string,
  operator: ProductionAdminOperator | null,
  options?: {
    connect?: () => Promise<void>;
    hashPassword?: PasswordHasher;
    now?: Date;
  },
): Promise<ProductionAdminAudit> {
  assertProductionAdminConfirmation(confirmation);
  if (!adminPasswordsMatch(input.password, input.passwordConfirmation)) {
    throw new ProductionAdminCreateError('Administrator passwords do not match');
  }
  const administrator = parseProductionAdminInput(input);
  const passwordHash = await hashCreatePassword(
    administrator.password,
    options?.hashPassword ?? hashAdminPassword,
  );
  if (options?.connect) {
    try {
      await options.connect();
    } catch (error) {
      throw new ProductionAdminCreateError(publicProductionAdminCreateError(error));
    }
  }
  return createAdditionalProductionAdministrator(prisma, {
    email: administrator.email,
    phone: administrator.phone,
    fullName: administrator.fullName,
    passwordHash,
  }, establishOperatorIdentity(operator), options?.now ?? new Date());
}

export async function createAdditionalProductionAdministrator(
  prisma: PrismaService,
  administrator: {
    email: string;
    phone: string | null;
    fullName: string;
    passwordHash: string;
  },
  operator: ProductionAdminOperator | null,
  now = new Date(),
): Promise<ProductionAdminAudit> {
  try {
    return await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`
        SELECT pg_advisory_xact_lock(724311, 2)::text AS lock_result
      `;

      const emailOwner = await tx.user.findUnique({
        where: { email: administrator.email },
        select: { id: true },
      });
      const phoneOwner = administrator.phone === null
        ? null
        : await tx.user.findUnique({
            where: { phone: administrator.phone },
            select: { id: true },
          });
      if (emailOwner && phoneOwner) {
        throw new ProductionAdminCreateError(IDENTITY_TAKEN);
      }
      if (emailOwner) {
        throw new ProductionAdminCreateError(EMAIL_TAKEN);
      }
      if (phoneOwner) {
        throw new ProductionAdminCreateError(PHONE_TAKEN);
      }

      const created = await tx.user.create({
        data: {
          fullName: administrator.fullName,
          phone: administrator.phone,
          email: administrator.email,
          role: UserRole.ADMIN,
          accountStatus: AccountStatus.ACTIVE,
          passwordHash: administrator.passwordHash,
          phoneVerifiedAt: null,
        },
        select: { id: true },
      });

      return {
        event: 'production_admin_created' as const,
        createdUserId: created.id,
        createdAt: now.toISOString(),
        operator: establishOperatorIdentity(operator),
      };
    }, { maxWait: 10_000, timeout: 20_000 });
  } catch (error) {
    if (error instanceof ProductionAdminCreateError) {
      throw error;
    }
    const duplicate = duplicateIdentity(error);
    if (duplicate) {
      throw new ProductionAdminCreateError(duplicate);
    }
    throw new ProductionAdminCreateError(publicProductionAdminCreateError(error));
  }
}

async function main(): Promise<void> {
  assertAdditionalProductionAdminCommand({
    env: process.env,
    argv: process.argv.slice(2),
    stdinIsTTY: Boolean(stdin.isTTY),
    stdoutIsTTY: Boolean(stdout.isTTY),
  });
  const answers = await promptAdditionalProductionAdmin();
  const prisma = new PrismaService();
  try {
    const audit = await runAdditionalProductionAdmin(
      prisma,
      answers.input,
      answers.confirmation,
      readProductionAdminOperator(),
      { connect: () => prisma.onModuleInit() },
    );
    stdout.write(`${ADDITIONAL_PRODUCTION_ADMIN_CREATED_MESSAGE}\n`);
    stdout.write(`${formatProductionAdminAudit(audit)}\n`);
  } finally {
    await prisma.$disconnect();
  }
}

async function promptAdditionalProductionAdmin(): Promise<{
  input: AdditionalProductionAdminInput;
  confirmation: string;
}> {
  const fullName = await ask('Administrator full name: ');
  const email = await ask('Administrator email: ');
  const phone = await ask('Administrator Zimbabwe mobile (press Enter to skip): ');
  const password = await askSecret('Administrator password: ');
  const passwordConfirmation = await askSecret('Confirm administrator password: ');
  if (!adminPasswordsMatch(password, passwordConfirmation)) {
    throw new ProductionAdminCreateError('Administrator passwords do not match');
  }
  const confirmation = await ask('Type CREATE PRODUCTION ADMIN to continue: ');
  return {
    input: { fullName, email, phone, password, passwordConfirmation },
    confirmation,
  };
}

function ask(prompt: string): Promise<string> {
  const prompts = createInterface({ input: stdin, output: stdout });
  return prompts.question(prompt).finally(() => {
    prompts.close();
  });
}

function askSecret(prompt: string): Promise<string> {
  if (typeof stdin.setRawMode !== 'function') {
    return Promise.reject(new ProductionAdminCreateError(
      'This terminal cannot hide the administrator password',
    ));
  }
  stdout.write(prompt);
  stdin.setRawMode(true);
  stdin.resume();
  stdin.setEncoding('utf8');
  return new Promise((resolve, reject) => {
    let value = '';
    const finish = (error?: ProductionAdminCreateError) => {
      stdin.off('data', onData);
      stdin.setRawMode(false);
      stdin.pause();
      if (error) {
        reject(error);
        return;
      }
      stdout.write('\n');
      resolve(value);
    };
    const onData = (chunk: string) => {
      for (const character of chunk) {
        if (character === '\u0003') {
          finish(new ProductionAdminCreateError(PRODUCTION_ADMIN_CREATE_CANCELLED));
          return;
        }
        if (character === '\r' || character === '\n') {
          finish();
          return;
        }
        if (character === '\u007f' || character === '\b') {
          value = value.slice(0, -1);
          continue;
        }
        if (character >= ' ') {
          value += character;
        }
      }
    };
    stdin.on('data', onData);
  });
}

async function hashCreatePassword(password: string, hashPassword: PasswordHasher): Promise<string> {
  try {
    return await hashPassword(password);
  } catch (error) {
    const message = error instanceof Error ? error.message : '';
    if (message === 'Admin password must contain 12 to 128 characters') {
      throw new ProductionAdminCreateError(message);
    }
    throw new ProductionAdminCreateError('Administrator password was rejected');
  }
}

function duplicateIdentity(error: unknown): string | null {
  const codes = new Set<string>();
  const targets: string[] = [];
  const seen = new Set<unknown>();
  const queue = [error];
  while (queue.length > 0) {
    const current = queue.shift();
    if (!current || typeof current !== 'object' || seen.has(current)) {
      continue;
    }
    seen.add(current);
    const record = current as Record<string, unknown>;
    if (typeof record.code === 'string') {
      codes.add(record.code);
    }
    if (typeof record.originalCode === 'string') {
      codes.add(record.originalCode);
    }
    collectTargets(record.target, targets);
    const meta = asRecord(record.meta);
    if (meta) {
      collectTargets(meta.target, targets);
      queue.push(meta.driverAdapterError);
    }
    queue.push(record.cause);
  }
  if (!codes.has('P2002') && !codes.has('23505')) {
    return null;
  }
  const email = targets.some((target) => target.toLowerCase().includes('email'));
  const phone = targets.some((target) => target.toLowerCase().includes('phone'));
  if (email && phone) {
    return IDENTITY_TAKEN;
  }
  if (email) {
    return EMAIL_TAKEN;
  }
  if (phone) {
    return PHONE_TAKEN;
  }
  return IDENTITY_TAKEN;
}

function collectTargets(value: unknown, targets: string[]): void {
  if (typeof value === 'string') {
    targets.push(value);
    return;
  }
  if (!Array.isArray(value)) {
    return;
  }
  for (const entry of value) {
    if (typeof entry === 'string') {
      targets.push(entry);
    }
  }
}

function redactCreateError(message: string): string {
  if (
    /postgres(ql)?:\/\//i.test(message)
    || message.includes('://')
    || /password=/i.test(message)
    || message.includes('$argon2')
  ) {
    return 'Production administrator creation failed';
  }
  return message;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  if (typeof value === 'object' && value !== null) {
    return value as Record<string, unknown>;
  }
  return undefined;
}

function isDirectRun(): boolean {
  const entry = process.argv[1];
  if (!entry) {
    return false;
  }
  const base = path.basename(entry);
  return base === 'create-production-admin.js' || base === 'create-production-admin.ts';
}

if (isDirectRun()) {
  main().catch((error: unknown) => {
    console.error(publicProductionAdminCreateError(error));
    process.exitCode = 1;
  });
}
