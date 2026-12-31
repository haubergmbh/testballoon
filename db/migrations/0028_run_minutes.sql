-- Load test minutes a run was charged: NULL = not known, 0 = free. Never edit this file.
ALTER TABLE runner_job ADD COLUMN IF NOT EXISTS minutes INTEGER;
