-- Load tests from several zones: live values per zone and the result of each zone. Never edit this file.
ALTER TABLE runner_job DROP CONSTRAINT IF EXISTS runner_job_kind;
ALTER TABLE runner_job ADD CONSTRAINT runner_job_kind CHECK (kind IN ('qa', 'a11y', 'lighthouse', 'basecheck', 'loadtest'));

CREATE TABLE IF NOT EXISTS load_live (
    run_uuid   TEXT NOT NULL REFERENCES runner_job (run_uuid) ON DELETE CASCADE,
    zone       TEXT NOT NULL,
    t          INTEGER NOT NULL,
    span_ms    INTEGER NOT NULL,
    users      INTEGER NOT NULL,
    requests   INTEGER NOT NULL,
    errors     INTEGER NOT NULL,
    avg_ms     INTEGER,
    p95_ms     INTEGER,
    connect_ms INTEGER,
    bytes      BIGINT NOT NULL DEFAULT 0,
    codes      JSONB NOT NULL DEFAULT '{}'::jsonb,
    PRIMARY KEY (run_uuid, zone, t)
);

CREATE TABLE IF NOT EXISTS load_zone (
    run_uuid TEXT NOT NULL REFERENCES runner_job (run_uuid) ON DELETE CASCADE,
    zone     TEXT NOT NULL,
    part     JSONB NOT NULL,
    PRIMARY KEY (run_uuid, zone)
);

-- Where the customer says a tested site is; without a row the live view estimates it.
CREATE TABLE IF NOT EXISTS load_place (
    domain     TEXT PRIMARY KEY,
    lat        REAL NOT NULL,
    lon        REAL NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
