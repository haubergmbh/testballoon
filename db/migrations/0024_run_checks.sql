-- The single checks of a run: [{name, url, role, device, state, ms, rules, finds, note, steps}], NULL for older runs.
-- Kept apart from kpis, which every run list loads.
ALTER TABLE qa_runs ADD COLUMN IF NOT EXISTS checks JSONB;
