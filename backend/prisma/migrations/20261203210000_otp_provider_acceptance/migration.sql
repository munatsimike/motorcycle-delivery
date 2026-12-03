-- Acceptance time for a confirmed Verify send, and a durable flag when the
-- HTTP call ended without a SID. Cross-role protection reads these after a
-- restart. Neither field changes the ten-minute OTP lifetime.

ALTER TABLE "auth_challenges" ADD COLUMN "provider_accepted_at" TIMESTAMPTZ(6);
ALTER TABLE "auth_challenges" ADD COLUMN "provider_acceptance_unresolved" BOOLEAN NOT NULL DEFAULT false;
