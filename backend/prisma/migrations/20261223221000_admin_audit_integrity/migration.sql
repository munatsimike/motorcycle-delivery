-- Administrative audit integrity. Motorcycle decisions become append-only
-- history. Derived approval changes are recorded. Pricing, dispatch,
-- exchange-rate and commission audits reject later updates or deletes.
-- Do not store passwords, tokens, licence images, or licence numbers here.
--
-- Prisma 7.1.0 cannot represent the triggers below. Do not drop them in a
-- later generated migration.

ALTER TABLE "rider_approval_audits"
    DROP CONSTRAINT "rider_approval_audits_action_chk";

ALTER TABLE "rider_approval_audits"
    ADD CONSTRAINT "rider_approval_audits_action_chk"
    CHECK (
        (
            "action" = 'APPROVE'::"rider_approval_audit_action"
            AND "new_approval_status" = 'APPROVED'::"rider_approval_status"
            AND "previous_approval_status" IN (
                'PENDING'::"rider_approval_status",
                'SUSPENDED'::"rider_approval_status"
            )
        )
        OR (
            "action" = 'SUSPEND'::"rider_approval_audit_action"
            AND "new_approval_status" = 'SUSPENDED'::"rider_approval_status"
            AND "previous_approval_status" = 'APPROVED'::"rider_approval_status"
        )
        OR (
            "action" = 'REACTIVATE'::"rider_approval_audit_action"
            AND "previous_approval_status" = 'SUSPENDED'::"rider_approval_status"
            AND "new_approval_status" IN (
                'PENDING'::"rider_approval_status",
                'REJECTED'::"rider_approval_status"
            )
        )
        OR (
            "action" = 'STATUS_SYNC'::"rider_approval_audit_action"
            AND "previous_approval_status" <> "new_approval_status"
            AND "new_approval_status" <> 'APPROVED'::"rider_approval_status"
            AND "previous_approval_status" <> 'SUSPENDED'::"rider_approval_status"
        )
    );

CREATE TYPE "motorcycle_review_decision" AS ENUM ('VERIFY', 'REJECT', 'REVOKE');

CREATE TABLE "motorcycle_reviews" (
    "id" UUID NOT NULL,
    "motorcycle_id" UUID NOT NULL,
    "rider_profile_id" UUID NOT NULL,
    "reviewer_id" UUID NOT NULL,
    "decision" "motorcycle_review_decision" NOT NULL,
    "registration_number" VARCHAR(20) NOT NULL,
    "previous_verification_status" "motorcycle_verification_status" NOT NULL,
    "new_verification_status" "motorcycle_verification_status" NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "motorcycle_reviews_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "motorcycle_reviews_decision_chk" CHECK (
        (
            "decision" = 'VERIFY'::"motorcycle_review_decision"
            AND "previous_verification_status" = 'PENDING'::"motorcycle_verification_status"
            AND "new_verification_status" = 'VERIFIED'::"motorcycle_verification_status"
        )
        OR (
            "decision" = 'REJECT'::"motorcycle_review_decision"
            AND "previous_verification_status" = 'PENDING'::"motorcycle_verification_status"
            AND "new_verification_status" = 'REJECTED'::"motorcycle_verification_status"
        )
        OR (
            "decision" = 'REVOKE'::"motorcycle_review_decision"
            AND "previous_verification_status" = 'VERIFIED'::"motorcycle_verification_status"
            AND "new_verification_status" = 'REVOKED'::"motorcycle_verification_status"
        )
    )
);

ALTER TABLE "motorcycle_reviews"
    ADD CONSTRAINT "motorcycle_reviews_rider_profile_id_fkey"
    FOREIGN KEY ("rider_profile_id") REFERENCES "rider_profiles"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "motorcycle_reviews"
    ADD CONSTRAINT "motorcycle_reviews_reviewer_id_fkey"
    FOREIGN KEY ("reviewer_id") REFERENCES "users"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE INDEX "motorcycle_reviews_rider_profile_id_created_at_idx"
    ON "motorcycle_reviews"("rider_profile_id", "created_at");

CREATE INDEX "motorcycle_reviews_motorcycle_id_idx"
    ON "motorcycle_reviews"("motorcycle_id");

