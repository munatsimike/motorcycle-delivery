-- Estimated quotes and confirmed areas are separate from exact delivery points.
ALTER TABLE "deliveries"
  ADD COLUMN "estimated_distance_meters" INTEGER,
  ADD COLUMN "estimated_suggested_price" DECIMAL(12,2),
  ADD COLUMN "estimated_pricing_version" INTEGER,
  ADD COLUMN "dispatch_area_place_id" VARCHAR(255),
  ADD COLUMN "dispatch_area_retrieved_at" TIMESTAMPTZ(6),
  ADD COLUMN "dropoff_area_latitude" DECIMAL(10,7),
  ADD COLUMN "dropoff_area_longitude" DECIMAL(10,7),
  ADD COLUMN "dropoff_area_label" VARCHAR(120),
  ADD COLUMN "dropoff_area_place_id" VARCHAR(255),
  ADD COLUMN "dropoff_area_retrieved_at" TIMESTAMPTZ(6),
  ADD CONSTRAINT "deliveries_estimate_snapshot_chk"
    CHECK (
      ("estimated_distance_meters" IS NULL AND "estimated_suggested_price" IS NULL AND "estimated_pricing_version" IS NULL)
      OR (
        "estimated_distance_meters" IS NOT NULL AND "estimated_distance_meters" > 0
        AND "estimated_suggested_price" IS NOT NULL AND "estimated_suggested_price" >= 0
        AND "estimated_suggested_price" <> 'NaN'::numeric
        AND "estimated_pricing_version" IS NOT NULL AND "estimated_pricing_version" >= 1
        AND "distance_meters" IS NULL AND "suggested_price" IS NULL AND "pricing_version" IS NULL
        AND ("pickup_coordinate_source" = 'CUSTOMER_ENTERED' OR "dropoff_coordinate_source" = 'CUSTOMER_ENTERED')
      )
    ),
  ADD CONSTRAINT "deliveries_dispatch_area_provenance_chk"
    CHECK (
      ("dispatch_area_place_id" IS NULL AND "dispatch_area_retrieved_at" IS NULL)
      OR (
        "dispatch_latitude" IS NOT NULL
        AND "dispatch_area_place_id" IS NOT NULL
        AND char_length(btrim("dispatch_area_place_id")) BETWEEN 8 AND 255
        AND "dispatch_area_retrieved_at" IS NOT NULL
      )
    ),
  ADD CONSTRAINT "deliveries_dropoff_area_chk"
    CHECK (
      (
        "dropoff_area_latitude" IS NULL AND "dropoff_area_longitude" IS NULL
        AND "dropoff_area_label" IS NULL AND "dropoff_area_place_id" IS NULL
        AND "dropoff_area_retrieved_at" IS NULL
      )
      OR (
        "dropoff_coordinate_source" = 'CUSTOMER_ENTERED'
        AND "dropoff_latitude" IS NULL AND "dropoff_longitude" IS NULL
        AND "dropoff_area_latitude" IS NOT NULL AND "dropoff_area_latitude" BETWEEN -90 AND 90
        AND "dropoff_area_longitude" IS NOT NULL AND "dropoff_area_longitude" BETWEEN -180 AND 180
        AND "dropoff_area_label" IS NOT NULL AND char_length(btrim("dropoff_area_label")) BETWEEN 1 AND 120
        AND "dropoff_area_place_id" IS NOT NULL AND char_length(btrim("dropoff_area_place_id")) BETWEEN 8 AND 255
        AND "dropoff_area_retrieved_at" IS NOT NULL
      )
    );
