-- the modular runner's job queue + the local domain proof. Never edit this file.
CREATE TABLE IF NOT EXISTS runner_job (
    id               BIGSERIAL PRIMARY KEY,
    uuid             TEXT NOT NULL UNIQUE,
    kind             TEXT NOT NULL,
    status           TEXT NOT NULL DEFAULT 'queued',
    target_url       TEXT NOT NULL,
    params           JSONB NOT NULL DEFAULT '{}'::jsonb,
    run_uuid         TEXT NOT NULL UNIQUE,
    created_by       TEXT NOT NULL DEFAULT '',
    token_hash       TEXT,
    cancel_requested BOOLEAN NOT NULL DEFAULT false,
    error_code       TEXT NOT NULL DEFAULT '',
    created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
    started_at       TIMESTAMPTZ,
    heartbeat_at     TIMESTAMPTZ,
    deadline         TIMESTAMPTZ,
    finished_at      TIMESTAMPTZ,
    CONSTRAINT runner_job_kind CHECK (kind IN ('qa', 'a11y', 'lighthouse', 'basecheck')),
    CONSTRAINT runner_job_status CHECK (status IN ('queued', 'running', 'done', 'failed', 'cancelled'))
);
CREATE INDEX IF NOT EXISTS runner_job_status_created ON runner_job (status, created_at);
CREATE UNIQUE INDEX IF NOT EXISTS runner_job_token ON runner_job (token_hash) WHERE token_hash IS NOT NULL;

CREATE TABLE IF NOT EXISTS dash_target (
    domain      TEXT PRIMARY KEY,
    verified_at TIMESTAMPTZ,
    checked_at  TIMESTAMPTZ,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Small key/value store for dashboard-generated secrets (e.g. the domain-proof HMAC key). Never exported.
CREATE TABLE IF NOT EXISTS dash_kv (
    k          TEXT PRIMARY KEY,
    v          TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
