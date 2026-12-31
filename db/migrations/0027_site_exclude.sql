-- Paths a run leaves out when it looks for pages, per domain. Never edit this file.
CREATE TABLE IF NOT EXISTS site_exclude (
    id         BIGSERIAL PRIMARY KEY,
    domain     TEXT NOT NULL,
    pattern    TEXT NOT NULL,
    created_by TEXT NOT NULL DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (domain, pattern)
);
