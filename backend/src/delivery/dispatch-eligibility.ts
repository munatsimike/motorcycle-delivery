import type { Prisma } from '../generated/prisma/client.js';
import {
  DISPATCH_ROUND_DELAYS_MS,
  DISPATCH_ROUND_RADII_METRES,
  GPS_FRESH_MS,
} from './dispatch.constants.js';

const INTERMEDIATE_AT_MS = DISPATCH_ROUND_DELAYS_MS[1];
const FINAL_AT_MS = DISPATCH_ROUND_DELAYS_MS[2];
const FIRST_RADIUS_METRES = DISPATCH_ROUND_RADII_METRES[0];
const SECOND_RADIUS_METRES = DISPATCH_ROUND_RADII_METRES[1];

export const REQUEST_OUTSIDE_RADIUS = 'This request is no longer available';

export function riderOpportunityDedupe(deliveryId: string, openedAt: Date, riderProfileId: string): string {
  return `opportunity:${deliveryId}:${openedAt.toISOString()}:${riderProfileId}`;
}

/** True when the outbox key belongs to this delivery, search start, and rider. */
export function opportunityMatchesAttempt(
  dedupeKey: string,
  deliveryId: string,
  searchStartedAt: Date,
  riderProfileId: string,
): boolean {
  return dedupeKey === riderOpportunityDedupe(deliveryId, searchStartedAt, riderProfileId);
}

/**
 * One indexed geography lookup for the rider's stored point against each
 * pickup. The radius is the D1.1 schedule applied to that search's snapshot.
 * A missing, stale, or distant fix returns no row.
 */
type RadiusQuery = Pick<Prisma.TransactionClient, '$queryRaw'>;

export async function lockRiderLocation(tx: RadiusQuery, riderProfileId: string): Promise<void> {
  await tx.$queryRaw`
    SELECT "rider_profile_id"
    FROM "rider_locations"
    WHERE "rider_profile_id" = CAST(${riderProfileId} AS uuid)
    FOR UPDATE
  `;
}

export async function deliveriesInsideDispatchRadius(
  tx: RadiusQuery,
  riderProfileId: string,
  deliveryIds: readonly string[],
  now: Date,
): Promise<Set<string>> {
  if (deliveryIds.length === 0) {
    return new Set();
  }
  const freshAfter = new Date(now.getTime() - GPS_FRESH_MS);
  const rows = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT d."id"
    FROM "deliveries" d
    INNER JOIN "rider_locations" l
      ON l."rider_profile_id" = CAST(${riderProfileId} AS uuid)
    WHERE d."id"::text = ANY(${[...deliveryIds]})
      AND d."search_started_at" IS NOT NULL
      AND d."search_started_at" <= ${now}
      AND (
        (d."pickup_latitude" IS NOT NULL AND d."pickup_longitude" IS NOT NULL)
        OR (
          d."pickup_latitude" IS NULL
          AND d."pickup_longitude" IS NULL
          AND d."dispatch_latitude" IS NOT NULL
          AND d."dispatch_longitude" IS NOT NULL
          AND d."dispatch_area_label" IS NOT NULL
          AND btrim(d."dispatch_area_label") <> ''
        )
      )
      AND l."updated_at" > ${freshAfter}
      AND (l."captured_at" IS NULL OR l."captured_at" > ${freshAfter})
      AND ST_DWithin(
        l."position",
        ST_SetSRID(
          ST_MakePoint(
            CASE
              WHEN d."pickup_longitude" IS NOT NULL THEN d."pickup_longitude"::float8
              ELSE d."dispatch_longitude"::float8
            END,
            CASE
              WHEN d."pickup_latitude" IS NOT NULL THEN d."pickup_latitude"::float8
              ELSE d."dispatch_latitude"::float8
            END
          ),
          4326
        )::geography,
        CASE
          WHEN EXTRACT(EPOCH FROM (${now} - d."search_started_at")) * 1000 < ${INTERMEDIATE_AT_MS}
            THEN LEAST(${FIRST_RADIUS_METRES}, d."dispatch_radius_metres")
          WHEN EXTRACT(EPOCH FROM (${now} - d."search_started_at")) * 1000 < ${FINAL_AT_MS}
            THEN LEAST(${SECOND_RADIUS_METRES}, d."dispatch_radius_metres")
          ELSE d."dispatch_radius_metres"
        END
      )
  `;
  return new Set(rows.map((row) => row.id));
}

export async function riderInsideDispatchRadius(
  tx: RadiusQuery,
  riderProfileId: string,
  deliveryId: string,
  now: Date,
): Promise<boolean> {
  const inside = await deliveriesInsideDispatchRadius(tx, riderProfileId, [deliveryId], now);
  return inside.has(deliveryId);
}
