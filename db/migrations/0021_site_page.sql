-- Pages the user entered for the tests of all sections. Never edit this file.
CREATE TABLE IF NOT EXISTS site_page (
    id         BIGSERIAL PRIMARY KEY,
    domain     TEXT NOT NULL,
    url        TEXT NOT NULL UNIQUE,
    created_by TEXT NOT NULL DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS site_page_domain ON site_page (domain);
