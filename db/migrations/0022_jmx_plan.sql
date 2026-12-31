-- Uploaded JMeter plans join the test library: spec_content is sealed, a plan may hold passwords.
-- Never edit this file.
ALTER TABLE sqa_spec DROP CONSTRAINT IF EXISTS sqa_spec_kind;
ALTER TABLE sqa_spec ADD CONSTRAINT sqa_spec_kind CHECK (kind IN ('recorded', 'imported', 'load', 'jmx'));
