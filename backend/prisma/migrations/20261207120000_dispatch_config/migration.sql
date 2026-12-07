-- Versioned maximum pickup radius for progressive dispatch.
-- Seeds 10 km and backfills existing deliveries to that same maximum.
-- This does not change pricing, wallets, commission, or trip distance.
-- Do not update or delete historical dispatch_config rows.

CREATE TABLE "dispatch_configs" (
    "id" UUID NOT NULL,
    "config_version" INTEGER NOT NULL,
    "maximum_radius_metres" INTEGER NOT NULL,
    "is_active" BOOLEAN NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by_id" UUID,

    CONSTRAINT "dispatch_configs_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "dispatch_configs_config_version_key"
    ON "dispatch_configs"("config_version");

CREATE INDEX "dispatch_configs_created_by_id_idx"
    ON "dispatch_configs"("created_by_id");

CREATE UNIQUE INDEX "dispatch_configs_one_active_idx"
    ON "dispatch_configs"("is_active")
    WHERE "is_active" = true;

ALTER TABLE "dispatch_configs"
    ADD CONSTRAINT "dispatch_configs_created_by_id_fkey"
    FOREIGN KEY ("created_by_id") REFERENCES "users"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "dispatch_configs"
    ADD CONSTRAINT "dispatch_configs_radius_chk"
    CHECK (
        "config_version" >= 1
        AND "maximum_radius_metres" >= 1000
        AND "maximum_radius_metres" <= 30000
    );

CREATE TABLE "dispatch_config_audits" (
    "id" UUID NOT NULL,
    "config_version" INTEGER NOT NULL,
    "actor_type" "wallet_actor_type" NOT NULL,
    "actor_id" UUID,
    "previous_maximum_radius_metres" INTEGER,
    "new_maximum_radius_metres" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "dispatch_config_audits_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "dispatch_config_audits_config_version_key"
    ON "dispatch_config_audits"("config_version");

CREATE INDEX "dispatch_config_audits_actor_id_idx"
    ON "dispatch_config_audits"("actor_id");

ALTER TABLE "dispatch_config_audits"
    ADD CONSTRAINT "dispatch_config_audits_config_version_fkey"
    FOREIGN KEY ("config_version") REFERENCES "dispatch_configs"("config_version")
    ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "dispatch_config_audits"
    ADD CONSTRAINT "dispatch_config_audits_actor_id_fkey"
    FOREIGN KEY ("actor_id") REFERENCES "users"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "dispatch_config_audits"
    ADD CONSTRAINT "dispatch_config_audits_actor_chk"
    CHECK (
        ("actor_type" = 'SYSTEM'::"wallet_actor_type" AND "actor_id" IS NULL)
        OR ("actor_type" = 'ADMIN'::"wallet_actor_type" AND "actor_id" IS NOT NULL)
    );

ALTER TABLE "dispatch_config_audits"
    ADD CONSTRAINT "dispatch_config_audits_radius_chk"
    CHECK (
        "config_version" >= 1
        AND "new_maximum_radius_metres" >= 1000
        AND "new_maximum_radius_metres" <= 30000
        AND (
            "previous_maximum_radius_metres" IS NULL
            OR (
                "previous_maximum_radius_metres" >= 1000
                AND "previous_maximum_radius_metres" <= 30000
            )
        )
    );

INSERT INTO "dispatch_configs" (
    "id",
    "config_version",
    "maximum_radius_metres",
    "is_active",
    "created_at",
    "created_by_id"
) VALUES (
    gen_random_uuid(),
    1,
    10000,
    true,
    CURRENT_TIMESTAMP,
    NULL
);

INSERT INTO "dispatch_config_audits" (
    "id",
    "config_version",
    "actor_type",
    "actor_id",
    "previous_maximum_radius_metres",
    "new_maximum_radius_metres",
    "created_at"
) VALUES (
    gen_random_uuid(),
    1,
    'SYSTEM',
    NULL,
    NULL,
    10000,
    CURRENT_TIMESTAMP
);

ALTER TABLE "deliveries"
    ADD COLUMN "dispatch_radius_metres" INTEGER NOT NULL DEFAULT 10000;

ALTER TABLE "deliveries"
    ADD CONSTRAINT "deliveries_dispatch_radius_chk"
    CHECK (
        "dispatch_radius_metres" >= 1000
        AND "dispatch_radius_metres" <= 30000
    );
