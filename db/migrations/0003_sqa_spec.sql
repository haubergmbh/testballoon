-- the test library (saved Playwright specs) lives in the dashboard.
-- Never edit this file.
CREATE TABLE IF NOT EXISTS sqa_spec (
    id                BIGSERIAL PRIMARY KEY,
    uuid              TEXT NOT NULL UNIQUE,
    name              TEXT NOT NULL,
    description       TEXT NOT NULL DEFAULT '',
    kind              TEXT NOT NULL DEFAULT 'recorded',
    spec_content      TEXT NOT NULL,
    target            TEXT NOT NULL DEFAULT '',
    source_meta       JSONB NOT NULL DEFAULT '{}'::jsonb,
    status            TEXT NOT NULL DEFAULT 'active',
    created_by        TEXT NOT NULL DEFAULT '',
    lastrun_task_uuid TEXT,
    last_run_at       TIMESTAMPTZ,
    created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
    archived_at       TIMESTAMPTZ,
    CONSTRAINT sqa_spec_kind CHECK (kind IN ('recorded', 'imported')),
    CONSTRAINT sqa_spec_status CHECK (status IN ('active', 'archived'))
);
CREATE INDEX IF NOT EXISTS sqa_spec_status_updated ON sqa_spec (status, updated_at DESC);
