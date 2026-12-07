import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants.js';
import { describe, expect, it } from 'vitest';
import { AdminAccessGuard } from '../auth/admin-access.guard.js';
import { DispatchConfigController } from './dispatch-config.controller.js';

describe('DispatchConfigController', () => {
  it('requires an admin session and the admin guard', async () => {
    const calls: string[] = [];
    const controller = new DispatchConfigController({
      async current() {
        calls.push('current');
        return { configVersion: 1, maximumRadiusMetres: 10_000, maximumRadiusKilometres: 10 };
      },
      async replace(admin: { userId: string }, body: { maximumRadiusKilometres: number; expectedConfigVersion: number }) {
        calls.push(`replace:${admin.userId}:${body.maximumRadiusKilometres}:${body.expectedConfigVersion}`);
        return { configVersion: 2, maximumRadiusMetres: 4_000, maximumRadiusKilometres: 4 };
      },
      async audits() {
        calls.push('audits');
        return { data: [] };
      },
    } as never);
    expect(Reflect.getMetadata(GUARDS_METADATA, DispatchConfigController)).toEqual([AdminAccessGuard]);
    expect(() => controller.current({})).toThrow(ForbiddenException);
    expect(() => controller.replace({}, { maximumRadiusKilometres: 4, expectedConfigVersion: 1 })).toThrow(ForbiddenException);
    expect(() => controller.audits({}, {})).toThrow(ForbiddenException);
    expect(calls).toEqual([]);
    await expect(controller.current({ admin: { userId: 'admin-1' } })).resolves.toMatchObject({ configVersion: 1 });
    await expect(controller.replace(
      { admin: { userId: 'admin-1' } },
      { maximumRadiusKilometres: 4, expectedConfigVersion: 1 },
    )).resolves.toMatchObject({ configVersion: 2, maximumRadiusKilometres: 4 });
    expect(calls).toEqual(['current', 'replace:admin-1:4:1']);
  });

  it('rejects a publish that does not name the configuration it reviewed', () => {
    const controller = new DispatchConfigController({
      async replace() {
        throw new Error('published without a version');
      },
    } as never);
    expect(() => controller.replace({ admin: { userId: 'admin-1' } }, { maximumRadiusKilometres: 4 })).toThrow(BadRequestException);
    expect(() => controller.replace({ admin: { userId: 'admin-1' } }, {})).toThrow(BadRequestException);
    expect(() => controller.replace({ admin: { userId: 'admin-1' } }, { maximumRadiusKilometres: 4, expectedConfigVersion: 1.5 })).toThrow(BadRequestException);
  });
});
