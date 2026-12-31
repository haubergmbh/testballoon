-- Website monitoring: certificate warnings can be turned off, checks of another kind than opening a page. Never edit this file.
ALTER TABLE monitor_check ADD COLUMN IF NOT EXISTS cert_check BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE monitor_check ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT '';       -- '' = open a page, 'self' = this dashboard, else a plugin's
ALTER TABLE monitor_check ADD COLUMN IF NOT EXISTS config JSONB NOT NULL DEFAULT '{}';  -- settings of the kind, never a secret

-- This dashboard itself. id 0 is outside the sequence, so an import never meets it.
INSERT INTO monitor_check (id, uuid, domain, path, kind, interval_s, slow_ms) VALUES (0, 'self', '', '/healthz', 'self', 300, 2000)
ON CONFLICT DO NOTHING;
INSERT INTO monitor_domain (domain, token, proved_at, tried_at) VALUES ('', '', now(), now()) ON CONFLICT DO NOTHING;
