import { customerTrace, record, recordClient } from './gps-diagnostics.js';
import { Body, HttpCode, Post, Controller, Get, Header, Query, Req, StreamableFile, UseFilters, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiForbiddenResponse, ApiOkResponse, ApiOperation, ApiQuery, ApiTags, ApiTooManyRequestsResponse, ApiUnauthorizedResponse } from '@nestjs/swagger';
import { CustomerAccessGuard, type CustomerRequest } from '../auth/customer-access.guard.js';
import { AccountPlacesLimiter } from './account-places-limit.js';
import { PlacesRateLimitFilter } from './places-rate-limit.filter.js';
import { PlacesService, readSearchBias } from './places.service.js';

@ApiTags('Customer places')
@ApiBearerAuth('bearer')
@ApiUnauthorizedResponse({ description: 'Authentication failed' })
@ApiForbiddenResponse({ description: 'Customer access is required' })
@Controller('customers/me/places')
@UseGuards(CustomerAccessGuard)
@UseFilters(PlacesRateLimitFilter)
@ApiTooManyRequestsResponse({ description: 'Too many address lookups or map previews for this account. Retry-After gives the wait in seconds.' })
export class PlacesController {
  constructor(
    private readonly places: PlacesService,
    private readonly limits: AccountPlacesLimiter = new AccountPlacesLimiter(),
  ) {}

  @Get()
  @ApiOperation({ summary: 'Search places for a delivery stop' })
  @ApiQuery({ name: 'text', required: true, schema: { type: 'string' } })
  @ApiQuery({ name: 'latitude', required: false, schema: { type: 'string' } })
  @ApiQuery({ name: 'longitude', required: false, schema: { type: 'string' } })
  @ApiQuery({ name: 'sessionToken', required: false, schema: { type: 'string' } })
  @ApiOkResponse({ description: 'Place predictions for the search text.' })
  search(
    @Req() request: CustomerRequest,
    @Query('text') text: unknown,
    @Query('latitude') latitude: unknown,
    @Query('longitude') longitude: unknown,
    @Query('sessionToken') sessionToken: unknown,
  ) {
    this.limits.consumeLookup(customerKey(request));
    return this.places.search(
      typeof text === 'string' ? text : '',
      readSearchBias(latitude, longitude),
      typeof sessionToken === 'string' ? sessionToken : '',
    );
  }

  @Get('text')
  @ApiOperation({ summary: 'Search named destinations when autocomplete has no unique match' })
  @ApiQuery({ name: 'text', required: true, schema: { type: 'string' } })
  @ApiQuery({ name: 'latitude', required: false, schema: { type: 'string' } })
  @ApiQuery({ name: 'longitude', required: false, schema: { type: 'string' } })
  @ApiOkResponse({ description: 'Text Search places inside the configured coverage. Not used for each keystroke.' })
  text(
    @Req() request: CustomerRequest,
    @Query('text') text: unknown,
    @Query('latitude') latitude: unknown,
    @Query('longitude') longitude: unknown,
  ) {
    this.limits.consumeLookup(customerKey(request));
    return this.places.textSearch(
      typeof text === 'string' ? text : '',
      readSearchBias(latitude, longitude),
    );
  }

  @Get('areas')
  @ApiOperation({ summary: 'Search suburbs, neighbourhoods, and localities for a pickup area' })
  @ApiQuery({ name: 'text', required: true, schema: { type: 'string' } })
  @ApiQuery({ name: 'latitude', required: false, schema: { type: 'string' } })
  @ApiQuery({ name: 'longitude', required: false, schema: { type: 'string' } })
  @ApiQuery({ name: 'sessionToken', required: false, schema: { type: 'string' } })
  @ApiOkResponse({ description: 'Recognised areas. None is selected.' })
  areas(
    @Req() request: CustomerRequest,
    @Query('text') text: unknown,
    @Query('latitude') latitude: unknown,
    @Query('longitude') longitude: unknown,
    @Query('sessionToken') sessionToken: unknown,
  ) {
    this.limits.consumeLookup(customerKey(request));
    return this.places.searchAreas(
      typeof text === 'string' ? text : '',
      readSearchBias(latitude, longitude),
      typeof sessionToken === 'string' ? sessionToken : '',
    );
  }

