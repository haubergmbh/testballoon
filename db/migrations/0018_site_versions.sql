-- Paired websites and the versions they report. Never edit this file. Not exported: a new
-- dashboard is paired again.
CREATE TABLE IF NOT EXISTS site_pairing (
    id            BIGSERIAL PRIMARY KEY,
    domain        TEXT NOT NULL UNIQUE,
    target_uuid   TEXT NOT NULL DEFAULT '',
    pid           TEXT NOT NULL UNIQUE,         -- sha256 of the pairing code, names the pairing without giving it away
    code_sealed   TEXT NOT NULL,
    proof         TEXT NOT NULL DEFAULT '',     -- text the paired website serves to prove its domain
    nonce         TEXT NOT NULL DEFAULT '',
    nonce_expires TIMESTAMPTZ,
    wwwroot       TEXT NOT NULL DEFAULT '',
    confirmed_at  TIMESTAMPTZ,
    created_by    TEXT NOT NULL DEFAULT '',
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS site_versions (
    pairing_id  BIGINT PRIMARY KEY REFERENCES site_pairing(id) ON DELETE CASCADE,
    report_ts   BIGINT NOT NULL,                -- clock of the website: only a newer report counts
    reported_at TIMESTAMPTZ,                    -- NULL = the website withdrew its report
    core        JSONB,                          -- {version, release, branch}
    plugins     JSONB NOT NULL DEFAULT '[]',    -- [{component, name, version, release}]
    tried_at    TIMESTAMPTZ,
    checked_at  TIMESTAMPTZ,                    -- last complete look at moodle.org
    found       JSONB NOT NULL DEFAULT '{}'     -- newest suitable versions: {core: [...], plugins: {component: {...} or null}}
);
