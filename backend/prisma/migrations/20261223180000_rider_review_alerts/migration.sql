-- Durable admin review emails. The unique dedupe key keeps one row per
-- review cycle. Claim, retry, and failure columns follow the existing outbox.

CREATE TYPE "rider_review_alert_kind" AS ENUM ('INITIAL', 'RESUBMISSION');
CREATE TYPE "rider_review_alert_status" AS ENUM ('PENDING', 'SENT', 'FAILED');

CREATE TABLE "rider_review_alerts" (
    "id" UUID NOT NULL,
    "rider_profile_id" UUID NOT NULL,
    "kind" "rider_review_alert_kind" NOT NULL,
    "status" "rider_review_alert_status" NOT NULL DEFAULT 'PENDING',
    "dedupe_key" VARCHAR(160) NOT NULL,
    "fingerprint" CHAR(64) NOT NULL,
    "superseded_at" TIMESTAMPTZ(6),
    "attempt_count" INTEGER NOT NULL DEFAULT 0,
    "claimed_at" TIMESTAMPTZ(6),
    "claim_token" UUID,
    "next_attempt_at" TIMESTAMPTZ(6),
    "last_failure" VARCHAR(40),
    "last_attempt_at" TIMESTAMPTZ(6),
    "failed_at" TIMESTAMPTZ(6),
    "sent_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "rider_review_alerts_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "rider_review_alerts_attempt_count_chk" CHECK ("attempt_count" >= 0)
);

CREATE UNIQUE INDEX "rider_review_alerts_dedupe_key_key"
    ON "rider_review_alerts"("dedupe_key");

CREATE INDEX "rider_review_alerts_status_created_at_idx"
    ON "rider_review_alerts"("status", "created_at");

CREATE INDEX "rider_review_alerts_rider_profile_id_created_at_idx"
    ON "rider_review_alerts"("rider_profile_id", "created_at");

ALTER TABLE "rider_review_alerts"
    ADD CONSTRAINT "rider_review_alerts_rider_profile_id_fkey"
    FOREIGN KEY ("rider_profile_id") REFERENCES "rider_profiles"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;
