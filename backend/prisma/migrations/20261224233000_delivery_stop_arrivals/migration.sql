-- Persist a server-verified pickup or drop-off arrival for one assignment.
-- Confirmation may reuse this row after the rider leaves the stop.
-- Do not reuse a row across assignments, riders, deliveries, or stages.

CREATE TYPE "delivery_stop_stage" AS ENUM ('PICKUP', 'DROPOFF');

CREATE TABLE "delivery_stop_arrivals" (
    "id" UUID NOT NULL,
    "rider_profile_id" UUID NOT NULL,
    "assignment_id" UUID NOT NULL,
    "delivery_id" UUID NOT NULL,
    "stage" "delivery_stop_stage" NOT NULL,
    "latitude" DECIMAL(10,7) NOT NULL,
    "longitude" DECIMAL(10,7) NOT NULL,
    "accuracy_metres" DOUBLE PRECISION,
    "captured_at" TIMESTAMPTZ(6) NOT NULL,
    "stop_latitude" DECIMAL(10,7) NOT NULL,
    "stop_longitude" DECIMAL(10,7) NOT NULL,
    "verified_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "delivery_stop_arrivals_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "delivery_stop_arrivals_assignment_id_stage_key"
    ON "delivery_stop_arrivals"("assignment_id", "stage");

CREATE INDEX "delivery_stop_arrivals_rider_profile_id_delivery_id_idx"
    ON "delivery_stop_arrivals"("rider_profile_id", "delivery_id");

ALTER TABLE "delivery_stop_arrivals"
    ADD CONSTRAINT "delivery_stop_arrivals_rider_profile_id_fkey"
    FOREIGN KEY ("rider_profile_id") REFERENCES "rider_profiles"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "delivery_stop_arrivals"
    ADD CONSTRAINT "delivery_stop_arrivals_assignment_id_fkey"
    FOREIGN KEY ("assignment_id") REFERENCES "delivery_assignments"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "delivery_stop_arrivals"
    ADD CONSTRAINT "delivery_stop_arrivals_delivery_id_fkey"
    FOREIGN KEY ("delivery_id") REFERENCES "deliveries"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "delivery_stop_arrivals"
    ADD CONSTRAINT "delivery_stop_arrivals_coordinate_chk"
    CHECK (
        "latitude" >= -90 AND "latitude" <= 90
        AND "longitude" >= -180 AND "longitude" <= 180
        AND "stop_latitude" >= -90 AND "stop_latitude" <= 90
        AND "stop_longitude" >= -180 AND "stop_longitude" <= 180
    );
