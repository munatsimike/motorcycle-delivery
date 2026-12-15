import { customerTrace, recordBooking } from './gps-diagnostics.js';
import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  Header,
  HttpCode,
  NotFoundException,
  Param,
  Post,
  Query,
  Req,
  ServiceUnavailableException,
  StreamableFile,
  UseFilters,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiBody, ApiConflictResponse, ApiCreatedResponse, ApiForbiddenResponse, ApiHeader, ApiNotFoundResponse, ApiOkResponse, ApiOperation, ApiParam, ApiQuery, ApiTags, ApiTooManyRequestsResponse, ApiUnauthorizedResponse } from '@nestjs/swagger';
import { CustomerAccessGuard, type CustomerRequest } from '../auth/customer-access.guard.js';
import { CreateDeliveryBody, QuoteBody, QuoteResponse } from '../openapi/schemas.js';
import { AccountPlacesLimiter } from './account-places-limit.js';
import { PlacesRateLimitFilter } from './places-rate-limit.filter.js';
import { DeliveryService } from './delivery.service.js';
import { toCustomerDeliveryRoute } from './delivery-view.js';
import { displayRoute } from './route-geometry.js';
import { DispatchService } from './dispatch.service.js';
import { PlacesService } from './places.service.js';

type DeliveryRequest = CustomerRequest & {
  headers?: CustomerRequest['headers'] & { 'idempotency-key'?: string | string[] };
};

@ApiTags('Customer deliveries')
@ApiBearerAuth('bearer')
@ApiUnauthorizedResponse({ description: 'Authentication failed' })
@ApiForbiddenResponse({ description: 'Customer access is required' })
@Controller('customers/me/deliveries')
@UseGuards(CustomerAccessGuard)
@UseFilters(PlacesRateLimitFilter)
export class DeliveryController {
  constructor(
    private readonly deliveries: DeliveryService,
    private readonly dispatch: DispatchService,
    private readonly places: PlacesService,
    private readonly placesLimit: AccountPlacesLimiter = new AccountPlacesLimiter(),
  ) {}

  @Post('quote')
  @HttpCode(200)
  @ApiOperation({ summary: 'Quote a parcel delivery from pickup and drop-off coordinates' })
  @ApiBody({ type: QuoteBody })
  @ApiOkResponse({ type: QuoteResponse })
  @ApiConflictResponse({ description: 'Delivery pricing is not configured' })
  quote(@Req() request: CustomerRequest, @Body() body: unknown) {
    requiredCustomer(request);
    return this.deliveries.quote(body);
  }

  @Post('estimate')
  @HttpCode(200)
  @ApiOperation({ summary: 'Estimate a parcel delivery using confirmed areas for unresolved stops' })
  @ApiOkResponse({ description: 'An estimated distance and suggested price, or a null estimate for a manual offer.' })
  estimate(@Req() request: CustomerRequest, @Body() body: unknown) {
    requiredCustomer(request);
    return this.deliveries.estimate(body);
  }

  @Post()
  @ApiOperation({ summary: 'Create an Express or Flexible parcel delivery' })
  @ApiBody({ type: CreateDeliveryBody })
  @ApiHeader({ name: 'Idempotency-Key', required: true, description: 'Stable key for this booking. Reuse it if the response is lost.' })
  @ApiCreatedResponse({ description: 'The created Express or Flexible delivery. A repeated key with the same details returns that delivery.' })
  @ApiConflictResponse({ description: 'Delivery pricing is not configured, or this idempotency key was already used for a different delivery.' })
  async create(@Req() request: DeliveryRequest, @Body() body: unknown, @Query('gpsTrace') id?: string) {
    const customer = requiredCustomer(request);
    const trace = customerTrace(customer.customerAccountId, id);
    recordBooking(trace, 'submitted', body);
    const created = await this.deliveries.create(customer, body, headerIdempotencyKey(request));
    if (trace) recordBooking(trace, 'persisted', created, created.id);
    return created;
  }

  @Get()
  @ApiOperation({ summary: 'List the signed-in customer deliveries' })
  @ApiQuery({ name: 'page', required: false, schema: { type: 'integer', minimum: 1, default: 1 } })
  @ApiQuery({ name: 'limit', required: false, schema: { type: 'integer', minimum: 1, maximum: 100, default: 20 } })
  @ApiQuery({ name: 'status', required: false, description: 'One delivery status. Repeat the parameter to filter by more than one.', schema: { type: 'string' } })
  @ApiOkResponse({ description: 'A page of delivery summaries.' })
  list(@Req() request: CustomerRequest, @Query() query: Record<string, unknown>) {
    return this.deliveries.list(requiredCustomer(request), query);
  }

