-- Durable customer booking attempts. The fence token is replaced when an
-- attempt is abandoned or reclaimed, so an expired worker cannot commit.

CREATE TYPE "booking_attempt_state" AS ENUM ('IN_PROGRESS', 'COMPLETED', 'FAILED', 'ABANDONED');

CREATE TABLE "booking_attempts" (
    "id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "idempotency_key" VARCHAR(200) NOT NULL,
    "payload_hash" CHAR(64) NOT NULL,
    "state" "booking_attempt_state" NOT NULL,
    "delivery_id" UUID,
    "fence_token" UUID NOT NULL,
    "lease_expires_at" TIMESTAMPTZ(6) NOT NULL,
    "failure_message" VARCHAR(200),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "booking_attempts_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "booking_attempts_customer_key_uq" ON "booking_attempts"("customer_id", "idempotency_key");
CREATE UNIQUE INDEX "booking_attempts_delivery_id_key" ON "booking_attempts"("delivery_id");
CREATE INDEX "booking_attempts_state_lease_expires_at_idx" ON "booking_attempts"("state", "lease_expires_at");

ALTER TABLE "booking_attempts" ADD CONSTRAINT "booking_attempts_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customer_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "booking_attempts" ADD CONSTRAINT "booking_attempts_delivery_id_fkey" FOREIGN KEY ("delivery_id") REFERENCES "deliveries"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "booking_attempts" ADD CONSTRAINT "booking_attempts_completion_chk" CHECK (
    ("state" = 'COMPLETED' AND "delivery_id" IS NOT NULL)
    OR ("state" <> 'COMPLETED' AND "delivery_id" IS NULL)
);

CREATE FUNCTION "booking_attempts_guard"() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    IF NEW."customer_id" IS DISTINCT FROM OLD."customer_id"
        OR NEW."idempotency_key" IS DISTINCT FROM OLD."idempotency_key"
        OR NEW."payload_hash" IS DISTINCT FROM OLD."payload_hash" THEN
        RAISE EXCEPTION 'booking attempt identity is immutable';
    END IF;
    IF OLD."state" <> 'IN_PROGRESS' AND (
        NEW."state" IS DISTINCT FROM OLD."state"
        OR NEW."delivery_id" IS DISTINCT FROM OLD."delivery_id"
        OR NEW."fence_token" IS DISTINCT FROM OLD."fence_token"
    ) THEN
        RAISE EXCEPTION 'booking attempt is terminal';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER "booking_attempts_guard" BEFORE UPDATE ON "booking_attempts"
FOR EACH ROW EXECUTE FUNCTION "booking_attempts_guard"();

-- A previous backend does not read booking attempts. Once this migration is
-- applied, it still cannot insert a delivery for a key that a new worker owns,
-- has failed, or has abandoned. The new worker sets the fence for its own insert.
CREATE FUNCTION "booking_attempts_guard_delivery"() RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
    attempt_state "booking_attempt_state";
    attempt_fence uuid;
    worker_fence text;
BEGIN
    IF NEW."create_idempotency_key" IS NULL THEN
        RETURN NEW;
    END IF;
    SELECT "state", "fence_token" INTO attempt_state, attempt_fence
    FROM "booking_attempts"
    WHERE "customer_id" = NEW."customer_id"
      AND "idempotency_key" = NEW."create_idempotency_key";
    IF NOT FOUND THEN
        RETURN NEW;
    END IF;
    worker_fence := NULLIF(current_setting('riders.booking_fence', true), '');
    IF attempt_state = 'IN_PROGRESS'
        AND worker_fence IS NOT NULL
        AND worker_fence::uuid = attempt_fence THEN
        RETURN NEW;
    END IF;
    RAISE EXCEPTION 'booking attempt was abandoned';
END;
$$;

CREATE TRIGGER "booking_attempts_guard_delivery" BEFORE INSERT ON "deliveries"
FOR EACH ROW EXECUTE FUNCTION "booking_attempts_guard_delivery"();

-- Existing deliveries already committed with an idempotency key are completed
-- attempts. A later status read can also see a key that this backfill missed.
INSERT INTO "booking_attempts" (
    "id", "customer_id", "idempotency_key", "payload_hash", "state", "delivery_id",
    "fence_token", "lease_expires_at", "created_at", "updated_at"
)
SELECT
    gen_random_uuid(),
    "customer_id",
    "create_idempotency_key",
    "create_payload_hash",
    'COMPLETED',
    "id",
    gen_random_uuid(),
    "created_at",
    "created_at",
    "created_at"
FROM "deliveries"
WHERE "create_idempotency_key" IS NOT NULL
  AND "create_payload_hash" IS NOT NULL;
