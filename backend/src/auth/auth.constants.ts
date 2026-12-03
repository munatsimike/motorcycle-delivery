export const OTP_COOLDOWN_MS = 60_000;
export const OTP_PHONE_HOURLY_LIMIT = 5;
export const OTP_IP_HOURLY_LIMIT = 20;
export const OTP_MAX_CHECK_ATTEMPTS = 5;
// Twilio Verify's default token lifetime, measured from generation. A later
// start for the same number returns that same token and does not extend it.
// The Service resource does not expose a custom lifetime, so this is the
// documented period during which the provider may still accept the token.
export const TWILIO_OTP_VALIDITY_MS = 10 * 60_000;
export const OTP_CHALLENGE_TTL_MS = TWILIO_OTP_VALIDITY_MS;
// A Verify request that times out has no SID. Twilio can still accept it after
// the HTTP client has stopped waiting, so the 10-second client timeout is not
// an acceptance bound. Hold a different role or purpose for one extra validity
// period from the local row. The next successful create replaces this hold
// with date_created. Acceptance more than ten minutes after the local row can
// still outlive the hold: Verify has no SID-less read to close that gap.
export const OTP_AMBIGUOUS_ACCEPTANCE_HOLD_MS = TWILIO_OTP_VALIDITY_MS;
export const OTP_SCOPE_CHANGE_MESSAGE = 'A verification code is still valid for this phone number. Wait for it to expire before requesting another code.';
export const INFOBIP_OTP_TTL_MS = 5 * 60_000;
// Local mock OTP codes expire sooner than a WhatsApp challenge. The WhatsApp
// provider does not use this value.
export const DEV_OTP_TTL_MS = 5 * 60_000;
export const REGISTRATION_PROOF_TTL_MS = 15 * 60_000;
export const OTP_LOCK_MS = 15 * 60_000;
// Customer and rider refresh tokens expire after this much inactivity.
// A successful refresh moves the session family forward by the same amount.
export const REFRESH_INACTIVITY_MS = 30 * 24 * 60 * 60 * 1000;
// Admin sessions keep a fixed family lifetime and do not slide on refresh.
export const REFRESH_ABSOLUTE_MS = 90 * 24 * 60 * 60 * 1000;
// A second refresh of a token just rotated by a concurrent request is rejected
// without revoking the new session. Reuse after this window revokes the family.
export const REFRESH_REUSE_GRACE_MS = 10_000;
export const ACCESS_TOKEN_TTL_SECONDS = 900;
