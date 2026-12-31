-- the customer's AI provider is one sqa_setting row (target '', kind 'ai'). Never edit this file.
ALTER TABLE sqa_setting DROP CONSTRAINT IF EXISTS sqa_setting_kind;
ALTER TABLE sqa_setting ADD CONSTRAINT sqa_setting_kind
    CHECK (kind IN ('qa', 'performance', 'security', 'accessibility', 'lighthouse', 'paramdimensions', 'ai'));
