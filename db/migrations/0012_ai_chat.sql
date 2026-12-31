-- AI tips per finding, follow-up questions and own instructions per section. Never edit this file.
ALTER TABLE sqa_setting DROP CONSTRAINT IF EXISTS sqa_setting_kind;
ALTER TABLE sqa_setting ADD CONSTRAINT sqa_setting_kind
    CHECK (kind IN ('qa', 'performance', 'security', 'accessibility', 'lighthouse', 'paramdimensions', 'ai', 'ai_prompts'));

-- mode 'finding': the tip for one finding. context = the redacted question, so follow-ups talk about the same data.
ALTER TABLE sqa_ai_eval ADD COLUMN IF NOT EXISTS finding_id BIGINT;
ALTER TABLE sqa_ai_eval ADD COLUMN IF NOT EXISTS context TEXT;
CREATE INDEX IF NOT EXISTS sqa_ai_eval_finding_idx ON sqa_ai_eval (finding_id) WHERE finding_id IS NOT NULL;

-- One row per follow-up question with its answer.
CREATE TABLE IF NOT EXISTS sqa_ai_message (
    id         BIGSERIAL PRIMARY KEY,
    eval_id    BIGINT NOT NULL REFERENCES sqa_ai_eval (id) ON DELETE CASCADE,
    question   TEXT NOT NULL,
    answer     TEXT NOT NULL,
    model      TEXT,
    tokens_in  INTEGER NOT NULL DEFAULT 0,
    tokens_out INTEGER NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS sqa_ai_message_eval_idx ON sqa_ai_message (eval_id, id);
