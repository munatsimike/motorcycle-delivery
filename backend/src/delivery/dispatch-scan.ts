import { Currency, type Prisma } from '../generated/prisma/client.js';
import {
  DISPATCH_POLL_MS,
  DISPATCH_ROUND_DELAYS_MS,
  DISPATCH_ROUND_RADII_METRES,
  DISPATCH_SCAN_RIDERS,
  DISPATCH_SCAN_SEARCHES,
  GPS_FRESH_MS,
} from './dispatch.constants.js';
import { V2_SEARCH_WINDOW_MS } from './v2-search.js';
import { riderOpportunityDedupe } from './dispatch-eligibility.js';
import { riderZwgOffersEnabled } from './exchange-rate.js';

type ScanClient = Prisma.TransactionClient;

type OpenSearch = {
  id: string;
  searchStartedAt: Date;
  currency: Currency;
};

/**
 * Finds riders already inside the active radius and records one outbox row
 * each. The geography filter uses rider_locations_position_gix. Freshness is
 * applied after that index lookup. This does not load riders outside the radius.
 */
export async function scanDispatchOpportunities(tx: ScanClient, now: Date): Promise<number> {
  await closeUnusableOpportunities(tx, now);
  const searches = await openSearches(tx, now);
  let recorded = 0;
  for (const search of searches) {
    await closePreviousAttempt(tx, search, now);
    if (search.currency === Currency.ZWG && !riderZwgOffersEnabled()) {
      continue;
    }
    const riders = await ridersInsideActiveRadius(tx, search, now);
    for (const riderProfileId of riders) {
      recorded += await insertRiderOpportunity(tx, search, riderProfileId, now);
    }
  }
  return recorded;
}

async function insertRiderOpportunity(tx: ScanClient, search: OpenSearch, riderProfileId: string, now: Date): Promise<number> {
  const inserted = await tx.$executeRaw`
    INSERT INTO "v2_outbox_events" (
      "id", "event_type", "status", "dedupe_key", "delivery_id", "rider_profile_id", "attempt_count", "created_at"
    )
    SELECT
      gen_random_uuid(),
      'RIDER_OPPORTUNITY'::"v2_outbox_event_type",
      'PENDING'::"v2_outbox_status",
      ${riderOpportunityDedupe(search.id, search.searchStartedAt, riderProfileId)},
      d."id",
      CAST(${riderProfileId} AS uuid),
      0,
      ${now}
    FROM "deliveries" d
    WHERE d."id" = CAST(${search.id} AS uuid)
      AND d."status" = 'CREATED'::"delivery_status"
      AND d."search_generation" = 0
      AND d."search_started_at" = ${search.searchStartedAt}
    ON CONFLICT ("dedupe_key") DO NOTHING
  `;
  return Number(inserted) > 0 ? 1 : 0;
}

