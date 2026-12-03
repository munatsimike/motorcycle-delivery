import { Controller, ForbiddenException, Get, Param, ParseUUIDPipe, Query, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiForbiddenResponse, ApiOkResponse, ApiOperation, ApiParam, ApiQuery, ApiTags, ApiUnauthorizedResponse } from '@nestjs/swagger';
import { AdminAccessGuard, type AdminRequest } from '../auth/admin-access.guard.js';
import { EcocashAdminService } from './ecocash-admin.service.js';

@ApiTags('Admin wallet')
@ApiBearerAuth('bearer')
@ApiUnauthorizedResponse({ description: 'Authentication failed' })
@ApiForbiddenResponse({ description: 'Admin access is required' })
@Controller('admin/wallet/ecocash-payments')
@UseGuards(AdminAccessGuard)
export class EcocashAdminController {
  constructor(private readonly payments: EcocashAdminService) {}

  @Get()
  @ApiOperation({ summary: 'List EcoCash wallet payments' })
  @ApiQuery({ name: 'page', required: false, schema: { type: 'integer', minimum: 1, default: 1 } })
  @ApiQuery({ name: 'limit', required: false, schema: { type: 'integer', minimum: 1, maximum: 100, default: 20 } })
  @ApiQuery({ name: 'q', required: false, description: 'Rider name, phone, or payment reference' })
  @ApiQuery({ name: 'status', required: false })
  @ApiQuery({ name: 'credit', required: false })
  @ApiQuery({ name: 'from', required: false })
  @ApiQuery({ name: 'to', required: false })
  @ApiQuery({ name: 'exception', required: false, schema: { type: 'string', enum: ['true'] } })
  @ApiOkResponse({ description: 'A page of EcoCash payments and summary counts for every matching payment. Read only.' })
  list(@Req() request: AdminRequest, @Query() query: Record<string, unknown>) {
    requiredAdmin(request);
    return this.payments.list(query);
  }

  @Get(':paymentId')
  @ApiOperation({ summary: 'Read one EcoCash wallet payment' })
  @ApiParam({ name: 'paymentId', format: 'uuid' })
  @ApiOkResponse({ description: 'Payment, reconciliation, exception, and ledger details. Read only.' })
  get(
    @Req() request: AdminRequest,
    @Param('paymentId', new ParseUUIDPipe({ version: '7' })) paymentId: string,
  ) {
    requiredAdmin(request);
    return this.payments.get(paymentId);
  }
}

function requiredAdmin(request: AdminRequest) {
  if (!request.admin) {
    throw new ForbiddenException('Admin access is required');
  }
  return request.admin;
}
