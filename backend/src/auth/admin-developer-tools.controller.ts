import { readDiagnostics } from '../delivery/gps-diagnostics.js';
import { Controller, ForbiddenException, Get, Header, Req, UseGuards } from '@nestjs/common';
import { AdminAccessGuard, type AdminRequest } from './admin-access.guard.js';

const ACCOUNT_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

function httpsOrigin(value: string | undefined): string | null {
  const origin = value?.trim().replace(/\/$/, '');
  const url = origin ? URL.parse(origin) : null;
  return url?.protocol === 'https:' && url.origin === origin ? origin : null;
}

function readDeployment(env: NodeJS.ProcessEnv, prefix: string) {
  const adminOrigin = httpsOrigin(env[`${prefix}_ADMIN_ORIGIN`]);
  const customerOrigin = httpsOrigin(env[`${prefix}_CUSTOMER_ORIGIN`]);
  const backendOrigin = httpsOrigin(env[`${prefix}_BACKEND_ORIGIN`]);
  return adminOrigin && customerOrigin && backendOrigin
    ? { adminOrigin, customerOrigin, backendOrigin }
    : null;
}

@Controller('admin/developer-tools')
@UseGuards(AdminAccessGuard)
export class AdminDeveloperToolsController {
  @Get('gps-traces')
  @Header('Cache-Control', 'private, no-store')
  gpsTraces(@Req() request: AdminRequest) {
    const traces = readDiagnostics(request.admin?.userId);
    if (!traces) throw new ForbiddenException();
    return { traces };
  }

  @Get()
  @Header('Cache-Control', 'private, no-store')
  get(@Req() request: AdminRequest) {
    const ownerId = process.env.ADMIN_DEVELOPER_TOOLS_OWNER_ID?.trim().toLowerCase();
    if (!ownerId || !ACCOUNT_ID.test(ownerId) || request.admin?.userId !== ownerId) {
      throw new ForbiddenException();
    }

    const environment = process.env.RIDERS_DEPLOY_ENV;
    const development = readDeployment(process.env, 'RIDERS_DEVELOPMENT');
    const production = readDeployment(process.env, 'RIDERS_PRODUCTION');
    if (
      (environment !== 'development' && environment !== 'production')
      || !development || !production
      || new Set([...Object.values(development), ...Object.values(production)]).size !== 6
    ) {
      throw new ForbiddenException();
    }

    const current = environment === 'development' ? development : production;
    const other = environment === 'development' ? production : development;
    return {
      environment,
      backendUrl: current.backendOrigin,
      customerPwaUrl: current.customerOrigin,
      otherAdminUrl: `${other.adminOrigin}/settings`,
    };
  }
}
