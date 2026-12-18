-- SQL-only, short-lived shared budget for anonymous Google calls.
CREATE TABLE public_place_lookups (
  network_hash text NOT NULL,
  requested_at timestamptz NOT NULL
);
CREATE INDEX public_place_lookups_time_idx ON public_place_lookups (requested_at);
CREATE INDEX public_place_lookups_network_idx ON public_place_lookups (network_hash, requested_at);

CREATE FUNCTION reserve_public_place_lookup(network_key text) RETURNS boolean
LANGUAGE plpgsql VOLATILE AS $$
DECLARE
  t timestamptz;
BEGIN
  -- Serialize the check and reservation across replicas. Release before Google I/O.
  PERFORM pg_advisory_xact_lock(179246, 1);
  t := clock_timestamp();
  DELETE FROM public_place_lookups WHERE requested_at <= t - interval '24 hours';
  IF (SELECT count(*) FROM public_place_lookups WHERE network_hash = network_key
      AND requested_at > t - interval '10 minutes') >= 60
     OR (SELECT count(*) FROM public_place_lookups WHERE requested_at > t - interval '1 minute') >= 120
     OR (SELECT count(*) FROM public_place_lookups) >= 2000 THEN
    RETURN false;
  END IF;
  INSERT INTO public_place_lookups VALUES (network_key, t);
  RETURN true;
END;
$$;
