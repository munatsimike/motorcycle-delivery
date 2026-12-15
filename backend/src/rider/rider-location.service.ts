import { BadRequestException, ConflictException, Injectable } from '@nestjs/common';
import type { RiderContext } from '../auth/rider-access.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { assertServiceCoordinates } from '../delivery/service-area.js';
import { locationRecordedAt, readGps, readGpsAccuracy } from './rider-location.js';

@Injectable()
export class RiderLocationService {
  constructor(private readonly prisma: PrismaService) {}

  async update(rider: RiderContext, body: unknown, now = new Date()): Promise<{ updatedAt: string }> {
    const point = readGps(body);
    const accuracyMetres = readGpsAccuracy(body);
    assertServiceCoordinates(point.latitude, point.longitude);
    const request = body as Record<string, unknown>;
    const supplied = request.accuracyMetres ?? request.accuracy;
    if (supplied != null && accuracyMetres == null && supplied !== 0 && supplied !== '0') {
      throw new BadRequestException('Enter a valid location accuracy');
    }
    const recordedAt = locationRecordedAt(body, now);
    const written = await this.prisma.$executeRaw`
      INSERT INTO "rider_locations" (
        "rider_profile_id",
        "latitude",
        "longitude",
        "position",
        "accuracy_metres",
        "updated_at"
      ) VALUES (
        CAST(${rider.riderProfileId} AS uuid),
        ${point.latitude}::numeric,
        ${point.longitude}::numeric,
        ST_SetSRID(ST_MakePoint(${Number(point.longitude)}, ${Number(point.latitude)}), 4326)::geography,
        ${accuracyMetres},
        ${recordedAt}
      )
      ON CONFLICT ("rider_profile_id") DO UPDATE SET
        "latitude" = EXCLUDED."latitude",
        "longitude" = EXCLUDED."longitude",
        "position" = EXCLUDED."position",
        "accuracy_metres" = EXCLUDED."accuracy_metres",
        "updated_at" = EXCLUDED."updated_at"
      WHERE "rider_locations"."updated_at" <= EXCLUDED."updated_at"
    `;
    if (!written) throw new ConflictException('A newer rider location is already available.');
    return { updatedAt: recordedAt.toISOString() };
  }
}