  @Get('areas/detail')
  @ApiOperation({ summary: 'Read one pickup area the customer chose' })
  @ApiQuery({ name: 'placeId', required: true, schema: { type: 'string' } })
  @ApiOkResponse({ description: 'The confirmed area label and coordinates.' })
  area(
    @Req() request: CustomerRequest,
    @Query('placeId') placeId: unknown,
  ) {
    this.limits.consumeLookup(customerKey(request));
    return this.places.area(typeof placeId === 'string' ? placeId : '');
  }

  @Get('detail')
  @ApiOperation({ summary: 'Read one place selected from search' })
  @ApiQuery({ name: 'placeId', required: true, schema: { type: 'string' } })
  @ApiQuery({ name: 'sessionToken', required: false, schema: { type: 'string' } })
  @ApiOkResponse({ description: 'The place address and coordinates.' })
  detail(
    @Req() request: CustomerRequest,
    @Query('placeId') placeId: unknown,
    @Query('sessionToken') sessionToken: unknown,
  ) {
    this.limits.consumeLookup(customerKey(request));
    return this.places.place(
      typeof placeId === 'string' ? placeId : '',
      typeof sessionToken === 'string' ? sessionToken : '',
    );
  }

  @Post('gps-trace')
  @HttpCode(204)
  gpsTrace(@Req() request: CustomerRequest, @Body() body: unknown) {
    if (body && typeof body === 'object' && 'id' in body) {
      recordClient(customerTrace(request.customer?.customerAccountId, body.id), body);
    }
  }

  @Get('reverse')
  @ApiOperation({ summary: 'Read the address at the customer device location' })
  @ApiQuery({ name: 'latitude', required: true, schema: { type: 'string' } })
  @ApiQuery({ name: 'longitude', required: true, schema: { type: 'string' } })
  @ApiOkResponse({ description: 'Address text for the coordinate, without returning the coordinate.' })
  reverse(
    @Req() request: CustomerRequest,
    @Query('latitude') latitude: unknown,
    @Query('longitude') longitude: unknown,
    @Query('gpsTrace') id?: string,
  ) {
    this.limits.consumeLookup(customerKey(request));
    const trace = customerTrace(request.customer?.customerAccountId, id);
    if (!trace) return this.places.reverse(readNumber(latitude), readNumber(longitude));
    record(trace, 'reverse', { latitude: readNumber(latitude), longitude: readNumber(longitude) });
    return this.places.reverse(readNumber(latitude), readNumber(longitude), trace);
  }

  @Get('map')
  @Header('Cache-Control', 'private, max-age=86400')
  @ApiOperation({ summary: 'Download a map preview for one coordinate' })
  @ApiQuery({ name: 'latitude', required: true, schema: { type: 'string' } })
  @ApiQuery({ name: 'longitude', required: true, schema: { type: 'string' } })
  @ApiOkResponse({ description: 'PNG map image.', content: { 'image/png': { schema: { type: 'string', format: 'binary' } } } })
  async map(
    @Req() request: CustomerRequest,
    @Query('latitude') latitude: unknown,
    @Query('longitude') longitude: unknown,
  ) {
    this.limits.consumeMap(customerKey(request));
    const bytes = await this.places.pointMap(readNumber(latitude), readNumber(longitude));
    return new StreamableFile(Buffer.from(bytes), { type: 'image/png', disposition: 'inline' });
  }
}

function customerKey(request: CustomerRequest): string {
  const accountId = request.customer?.customerAccountId?.trim();
  if (!accountId) {
    return '';
  }
  return `customer:${accountId}`;
}

function readNumber(value: unknown): number {
  return typeof value === 'string' && value.trim() ? Number(value) : Number.NaN;
}
