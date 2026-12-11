import { ServiceUnavailableException } from '@nestjs/common';
import type { RequestHandler } from 'express';
import type { Server } from 'node:http';

const maintenance = {
  statusCode: 503,
  code: 'PRODUCTION_LAUNCH_HOLD',
  message: 'Riders is temporarily unavailable while we prepare for launch. Please try again later.',
};

const adminAuthPaths = new Set(['/auth/admin/login', '/auth/admin/login/verify']);
const sessionPaths = new Set(['/auth/session/refresh', '/auth/session/logout', '/auth/session/logout-all']);

export function productionLaunchHoldEnabled(env = process.env): boolean {
  return env.PRODUCTION_LAUNCH_HOLD === 'true'
    && env.RAILWAY_ENVIRONMENT_NAME === 'production'
    && env.RIDERS_DEPLOY_ENV === 'production';
}

export function assertPublicLaunchAvailable(): void {
  if (productionLaunchHoldEnabled()) {
    throw new ServiceUnavailableException(maintenance);
  }
}

export function launchHoldMiddleware(): RequestHandler {
  return (req, res, next) => {
    const path = req.path.toLowerCase().replace(/\/$/, '') || '/';
    const health = path === '/' && (req.method === 'GET' || req.method === 'HEAD');
    // Every existing /admin controller authenticates an Admin. Shared session
    // routes check the stored app role (or the signed role on logout).
    if (health || path.startsWith('/admin/') || adminAuthPaths.has(path) || sessionPaths.has(path)) {
      next();
      return;
    }
    res.set('Cache-Control', 'no-store').status(503).json(maintenance);
  };
}

export function rejectLaunchHoldUpgrades(server: Server): void {
  const body = JSON.stringify(maintenance);
  server.on('upgrade', (_req, socket) => {
    socket.end(
      'HTTP/1.1 503 Service Unavailable\r\n'
      + 'Connection: close\r\nCache-Control: no-store\r\nContent-Type: application/json\r\n'
      + `Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`,
    );
  });
}
