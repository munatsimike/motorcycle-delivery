import { ForbiddenException } from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants.js';
import { describe, expect, it } from 'vitest';
import { AdminAccessGuard } from '../auth/admin-access.guard.js';
import { EcocashAdminController } from './ecocash-admin.controller.js';

describe('EcocashAdminController', () => {
  const payments = {
    async list() {
      return { data: [{ paymentId: 'payment-1' }] };
    },
    async get() {
      return { paymentId: 'payment-1' };
    },
  };
  const controller = new EcocashAdminController(payments as never);

  it('requires the admin guard and an admin session', () => {
    expect(Reflect.getMetadata(GUARDS_METADATA, EcocashAdminController)).toEqual([AdminAccessGuard]);
    expect(() => controller.list({}, {})).toThrow(ForbiddenException);
    expect(() => controller.get({}, '018f3b2e-6c2a-7c1a-8f0a-8b6e4d2c9a11')).toThrow(ForbiddenException);
  });

  it('returns the read-only payment page for an admin', async () => {
    await expect(controller.list({ admin: { userId: 'admin-1' } }, { page: '1' })).resolves.toEqual({
      data: [{ paymentId: 'payment-1' }],
    });
  });
});
