import { BadRequestException, ConflictException, Injectable } from '@nestjs/common';
import type { RiderContext } from '../auth/rider-access.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { assertServiceCoordinates } from '../delivery/service-area.js';
import { confirmationEligibilityForRider, recordLiveStopArrivals } from '../delivery/stop-arrival.js';
import { readGps, readGpsAccuracy, readLocationCapture } from './rider-location.js';

const NEWER_LOCATION = 'A newer rider location is already available.';

@Injectable()
export class RiderLocationService {
  constructor(private readonly prisma: PrismaService) {}

  async update(rider: RiderContext, body: unknown, now = new Date()): Promise<{
    updatedAt: string;
    confirmations: Array<{
      assignmentId: string;
      pickupConfirmationEligible: boolean;
      dropoffConfirmationEligible: boolean;
    }>;
  }> {
    const point = readGps(body);
    const accuracyMetres = readGpsAccuracy(body);
    assertServiceCoordinates(point.latitude, point.longitude);
    const request = body as Record<string, unknown>;
    const supplied = request.accuracyMetres ?? request.accuracy;
    if (supplied != null && accuracyMetres == null && supplied !== 0 && supplied !== '0') {
      throw new BadRequestException('Enter a valid location accuracy');
    }
    const capturedAt = readLocationCapture(body, now);
    const written = capturedAt
      ? await this.writeCaptured(rider.riderProfileId, point, accuracyMetres, capturedAt, now)
      : await this.writeReceipt(rider.riderProfileId, point, accuracyMetres, now);
    if (!written) throw new ConflictException(NEWER_LOCATION);
    let confirmations: Array<{
      assignmentId: string;
      pickupConfirmationEligible: boolean;
      dropoffConfirmationEligible: boolean;
    }> = [];
    if (typeof this.prisma.$transaction === 'function') {
      try {
        confirmations = capturedAt
          ? await recordLiveStopArrivals(this.prisma, rider.riderProfileId, now)
          : await confirmationEligibilityForRider(this.prisma, rider.riderProfileId);
      } catch {
        confirmations = [];
      }
    }
    return { updatedAt: now.toISOString(), confirmations };
  }

  private writeCaptured(
    riderProfileId: string,
    point: { latitude: string; longitude: string },
    accuracyMetres: number | null,
    capturedAt: Date,
    now: Date,
  ) {
    // A retry can repeat a fix, but cannot move it or change its accuracy.
    return this.prisma.$executeRaw`
      INSERT INTO "rider_locations" (
        "rider_profile_id", "latitude", "longitude", "position", "accuracy_metres", "captured_at", "updated_at"
      ) VALUES (
        CAST(${riderProfileId} AS uuid),
        ${point.latitude}::numeric,
        ${point.longitude}::numeric,
        ST_SetSRID(ST_MakePoint(${Number(point.longitude)}, ${Number(point.latitude)}), 4326)::geography,
        ${accuracyMetres},
        ${capturedAt},
        ${now}
      )
      ON CONFLICT ("rider_profile_id") DO UPDATE SET
        "latitude" = EXCLUDED."latitude",
        "longitude" = EXCLUDED."longitude",
        "position" = EXCLUDED."position",
        "accuracy_metres" = EXCLUDED."accuracy_metres",
        "captured_at" = EXCLUDED."captured_at",
        "updated_at" = EXCLUDED."updated_at"
      WHERE "rider_locations"."captured_at" IS NULL
         OR "rider_locations"."captured_at" < EXCLUDED."captured_at"
         OR (
           "rider_locations"."captured_at" = EXCLUDED."captured_at"
           AND "rider_locations"."latitude" = EXCLUDED."latitude"
           AND "rider_locations"."longitude" = EXCLUDED."longitude"
           AND "rider_locations"."accuracy_metres" IS NOT DISTINCT FROM EXCLUDED."accuracy_metres"
         )
    `;
  }

  private writeReceipt(
    riderProfileId: string,
    point: { latitude: string; longitude: string },
    accuracyMetres: number | null,
    now: Date,
  ) {
    // A missing capture time may create or refresh an unproven point for dispatch.
    // It must not move coordinates that already belong to a real capture.
    return this.prisma.$executeRaw`
      INSERT INTO "rider_locations" (
        "rider_profile_id", "latitude", "longitude", "position", "accuracy_metres", "captured_at", "updated_at"
      ) VALUES (
        CAST(${riderProfileId} AS uuid),
        ${point.latitude}::numeric,
        ${point.longitude}::numeric,
        ST_SetSRID(ST_MakePoint(${Number(point.longitude)}, ${Number(point.latitude)}), 4326)::geography,
        ${accuracyMetres},
        NULL,
        ${now}
      )
      ON CONFLICT ("rider_profile_id") DO UPDATE SET
        "latitude" = CASE
          WHEN "rider_locations"."captured_at" IS NULL THEN EXCLUDED."latitude"
          ELSE "rider_locations"."latitude"
        END,
        "longitude" = CASE
          WHEN "rider_locations"."captured_at" IS NULL THEN EXCLUDED."longitude"
          ELSE "rider_locations"."longitude"
        END,
        "position" = CASE
          WHEN "rider_locations"."captured_at" IS NULL THEN EXCLUDED."position"
          ELSE "rider_locations"."position"
        END,
        "accuracy_metres" = CASE
          WHEN "rider_locations"."captured_at" IS NULL THEN EXCLUDED."accuracy_metres"
          ELSE "rider_locations"."accuracy_metres"
        END,
        "updated_at" = EXCLUDED."updated_at"
      WHERE "rider_locations"."updated_at" <= EXCLUDED."updated_at"
    `;
  }
}
