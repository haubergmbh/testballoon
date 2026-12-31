-- runs started without a session (schedule, companion). Never edit this file.
CREATE TABLE IF NOT EXISTS run_start (
    id         BIGSERIAL PRIMARY KEY,
    run_uuid   TEXT NOT NULL UNIQUE,
    kind       TEXT NOT NULL,
    target     TEXT NOT NULL DEFAULT '',
    spec_uuid  TEXT NOT NULL DEFAULT '',
    origin     TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS run_start_created_idx ON run_start (created_at);
