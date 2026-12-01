import { BadRequestException, Controller, ForbiddenException, Get, HttpCode, Param, Post, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiForbiddenResponse, ApiOkResponse, ApiOperation, ApiParam, ApiTags, ApiUnauthorizedResponse } from '@nestjs/swagger';
import { CustomerAccessGuard, type CustomerRequest } from '../auth/customer-access.guard.js';
import { DeliveryService } from './delivery.service.js';

@ApiTags('Customer deliveries')
@ApiBearerAuth('bearer')
@ApiUnauthorizedResponse({ description: 'Authentication failed' })
@ApiForbiddenResponse({ description: 'Customer access is required' })
@Controller('customers/me/booking-attempts')
@UseGuards(CustomerAccessGuard)
export class BookingAttemptController {
  constructor(private readonly deliveries: DeliveryService) {}

  @Get(':idempotencyKey')
  @ApiOperation({ summary: 'Read one booking attempt without creating a delivery' })
  @ApiParam({ name: 'idempotencyKey' })
  @ApiOkResponse({ description: 'The attempt is absent, in progress, completed, failed, or abandoned.' })
  status(@Req() request: CustomerRequest, @Param('idempotencyKey') idempotencyKey: string) {
    return this.deliveries.bookingAttemptStatus(requiredCustomer(request), decodeKey(idempotencyKey));
  }

  @Post(':idempotencyKey/abandonment')
  @HttpCode(200)
  @ApiOperation({ summary: 'Atomically abandon an expired booking attempt or reserve an absent key' })
  @ApiParam({ name: 'idempotencyKey' })
  @ApiOkResponse({ description: 'The attempt was abandoned, or its current state was left unchanged.' })
  abandon(@Req() request: CustomerRequest, @Param('idempotencyKey') idempotencyKey: string) {
    return this.deliveries.abandonBookingAttempt(requiredCustomer(request), decodeKey(idempotencyKey));
  }
}

function requiredCustomer(request: CustomerRequest) {
  if (!request.customer) {
    throw new ForbiddenException('Customer access is required');
  }
  return request.customer;
}

function decodeKey(value: string): string {
  const key = decodeURIComponent(value).trim();
  if (!key || key.length > 200) {
    throw new BadRequestException('Enter an idempotency key');
  }
  return key;
}
