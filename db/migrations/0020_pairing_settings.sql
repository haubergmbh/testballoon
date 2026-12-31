-- Settings a paired website takes from the dashboard and the updates it reported. Never edit this file.
ALTER TABLE site_pairing ADD COLUMN IF NOT EXISTS settings JSONB NOT NULL DEFAULT '{}';
ALTER TABLE site_pairing ADD COLUMN IF NOT EXISTS settings_rev INTEGER NOT NULL DEFAULT 0;  -- 0 = the website never asked
ALTER TABLE site_pairing ADD COLUMN IF NOT EXISTS applied_rev INTEGER NOT NULL DEFAULT 0;   -- what the website says it uses
ALTER TABLE site_pairing ADD COLUMN IF NOT EXISTS plugin_version TEXT NOT NULL DEFAULT '';
ALTER TABLE site_pairing ADD COLUMN IF NOT EXISTS synced_at TIMESTAMPTZ;

-- Reports that started runs, so that a repeated one starts nothing twice.
CREATE TABLE IF NOT EXISTS site_event (
    pairing_id BIGINT NOT NULL REFERENCES site_pairing(id) ON DELETE CASCADE,
    event_id   TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (pairing_id, event_id)
);
