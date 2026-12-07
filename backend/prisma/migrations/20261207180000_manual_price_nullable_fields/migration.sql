-- Manual-price bookings store no fabricated distance or tariff.
-- Existing values stay as they were, including a measured distance of zero.

ALTER TYPE "coordinate_source" ADD VALUE IF NOT EXISTS 'CUSTOMER_ENTERED';

ALTER TABLE "deliveries" ALTER COLUMN "distance_meters" DROP NOT NULL;
ALTER TABLE "deliveries" ALTER COLUMN "suggested_price" DROP NOT NULL;
ALTER TABLE "deliveries" ALTER COLUMN "pricing_version" DROP NOT NULL;

ALTER TABLE "deliveries" DROP CONSTRAINT "deliveries_distance_meters_nonnegative_chk";
ALTER TABLE "deliveries" ADD CONSTRAINT "deliveries_distance_meters_nonnegative_chk"
  CHECK ("distance_meters" IS NULL OR "distance_meters" >= 0);

ALTER TABLE "deliveries"
  ADD COLUMN "dispatch_latitude" DECIMAL(10,7),
  ADD COLUMN "dispatch_longitude" DECIMAL(10,7),
  ADD COLUMN "dispatch_area_label" VARCHAR(120);

ALTER TABLE "deliveries" ADD CONSTRAINT "deliveries_pickup_coordinate_pair_chk"
  CHECK (("pickup_latitude" IS NULL) = ("pickup_longitude" IS NULL));
ALTER TABLE "deliveries" ADD CONSTRAINT "deliveries_dropoff_coordinate_pair_chk"
  CHECK (("dropoff_latitude" IS NULL) = ("dropoff_longitude" IS NULL));
ALTER TABLE "deliveries" ADD CONSTRAINT "deliveries_dispatch_coordinate_pair_chk"
  CHECK (("dispatch_latitude" IS NULL) = ("dispatch_longitude" IS NULL));
ALTER TABLE "deliveries" ADD CONSTRAINT "deliveries_dispatch_area_chk"
  CHECK (
    ("dispatch_latitude" IS NULL AND "dispatch_longitude" IS NULL AND "dispatch_area_label" IS NULL)
    OR (
      "dispatch_latitude" IS NOT NULL
      AND "dispatch_longitude" IS NOT NULL
      AND "dispatch_latitude" >= -90 AND "dispatch_latitude" <= 90
      AND "dispatch_longitude" >= -180 AND "dispatch_longitude" <= 180
      AND "dispatch_area_label" IS NOT NULL
      AND char_length(btrim("dispatch_area_label")) BETWEEN 1 AND 120
    )
  );
ALTER TABLE "deliveries" ADD CONSTRAINT "deliveries_dispatch_not_exact_pickup_chk"
  CHECK ("pickup_latitude" IS NULL OR "dispatch_latitude" IS NULL);
ALTER TABLE "deliveries" ADD CONSTRAINT "deliveries_search_point_chk"
  CHECK (
    "search_started_at" IS NULL
    OR ("pickup_latitude" IS NOT NULL AND "pickup_longitude" IS NOT NULL)
    OR ("dispatch_latitude" IS NOT NULL AND "dispatch_longitude" IS NOT NULL AND "dispatch_area_label" IS NOT NULL)
  );
