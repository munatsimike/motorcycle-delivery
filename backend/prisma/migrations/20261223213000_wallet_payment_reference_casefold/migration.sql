-- Cash receipts and EcoCash references identify one payment. A later credit
-- that changes only letter case is the same receipt or reference.
-- The original case-sensitive unique indexes stay in place.

CREATE UNIQUE INDEX "wallet_payments_external_receipt_number_lower_key"
    ON "wallet_payments" (lower("external_receipt_number"))
    WHERE "external_receipt_number" IS NOT NULL;

CREATE UNIQUE INDEX "wallet_payments_ecocash_reference_lower_key"
    ON "wallet_payments" (lower("ecocash_reference"))
    WHERE "ecocash_reference" IS NOT NULL;
