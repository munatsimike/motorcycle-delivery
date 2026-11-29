-- Administrators may omit a mobile number. Existing rows are not updated.
-- Non-null numbers stay unique through users_phone_key, which already allows
-- multiple NULLs. Customers and riders still require a valid E.164 number.

ALTER TABLE "users" ALTER COLUMN "phone" DROP NOT NULL;

ALTER TABLE "users" DROP CONSTRAINT "users_phone_e164_chk";

ALTER TABLE "users"
    ADD CONSTRAINT "users_phone_e164_chk"
    CHECK ("phone" IS NULL OR "phone" ~ '^\+[1-9][0-9]{7,14}$');

ALTER TABLE "users"
    ADD CONSTRAINT "users_customer_rider_phone_chk"
    CHECK (
        "role" = 'ADMIN'::"user_role"
        OR (
            "phone" IS NOT NULL
            AND "phone" ~ '^\+[1-9][0-9]{7,14}$'
        )
    );