CREATE INDEX "motorcycle_reviews_reviewer_id_idx"
    ON "motorcycle_reviews"("reviewer_id");

CREATE FUNCTION "motorcycle_reviews_reject_mutation"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    RAISE EXCEPTION 'motorcycle reviews are append-only';
END;
$$;

CREATE TRIGGER "motorcycle_reviews_append_only"
    BEFORE UPDATE OR DELETE ON "motorcycle_reviews"
    FOR EACH ROW
    EXECUTE FUNCTION "motorcycle_reviews_reject_mutation"();

INSERT INTO "motorcycle_reviews" (
    "id",
    "motorcycle_id",
    "rider_profile_id",
    "reviewer_id",
    "decision",
    "registration_number",
    "previous_verification_status",
    "new_verification_status",
    "created_at"
)
SELECT
    gen_random_uuid(),
    "id",
    "rider_profile_id",
    "verified_by_id",
    'VERIFY'::"motorcycle_review_decision",
    "registration_number",
    'PENDING'::"motorcycle_verification_status",
    'VERIFIED'::"motorcycle_verification_status",
    "verified_at"
FROM "motorcycles"
WHERE "verified_at" IS NOT NULL
  AND "verified_by_id" IS NOT NULL;

INSERT INTO "motorcycle_reviews" (
    "id",
    "motorcycle_id",
    "rider_profile_id",
    "reviewer_id",
    "decision",
    "registration_number",
    "previous_verification_status",
    "new_verification_status",
    "created_at"
)
SELECT
    gen_random_uuid(),
    "id",
    "rider_profile_id",
    "rejected_by_id",
    'REJECT'::"motorcycle_review_decision",
    "registration_number",
    'PENDING'::"motorcycle_verification_status",
    'REJECTED'::"motorcycle_verification_status",
    "rejected_at"
FROM "motorcycles"
WHERE "rejected_at" IS NOT NULL
  AND "rejected_by_id" IS NOT NULL;

INSERT INTO "motorcycle_reviews" (
    "id",
    "motorcycle_id",
    "rider_profile_id",
    "reviewer_id",
    "decision",
    "registration_number",
    "previous_verification_status",
    "new_verification_status",
    "created_at"
)
SELECT
    gen_random_uuid(),
    "id",
    "rider_profile_id",
    "revoked_by_id",
    'REVOKE'::"motorcycle_review_decision",
    "registration_number",
    'VERIFIED'::"motorcycle_verification_status",
    'REVOKED'::"motorcycle_verification_status",
    "revoked_at"
FROM "motorcycles"
WHERE "revoked_at" IS NOT NULL
  AND "revoked_by_id" IS NOT NULL;

CREATE FUNCTION "pricing_config_audits_reject_mutation"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    RAISE EXCEPTION 'pricing configuration audits are append-only';
END;
$$;

CREATE TRIGGER "pricing_config_audits_append_only"
    BEFORE UPDATE OR DELETE ON "pricing_config_audits"
    FOR EACH ROW
    EXECUTE FUNCTION "pricing_config_audits_reject_mutation"();

CREATE FUNCTION "dispatch_config_audits_reject_mutation"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    RAISE EXCEPTION 'dispatch configuration audits are append-only';
END;
$$;

CREATE TRIGGER "dispatch_config_audits_append_only"
    BEFORE UPDATE OR DELETE ON "dispatch_config_audits"
    FOR EACH ROW
    EXECUTE FUNCTION "dispatch_config_audits_reject_mutation"();

CREATE FUNCTION "exchange_rate_audits_reject_mutation"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    RAISE EXCEPTION 'exchange rate audits are append-only';
END;
$$;

CREATE TRIGGER "exchange_rate_audits_append_only"
    BEFORE UPDATE OR DELETE ON "exchange_rate_audits"
    FOR EACH ROW
    EXECUTE FUNCTION "exchange_rate_audits_reject_mutation"();

CREATE FUNCTION "v2_commission_rate_audits_reject_mutation"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    RAISE EXCEPTION 'commission rate audits are append-only';
END;
$$;

CREATE TRIGGER "v2_commission_rate_audits_append_only"
    BEFORE UPDATE OR DELETE ON "v2_commission_rate_audits"
    FOR EACH ROW
    EXECUTE FUNCTION "v2_commission_rate_audits_reject_mutation"();
