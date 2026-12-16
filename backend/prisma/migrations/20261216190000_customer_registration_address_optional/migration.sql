-- Customer registration no longer collects a home address.
-- Existing addresses stay. Blank text is still rejected.
-- Saved addresses, delivery stops, and rider addresses are unchanged.

ALTER TABLE "customer_accounts" DROP CONSTRAINT "customer_accounts_kind_chk";

ALTER TABLE "customer_accounts" ALTER COLUMN "address" DROP NOT NULL;

ALTER TABLE "customer_accounts" ADD CONSTRAINT "customer_accounts_kind_chk" CHECK (
    (
        "kind" = 'INDIVIDUAL'::"customer_account_kind"
        AND "contact_name" IS NULL
        AND btrim("name") <> ''
        AND ("address" IS NULL OR btrim("address") <> '')
    )
    OR (
        "kind" = 'BUSINESS'::"customer_account_kind"
        AND "contact_name" IS NOT NULL
        AND btrim("contact_name") <> ''
        AND btrim("name") <> ''
        AND ("address" IS NULL OR btrim("address") <> '')
    )
);
