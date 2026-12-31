-- Mails of the website monitoring and of plugins. Never edit this file. Not exported: every new dashboard asks its recipients again.
CREATE TABLE IF NOT EXISTS notice_recipient (
    id              BIGSERIAL PRIMARY KEY,
    uuid            TEXT NOT NULL UNIQUE,
    email           TEXT NOT NULL,
    lang            TEXT NOT NULL DEFAULT 'en',
    confirmed_at    TIMESTAMPTZ,
    confirm_hash    TEXT NOT NULL DEFAULT '',
    confirm_expires TIMESTAMPTZ,
    stop_hash       TEXT NOT NULL,
    stop_sealed     TEXT NOT NULL,              -- the unsubscribe token goes into every mail
    created_by      TEXT NOT NULL DEFAULT '',
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS notice_recipient_email ON notice_recipient (lower(email));

CREATE TABLE IF NOT EXISTS notice_log (
    id         BIGSERIAL PRIMARY KEY,
    event      TEXT NOT NULL,                   -- confirm | anomaly | clear
    recipient  TEXT NOT NULL,
    status     TEXT NOT NULL,                   -- sent | failed | daily_limit
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- What was already reported.
CREATE TABLE IF NOT EXISTS notice_outage (
    outage_id  BIGINT PRIMARY KEY,
    cleared    BOOLEAN NOT NULL DEFAULT false,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS notice_cert (
    check_id   BIGINT PRIMARY KEY REFERENCES monitor_check(id) ON DELETE CASCADE,
    cert_until TIMESTAMPTZ NOT NULL
);
CREATE TABLE IF NOT EXISTS notice_start (       -- nothing older than the first look is news
    id    INTEGER PRIMARY KEY CHECK (id = 1),
    since TIMESTAMPTZ NOT NULL DEFAULT now()
);
