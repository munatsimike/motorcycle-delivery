import { ExecutionContext, ForbiddenException } from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants.js';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AccountStatus, UserRole } from '../generated/prisma/client.js';
import type { PrismaService } from '../prisma/prisma.service.js';
import { AccessTokenService } from './access-token.service.js';
import { AdminAccessGuard } from './admin-access.guard.js';
import { AdminAccessService } from './admin-access.service.js';
import { AdminCustomerController } from '../customer/admin-customer.controller.js';
import { AdminDeliveryController } from '../delivery/admin-delivery.controller.js';
import { MotorcycleReviewController } from '../rider/motorcycle-review.controller.js';
import { RiderAdminController } from '../rider/rider-admin.controller.js';
import { WalletConfigController } from '../rider/wallet-config.controller.js';

const SECRET = '0123456789abcdef0123456789abcdef';

describe('privileged administrative authorization', () => {
  beforeEach(() => {
    process.env.JWT_ACCESS_SECRET = SECRET;
  });

  afterEach(() => {
    delete process.env.JWT_ACCESS_SECRET;
  });

  it('keeps rider, customer, delivery, motorcycle, and wallet admin routes behind the admin guard', () => {
    expect(Reflect.getMetadata(GUARDS_METADATA, RiderAdminController)).toEqual([AdminAccessGuard]);
    expect(Reflect.getMetadata(GUARDS_METADATA, MotorcycleReviewController)).toEqual([AdminAccessGuard]);
    expect(Reflect.getMetadata(GUARDS_METADATA, AdminCustomerController)).toEqual([AdminAccessGuard]);
    expect(Reflect.getMetadata(GUARDS_METADATA, AdminDeliveryController)).toEqual([AdminAccessGuard]);
    expect(Reflect.getMetadata(GUARDS_METADATA, WalletConfigController)).toEqual([AdminAccessGuard]);
  });

  it('rejects rider and customer tokens before a privileged handler runs', async () => {
    const ctx = access();
    const guard = new AdminAccessGuard(ctx.service);
    await expect(guard.canActivate(http({ headers: { authorization: ctx.token(UserRole.RIDER) } })))
      .rejects.toBeInstanceOf(ForbiddenException);
    await expect(guard.canActivate(http({ headers: { authorization: ctx.token(UserRole.CUSTOMER) } })))
      .rejects.toBeInstanceOf(ForbiddenException);

    const riders = new RiderAdminController({} as never, {} as never, {} as never, {} as never, {} as never);
    const motorcycles = new MotorcycleReviewController({} as never, {} as never);
    const deliveries = new AdminDeliveryController({} as never);
    expect(() => riders.approval({}, '018f5b2a-6c3d-7e4f-8a9b-0c1d2e3f4a5b', { decision: 'SUSPEND' }))
      .toThrow(ForbiddenException);
    expect(() => riders.verifyLicence({}, '018f5b2a-6c3d-7e4f-8a9b-0c1d2e3f4a5b', { decision: 'VERIFY' }))
      .toThrow(ForbiddenException);
    expect(() => motorcycles.review({}, '018f5b2a-6c3d-7e4f-8a9b-0c1d2e3f4a5b', { decision: 'VERIFY' }))
      .toThrow(ForbiddenException);
    expect(() => deliveries.getById({}, '018f5b2a-6c3d-7e4f-8a9b-0c1d2e3f4a5b')).toThrow(ForbiddenException);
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
    userId: 'admin-1',
    revokedAt: null,
    replacedBySessionId: null,
    expiresAt: new Date(now.getTime() + 60_000),
  };
  const user = { id: 'admin-1', role: UserRole.ADMIN, accountStatus: AccountStatus.ACTIVE };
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
    service: new AdminAccessService(db as unknown as PrismaService, tokens),
    token(role: UserRole) {
      return `Bearer ${tokens.sign({ sub: user.id, role, sid: session.id }, now).token}`;
    },
  };
}
