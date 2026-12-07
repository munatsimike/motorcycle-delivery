/** db push omits the geography column that dispatch radius queries read. */
export async function ensureRiderLocationPosition(query: (sql: string) => Promise<unknown>): Promise<void> {
  await query('CREATE EXTENSION IF NOT EXISTS postgis');
  await query('ALTER TABLE "rider_locations" ADD COLUMN IF NOT EXISTS "position" geography(Point,4326)');
  await query(`
    CREATE OR REPLACE FUNCTION rider_locations_fill_position() RETURNS trigger
    LANGUAGE plpgsql AS $pos$
    BEGIN
      NEW."position" := ST_SetSRID(ST_MakePoint(NEW."longitude"::float8, NEW."latitude"::float8), 4326)::geography;
      RETURN NEW;
    END
    $pos$
  `);
  await query('DROP TRIGGER IF EXISTS rider_locations_fill_position ON "rider_locations"');
  await query(`
    CREATE TRIGGER rider_locations_fill_position
    BEFORE INSERT OR UPDATE OF "latitude", "longitude" ON "rider_locations"
    FOR EACH ROW EXECUTE FUNCTION rider_locations_fill_position()
  `);
}
