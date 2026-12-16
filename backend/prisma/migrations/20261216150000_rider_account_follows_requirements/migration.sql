-- Account approval follows the driving licence and motorcycle results.
-- Suspension is an independent hold and is left unchanged.
-- This migration does not award the welcome bonus.

UPDATE "rider_profiles" AS profile
SET
  "approval_status" = 'REJECTED'::"rider_approval_status",
  "availability" = CASE
    WHEN profile."approval_status" = 'APPROVED'::"rider_approval_status" THEN 'OFFLINE'::"rider_availability"
    ELSE profile."availability"
  END,
  "updated_at" = NOW()
WHERE profile."approval_status" IN ('PENDING'::"rider_approval_status", 'APPROVED'::"rider_approval_status")
  AND profile."verification_status" = 'REJECTED'::"rider_verification_status";

UPDATE "rider_profiles" AS profile
SET
  "approval_status" = 'REJECTED'::"rider_approval_status",
  "availability" = CASE
    WHEN profile."approval_status" = 'APPROVED'::"rider_approval_status" THEN 'OFFLINE'::"rider_availability"
    ELSE profile."availability"
  END,
  "updated_at" = NOW()
WHERE profile."approval_status" IN ('PENDING'::"rider_approval_status", 'APPROVED'::"rider_approval_status")
  AND profile."verification_status" <> 'REJECTED'::"rider_verification_status"
  AND NOT EXISTS (
    SELECT 1
    FROM "motorcycles" AS motorcycle
    WHERE motorcycle."rider_profile_id" = profile."id"
      AND motorcycle."removed_at" IS NULL
      AND motorcycle."verification_status" = 'VERIFIED'::"motorcycle_verification_status"
  )
  AND EXISTS (
    SELECT 1
    FROM "motorcycles" AS motorcycle
    WHERE motorcycle."rider_profile_id" = profile."id"
      AND motorcycle."removed_at" IS NULL
      AND motorcycle."verification_status" IN (
        'REJECTED'::"motorcycle_verification_status",
        'REVOKED'::"motorcycle_verification_status"
      )
  );

UPDATE "rider_profiles" AS profile
SET
  "approval_status" = 'PENDING'::"rider_approval_status",
  "availability" = 'OFFLINE'::"rider_availability",
  "updated_at" = NOW()
WHERE profile."approval_status" = 'APPROVED'::"rider_approval_status"
  AND NOT (
    profile."verification_status" = 'VERIFIED'::"rider_verification_status"
    AND EXISTS (
      SELECT 1
      FROM "motorcycles" AS motorcycle
      WHERE motorcycle."rider_profile_id" = profile."id"
        AND motorcycle."removed_at" IS NULL
        AND motorcycle."verification_status" = 'VERIFIED'::"motorcycle_verification_status"
    )
  );

UPDATE "rider_profiles" AS profile
SET
  "approval_status" = 'APPROVED'::"rider_approval_status",
  "updated_at" = NOW()
WHERE profile."approval_status" IN ('PENDING'::"rider_approval_status", 'REJECTED'::"rider_approval_status")
  AND profile."verification_status" = 'VERIFIED'::"rider_verification_status"
  AND EXISTS (
    SELECT 1
    FROM "motorcycles" AS motorcycle
    WHERE motorcycle."rider_profile_id" = profile."id"
      AND motorcycle."removed_at" IS NULL
      AND motorcycle."verification_status" = 'VERIFIED'::"motorcycle_verification_status"
  );

UPDATE "rider_profiles" AS profile
SET
  "approval_status" = 'PENDING'::"rider_approval_status",
  "updated_at" = NOW()
WHERE profile."approval_status" = 'REJECTED'::"rider_approval_status"
  AND profile."verification_status" <> 'REJECTED'::"rider_verification_status"
  AND (
    EXISTS (
      SELECT 1
      FROM "motorcycles" AS motorcycle
      WHERE motorcycle."rider_profile_id" = profile."id"
        AND motorcycle."removed_at" IS NULL
        AND motorcycle."verification_status" = 'VERIFIED'::"motorcycle_verification_status"
    )
    OR NOT EXISTS (
      SELECT 1
      FROM "motorcycles" AS motorcycle
      WHERE motorcycle."rider_profile_id" = profile."id"
        AND motorcycle."removed_at" IS NULL
        AND motorcycle."verification_status" IN (
          'REJECTED'::"motorcycle_verification_status",
          'REVOKED'::"motorcycle_verification_status"
        )
    )
  );
