import { Body, Controller, ForbiddenException, Get, HttpCode, Put, Query, Req, UseGuards } from '@nestjs/common';
import { AdminAccessGuard, type AdminRequest } from '../auth/admin-access.guard.js';
import { DispatchConfigService, requireExpectedConfigVersion } from './dispatch-config.service.js';

@Controller('admin/dispatch-config')
@UseGuards(AdminAccessGuard)
export class DispatchConfigController {
  constructor(private readonly configs: DispatchConfigService) {}

  @Get()
  current(@Req() request: AdminRequest) {
    requiredAdmin(request);
    return this.configs.current();
  }

  @Put()
  @HttpCode(200)
  replace(@Req() request: AdminRequest, @Body() body: unknown) {
    const admin = requiredAdmin(request);
    requireExpectedConfigVersion(body);
    return this.configs.replace(admin, body);
  }

  @Get('audits')
  audits(@Req() request: AdminRequest, @Query() query: Record<string, unknown>) {
    requiredAdmin(request);
    return this.configs.audits(query);
  }
}

function requiredAdmin(request: AdminRequest) {
  if (!request.admin) {
    throw new ForbiddenException('Admin access is required');
  }
  return request.admin;
}
