-- Disposable-database constraints for V2 completion capture.

ALTER TABLE "delivery_assignments"
    ADD CONSTRAINT "delivery_assignments_v2_commission_snapshot_chk"
    CHECK (
        (
            "accepted_bid_amount" IS NULL
            AND "accepted_commission_basis_points" IS NULL
            AND "accepted_v2_commission_rate_version" IS NULL
            AND "accepted_commission_amount" IS NULL
        )
        OR (
            "accepted_bid_amount" IS NOT NULL
            AND "accepted_commission_basis_points" IS NOT NULL
            AND "accepted_v2_commission_rate_version" IS NOT NULL
            AND "accepted_commission_amount" IS NOT NULL
            AND "accepted_bid_amount" >= 0
            AND "accepted_commission_amount" >= 0
            AND "accepted_commission_amount" <= "accepted_bid_amount"
            AND "accepted_commission_basis_points" BETWEEN 0 AND 10000
            AND "accepted_v2_commission_rate_version" >= 1
            AND (
                (("accepted_bid_amount" * 100)::bigint * "accepted_commission_basis_points" + 5000) / 10000
            ) = ("accepted_commission_amount" * 100)::bigint
        )
    );

CREATE FUNCTION "delivery_assignments_v2_commission_snapshot_guard"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    IF OLD."accepted_bid_amount" IS NOT NULL AND (
        NEW."accepted_bid_amount" IS DISTINCT FROM OLD."accepted_bid_amount"
        OR NEW."accepted_commission_basis_points" IS DISTINCT FROM OLD."accepted_commission_basis_points"
        OR NEW."accepted_v2_commission_rate_version" IS DISTINCT FROM OLD."accepted_v2_commission_rate_version"
        OR NEW."accepted_commission_amount" IS DISTINCT FROM OLD."accepted_commission_amount"
    ) THEN
        RAISE EXCEPTION 'V2 commission snapshot is immutable';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER "delivery_assignments_v2_commission_snapshot_immutable"
BEFORE UPDATE ON "delivery_assignments"
FOR EACH ROW
EXECUTE FUNCTION "delivery_assignments_v2_commission_snapshot_guard"();

ALTER TABLE "delivery_assignments"
    ADD CONSTRAINT "delivery_assignments_accepted_fee_chk"
    CHECK (
        (
            "status" IN ('OFFERED', 'REJECTED', 'EXPIRED', 'CANCELLED')
            AND "accepted_platform_fee" IS NULL
            AND "accepted_fee_config_version" IS NULL
            AND "accepted_bid_amount" IS NULL
        )
        OR (
            "status" IN ('ACCEPTED', 'RELEASED', 'COMPLETED', 'FAILED')
            AND (
                (
                    "accepted_platform_fee" IS NOT NULL
                    AND "accepted_platform_fee" >= 0
                    AND "accepted_fee_config_version" IS NOT NULL
                    AND "accepted_fee_config_version" >= 1
                )
                OR "accepted_bid_amount" IS NOT NULL
            )
        )
    );

ALTER TABLE "delivery_assignments"
    ADD CONSTRAINT "delivery_assignments_motorcycle_chk"
    CHECK (
        (
            "status" IN ('OFFERED', 'REJECTED', 'EXPIRED', 'CANCELLED')
            AND "motorcycle_id" IS NULL
        )
        OR (
            "status" IN ('ACCEPTED', 'RELEASED', 'COMPLETED', 'FAILED')
            AND "motorcycle_id" IS NOT NULL
        )
    );

ALTER TABLE "delivery_assignments"
    ADD CONSTRAINT "delivery_assignments_motorcycle_owner_fkey"
    FOREIGN KEY ("motorcycle_id", "rider_profile_id")
    REFERENCES "motorcycles" ("id", "rider_profile_id")
    ON DELETE RESTRICT
    ON UPDATE CASCADE;

CREATE UNIQUE INDEX "delivery_assignments_one_accepted_per_rider_idx"
    ON "delivery_assignments" ("rider_profile_id")
    WHERE "status" = 'ACCEPTED';

CREATE UNIQUE INDEX "wallet_fee_reservations_one_open_per_delivery_idx"
    ON "wallet_fee_reservations" ("delivery_id")
    WHERE "status" = 'OPEN' AND "delivery_id" IS NOT NULL;

