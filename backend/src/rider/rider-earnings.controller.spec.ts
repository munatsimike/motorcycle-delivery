import { ExecutionContext, ForbiddenException, RequestMethod, UnauthorizedException } from '@nestjs/common';
import { GUARDS_METADATA, METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants.js';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AccountStatus, UserRole } from '../generated/prisma/client.js';
import type { PrismaService } from '../prisma/prisma.service.js';
import { AccessTokenService } from '../auth/access-token.service.js';
import { RiderAccessGuard, type RiderRequest } from '../auth/rider-access.guard.js';
import { RiderAccessService } from '../auth/rider-access.service.js';
import { RiderEarningsController } from './rider-earnings.controller.js';

const SECRET = '0123456789abcdef0123456789abcdef';

describe('rider earnings read authorization', () => {
  beforeEach(() => {
    process.env.JWT_ACCESS_SECRET = SECRET;
  });

  afterEach(() => {
    delete process.env.JWT_ACCESS_SECRET;
  });

  it('exposes only a guarded read route', () => {
    expect(Reflect.getMetadata(PATH_METADATA, RiderEarningsController)).toBe('riders/me/earnings');
    expect(Reflect.getMetadata(GUARDS_METADATA, RiderEarningsController)).toEqual([RiderAccessGuard]);
    expect(Reflect.getMetadata(METHOD_METADATA, RiderEarningsController.prototype.read)).toBe(RequestMethod.GET);
  });

  it('rejects unauthenticated requests before reading earnings', async () => {
    const ctx = access();
    const guard = new RiderAccessGuard(ctx.service);
    await expect(guard.canActivate(http({ headers: {} }))).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('rejects customers and admins before reading earnings', async () => {
    const ctx = access();
    let reads = 0;
    const controller = new RiderEarningsController({
      async read() {
        reads += 1;
        return {};
      },
    } as never);
    const guard = new RiderAccessGuard(ctx.service);

    await expect(guard.canActivate(http({ headers: { authorization: ctx.token(UserRole.CUSTOMER) } })))
      .rejects.toBeInstanceOf(ForbiddenException);
    await expect(guard.canActivate(http({ headers: { authorization: ctx.token(UserRole.ADMIN) } })))
      .rejects.toBeInstanceOf(ForbiddenException);
    expect(() => controller.read({}, { riderProfileId: 'profile-2' })).toThrow(ForbiddenException);
    expect(reads).toBe(0);
  });

  it('reads earnings for the authenticated rider profile only', async () => {
    const ctx = access();
    const seen: Array<{ riderProfileId: string; query: unknown }> = [];
    const controller = new RiderEarningsController({
      async read(riderProfileId: string, query: unknown) {
        seen.push({ riderProfileId, query });
        return { currencies: [] };
      },
    } as never);
    const request: RiderRequest = {
      headers: { authorization: ctx.token(UserRole.RIDER) },
    };
    await new RiderAccessGuard(ctx.service).canActivate(http(request));
    await controller.read(request, { riderProfileId: 'profile-2', period: 'week' });
    expect(seen).toEqual([{ riderProfileId: 'profile-1', query: { riderProfileId: 'profile-2', period: 'week' } }]);
  });
});

function http(request: object): ExecutionContext {
  return {
    switchToHttp: () => ({ getRequest: () => request }),
  } as ExecutionContext;
}

function access() {
  const now = new Date();
  const session = {
    id: 'session-1',
    userId: 'user-1',
    appRole: UserRole.RIDER,
    revokedAt: null,
    replacedBySessionId: null,
    expiresAt: new Date(now.getTime() + 60_000),
  };
  const user = {
    id: 'user-1',
    role: UserRole.RIDER,
    accountStatus: AccountStatus.ACTIVE,
    phoneVerifiedAt: now,
    riderProfile: { id: 'profile-1', userId: 'user-1' },
  };
  const db = {
    refreshSession: {
      async findUnique({ where }: { where: { id: string } }) {
        return session.id === where.id ? session : null;
      },
    },
    user: {
      async findUnique({ where }: { where: { id: string } }) {
        return user.id === where.id ? user : null;
      },
    },
  };
  const tokens = new AccessTokenService();
  return {
    service: new RiderAccessService(db as unknown as PrismaService, tokens),
    token(role: UserRole) {
      return `Bearer ${tokens.sign({ sub: user.id, role, sid: session.id }, now).token}`;
    },
  };
}
