-- Findings the customer never wants to see again. Never edit this file.
CREATE TABLE IF NOT EXISTS sqa_ignore (
    id         BIGSERIAL PRIMARY KEY,
    uuid       TEXT NOT NULL UNIQUE,
    section    TEXT NOT NULL,
    site       TEXT NOT NULL,             -- host (and port) of the tested site
    tool       TEXT NOT NULL,
    name       TEXT NOT NULL,
    reference  TEXT NOT NULL DEFAULT '',
    severity   TEXT NOT NULL,             -- a finding that comes back worse is shown again
    pages      JSONB,                     -- host + path without a query; NULL = the whole site
    reason     TEXT NOT NULL DEFAULT '',
    created_by TEXT NOT NULL DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (section, site, tool, name, reference)
);
-- The rule that hid a finding; empty for findings hidden with their run or one by one.
ALTER TABLE sqa_findings ADD COLUMN IF NOT EXISTS ignore_uuid TEXT;
CREATE INDEX IF NOT EXISTS sqa_findings_ignore_idx ON sqa_findings (ignore_uuid) WHERE ignore_uuid IS NOT NULL;
