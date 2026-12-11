import { createServer, request } from 'node:http';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AccessTokenService } from '../auth/access-token.service.js';
import { SessionService } from '../auth/session.service.js';
import { DispatchWorker } from '../delivery/dispatch.worker.js';
import { RiderAvailabilityAlertWorker } from '../delivery/rider-availability-alert.worker.js';
import { V2NoticeWorker } from '../delivery/v2-notice.worker.js';
import { launchHoldMiddleware, productionLaunchHoldEnabled, rejectLaunchHoldUpgrades } from './production-launch-hold.js';

const production = {
  PRODUCTION_LAUNCH_HOLD: 'true',
  RAILWAY_ENVIRONMENT_NAME: 'production',
  RIDERS_DEPLOY_ENV: 'production',
};

function enableHold() {
  for (const [name, value] of Object.entries(production)) vi.stubEnv(name, value);
}

afterEach(() => vi.unstubAllEnvs());

describe('Production launch hold', () => {
  it('only enables the hold on the Production Railway deployment', () => {
    expect(productionLaunchHoldEnabled(production)).toBe(true);
    expect(productionLaunchHoldEnabled({ ...production, PRODUCTION_LAUNCH_HOLD: 'false' })).toBe(false);
    expect(productionLaunchHoldEnabled({ ...production, RAILWAY_ENVIRONMENT_NAME: 'development' })).toBe(false);
    expect(productionLaunchHoldEnabled({ ...production, RIDERS_DEPLOY_ENV: 'development' })).toBe(false);
  });

  it('blocks reads, writes and sign-in even with a valid signed app token', () => {
    vi.stubEnv('JWT_ACCESS_SECRET', 'local-test-signing-secret-for-launch-hold');
    const tokens = new AccessTokenService();
    const middleware = launchHoldMiddleware();
    for (const [path, method, role] of [
      ['/customers/me/deliveries', 'GET', 'CUSTOMER'],
      ['/customers/me/deliveries', 'POST', 'CUSTOMER'],
      ['/riders/me/availability/online', 'POST', 'RIDER'],
      ['/riders/me/location', 'PUT', 'RIDER'],
      ['/riders/me/wallet/ecocash-top-ups', 'POST', 'RIDER'],
      ['/auth/customer/register/whatsapp', 'POST', 'CUSTOMER'],
      ['/auth/rider/login/whatsapp', 'POST', 'RIDER'],
      ['/auth/places', 'GET', 'RIDER'],
      ['/service-area', 'GET', 'CUSTOMER'],
    ] as const) {
      const { token } = tokens.sign({ sub: 'user-id', sid: 'session-id', role });
      expect(tokens.verify(token).role).toBe(role);
      const next = vi.fn();
      const response = { set: vi.fn().mockReturnThis(), status: vi.fn().mockReturnThis(), json: vi.fn() };
      middleware({ path, method, headers: { authorization: `Bearer ${token}` } } as never, response as never, next);
      expect(next).not.toHaveBeenCalled();
      expect(response.set).toHaveBeenCalledWith('Cache-Control', 'no-store');
      expect(response.status).toHaveBeenCalledWith(503);
      expect(response.json).toHaveBeenCalledWith(expect.objectContaining({ code: 'PRODUCTION_LAUNCH_HOLD' }));
    }
  });

  it('passes Admin login, guarded Admin routes, shared session routes and health through', () => {
    const middleware = launchHoldMiddleware();
    for (const path of ['/', '/admin/dashboard/summary', '/admin/developer-tools', '/auth/admin/login',
      '/auth/admin/login/verify', '/auth/session/refresh', '/auth/session/logout', '/auth/session/logout-all']) {
      const next = vi.fn();
      middleware({ path, method: path.startsWith('/auth/') ? 'POST' : 'GET' } as never, {} as never, next);
      expect(next).toHaveBeenCalledOnce();
    }
  });

  it('rejects WebSocket upgrades with a maintenance response', async () => {
    const server = createServer();
    rejectLaunchHoldUpgrades(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Test server did not start');
      const result = await new Promise<{ status: number | undefined; body: string }>((resolve, reject) => {
        const probe = request({ host: '127.0.0.1', port: address.port, headers: { Connection: 'Upgrade', Upgrade: 'websocket' } }, (res) => {
          let body = '';
          res.setEncoding('utf8').on('data', (part: string) => { body += part; });
          res.on('end', () => resolve({ status: res.statusCode, body }));
        });
        probe.on('error', reject).end();
      });
      expect(result.status).toBe(503);
      expect(JSON.parse(result.body).code).toBe('PRODUCTION_LAUNCH_HOLD');
    } finally {
      await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    }
  });

  it('rejects both app refresh roles before rotating, even when the session was valid', async () => {
    enableHold();
    for (const appRole of ['CUSTOMER', 'RIDER']) {
      const findUnique = vi.fn().mockResolvedValue({ appRole, revokedAt: null, replacedBySessionId: null });
      const updateMany = vi.fn();
      const tx = { refreshSession: { findUnique, updateMany } };
      const prisma = { $transaction: (fn: (value: typeof tx) => unknown) => fn(tx) };
      const sessions = new SessionService(prisma as never, {} as never);
      await expect(sessions.refresh('test-token-with-valid-input-length')).rejects.toMatchObject({ status: 503 });
      expect(findUnique).toHaveBeenCalledOnce();
      expect(updateMany).not.toHaveBeenCalled();
      await expect(sessions.issue(tx as never, 'user', appRole as 'CUSTOMER' | 'RIDER'))
        .rejects.toMatchObject({ status: 503 });
    }
  });

  it('revokes only customer and rider sessions, and does no work when disabled', async () => {
    const now = new Date();
    const $executeRaw = vi.fn();
    const updateMany = vi.fn().mockResolvedValue({ count: 2 });
    const tx = { $executeRaw, refreshSession: { updateMany } };
    const $transaction = vi.fn((fn: (value: typeof tx) => unknown) => fn(tx));
    const sessions = new SessionService({ $transaction } as never, {} as never);
    vi.stubEnv('PRODUCTION_LAUNCH_HOLD', 'false');
    await expect(sessions.revokePublicSessionsForLaunchHold(now)).resolves.toBe(0);
    expect($transaction).not.toHaveBeenCalled();
    enableHold();
    await expect(sessions.revokePublicSessionsForLaunchHold(now)).resolves.toBe(2);
    expect($executeRaw).toHaveBeenCalledOnce();
    expect(updateMany).toHaveBeenCalledWith({
      where: { appRole: { in: ['CUSTOMER', 'RIDER'] }, revokedAt: null },
      data: { revokedAt: now },
    });
  });

  it('still rotates an Admin refresh token during the hold', async () => {
    enableHold();
    vi.stubEnv('JWT_ACCESS_SECRET', 'local-test-signing-secret-for-launch-hold');
    const expires = new Date(Date.now() + 60_000);
    const tx = {
      user: { findUnique: vi.fn().mockResolvedValue({ id: 'admin', role: 'ADMIN', accountStatus: 'ACTIVE' }) },
      refreshSession: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'current', userId: 'admin', appRole: 'ADMIN', familyId: 'family',
          revokedAt: null, replacedBySessionId: null, expiresAt: expires, familyExpiresAt: expires,
        }),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        create: vi.fn().mockResolvedValue({ id: 'rotated' }),
        update: vi.fn(),
      },
    };
    const prisma = { $transaction: (fn: (value: typeof tx) => unknown) => fn(tx) };
    const tokens = new AccessTokenService();
    const sessions = new SessionService(prisma as never, tokens);
    const result = await sessions.refresh('admin-test-token-with-valid-input-length');
    expect(tokens.verify(result.accessToken)).toEqual({ sub: 'admin', role: 'ADMIN', sid: 'rotated' });
  });

  it('pauses the operational dispatch and push workers during the hold', async () => {
    enableHold();
    const processV2SearchExpiry = vi.fn();
    const processDispatchScan = vi.fn();
    const drain = vi.fn();
    const processDue = vi.fn();
    await new DispatchWorker({ processV2SearchExpiry, processDispatchScan } as never, {} as never).run();
    await new V2NoticeWorker({ drain } as never, {} as never).run();
    await new RiderAvailabilityAlertWorker({ processDue } as never, {} as never).run();
    for (const run of [processV2SearchExpiry, processDispatchScan, drain, processDue]) {
      expect(run).not.toHaveBeenCalled();
    }
  });
});
