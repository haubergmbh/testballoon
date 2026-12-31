-- Runs, findings, screenshots, notes, tags, traces and AI evaluations. Never edit this file.
CREATE TABLE IF NOT EXISTS qa_runs (
    id            BIGSERIAL PRIMARY KEY,
    run_uuid      TEXT,
    target        TEXT,
    suite         TEXT,
    stage         TEXT,
    passed        INTEGER NOT NULL DEFAULT 0,
    failed        INTEGER NOT NULL DEFAULT 0,
    skipped       INTEGER NOT NULL DEFAULT 0,
    duration_ms   BIGINT  NOT NULL DEFAULT 0,
    status        TEXT,
    artifact_keys JSONB,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    origin        TEXT NOT NULL DEFAULT 'manual',
    kpis          JSONB,
    tool_meta     JSONB,
    hidden        BOOLEAN NOT NULL DEFAULT false,
    hidden_by     TEXT,
    hidden_at     TIMESTAMPTZ,
    hidden_reason TEXT
);
CREATE INDEX IF NOT EXISTS qa_runs_created_idx ON qa_runs (created_at DESC);

-- For the upsert of a run. Not unique: a run sent twice may have two rows.
CREATE INDEX IF NOT EXISTS qa_runs_run_uuid_idx ON qa_runs (run_uuid);

CREATE TABLE IF NOT EXISTS sqa_findings (
    id            BIGSERIAL PRIMARY KEY,
    run_uuid      TEXT,
    tool          TEXT NOT NULL DEFAULT '',
    severity      TEXT NOT NULL DEFAULT 'info',
    name          TEXT NOT NULL DEFAULT '',
    url           TEXT,
    reference     TEXT,
    detail        TEXT,
    cwe           TEXT,
    cve           TEXT,
    cvss          REAL,
    owasp         TEXT,
    hidden        BOOLEAN NOT NULL DEFAULT false,
    hidden_by     TEXT,
    hidden_at     TIMESTAMPTZ,
    hidden_reason TEXT,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS sqa_findings_run_idx ON sqa_findings (run_uuid);

CREATE TABLE IF NOT EXISTS sqa_screenshot (
    id            BIGSERIAL PRIMARY KEY,
    run_uuid      TEXT,
    kind          TEXT NOT NULL DEFAULT 'page',
    page_url      TEXT,
    group_key     TEXT,
    s3_key        TEXT NOT NULL DEFAULT '',
    thumb_key     TEXT,
    width         INTEGER,
    height        INTEGER,
    sha256        TEXT,
    phash         TEXT,
    finding_id    BIGINT,
    fingerprint   TEXT,
    meta          JSONB,
    hidden        BOOLEAN NOT NULL DEFAULT false,
    hidden_by     TEXT,
    hidden_at     TIMESTAMPTZ,
    hidden_reason TEXT,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS sqa_screenshot_run_idx ON sqa_screenshot (run_uuid);
CREATE INDEX IF NOT EXISTS sqa_screenshot_group_idx ON sqa_screenshot (group_key);
CREATE INDEX IF NOT EXISTS sqa_screenshot_finding_idx ON sqa_screenshot (finding_id);

-- Notes on a page of a run: text and markup, one row per run and page.
CREATE TABLE IF NOT EXISTS sqa_annotation (
    id          BIGSERIAL PRIMARY KEY,
    run_uuid    TEXT NOT NULL,
    group_key   TEXT NOT NULL,
    note_html   TEXT,
    markup      JSONB,
    author      TEXT,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (run_uuid, group_key)
);
CREATE INDEX IF NOT EXISTS sqa_annotation_run_idx ON sqa_annotation (run_uuid);

-- Tags for notes: sqa_tag holds the suggestions, sqa_annotation.tags what a page has.
CREATE TABLE IF NOT EXISTS sqa_tag (
    id          BIGSERIAL PRIMARY KEY,
    name        TEXT NOT NULL UNIQUE,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE sqa_annotation ADD COLUMN IF NOT EXISTS tags JSONB NOT NULL DEFAULT '[]'::jsonb;

-- Playwright traces: one row per file, path is relative to TRACES_DIR.
CREATE TABLE IF NOT EXISTS sqa_trace (
    id            BIGSERIAL PRIMARY KEY,
    run_uuid      TEXT,
    label         TEXT NOT NULL DEFAULT 'trace',
    path          TEXT NOT NULL DEFAULT '',
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS sqa_trace_run_idx ON sqa_trace (run_uuid);

-- AI evaluations of a run, one row per request.
CREATE TABLE IF NOT EXISTS sqa_ai_eval (
    id            BIGSERIAL PRIMARY KEY,
    run_uuid      TEXT,
    task_uuid     TEXT,
    mode          TEXT NOT NULL DEFAULT 'evaluate',
    verdict       TEXT,
    summary_md    TEXT,
    model         TEXT,
    tokens_in     INTEGER NOT NULL DEFAULT 0,
    tokens_out    INTEGER NOT NULL DEFAULT 0,
    origin        TEXT NOT NULL DEFAULT 'manual',
    hidden        BOOLEAN NOT NULL DEFAULT false,
    hidden_by     TEXT,
    hidden_at     TIMESTAMPTZ,
    hidden_reason TEXT,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (run_uuid, task_uuid)
);
CREATE INDEX IF NOT EXISTS sqa_ai_eval_run_idx ON sqa_ai_eval (run_uuid);
