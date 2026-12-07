-- CUSTOMER_ENTERED is text only. UNREVIEWED stays a provenance gap for an existing point.

ALTER TABLE "deliveries" DROP CONSTRAINT "deliveries_pickup_coordinate_provenance_chk";
ALTER TABLE "deliveries" ADD CONSTRAINT "deliveries_pickup_coordinate_provenance_chk"
  CHECK (
    (
      "pickup_coordinate_source" = 'GOOGLE_PLACES'
      AND "pickup_place_id" IS NOT NULL
      AND char_length("pickup_place_id") BETWEEN 8 AND 255
      AND "pickup_coordinate_retrieved_at" IS NOT NULL
      AND ("pickup_latitude" IS NULL) = ("pickup_longitude" IS NULL)
    )
    OR (
      "pickup_coordinate_source" = 'DEVICE_GEOCODER'
      AND "pickup_place_id" IS NULL
      AND "pickup_coordinate_retrieved_at" IS NOT NULL
      AND "pickup_latitude" IS NOT NULL
      AND "pickup_longitude" IS NOT NULL
    )
    OR (
      "pickup_coordinate_source" = 'UNREVIEWED'
      AND "pickup_place_id" IS NULL
      AND "pickup_coordinate_retrieved_at" IS NULL
      AND ("pickup_latitude" IS NULL) = ("pickup_longitude" IS NULL)
    )
    OR (
      "pickup_coordinate_source" = 'CUSTOMER_ENTERED'
      AND "pickup_place_id" IS NULL
      AND "pickup_coordinate_retrieved_at" IS NULL
      AND "pickup_latitude" IS NULL
      AND "pickup_longitude" IS NULL
    )
  );

ALTER TABLE "deliveries" DROP CONSTRAINT "deliveries_dropoff_coordinate_provenance_chk";
ALTER TABLE "deliveries" ADD CONSTRAINT "deliveries_dropoff_coordinate_provenance_chk"
  CHECK (
    (
      "dropoff_coordinate_source" = 'GOOGLE_PLACES'
      AND "dropoff_place_id" IS NOT NULL
      AND char_length("dropoff_place_id") BETWEEN 8 AND 255
      AND "dropoff_coordinate_retrieved_at" IS NOT NULL
      AND ("dropoff_latitude" IS NULL) = ("dropoff_longitude" IS NULL)
    )
    OR (
      "dropoff_coordinate_source" = 'DEVICE_GEOCODER'
      AND "dropoff_place_id" IS NULL
      AND "dropoff_coordinate_retrieved_at" IS NOT NULL
      AND "dropoff_latitude" IS NOT NULL
      AND "dropoff_longitude" IS NOT NULL
    )
    OR (
      "dropoff_coordinate_source" = 'UNREVIEWED'
      AND "dropoff_place_id" IS NULL
      AND "dropoff_coordinate_retrieved_at" IS NULL
      AND ("dropoff_latitude" IS NULL) = ("dropoff_longitude" IS NULL)
    )
    OR (
      "dropoff_coordinate_source" = 'CUSTOMER_ENTERED'
      AND "dropoff_place_id" IS NULL
      AND "dropoff_coordinate_retrieved_at" IS NULL
      AND "dropoff_latitude" IS NULL
      AND "dropoff_longitude" IS NULL
    )
  );

ALTER TABLE "route_offer_cooldowns"
  ALTER COLUMN "pickup_lat" DROP NOT NULL,
  ALTER COLUMN "pickup_lng" DROP NOT NULL,
  ALTER COLUMN "dropoff_lat" DROP NOT NULL,
  ALTER COLUMN "dropoff_lng" DROP NOT NULL,
  ADD COLUMN "pickup_address" TEXT,
  ADD COLUMN "dropoff_address" TEXT;

ALTER TABLE "route_offer_cooldowns" ADD CONSTRAINT "route_offer_cooldowns_pickup_pair_chk"
  CHECK (("pickup_lat" IS NULL) = ("pickup_lng" IS NULL));
ALTER TABLE "route_offer_cooldowns" ADD CONSTRAINT "route_offer_cooldowns_dropoff_pair_chk"
  CHECK (("dropoff_lat" IS NULL) = ("dropoff_lng" IS NULL));

UPDATE "route_offer_cooldowns" AS cooldown
SET "pickup_address" = delivery."pickup_address",
    "dropoff_address" = delivery."dropoff_address"
FROM "deliveries" AS delivery
WHERE delivery."id" = cooldown."delivery_id"
  AND cooldown."pickup_address" IS NULL;

CREATE FUNCTION route_address_key(value text)
RETURNS text
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT NULLIF(lower(regexp_replace(btrim(coalesce(value, '')), '\s+', ' ', 'g')), '')
$$;

CREATE FUNCTION route_stop_matches(
  stored_lat double precision,
  stored_lng double precision,
  stored_address text,
  next_lat double precision,
  next_lng double precision,
  next_address text
) RETURNS boolean
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT CASE
    WHEN stored_lat IS NOT NULL AND stored_lng IS NOT NULL
     AND next_lat IS NOT NULL AND next_lng IS NOT NULL
    THEN route_cooldown_distance(stored_lat, stored_lng, next_lat, next_lng) <= 100
    ELSE route_address_key(stored_address) IS NOT NULL
     AND route_address_key(stored_address) = route_address_key(next_address)
  END
$$;

