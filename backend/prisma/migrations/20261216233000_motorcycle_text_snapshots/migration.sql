-- Stores the original make, model, and colour before title case is applied.
-- Registration numbers are not copied or changed. The first snapshot for a
-- motorcycle is kept, so running the data migration again cannot replace it.
CREATE TABLE "motorcycle_text_snapshots" (
    "motorcycle_id" UUID NOT NULL,
    "previous_make" VARCHAR(80) NOT NULL,
    "previous_model" VARCHAR(80) NOT NULL,
    "previous_colour" VARCHAR(40) NOT NULL,
    "captured_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "motorcycle_text_snapshots_pkey" PRIMARY KEY ("motorcycle_id")
);

ALTER TABLE "motorcycle_text_snapshots"
ADD CONSTRAINT "motorcycle_text_snapshots_motorcycle_id_fkey"
FOREIGN KEY ("motorcycle_id") REFERENCES "motorcycles"("id")
ON DELETE CASCADE ON UPDATE CASCADE;
