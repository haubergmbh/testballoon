-- Where the address of the tested site points to ({"lat", "lon"}), kept with the run so that old runs keep their map.
ALTER TABLE runner_job ADD COLUMN IF NOT EXISTS found_place JSONB;