ALTER TABLE "wallet_fee_reservations"
    ADD CONSTRAINT "wallet_fee_reservations_status_chk"
    CHECK (
        "amount" > 0
        AND "currency" = 'USD'
        AND "config_version" >= 1
        AND (
            (
                "status" = 'OPEN'
                AND "released_at" IS NULL
                AND "captured_at" IS NULL
            )
            OR (
                "status" = 'RELEASED'
                AND "released_at" IS NOT NULL
                AND "captured_at" IS NULL
            )
            OR (
                "status" = 'CAPTURED'
                AND "captured_at" IS NOT NULL
                AND "released_at" IS NULL
            )
        )
    );

ALTER TABLE "rider_wallet_entries"
    ADD CONSTRAINT "rider_wallet_entries_shape_chk"
    CHECK (
        "currency" = 'USD'
        AND "config_version" >= 1
        AND btrim("idempotency_key") <> ''
        AND "payload_hash" ~ '^[0-9a-f]{64}$'
        AND (
            ("actor_type" = 'SYSTEM' AND "actor_id" IS NULL)
            OR ("actor_type" IN ('ADMIN', 'RIDER') AND "actor_id" IS NOT NULL)
        )
        AND (
            ("entry_type" = 'PLATFORM_FEE' AND "amount" < 0 AND "wallet_payment_id" IS NULL)
            OR ("entry_type" <> 'PLATFORM_FEE')
        )
    );

CREATE FUNCTION "wallet_history_reject_mutation"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    RAISE EXCEPTION 'wallet history is append-only';
END;
$$;

CREATE TRIGGER "rider_wallet_entries_append_only"
    BEFORE UPDATE OR DELETE ON "rider_wallet_entries"
    FOR EACH ROW
    EXECUTE FUNCTION "wallet_history_reject_mutation"();

CREATE UNIQUE INDEX "v2_commission_rates_one_active_idx"
    ON "v2_commission_rates" ((true))
    WHERE "is_active" = true;

-- db push does not install SQL functions. Delivery creation calls this one.
CREATE TABLE IF NOT EXISTS route_offer_cooldowns (
  delivery_id uuid NOT NULL, customer_id uuid NOT NULL,
  pickup_lat double precision NOT NULL, pickup_lng double precision NOT NULL,
  dropoff_lat double precision NOT NULL, dropoff_lng double precision NOT NULL,
  expires_at timestamptz NOT NULL,
  PRIMARY KEY (delivery_id, expires_at)
);
CREATE INDEX IF NOT EXISTS route_offer_cooldowns_customer_expiry ON route_offer_cooldowns(customer_id, expires_at);
CREATE OR REPLACE FUNCTION route_cooldown_distance(a double precision,b double precision,c double precision,d double precision)
RETURNS double precision LANGUAGE sql IMMUTABLE STRICT AS $$
 SELECT 12742000 * asin(sqrt(least(1.0, greatest(0.0,
 sin(radians(c-a)/2)^2 + cos(radians(a))*cos(radians(c))*sin(radians(d-b)/2)^2))))
$$;
CREATE OR REPLACE FUNCTION route_cooldown_until(cid uuid, plat double precision, plng double precision, dlat double precision, dlng double precision)
RETURNS timestamptz LANGUAGE plpgsql AS $$
DECLARE deadline timestamptz;
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended(cid::text, 81271));
 DELETE FROM route_offer_cooldowns WHERE customer_id=cid AND expires_at <= clock_timestamp();
 SELECT max(expires_at) INTO deadline FROM route_offer_cooldowns
 WHERE customer_id=cid AND expires_at > clock_timestamp()
 AND route_cooldown_distance(pickup_lat,pickup_lng,plat,plng)<=100
 AND route_cooldown_distance(dropoff_lat,dropoff_lng,dlat,dlng)<=100;
 SELECT greatest(deadline, max(offer_response_expires_at + interval '5 minutes')) INTO deadline FROM deliveries
 WHERE customer_id=cid AND status='CREATED' AND offer_response_expires_at <= clock_timestamp() AND offer_response_expires_at + interval '5 minutes' > clock_timestamp()
 AND route_cooldown_distance(pickup_latitude::double precision,pickup_longitude::double precision,plat,plng)<=100
 AND route_cooldown_distance(dropoff_latitude::double precision,dropoff_longitude::double precision,dlat,dlng)<=100;
 RETURN deadline;
END $$;
