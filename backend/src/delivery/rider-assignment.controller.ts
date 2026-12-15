import { deliveryTrace, diagnosticsEnabled, recordArrival } from './gps-diagnostics.js';
import { BadRequestException, Body, Controller, ForbiddenException, Get, HttpCode, Inject, NotFoundException, Optional, Param, Post, Query, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiBody, ApiForbiddenResponse, ApiHeader, ApiOkResponse, ApiOperation, ApiParam, ApiTags, ApiUnauthorizedResponse } from '@nestjs/swagger';
import { RiderAccessGuard, type RiderRequest } from '../auth/rider-access.guard.js';
import type { RiderContext } from '../auth/rider-access.service.js';
import { DispatchService } from './dispatch.service.js';
import { encodePolyline } from './geoapify.js';
import { PICKUP_APPROACH, type PickupApproachLookup, type PickupApproachView } from './pickup-approach.js';
import { PlacesService } from './places.service.js';

type AssignmentRequest = RiderRequest & {
  headers?: RiderRequest['headers'] & { 'idempotency-key'?: string | string[] };
};

const COLLECTION_STATUSES = new Set(['RIDER_ASSIGNED', 'ASSIGNED', 'COLLECTING', 'ARRIVED_AT_PICKUP']);
const DELIVERY_ROUTE_STATUSES = new Set(['COLLECTED', 'PICKED_UP', 'OUT_FOR_DELIVERY', 'IN_TRANSIT', 'ARRIVED_AT_DROPOFF']);

@ApiTags('Rider deliveries')
@ApiBearerAuth('bearer')
@ApiUnauthorizedResponse({ description: 'Authentication failed' })
@ApiForbiddenResponse({ description: 'Rider access is required' })
@Controller('riders/me/assignments')
@UseGuards(RiderAccessGuard)
export class RiderAssignmentController {
  constructor(
    private readonly dispatch: DispatchService,
    @Optional() @Inject(PICKUP_APPROACH) private readonly routes: PickupApproachLookup | null = null,
    // `PlacesService | null` emits as Object, so Nest will not inject it unless the token is explicit.
    @Optional() @Inject(PlacesService) private readonly places: PlacesService | null = null,
  ) {}

  @Post(':assignmentId/gps-trace')
  @HttpCode(204)
  async arrivalTrace(@Req() request: RiderRequest, @Param('assignmentId') id: string, @Body() body: unknown) {
    if (!diagnosticsEnabled()) return;
    const { assignments } = await this.dispatch.liveAssignments(requiredRider(request));
    const match = assignments.find(item => item.assignmentId === id);
    if (match && COLLECTION_STATUSES.has(match.status)) {
      recordArrival(deliveryTrace(match.deliveryId), body, match.pickup);
    }
  }

  @Get()
  @ApiOperation({ summary: 'Read the rider live accepted assignments' })
  @ApiOkResponse({ description: 'Every accepted delivery still in progress for this rider, oldest first.' })
  list(@Req() request: RiderRequest) {
    return this.dispatch.liveAssignments(requiredRider(request));
  }

  // Legacy full history for the current Android client. Retire after that client
  // reads GET completed/page. Do not add a limit that hides completed deliveries.
  @Get('completed')
  @ApiOperation({ summary: 'Read deliveries this rider has completed' })
  @ApiOkResponse({ description: 'Delivered marketplace and V1 assignments for this rider, newest first. Unpaged legacy response.' })
  completed(@Req() request: RiderRequest) {
    return this.dispatch.completedAssignments(requiredRider(request));
  }

  @Get('completed/page')
  @ApiOperation({ summary: 'Read a cursor page of completed assignments' })
  completedPage(@Req() request: RiderRequest, @Query('limit') limit?: string, @Query('cursor') cursor?: string) {
    return this.dispatch.completedAssignmentsPage(requiredRider(request), limit, cursor);
  }

  @Get('history/page')
  @ApiOperation({ summary: 'Read a cursor page of this rider delivered and cancelled assignments' })
  @ApiOkResponse({ description: 'Assignment status decides the row. A delivery later completed by another rider stays cancelled for the original rider.' })
  historyPage(
    @Req() request: RiderRequest,
    @Query('limit') limit?: string,
    @Query('cursor') cursor?: string,
    @Query('status') status?: string,
  ) {
    return this.dispatch.historyAssignmentsPage(requiredRider(request), limit, cursor, status);
  }

