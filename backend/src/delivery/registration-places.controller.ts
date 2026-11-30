import { Controller, Get, Query, Req, UseFilters, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiQuery, ApiTags, ApiTooManyRequestsResponse, ApiUnauthorizedResponse } from '@nestjs/swagger';
import { RegistrationProofGuard, type RegistrationProofRequest } from '../auth/registration-proof.guard.js';
import { AccountPlacesLimiter } from './account-places-limit.js';
import { PlacesRateLimitFilter } from './places-rate-limit.filter.js';
import { PlacesService, readSearchBias } from './places.service.js';

@ApiTags('Customer authentication')
@ApiBearerAuth('bearer')
@ApiUnauthorizedResponse({ description: 'The registration proof is missing or no longer valid.' })
@Controller('auth/customer/places')
@UseGuards(RegistrationProofGuard)
@UseFilters(PlacesRateLimitFilter)
@ApiTooManyRequestsResponse({ description: 'Too many address lookups for this registration. Retry-After gives the wait in seconds.' })
export class RegistrationPlacesController {
  constructor(
    private readonly places: PlacesService,
    private readonly limits: AccountPlacesLimiter = new AccountPlacesLimiter(),
  ) {}

  @Get()
  @ApiOperation({ summary: 'Search places while completing customer registration' })
  @ApiQuery({ name: 'text', required: true, schema: { type: 'string' } })
  @ApiQuery({ name: 'latitude', required: false, schema: { type: 'string' } })
  @ApiQuery({ name: 'longitude', required: false, schema: { type: 'string' } })
  @ApiQuery({ name: 'sessionToken', required: false, schema: { type: 'string' } })
  @ApiOkResponse({ description: 'Place predictions. Authorize with the registration proof, not a session access token.' })
  search(
    @Req() request: RegistrationProofRequest,
    @Query('text') text: unknown,
    @Query('latitude') latitude: unknown,
    @Query('longitude') longitude: unknown,
    @Query('sessionToken') sessionToken: unknown,
  ) {
    this.limits.consumeLookup(registrationKey(request));
    return this.places.search(
      typeof text === 'string' ? text : '',
      readSearchBias(latitude, longitude),
      typeof sessionToken === 'string' ? sessionToken : '',
    );
  }

  @Get('detail')
  @ApiOperation({ summary: 'Read one place while completing customer registration' })
  @ApiQuery({ name: 'placeId', required: true, schema: { type: 'string' } })
  @ApiQuery({ name: 'sessionToken', required: false, schema: { type: 'string' } })
  @ApiOkResponse({ description: 'The place address and coordinates.' })
  detail(
    @Req() request: RegistrationProofRequest,
    @Query('placeId') placeId: unknown,
    @Query('sessionToken') sessionToken: unknown,
  ) {
    this.limits.consumeLookup(registrationKey(request));
    return this.places.place(
      typeof placeId === 'string' ? placeId : '',
      typeof sessionToken === 'string' ? sessionToken : '',
    );
  }
}

function registrationKey(request: RegistrationProofRequest): string {
  const proof = request.registrationProof;
  if (!proof?.challengeId || !proof.purpose) {
    return '';
  }
  return `registration:${proof.purpose}:${proof.challengeId}`;
}
