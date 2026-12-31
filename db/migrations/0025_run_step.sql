-- Live log of a run: what the test did, as codes the dashboard puts into words. Never edit this file.
CREATE TABLE IF NOT EXISTS run_step (
    run_uuid TEXT NOT NULL REFERENCES runner_job (run_uuid) ON DELETE CASCADE,
    n        INTEGER NOT NULL,
    at       TIMESTAMPTZ NOT NULL DEFAULT now(),
    step     JSONB NOT NULL,
    PRIMARY KEY (run_uuid, n)
);
CREATE INDEX IF NOT EXISTS run_step_at ON run_step (at);