  @Get(':deliveryId/route')
  @ApiOperation({ summary: 'Read the driving route between this delivery pickup and drop-off' })
  @ApiParam({ name: 'deliveryId', format: 'uuid' })
  @ApiOkResponse({ description: 'Road geometry between the stored pickup and drop-off. An empty line means no route is available.' })
  @ApiNotFoundResponse({ description: 'Delivery not found' })
  async route(@Req() request: CustomerRequest, @Param('deliveryId') deliveryId: string) {
    const delivery = await this.deliveries.getById(requiredCustomer(request), deliveryId);
    const pickupLatitude = finiteCoordinate(delivery.pickup.latitude);
    const pickupLongitude = finiteCoordinate(delivery.pickup.longitude);
    const dropoffLatitude = finiteCoordinate(delivery.dropoff.latitude);
    const dropoffLongitude = finiteCoordinate(delivery.dropoff.longitude);
    if (pickupLatitude === null || pickupLongitude === null || dropoffLatitude === null || dropoffLongitude === null) {
      return { line: [] };
    }
    const route = await this.places.deliveryRoute(pickupLatitude, pickupLongitude, dropoffLatitude, dropoffLongitude);
    const source = route.path && route.path.length > 1 ? route.path : route.line;
    return toCustomerDeliveryRoute({
      ...route,
      line: source.length > 1 ? displayRoute(source).line : route.line,
    });
  }

  @Get(':deliveryId/estimated-route')
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({ summary: 'Read estimated map geometry for a delivery with a confirmed suburb' })
  @ApiParam({ name: 'deliveryId', format: 'uuid' })
  @ApiOkResponse({ description: 'Estimated road geometry. An empty line means no estimate is available.' })
  async estimatedRoute(@Req() request: CustomerRequest, @Param('deliveryId') deliveryId: string) {
    const delivery = await this.deliveries.getById(requiredCustomer(request), deliveryId);
    const pickup = estimatedRouteStop(delivery.pickup);
    const dropoff = estimatedRouteStop(delivery.dropoff);
    if (!pickup || !dropoff || (pickup.latitude === dropoff.latitude && pickup.longitude === dropoff.longitude)) {
      return { line: [] };
    }
    const deadline = Math.min(pickup.deadline, dropoff.deadline);
    if (!Number.isFinite(deadline) || Date.now() >= deadline) return { line: [] };
    try {
      const route = await this.places.deliveryRoute(pickup.latitude, pickup.longitude, dropoff.latitude, dropoff.longitude);
      if (Date.now() >= deadline) return { line: [] };
      const source = route.path && route.path.length > 1 ? route.path : route.line;
      return { line: source.length > 1 ? displayRoute(source).line : [] };
    } catch (error) {
      if (error instanceof ServiceUnavailableException) return { line: [] };
      throw error;
    }
  }

  @Get(':deliveryId/map')
  @Header('Cache-Control', 'private, max-age=86400')
  @ApiTooManyRequestsResponse({ description: 'Too many map previews for this account. Retry-After gives the wait in seconds.' })
  @ApiOperation({ summary: 'Download the delivery route preview' })
  @ApiParam({ name: 'deliveryId', format: 'uuid' })
  @ApiOkResponse({ description: 'PNG map image.', content: { 'image/png': { schema: { type: 'string', format: 'binary' } } } })
  @ApiNotFoundResponse({ description: 'The map preview is unavailable.' })
  async map(@Req() request: CustomerRequest, @Param('deliveryId') deliveryId: string) {
    const delivery = await this.deliveries.getById(requiredCustomer(request), deliveryId);
    const pickupLatitude = finiteCoordinate(delivery.pickup.latitude);
    const pickupLongitude = finiteCoordinate(delivery.pickup.longitude);
    const dropoffLatitude = finiteCoordinate(delivery.dropoff.latitude);
    const dropoffLongitude = finiteCoordinate(delivery.dropoff.longitude);
    if (pickupLatitude === null || pickupLongitude === null || dropoffLatitude === null || dropoffLongitude === null) {
      throw new NotFoundException('The map preview is unavailable.');
    }
    const accountId = request.customer?.customerAccountId?.trim() ?? '';
    this.placesLimit.consumeMap(accountId ? `customer:${accountId}` : '');
    const bytes = await this.places.deliveryMap(
      pickupLatitude,
      pickupLongitude,
      dropoffLatitude,
      dropoffLongitude,
    );
    return new StreamableFile(Buffer.from(bytes), { type: 'image/png', disposition: 'inline' });
  }

