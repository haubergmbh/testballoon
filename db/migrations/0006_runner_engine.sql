-- Load tests may run on a runner engine. Never edit this file.
-- engine_jti = run ticket id; engine_token = the engine's per-run status/cancel token (never listed, never exported).
ALTER TABLE runner_job ADD COLUMN IF NOT EXISTS engine_jti TEXT;
ALTER TABLE runner_job ADD COLUMN IF NOT EXISTS engine_token TEXT;
