import { Controller, ForbiddenException, Get, Header, Query, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiForbiddenResponse, ApiOkResponse, ApiOperation, ApiQuery, ApiTags, ApiUnauthorizedResponse } from '@nestjs/swagger';
import { RiderAccessGuard, type RiderRequest } from '../auth/rider-access.guard.js';
import type { RiderContext } from '../auth/rider-access.service.js';
import { EcocashAttemptPageBody } from '../openapi/schemas.js';
import { EcocashAttemptHistoryService } from './ecocash-attempt-history.service.js';

@ApiTags('Rider wallet')
@ApiBearerAuth('bearer')
@ApiUnauthorizedResponse({ description: 'Authentication failed' })
@ApiForbiddenResponse({ description: 'Rider access is required' })
@Controller('riders/me/wallet')
@UseGuards(RiderAccessGuard)
export class EcocashAttemptHistoryController {
  constructor(private readonly history: EcocashAttemptHistoryService) {}

  @Get('ecocash-top-ups')
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({
    summary: 'List the signed-in rider EcoCash top-up attempts',
    description: 'Read-only payment attempts. This does not call EcoCash, credit a wallet, or change a stored payment. Ledger transactions stay on the wallet transaction list.',
  })
  @ApiQuery({ name: 'limit', required: false, schema: { type: 'integer', minimum: 1, maximum: 50 } })
  @ApiQuery({ name: 'cursor', required: false, schema: { type: 'string' }, description: 'Opaque cursor from the previous page.' })
  @ApiOkResponse({ type: EcocashAttemptPageBody })
  list(@Req() request: RiderRequest, @Query() query: unknown) {
    return this.history.list(requiredRider(request).riderProfileId, query);
  }
}

function requiredRider(request: RiderRequest): RiderContext {
  if (!request.rider) {
    throw new ForbiddenException('Rider access is required');
  }
  return request.rider;
}