async function openSearches(tx: ScanClient, now: Date): Promise<OpenSearch[]> {
  const searchDeadline = new Date(now.getTime() - V2_SEARCH_WINDOW_MS);
  const windowStart = Math.floor(now.getTime() / DISPATCH_POLL_MS) * DISPATCH_SCAN_SEARCHES;
  const rows = await tx.$queryRaw<Array<{
    id: string;
    searchStartedAt?: Date | string;
    search_started_at?: Date | string;
    currency: Currency;
  }>>`
    WITH open AS (
    SELECT d."id", d."search_started_at" AS "searchStartedAt", d."currency"
    FROM "deliveries" d
    WHERE d."status" = 'CREATED'::"delivery_status"
      AND d."service_class" IS NOT NULL
      AND d."search_generation" = 0
      AND d."search_started_at" IS NOT NULL
      AND d."search_started_at" <= ${now}
      AND (
        (d."pickup_latitude" IS NOT NULL AND d."pickup_longitude" IS NOT NULL)
        OR (
          d."pickup_latitude" IS NULL
          AND d."dispatch_latitude" IS NOT NULL
          AND d."dispatch_longitude" IS NOT NULL
          AND d."dispatch_area_label" IS NOT NULL
          AND btrim(d."dispatch_area_label") <> ''
        )
      )
      AND (d."deliver_by" IS NULL OR d."deliver_by" > ${now})
      AND (
        (d."offer_response_expires_at" IS NOT NULL AND d."offer_response_expires_at" > ${now})
        OR (d."offer_response_expires_at" IS NULL AND d."search_started_at" > ${searchDeadline})
      )
      AND NOT EXISTS (
        SELECT 1
        FROM "delivery_assignments" a
        WHERE a."delivery_id" = d."id"
          AND a."status" = 'ACCEPTED'::"assignment_status"
      )
    ),
    numbered AS (
      SELECT open.*,
        (row_number() OVER (ORDER BY open."searchStartedAt" ASC, open."id" ASC) - 1)::int AS ordinal,
        count(*) OVER ()::int AS total
      FROM open
    )
    SELECT numbered."id", numbered."searchStartedAt", numbered."currency"
    FROM numbered
    WHERE numbered.total > 0
      AND (
        (
          numbered.ordinal::bigint >= mod(CAST(${windowStart} AS bigint), numbered.total::bigint)
          AND numbered.ordinal::bigint < mod(CAST(${windowStart} AS bigint), numbered.total::bigint) + ${DISPATCH_SCAN_SEARCHES}
        )
        OR (
          mod(CAST(${windowStart} AS bigint), numbered.total::bigint) + ${DISPATCH_SCAN_SEARCHES} > numbered.total::bigint
          AND numbered.ordinal::bigint < mod(CAST(${windowStart} AS bigint) + ${DISPATCH_SCAN_SEARCHES}, numbered.total::bigint)
        )
      )
    ORDER BY numbered.ordinal ASC
    LIMIT ${DISPATCH_SCAN_SEARCHES}
  `;
  return rows.flatMap((row) => {
    const started = row.searchStartedAt ?? row.search_started_at;
    if (!row.id || started == null) {
      return [];
    }
    return [{
      id: row.id,
      currency: row.currency,
      searchStartedAt: started instanceof Date ? started : new Date(started),
    }];
  });
}

async function ridersInsideActiveRadius(tx: ScanClient, search: OpenSearch, now: Date): Promise<string[]> {
  const freshAfter = new Date(now.getTime() - GPS_FRESH_MS);
  const prefix = `opportunity:${search.id}:${search.searchStartedAt.toISOString()}:`;
  const rows = await tx.$queryRaw<Array<{ riderProfileId?: string; rider_profile_id?: string }>>`
    SELECT l."rider_profile_id" AS "riderProfileId"
    FROM "rider_locations" l
    INNER JOIN "rider_profiles" p ON p."id" = l."rider_profile_id"
    INNER JOIN "users" u ON u."id" = p."user_id"
    INNER JOIN "deliveries" d ON d."id" = CAST(${search.id} AS uuid)
    WHERE l."updated_at" > ${freshAfter}
      AND (l."captured_at" IS NULL OR l."captured_at" > ${freshAfter})
      AND p."approval_status" = 'APPROVED'::"rider_approval_status"
      AND p."verification_status" = 'VERIFIED'::"rider_verification_status"
      AND p."availability" <> 'OFFLINE'::"rider_availability"
      AND p."receiving_requests" IS TRUE
      AND u."account_status" = 'ACTIVE'::"account_status"
      AND u."phone_verified_at" IS NOT NULL
      AND (
        SELECT COUNT(*)
        FROM "motorcycles" m
        WHERE m."rider_profile_id" = p."id"
          AND m."removed_at" IS NULL
          AND m."is_active" IS TRUE
          AND m."verification_status" = 'VERIFIED'::"motorcycle_verification_status"
      ) = 1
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
          WHEN EXTRACT(EPOCH FROM (${now} - d."search_started_at")) * 1000 < ${DISPATCH_ROUND_DELAYS_MS[1]}
            THEN LEAST(${DISPATCH_ROUND_RADII_METRES[0]}, d."dispatch_radius_metres")
          WHEN EXTRACT(EPOCH FROM (${now} - d."search_started_at")) * 1000 < ${DISPATCH_ROUND_DELAYS_MS[2]}
            THEN LEAST(${DISPATCH_ROUND_RADII_METRES[1]}, d."dispatch_radius_metres")
          ELSE d."dispatch_radius_metres"
        END
      )
      AND (
        (
          d."pickup_coordinate_source" IS DISTINCT FROM 'CUSTOMER_ENTERED'
          AND d."dropoff_coordinate_source" IS DISTINCT FROM 'CUSTOMER_ENTERED'
        )
        OR EXISTS (
          SELECT 1
          FROM "rider_push_devices" device
          WHERE device."rider_profile_id" = l."rider_profile_id"
            AND device."invalidated_at" IS NULL
            AND device."manual_price" IS TRUE
        )
      )
      AND NOT EXISTS (
        SELECT 1
        FROM "v2_outbox_events" e
        WHERE e."dedupe_key" = ${prefix} || l."rider_profile_id"::text
      )
    ORDER BY l."rider_profile_id" ASC
    LIMIT ${DISPATCH_SCAN_RIDERS}
  `;
  return rows.flatMap((row) => {
    const riderProfileId = row.riderProfileId ?? row.rider_profile_id;
    return riderProfileId ? [riderProfileId] : [];
  });
}

