-- Existing installs stay unable to receive unresolved-address requests.
ALTER TABLE "rider_push_devices"
    ADD COLUMN "manual_price" BOOLEAN NOT NULL DEFAULT false;
