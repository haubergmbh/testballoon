-- Plugins may add kinds of runs with a runner of their own; the code checks which ones. Never edit this file.
ALTER TABLE runner_job DROP CONSTRAINT IF EXISTS runner_job_kind;
ALTER TABLE runner_job ADD CONSTRAINT runner_job_kind CHECK (kind ~ '^[a-z][a-z0-9_]{0,63}$');