  @Get(':deliveryId')
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({ summary: 'Read one customer delivery' })
  @ApiParam({ name: 'deliveryId', format: 'uuid' })
  @ApiQuery({
    name: 'geometryVersion',
    required: false,
    description: 'Omit this parameter to receive the trimmed route line on every poll. Send an empty value to opt into route versioning when no geometry is cached. Send the previously returned geometryVersion to receive progress without the route line.',
  })
  @ApiOkResponse({ description: 'The delivery, including pickup, drop-off, and current status. riderLocation and pickupApproach are included while this delivery is RIDER_ASSIGNED, COLLECTING, COLLECTED, or OUT_FOR_DELIVERY and the accepted rider point is fresh. A geometryVersion query selects versioned geometry: new, unchanged, or unavailable.' })
  @ApiNotFoundResponse({ description: 'Delivery not found' })
  getById(
    @Req() request: CustomerRequest,
    @Param('deliveryId') deliveryId: string,
    @Query('geometryVersion') geometryVersion?: string | string[],
  ) {
    const version = Array.isArray(geometryVersion) ? geometryVersion[0] : geometryVersion;
    return this.deliveries.getById(requiredCustomer(request), deliveryId, version);
  }
  @Post(':deliveryId/search')
  @HttpCode(200)
  @ApiOperation({ summary: 'Restart search for an Express or Flexible delivery' })
  @ApiParam({ name: 'deliveryId', format: 'uuid' })
  @ApiOkResponse({ description: 'Search was accepted for this delivery.' })
  search(@Req() request: CustomerRequest, @Param('deliveryId') deliveryId: string) {
    return this.dispatch.search(requiredCustomer(request), deliveryId);
  }

  @Post(':deliveryId/offer')
  @HttpCode(200)
  @ApiOperation({ summary: 'Change the customer offer after no rider was found' })
  @ApiParam({ name: 'deliveryId', format: 'uuid' })
  @ApiOkResponse({ description: 'The updated customer offer. Search is not restarted.' })
  @ApiConflictResponse({ description: 'The delivery is no longer waiting for a new search.' })
  adjustOffer(@Req() request: CustomerRequest, @Param('deliveryId') deliveryId: string, @Body() body: unknown) {
    return this.dispatch.adjustOffer(requiredCustomer(request), deliveryId, body);
  }

  @Post(':deliveryId/cancellation')
  @HttpCode(200)
  @ApiOperation({ summary: 'Cancel a delivery that is still waiting for a rider' })
  @ApiParam({ name: 'deliveryId', format: 'uuid' })
  @ApiOkResponse({ description: 'The delivery status is CANCELLED.' })
  cancel(@Req() request: CustomerRequest, @Param('deliveryId') deliveryId: string) {
    return this.dispatch.cancel(requiredCustomer(request), deliveryId);
  }
}

function headerIdempotencyKey(request: DeliveryRequest): string {
  const header = request.headers?.['idempotency-key'];
  const value = Array.isArray(header) ? header[0] : header;
  if (typeof value !== 'string' || !value.trim()) {
    throw new BadRequestException('Enter an idempotency key');
  }
  return value.trim();
}

function requiredCustomer(request: CustomerRequest) {
  if (!request.customer) {
    throw new ForbiddenException('Customer access is required');
  }
  return request.customer;
}

function finiteCoordinate(value: string | null): number | null {
  if (value == null || !value.trim()) {
    return null;
  }
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : null;
}

function estimatedRouteStop(stop: {
  latitude: string | null;
  longitude: string | null;
  approximateArea?: { latitude: string; longitude: string; availableUntil: string };
}) {
  const latitude = finiteCoordinate(stop.latitude);
  const longitude = finiteCoordinate(stop.longitude);
  if (latitude !== null && longitude !== null) return { latitude, longitude, deadline: Infinity };
  const area = stop.approximateArea;
  if (!area) return null;
  const areaLatitude = finiteCoordinate(area.latitude);
  const areaLongitude = finiteCoordinate(area.longitude);
  if (areaLatitude === null || Math.abs(areaLatitude) > 90 || areaLongitude === null || Math.abs(areaLongitude) > 180) return null;
  const deadline = Date.parse(area.availableUntil);
  return Number.isFinite(deadline) ? { latitude: areaLatitude, longitude: areaLongitude, deadline } : null;
}


