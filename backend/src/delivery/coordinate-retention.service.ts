import { randomUUID } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { CoordinateSource, DeliveryStatus, Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { isDispatchAreaTypes } from './dispatch-area.js';
import { assertServiceCoordinates } from './service-area.js';
import { createGooglePlacesClient } from './google-places.js';
import {
  ACTIVE_DELIVERY_STATUSES,
  COORDINATE_DELETION_BUFFER_MS,
  COORDINATE_REFRESH_LEAD_MS,
  COORDINATE_RETENTION_BATCH,
  COORDINATE_RETENTION_MS,
  type RetentionRunResult,
  type RetentionStore,
  type StopSide,
  type StoredRetentionDelivery,
  type StoredStop,
  runRetention,
} from './coordinate-retention.js';

@Injectable()
export class CoordinateRetentionService {
  private readonly logger = new Logger(CoordinateRetentionService.name);
  private running = false;

  constructor(private readonly prisma: PrismaService) {}

  async run(now = new Date()): Promise<RetentionRunResult> {
    if (this.running) {
      return { status: 'overlap', refreshed: 0, cleared: 0, refreshFailed: 0 };
    }
    this.running = true;
    try {
      const places = createGooglePlacesClient();
      return await runRetention(
        new PrismaRetentionStore(this.prisma),
        async (placeId, side) => {
          if (side === 'pickup' || side === 'dropoff') return places.location(placeId);
          const area = await places.areaDetails(placeId);
          if (!area || area.placeId !== placeId || !isDispatchAreaTypes(area.types)) {
            throw new Error('Confirmed area unavailable');
          }
          assertServiceCoordinates(area.latitude.toFixed(7), area.longitude.toFixed(7));
          return area;
        },
        now,
        () => new Date(),
        (message) => this.logger.log(message),
        randomUUID(),
      );
    } finally {
      this.running = false;
    }
  }
}

type DeliveryRow = {
  id: string;
  status: DeliveryStatus;
  createdAt: Date;
  pickupPlaceId: string | null;
  pickupCoordinateSource: CoordinateSource;
  pickupLatitude: { toFixed(digits: number): string } | string | null;
  pickupLongitude: { toFixed(digits: number): string } | string | null;
  pickupCoordinateRetrievedAt: Date | null;
  pickupCoordinateRefreshAttemptedAt: Date | null;
  dropoffPlaceId: string | null;
  dropoffCoordinateSource: CoordinateSource;
  dropoffLatitude: { toFixed(digits: number): string } | string | null;
  dropoffLongitude: { toFixed(digits: number): string } | string | null;
  dropoffCoordinateRetrievedAt: Date | null;
  dropoffCoordinateRefreshAttemptedAt: Date | null;
  dispatchLatitude: DeliveryRow['pickupLatitude'];
  dispatchLongitude: DeliveryRow['pickupLongitude'];
  dispatchAreaPlaceId: string | null;
  dispatchAreaRetrievedAt: Date | null;
  dispatchAreaRefreshAttemptedAt: Date | null;
  dropoffAreaLatitude: DeliveryRow['dropoffLatitude'];
  dropoffAreaLongitude: DeliveryRow['dropoffLongitude'];
  dropoffAreaPlaceId: string | null;
  dropoffAreaRetrievedAt: Date | null;
  dropoffAreaRefreshAttemptedAt: Date | null;
};

export class PrismaRetentionStore implements RetentionStore {
  constructor(private readonly prisma: PrismaService) {}

  async claim(owner: string, now: Date, leaseMs: number): Promise<boolean> {
    const claimed = await this.prisma.coordinateRetentionLock.updateMany({
      where: {
        id: 1,
        OR: [{ lockedUntil: null }, { lockedUntil: { lt: now } }],
      },
      data: { owner, lockedUntil: new Date(now.getTime() + leaseMs) },
    });
    return claimed.count === 1;
  }

  async renew(owner: string, now: Date, leaseMs: number): Promise<boolean> {
    const renewed = await this.prisma.coordinateRetentionLock.updateMany({
      where: { id: 1, owner },
      data: { lockedUntil: new Date(now.getTime() + leaseMs) },
    });
    return renewed.count === 1;
  }

  async release(owner: string): Promise<void> {
    await this.prisma.coordinateRetentionLock.updateMany({
      where: { id: 1, owner },
      data: { owner: null, lockedUntil: null },
    });
  }

  async listCandidates(now: Date): Promise<StoredRetentionDelivery[]> {
    const expiry = new Date(now.getTime() - (COORDINATE_RETENTION_MS - COORDINATE_DELETION_BUFFER_MS));
    const horizon = new Date(now.getTime() - (COORDINATE_RETENTION_MS - COORDINATE_REFRESH_LEAD_MS));
    const rows = await this.prisma.delivery.findMany({
      where: {
        OR: [
          googleDue('pickup', expiry, horizon),
          googleDue('dropoff', expiry, horizon),
          unreviewedDue('pickup', expiry),
          unreviewedDue('dropoff', expiry),
          areaDue('pickupArea', expiry, horizon),
          areaDue('dropoffArea', expiry, horizon),
        ],
      },
      orderBy: { createdAt: 'asc' },
      take: COORDINATE_RETENTION_BATCH * 4,
      select: {
        id: true,
        status: true,
        createdAt: true,
        pickupPlaceId: true,
        pickupCoordinateSource: true,
        pickupLatitude: true,
        pickupLongitude: true,
        pickupCoordinateRetrievedAt: true,
        pickupCoordinateRefreshAttemptedAt: true,
        dropoffPlaceId: true,
        dropoffCoordinateSource: true,
        dropoffLatitude: true,
        dropoffLongitude: true,
        dropoffCoordinateRetrievedAt: true,
        dropoffCoordinateRefreshAttemptedAt: true,
        dispatchLatitude: true,
        dispatchLongitude: true,
        dispatchAreaPlaceId: true,
        dispatchAreaRetrievedAt: true,
        dispatchAreaRefreshAttemptedAt: true,
        dropoffAreaLatitude: true,
        dropoffAreaLongitude: true,
        dropoffAreaPlaceId: true,
        dropoffAreaRetrievedAt: true,
        dropoffAreaRefreshAttemptedAt: true,
      },
    });
    return rows.map(toDelivery);
  }

  async clearCoordinates(id: string, side: StopSide, expected: StoredStop, clearedAt: Date): Promise<boolean> {
    const cleared = await this.prisma.delivery.updateMany({
      where: stopWhere(id, side, expected),
      data: clearData(side, clearedAt),
    });
    return cleared.count === 1;
  }

  async recordRefreshFailure(id: string, side: StopSide, expected: StoredStop, attemptedAt: Date): Promise<boolean> {
    const recorded = await this.prisma.delivery.updateMany({
      where: {
        ...stopWhere(id, side, expected),
        [pointFields(side).attempted]: null,
      },
      data: { [pointFields(side).attempted]: attemptedAt },
    });
    return recorded.count === 1;
  }

  async saveRefresh(
    id: string,
    side: StopSide,
    expected: StoredStop,
    latitude: string,
    longitude: string,
    retrievedAt: Date,
  ): Promise<boolean> {
    const saved = await this.prisma.delivery.updateMany({
      where: stopWhere(id, side, expected),
      data: {
        [pointFields(side).latitude]: latitude,
        [pointFields(side).longitude]: longitude,
        [pointFields(side).retrieved]: retrievedAt,
        [pointFields(side).attempted]: null,
      },
    });
    return saved.count === 1;
  }
}

type ExactSide = 'pickup' | 'dropoff';
type AreaSide = 'pickupArea' | 'dropoffArea';

const points = {
  pickup: {
    latitude: 'pickupLatitude', longitude: 'pickupLongitude', placeId: 'pickupPlaceId',
    retrieved: 'pickupCoordinateRetrievedAt', attempted: 'pickupCoordinateRefreshAttemptedAt',
  },
  dropoff: {
    latitude: 'dropoffLatitude', longitude: 'dropoffLongitude', placeId: 'dropoffPlaceId',
    retrieved: 'dropoffCoordinateRetrievedAt', attempted: 'dropoffCoordinateRefreshAttemptedAt',
  },
  pickupArea: {
    latitude: 'dispatchLatitude', longitude: 'dispatchLongitude', placeId: 'dispatchAreaPlaceId',
    retrieved: 'dispatchAreaRetrievedAt', attempted: 'dispatchAreaRefreshAttemptedAt',
  },
  dropoffArea: {
    latitude: 'dropoffAreaLatitude', longitude: 'dropoffAreaLongitude', placeId: 'dropoffAreaPlaceId',
    retrieved: 'dropoffAreaRetrievedAt', attempted: 'dropoffAreaRefreshAttemptedAt',
  },
} as const;

function pointFields(side: StopSide) {
  return points[side];
}

function clearData(side: StopSide, clearedAt: Date): Prisma.DeliveryUpdateManyMutationInput {
  const { latitude, longitude } = pointFields(side);
  return {
    [latitude]: null,
    [longitude]: null,
    ...(side === 'pickup' || side === 'pickupArea' ? { pickupLocationClearedAt: clearedAt } : {}),
  };
}

function areaDue(side: AreaSide, expiry: Date, horizon: Date): Prisma.DeliveryWhereInput {
  const point = pointFields(side);
  return {
    [point.latitude]: { not: null },
    OR: [
      { [point.retrieved]: null, createdAt: { lte: expiry } },
      { [point.retrieved]: { lte: expiry } },
      {
        [point.retrieved]: { lte: horizon },
        [point.attempted]: null,
        status: { in: [...ACTIVE_DELIVERY_STATUSES] },
      },
    ],
  };
}

function toArea(row: DeliveryRow, side: AreaSide): StoredStop {
  const point = pointFields(side);
  const retrievedAt = row[point.retrieved] ?? null;
  return {
    source: retrievedAt ? CoordinateSource.GOOGLE_PLACES : CoordinateSource.UNREVIEWED,
    placeId: row[point.placeId] ?? null,
    latitude: coordinateText(row[point.latitude]),
    longitude: coordinateText(row[point.longitude]),
    retrievedAt,
    refreshAttemptedAt: row[point.attempted] ?? null,
  };
}

function googleDue(side: ExactSide, expiry: Date, horizon: Date): Prisma.DeliveryWhereInput {
  const source = side === 'pickup' ? 'pickupCoordinateSource' : 'dropoffCoordinateSource';
  const latitude = side === 'pickup' ? 'pickupLatitude' : 'dropoffLatitude';
  const longitude = side === 'pickup' ? 'pickupLongitude' : 'dropoffLongitude';
  const retrievedAt = side === 'pickup' ? 'pickupCoordinateRetrievedAt' : 'dropoffCoordinateRetrievedAt';
  const attemptedAt = side === 'pickup' ? 'pickupCoordinateRefreshAttemptedAt' : 'dropoffCoordinateRefreshAttemptedAt';
  return {
    [source]: CoordinateSource.GOOGLE_PLACES,
    OR: [{ [latitude]: { not: null } }, { [longitude]: { not: null } }],
    AND: [{
      OR: [
        { [retrievedAt]: null },
        { [retrievedAt]: { lte: expiry } },
        {
          [retrievedAt]: { lte: horizon },
          [attemptedAt]: null,
          status: { in: [...ACTIVE_DELIVERY_STATUSES] },
        },
      ],
    }],
  };
}

function unreviewedDue(side: ExactSide, expiry: Date): Prisma.DeliveryWhereInput {
  const source = side === 'pickup' ? 'pickupCoordinateSource' : 'dropoffCoordinateSource';
  const latitude = side === 'pickup' ? 'pickupLatitude' : 'dropoffLatitude';
  const longitude = side === 'pickup' ? 'pickupLongitude' : 'dropoffLongitude';
  const retrievedAt = side === 'pickup' ? 'pickupCoordinateRetrievedAt' : 'dropoffCoordinateRetrievedAt';
  return {
    [source]: CoordinateSource.UNREVIEWED,
    OR: [{ [latitude]: { not: null } }, { [longitude]: { not: null } }],
    AND: [{
      OR: [
        { createdAt: { lte: expiry } },
        { [retrievedAt]: { lte: expiry } },
      ],
    }],
  };
}

function stopWhere(id: string, side: StopSide, expected: StoredStop): Prisma.DeliveryWhereInput {
  const point = pointFields(side);
  return {
    id,
    ...(side === 'pickup' ? { pickupCoordinateSource: expected.source }
      : side === 'dropoff' ? { dropoffCoordinateSource: expected.source } : {}),
    [point.retrieved]: expected.retrievedAt,
    [point.placeId]: expected.placeId,
    [point.latitude]: expected.latitude,
    [point.longitude]: expected.longitude,
    OR: [{ [point.latitude]: { not: null } }, { [point.longitude]: { not: null } }],
  };
}

function toDelivery(row: DeliveryRow): StoredRetentionDelivery {
  return {
    id: row.id,
    status: row.status,
    createdAt: row.createdAt,
    pickup: toStop(row, 'pickup'),
    dropoff: toStop(row, 'dropoff'),
    pickupArea: toArea(row, 'pickupArea'),
    dropoffArea: toArea(row, 'dropoffArea'),
  };
}

function toStop(row: DeliveryRow, side: ExactSide): StoredStop {
  if (side === 'pickup') {
    return {
      source: row.pickupCoordinateSource,
      placeId: row.pickupPlaceId,
      latitude: coordinateText(row.pickupLatitude),
      longitude: coordinateText(row.pickupLongitude),
      retrievedAt: row.pickupCoordinateRetrievedAt,
      refreshAttemptedAt: row.pickupCoordinateRefreshAttemptedAt,
    };
  }
  return {
    source: row.dropoffCoordinateSource,
    placeId: row.dropoffPlaceId,
    latitude: coordinateText(row.dropoffLatitude),
    longitude: coordinateText(row.dropoffLongitude),
    retrievedAt: row.dropoffCoordinateRetrievedAt,
    refreshAttemptedAt: row.dropoffCoordinateRefreshAttemptedAt,
  };
}

function coordinateText(value: { toFixed(digits: number): string } | string | null | undefined): string | null {
  if (value == null) {
    return null;
  }
  return typeof value === 'string' ? value : value.toFixed(7);
}