-- Combined duplicate check. A stop that has coordinates on both sides still
-- matches by the existing 100 metre rule. A stop missing coordinates matches
-- only the normalized address, so two null points are not the same place.
CREATE FUNCTION route_booking_cooldown_until(
  cid uuid,
  plat double precision,
  plng double precision,
  dlat double precision,
  dlng double precision,
  p_pickup_address text,
  p_dropoff_address text
) RETURNS timestamptz
LANGUAGE plpgsql
AS $$
DECLARE deadline timestamptz;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(cid::text, 81271));
  DELETE FROM route_offer_cooldowns WHERE customer_id = cid AND expires_at <= clock_timestamp();
  SELECT max(cooldown.expires_at) INTO deadline
  FROM route_offer_cooldowns cooldown
  WHERE cooldown.customer_id = cid
    AND cooldown.expires_at > clock_timestamp()
    AND route_stop_matches(cooldown.pickup_lat, cooldown.pickup_lng, cooldown.pickup_address, plat, plng, p_pickup_address)
    AND route_stop_matches(cooldown.dropoff_lat, cooldown.dropoff_lng, cooldown.dropoff_address, dlat, dlng, p_dropoff_address);
  SELECT greatest(deadline, max(delivery.offer_response_expires_at + interval '5 minutes')) INTO deadline
  FROM deliveries delivery
  WHERE delivery.customer_id = cid
    AND delivery.status = 'CREATED'
    AND delivery.offer_response_expires_at <= clock_timestamp()
    AND delivery.offer_response_expires_at + interval '5 minutes' > clock_timestamp()
    AND route_stop_matches(delivery.pickup_latitude::double precision, delivery.pickup_longitude::double precision, delivery.pickup_address, plat, plng, p_pickup_address)
    AND route_stop_matches(delivery.dropoff_latitude::double precision, delivery.dropoff_longitude::double precision, delivery.dropoff_address, dlat, dlng, p_dropoff_address);
  RETURN deadline;
END $$;

CREATE OR REPLACE FUNCTION route_cooldown_delivery_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE deadline timestamptz;
BEGIN
 IF TG_OP='DELETE' THEN
  IF OLD.status IN ('CREATED','NO_RIDER_FOUND') AND OLD.offer_response_expires_at <= clock_timestamp() AND OLD.offer_response_expires_at + interval '5 minutes' > clock_timestamp() AND (
    (OLD.pickup_latitude IS NOT NULL AND OLD.pickup_longitude IS NOT NULL AND OLD.dropoff_latitude IS NOT NULL AND OLD.dropoff_longitude IS NOT NULL)
    OR (route_address_key(OLD.pickup_address) IS NOT NULL AND route_address_key(OLD.dropoff_address) IS NOT NULL)
  ) THEN
   PERFORM pg_advisory_xact_lock(hashtextextended(OLD.customer_id::text,81271));
   INSERT INTO route_offer_cooldowns (delivery_id, customer_id, pickup_lat, pickup_lng, dropoff_lat, dropoff_lng, expires_at, pickup_address, dropoff_address)
   VALUES (OLD.id, OLD.customer_id, OLD.pickup_latitude, OLD.pickup_longitude, OLD.dropoff_latitude, OLD.dropoff_longitude, OLD.offer_response_expires_at + interval '5 minutes', OLD.pickup_address, OLD.dropoff_address)
   ON CONFLICT DO NOTHING;
  END IF;
  RETURN OLD;
 END IF;
 IF TG_OP='UPDATE' THEN
  IF OLD.status='CREATED' AND NEW.status IN ('NO_RIDER_FOUND','CANCELLED') AND NEW.offer_response_expires_at <= clock_timestamp() AND (
    (NEW.pickup_latitude IS NOT NULL AND NEW.pickup_longitude IS NOT NULL AND NEW.dropoff_latitude IS NOT NULL AND NEW.dropoff_longitude IS NOT NULL)
    OR (route_address_key(NEW.pickup_address) IS NOT NULL AND route_address_key(NEW.dropoff_address) IS NOT NULL)
  ) THEN
   PERFORM pg_advisory_xact_lock(hashtextextended(NEW.customer_id::text,81271));
   INSERT INTO route_offer_cooldowns (delivery_id, customer_id, pickup_lat, pickup_lng, dropoff_lat, dropoff_lng, expires_at, pickup_address, dropoff_address)
   VALUES (NEW.id, NEW.customer_id, NEW.pickup_latitude, NEW.pickup_longitude, NEW.dropoff_latitude, NEW.dropoff_longitude, NEW.offer_response_expires_at + interval '5 minutes', NEW.pickup_address, NEW.dropoff_address)
   ON CONFLICT DO NOTHING;
  END IF;
  IF OLD.status='CREATED' OR NEW.status<>'CREATED' OR OLD.status='NO_RIDER_FOUND' THEN RETURN NEW; END IF;
 END IF;
 IF NEW.status='CREATED' AND NEW.service_class IS NOT NULL THEN
  IF NEW.pickup_latitude IS NULL OR NEW.pickup_longitude IS NULL OR NEW.dropoff_latitude IS NULL OR NEW.dropoff_longitude IS NULL THEN
   deadline := route_booking_cooldown_until(NEW.customer_id, NEW.pickup_latitude::double precision, NEW.pickup_longitude::double precision, NEW.dropoff_latitude::double precision, NEW.dropoff_longitude::double precision, NEW.pickup_address, NEW.dropoff_address);
  ELSE
   deadline := route_cooldown_until(NEW.customer_id, NEW.pickup_latitude::double precision, NEW.pickup_longitude::double precision, NEW.dropoff_latitude::double precision, NEW.dropoff_longitude::double precision);
  END IF;
  IF deadline IS NOT NULL THEN RAISE EXCEPTION 'ROUTE_COOLDOWN_UNTIL %', to_char(deadline AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'); END IF;
 END IF;
 RETURN NEW;
END $$;
