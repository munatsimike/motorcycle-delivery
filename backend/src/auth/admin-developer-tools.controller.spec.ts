import { ForbiddenException } from '@nestjs/common';
import { GUARDS_METADATA, HEADERS_METADATA } from '@nestjs/common/constants.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AdminAccessGuard } from './admin-access.guard.js';
import { AdminDeveloperToolsController } from './admin-developer-tools.controller.js';

const ownerId = 'd75a5e1b-65d1-4667-95b5-c062f487a28a';
const owner = { admin: { userId: ownerId } };

describe('admin Developer Tools', () => {
  const controller = new AdminDeveloperToolsController();

  beforeEach(() => {
    vi.stubEnv('ADMIN_DEVELOPER_TOOLS_OWNER_ID', ownerId);
    vi.stubEnv('RIDERS_DEPLOY_ENV', 'development');
    for (const environment of ['development', 'production']) {
      for (const service of ['admin', 'customer', 'backend']) {
        vi.stubEnv(`RIDERS_${environment.toUpperCase()}_${service.toUpperCase()}_ORIGIN`, `https://${service}.${environment}.example.test`);
      }
    }
  });

  afterEach(() => vi.unstubAllEnvs());

  it('uses the admin session guard, prohibits caching and denies every other account ID', () => {
    expect(Reflect.getMetadata(GUARDS_METADATA, AdminDeveloperToolsController)).toEqual([AdminAccessGuard]);
    expect(Reflect.getMetadata(HEADERS_METADATA, controller.get)).toContainEqual({ name: 'Cache-Control', value: 'private, no-store' });
    expect(() => controller.get({})).toThrow(ForbiddenException);
    expect(() => controller.get({ admin: { userId: '4d3a656b-f82d-49cc-a9a2-da6582ca451b' } })).toThrow(ForbiddenException);
  });

  it('returns only the current deployment and an opposite-environment website link', () => {
    expect(controller.get(owner)).toEqual({
      environment: 'development',
      backendUrl: 'https://backend.development.example.test',
      customerPwaUrl: 'https://customer.development.example.test',
      otherAdminUrl: 'https://admin.production.example.test/settings',
    });
    vi.stubEnv('RIDERS_DEPLOY_ENV', 'production');
    expect(controller.get(owner)).toEqual({
      environment: 'production',
      backendUrl: 'https://backend.production.example.test',
      customerPwaUrl: 'https://customer.production.example.test',
      otherAdminUrl: 'https://admin.development.example.test/settings',
    });
  });

  it('closes access when owner or deployment settings are missing or unsafe', () => {
    vi.stubEnv('ADMIN_DEVELOPER_TOOLS_OWNER_ID', '');
    expect(() => controller.get(owner)).toThrow(ForbiddenException);
    vi.stubEnv('ADMIN_DEVELOPER_TOOLS_OWNER_ID', ownerId);
    vi.stubEnv('RIDERS_PRODUCTION_ADMIN_ORIGIN', 'https://admin.development.example.test');
    expect(() => controller.get(owner)).toThrow(ForbiddenException);
    vi.stubEnv('RIDERS_PRODUCTION_ADMIN_ORIGIN', 'https://admin.production.example.test?token=invalid');
    expect(() => controller.get(owner)).toThrow(ForbiddenException);
  });
});