async function closePreviousAttempt(tx: ScanClient, search: OpenSearch, now: Date): Promise<void> {
  const prefix = `opportunity:${search.id}:${search.searchStartedAt.toISOString()}:%`;
  await tx.$executeRaw`
    UPDATE "v2_outbox_events"
    SET "status" = 'FAILED'::"v2_outbox_status",
        "last_failure" = 'not_available',
        "failed_at" = ${now},
        "next_attempt_at" = NULL,
        "claimed_at" = NULL,
        "claim_token" = NULL
    WHERE "delivery_id" = CAST(${search.id} AS uuid)
      AND "status" = 'PENDING'::"v2_outbox_status"
      AND "event_type" = 'RIDER_OPPORTUNITY'::"v2_outbox_event_type"
      AND "claimed_at" IS NULL
      AND "rider_profile_id" IS NOT NULL
      AND "dedupe_key" NOT LIKE ${prefix}
  `;
}

async function closeUnusableOpportunities(tx: ScanClient, now: Date): Promise<void> {
  const searchDeadline = new Date(now.getTime() - V2_SEARCH_WINDOW_MS);
  await tx.$executeRaw`
    UPDATE "v2_outbox_events" e
    SET "status" = 'FAILED'::"v2_outbox_status",
        "last_failure" = 'not_available',
        "failed_at" = ${now},
        "next_attempt_at" = NULL,
        "claimed_at" = NULL,
        "claim_token" = NULL
    WHERE e."status" = 'PENDING'::"v2_outbox_status"
      AND e."event_type" = 'RIDER_OPPORTUNITY'::"v2_outbox_event_type"
      AND e."claimed_at" IS NULL
      AND (
        e."rider_profile_id" IS NULL
        OR NOT EXISTS (
          SELECT 1
          FROM "deliveries" d
          WHERE d."id" = e."delivery_id"
            AND d."status" = 'CREATED'::"delivery_status"
            AND d."search_generation" = 0
            AND d."service_class" IS NOT NULL
            AND d."search_started_at" IS NOT NULL
            AND (d."deliver_by" IS NULL OR d."deliver_by" > ${now})
            AND (
              (d."offer_response_expires_at" IS NOT NULL AND d."offer_response_expires_at" > ${now})
              OR (d."offer_response_expires_at" IS NULL AND d."search_started_at" > ${searchDeadline})
            )
            AND NOT EXISTS (
              SELECT 1
              FROM "delivery_assignments" a
              WHERE a."delivery_id" = d."id"
                AND a."status" = 'ACCEPTED'::"assignment_status"
            )
        )
      )
  `;
}