  @Get('history/:assignmentId')
  @ApiOperation({ summary: 'Read one delivered or cancelled assignment owned by this rider' })
  @ApiParam({ name: 'assignmentId', format: 'uuid' })
  @ApiOkResponse({ description: 'The assignment status is returned. Another rider completing the delivery does not change this row.' })
  historyAssignment(@Req() request: RiderRequest, @Param('assignmentId') assignmentId: string) {
    return this.dispatch.historyAssignment(requiredRider(request), assignmentId);
  }

  @Get('active')
  @ApiOperation({ summary: 'Read the rider active assignment' })
  @ApiOkResponse({ description: 'The accepted delivery, or assignment null when the rider has none.' })
  active(@Req() request: RiderRequest) {
    return this.dispatch.activeAssignment(requiredRider(request));
  }

  @Get(':assignmentId/pickup-route')
  @ApiOperation({ summary: 'Read the driving route from the rider to this assignment pickup' })
  @ApiParam({ name: 'assignmentId', format: 'uuid' })
  @ApiOkResponse({ description: 'Encoded road geometry from the rider fix to the stored pickup. An empty line means no route is available.' })
  async pickupRoute(
    @Req() request: RiderRequest,
    @Param('assignmentId') assignmentId: string,
    @Query('latitude') latitude: string,
    @Query('longitude') longitude: string,
    @Query('accuracy') accuracy?: string,
  ) {
    const rider = requiredRider(request);
    const riderLatitude = finiteCoordinate(latitude, 90);
    const riderLongitude = finiteCoordinate(longitude, 180);
    if (riderLatitude === null || riderLongitude === null) {
      throw new BadRequestException('Enter a valid location');
    }
    const { assignments } = await this.dispatch.liveAssignments(rider);
    const match = assignments.find((item) => item.assignmentId === assignmentId);
    if (!match) {
      throw new NotFoundException('Delivery not found');
    }
    if (!COLLECTION_STATUSES.has(match.status) || !this.routes) {
      forgetIneligible(this.routes, match.deliveryId, match.status);
      return { geometry: '', line: [] };
    }
    const pickupLatitude = finiteCoordinate(match.pickup.latitude, 90);
    const pickupLongitude = finiteCoordinate(match.pickup.longitude, 180);
    if (pickupLatitude === null || pickupLongitude === null) {
      return { geometry: '', line: [] };
    }
    const approach = await this.routes.lookup({
      riderProfileId: rider.riderProfileId,
      riderLatitude,
      riderLongitude,
      pickupLatitude,
      pickupLongitude,
      accuracyMetres: finiteAccuracy(accuracy),
      ...(match.deliveryId ? {
        deliveryId: match.deliveryId,
        leg: 'collection' as const,
        audience: 'rider' as const,
        fixObservedAt: Date.now(),
      } : {}),
    }).catch(() => null);
    return drawnRoute(approach);
  }

  @Get(':assignmentId/delivery-route')
  @ApiOperation({ summary: 'Read the driving route from this assignment pickup to its drop-off' })
  @ApiParam({ name: 'assignmentId', format: 'uuid' })
  @ApiOkResponse({ description: 'Road geometry between the stored pickup and drop-off. After collection, latitude and longitude switch the origin to the rider. guidance=1 uses the rider as the origin for every drop-off status. path and steps are added when a road is drawn. An empty line means no route is available.' })
  async deliveryRoute(
    @Req() request: RiderRequest,
    @Param('assignmentId') assignmentId: string,
    @Query('latitude') latitude?: string,
    @Query('longitude') longitude?: string,
    @Query('guidance') guidance?: string,
    @Query('accuracy') accuracy?: string,
  ) {
    const rider = requiredRider(request);
    const { assignments } = await this.dispatch.liveAssignments(rider);
    const match = assignments.find((item) => item.assignmentId === assignmentId);
    if (!match || !DELIVERY_ROUTE_STATUSES.has(match.status)) {
      forgetIneligible(this.routes, match?.deliveryId, match?.status);
      return { geometry: '', line: [] };
    }
    const pickupLatitude = finiteCoordinate(match.pickup.latitude, 90);
    const pickupLongitude = finiteCoordinate(match.pickup.longitude, 180);
    const dropoffLatitude = finiteCoordinate(match.dropoff.latitude, 90);
    const dropoffLongitude = finiteCoordinate(match.dropoff.longitude, 180);
    if (dropoffLatitude === null || dropoffLongitude === null) {
      return { geometry: '', line: [] };
    }
    const riderLatitude = finiteCoordinate(latitude, 90);
    const riderLongitude = finiteCoordinate(longitude, 180);
    const guiding = guidance === '1' || guidance === 'true';
    const fromRider = riderLatitude !== null
      && riderLongitude !== null
      && (guiding || match.status === 'COLLECTED' || match.status === 'PICKED_UP');
    if ((pickupLatitude === null || pickupLongitude === null) && (!match.pickup.unresolvedAddress || !fromRider)) {
      return { geometry: '', line: [] };
    }
    if (fromRider && this.routes && match.deliveryId) {
      const approach = await this.routes.lookup({
        riderProfileId: rider.riderProfileId,
        riderLatitude,
        riderLongitude,
        pickupLatitude: dropoffLatitude,
        pickupLongitude: dropoffLongitude,
        accuracyMetres: finiteAccuracy(accuracy),
        deliveryId: match.deliveryId,
        leg: 'dropoff',
        audience: 'rider',
        fixObservedAt: Date.now(),
      }).catch(() => null);
      return drawnRoute(approach);
    }
    if (!this.places) {
      return { geometry: '', line: [] };
    }
    const originLatitude = fromRider ? riderLatitude : pickupLatitude;
    const originLongitude = fromRider ? riderLongitude : pickupLongitude;
    if (originLatitude === null || originLongitude === null) return { geometry: '', line: [] };
    const route = await this.places.deliveryRoute(originLatitude, originLongitude, dropoffLatitude, dropoffLongitude);
    const line = route.line;
    const drawn = line.length > 1;
    const path = drawn && Array.isArray(route.path) && route.path.length > 1 ? route.path : line;
    const steps = drawn && Array.isArray(route.steps) ? route.steps : [];
    return {
      geometry: drawn ? encodePolyline(line.map((point) => [point.longitude, point.latitude])) : '',
      line,
      ...(drawn ? {
        path,
        steps,
        ...(typeof route.metres === 'number' ? { metres: route.metres } : {}),
        ...(typeof route.seconds === 'number' ? { seconds: Math.round(route.seconds) } : {}),
      } : {}),
    };
  }

