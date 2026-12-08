-- Preserve search history and confirmed labels when expired coordinates are removed.
ALTER TABLE "deliveries"
  ADD COLUMN "pickup_location_cleared_at" TIMESTAMPTZ(6),
  ADD COLUMN "dispatch_area_refresh_attempted_at" TIMESTAMPTZ(6),
  ADD COLUMN "dropoff_area_refresh_attempted_at" TIMESTAMPTZ(6),
  DROP CONSTRAINT "deliveries_dispatch_area_chk",
  DROP CONSTRAINT "deliveries_dispatch_area_provenance_chk",
  DROP CONSTRAINT "deliveries_dropoff_area_chk",
  DROP CONSTRAINT "deliveries_search_point_chk",
  ADD CONSTRAINT "deliveries_pickup_location_cleared_chk"
    CHECK ("pickup_location_cleared_at" IS NULL OR ("pickup_latitude" IS NULL AND "dispatch_latitude" IS NULL)),
  ADD CONSTRAINT "deliveries_dispatch_area_chk"
    CHECK (
      ("dispatch_latitude" IS NULL AND "dispatch_area_label" IS NULL)
      OR (
        "dispatch_area_label" IS NOT NULL AND char_length(btrim("dispatch_area_label")) BETWEEN 1 AND 120
        AND (
          ("dispatch_latitude" IS NOT NULL AND "dispatch_latitude" BETWEEN -90 AND 90
            AND "dispatch_longitude" BETWEEN -180 AND 180)
          OR ("dispatch_latitude" IS NULL AND "pickup_location_cleared_at" IS NOT NULL)
        )
      )
    ),
  ADD CONSTRAINT "deliveries_dispatch_area_provenance_chk"
    CHECK (
      ("dispatch_area_place_id" IS NULL AND "dispatch_area_retrieved_at" IS NULL)
      OR (
        "dispatch_area_label" IS NOT NULL
        AND "dispatch_area_place_id" IS NOT NULL
        AND char_length(btrim("dispatch_area_place_id")) BETWEEN 8 AND 255
        AND "dispatch_area_retrieved_at" IS NOT NULL
      )
    ),
  ADD CONSTRAINT "deliveries_dropoff_area_chk"
    CHECK (
      ("dropoff_area_latitude" IS NULL AND "dropoff_area_longitude" IS NULL
        AND "dropoff_area_label" IS NULL AND "dropoff_area_place_id" IS NULL AND "dropoff_area_retrieved_at" IS NULL)
      OR (
        "dropoff_coordinate_source" = 'CUSTOMER_ENTERED'
        AND "dropoff_latitude" IS NULL AND "dropoff_longitude" IS NULL
        AND "dropoff_area_label" IS NOT NULL AND char_length(btrim("dropoff_area_label")) BETWEEN 1 AND 120
        AND "dropoff_area_place_id" IS NOT NULL AND char_length(btrim("dropoff_area_place_id")) BETWEEN 8 AND 255
        AND "dropoff_area_retrieved_at" IS NOT NULL
        AND (
          ("dropoff_area_latitude" IS NULL AND "dropoff_area_longitude" IS NULL)
          OR ("dropoff_area_latitude" IS NOT NULL AND "dropoff_area_latitude" BETWEEN -90 AND 90
            AND "dropoff_area_longitude" IS NOT NULL AND "dropoff_area_longitude" BETWEEN -180 AND 180)
        )
      )
    ),
  ADD CONSTRAINT "deliveries_search_point_chk"
    CHECK ("search_started_at" IS NULL OR "pickup_latitude" IS NOT NULL OR "dispatch_latitude" IS NOT NULL
      OR "pickup_location_cleared_at" IS NOT NULL);
