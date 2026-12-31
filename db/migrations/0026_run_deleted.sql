-- Runs that were deleted for good: what is left of them. Never edit this file.
CREATE TABLE IF NOT EXISTS run_deleted (
    run_uuid    TEXT PRIMARY KEY,
    suite       TEXT NOT NULL DEFAULT '',
    test_name   TEXT NOT NULL DEFAULT '',
    target      TEXT NOT NULL DEFAULT '',          -- without query, fragment and login
    origin      TEXT NOT NULL DEFAULT 'manual',
    status      TEXT NOT NULL DEFAULT '',
    passed      INTEGER,                           -- NULL: the run never delivered a result
    failed      INTEGER,
    created_at  TIMESTAMPTZ,
    duration_ms BIGINT,
    deleted_by  TEXT NOT NULL DEFAULT '',          -- mail address of the account or 'managed', emptied after a while
    deleted_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    files_gone  BOOLEAN NOT NULL DEFAULT false     -- the ingest has removed screenshots and traces
);
CREATE INDEX IF NOT EXISTS run_deleted_at ON run_deleted (deleted_at DESC);
CREATE INDEX IF NOT EXISTS run_deleted_files ON run_deleted (run_uuid) WHERE NOT files_gone;
