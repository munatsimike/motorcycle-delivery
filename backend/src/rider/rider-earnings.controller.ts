import { Controller, ForbiddenException, Get, Query, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiForbiddenResponse, ApiOkResponse, ApiOperation, ApiQuery, ApiTags, ApiUnauthorizedResponse } from '@nestjs/swagger';
import { RiderAccessGuard, type RiderRequest } from '../auth/rider-access.guard.js';
import type { RiderContext } from '../auth/rider-access.service.js';
import { RiderEarningsResponse } from '../openapi/schemas.js';
import { RiderEarningsService } from './rider-earnings.service.js';

@ApiTags('Rider earnings')
@ApiBearerAuth('bearer')
@ApiUnauthorizedResponse({ description: 'Authentication failed' })
@ApiForbiddenResponse({ description: 'Rider access is required' })
@Controller('riders/me/earnings')
@UseGuards(RiderAccessGuard)
export class RiderEarningsController {
  constructor(private readonly earnings: RiderEarningsService) {}

  @Get()
  @ApiOperation({ summary: 'Read this rider completed-delivery earnings' })
  @ApiQuery({ name: 'period', required: false, enum: ['today', 'week', 'month', 'year', 'custom'] })
  @ApiQuery({ name: 'currency', required: false, enum: ['USD', 'ZWG'] })
  @ApiQuery({ name: 'from', required: false, description: 'Harare start date for a custom range, YYYY-MM-DD' })
  @ApiQuery({ name: 'to', required: false, description: 'Harare end date for a custom range, YYYY-MM-DD' })
  @ApiOkResponse({ type: RiderEarningsResponse, description: 'USD and ZiG earnings for the selected Harare period. Totals are not verified customer payments.' })
  read(@Req() request: RiderRequest, @Query() query: unknown) {
    return this.earnings.read(requiredRider(request).riderProfileId, query);
  }
}

function requiredRider(request: RiderRequest): RiderContext {
  if (!request.rider) {
    throw new ForbiddenException('Rider access is required');
  }
  return request.rider;
}
