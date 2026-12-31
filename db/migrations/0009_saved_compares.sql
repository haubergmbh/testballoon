-- Saved run comparisons with their AI evaluations. Never edit this file.
CREATE TABLE IF NOT EXISTS sqa_compare (
    id            BIGSERIAL PRIMARY KEY,
    uuid          TEXT NOT NULL UNIQUE,
    section       TEXT NOT NULL,
    name          TEXT NOT NULL,
    run_uuids     JSONB NOT NULL,             -- 2 to 5 runs, the first is the baseline
    created_by    TEXT NOT NULL DEFAULT '',
    hidden        BOOLEAN NOT NULL DEFAULT false,
    hidden_by     TEXT,
    hidden_at     TIMESTAMPTZ,
    hidden_reason TEXT,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT sqa_compare_section CHECK (section IN ('smoke', 'load', 'security', 'accessibility', 'lighthouse'))
);
CREATE INDEX IF NOT EXISTS sqa_compare_section_idx ON sqa_compare (section, created_at DESC);
-- Evaluations of a comparison (mode 'compare') carry compare_uuid instead of run_uuid.
ALTER TABLE sqa_ai_eval ADD COLUMN IF NOT EXISTS compare_uuid TEXT;
CREATE INDEX IF NOT EXISTS sqa_ai_eval_compare_idx ON sqa_ai_eval (compare_uuid) WHERE compare_uuid IS NOT NULL;
