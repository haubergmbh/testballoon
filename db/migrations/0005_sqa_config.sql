-- run settings and the credential library live in the dashboard. Never edit this file.
-- target: '' = for every domain. secret = AES-256-GCM ciphertext of the password (v1:nonce:ct), '' = none.
CREATE TABLE IF NOT EXISTS sqa_setting (
    target     TEXT NOT NULL DEFAULT '',
    kind       TEXT NOT NULL,
    config     JSONB NOT NULL DEFAULT '{}'::jsonb,
    secret     TEXT NOT NULL DEFAULT '',
    updated_by TEXT NOT NULL DEFAULT '',
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (target, kind),
    CONSTRAINT sqa_setting_kind CHECK (kind IN ('qa', 'performance', 'security', 'accessibility', 'lighthouse',
                                                'paramdimensions'))
);
CREATE TABLE IF NOT EXISTS sqa_cred (
    label      TEXT PRIMARY KEY,
    username   TEXT NOT NULL DEFAULT '',
    target_app TEXT NOT NULL DEFAULT '',
    secret     TEXT NOT NULL DEFAULT '',
    updated_by TEXT NOT NULL DEFAULT '',
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