  @Post(':assignmentId/cancellation')
  @HttpCode(200)
  @ApiOperation({ summary: 'Cancel an assigned V2 delivery. The delivery stays closed.' })
  @ApiParam({ name: 'assignmentId', format: 'uuid' })
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  @ApiBody({ schema: { type: 'object', required: ['reason'], properties: { reason: { type: 'string' }, note: { type: 'string' } } } })
  @ApiOkResponse({ description: 'The assignment ended and the delivery is cancelled.' })
  cancel(@Req() request: AssignmentRequest, @Param('assignmentId') assignmentId: string, @Body() body: unknown) {
    return this.dispatch.cancelBeforePickup(requiredRider(request), assignmentId, readIdempotencyKey(request), body);
  }
}

function forgetIneligible(
  routes: PickupApproachLookup | null,
  deliveryId: string | undefined,
  status: string | undefined,
) {
  if (!routes || !deliveryId || !status) return;
  if (COLLECTION_STATUSES.has(status) || DELIVERY_ROUTE_STATUSES.has(status)) return;
  routes.forgetDelivery?.(deliveryId);
}

function drawnRoute(approach: PickupApproachView | null) {
  const line = approach?.line ?? [];
  const drawn = line.length > 1;
  return {
    geometry: drawn ? encodePolyline(line.map((point) => [point.longitude, point.latitude])) : '',
    line,
    ...(approach && drawn ? {
      path: approach.path && approach.path.length > 1 ? approach.path : line,
      steps: approach.steps ?? [],
      ...(typeof approach.metres === 'number' ? { metres: approach.metres } : {}),
      ...(typeof approach.seconds === 'number' ? { seconds: Math.round(approach.seconds) } : {}),
      ...(typeof approach.routeFetchedAt === 'string' ? { routeFetchedAt: approach.routeFetchedAt } : {}),
    } : {}),
  };
}

function readIdempotencyKey(request: AssignmentRequest): string {
  const header = request.headers?.['idempotency-key'];
  const value = Array.isArray(header) ? header[0] : header;
  if (typeof value !== 'string' || !value.trim()) {
    throw new BadRequestException('Enter an idempotency key');
  }
  return value.trim();
}

function finiteAccuracy(value: string | undefined): number | null {
  if (value == null || !value.trim()) {
    return null;
  }
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0 || parsed > 1_000) {
    return null;
  }
  return parsed;
}

function finiteCoordinate(value: string | null | undefined, limit: number): number | null {
  if (value == null || !value.trim()) {
    return null;
  }
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || Math.abs(parsed) > limit) {
    return null;
  }
  return parsed;
}

function requiredRider(request: RiderRequest): RiderContext {
  if (!request.rider) {
    throw new ForbiddenException('Rider access is required');
  }
  return request.rider;
}
