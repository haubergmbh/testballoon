-- Website monitoring: checks of the dashboard itself, their results, daily totals and outages. Never edit this file.
CREATE TABLE IF NOT EXISTS monitor_check (
    id          BIGSERIAL PRIMARY KEY,
    uuid        TEXT NOT NULL UNIQUE,
    domain      TEXT NOT NULL,
    path        TEXT NOT NULL,
    name        TEXT NOT NULL DEFAULT '',
    contains    TEXT NOT NULL DEFAULT '',      -- text the page must hold, '' = not checked
    interval_s  INTEGER NOT NULL,
    slow_ms     INTEGER NOT NULL,
    paused      BOOLEAN NOT NULL DEFAULT false,
    created_by  TEXT NOT NULL DEFAULT '',
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    changed_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    next_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
    fails       INTEGER NOT NULL DEFAULT 0,    -- in a row
    slow        INTEGER NOT NULL DEFAULT 0,    -- in a row
    fail_since  TIMESTAMPTZ,
    last_at     TIMESTAMPTZ,                   -- NULL = nothing to continue from (new, changed or paused)
    last_ok     BOOLEAN,
    last_ms     INTEGER,
    last_status INTEGER,
    last_reason TEXT NOT NULL DEFAULT '',
    cert_from   TIMESTAMPTZ,
    cert_until  TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS monitor_result (
    check_id BIGINT NOT NULL REFERENCES monitor_check(id) ON DELETE CASCADE,
    at       TIMESTAMPTZ NOT NULL,
    span_s   REAL NOT NULL,                    -- time since the previous check, 0 after a gap
    down     BOOLEAN NOT NULL,                 -- the span belongs to a confirmed outage
    ok       BOOLEAN NOT NULL,
    ms       INTEGER,
    status   INTEGER,
    reason   TEXT NOT NULL DEFAULT '',
    PRIMARY KEY (check_id, at)
);

CREATE TABLE IF NOT EXISTS monitor_day (
    check_id BIGINT NOT NULL REFERENCES monitor_check(id) ON DELETE CASCADE,
    day      DATE NOT NULL,                    -- UTC
    span_s   DOUBLE PRECISION NOT NULL,
    down_s   DOUBLE PRECISION NOT NULL,
    checks   INTEGER NOT NULL,
    good     INTEGER NOT NULL,
    ms_sum   BIGINT NOT NULL,                  -- of the good checks
    ms_max   INTEGER NOT NULL,
    PRIMARY KEY (check_id, day)
);

CREATE TABLE IF NOT EXISTS monitor_outage (
    id           BIGSERIAL PRIMARY KEY,
    check_id     BIGINT NOT NULL REFERENCES monitor_check(id) ON DELETE CASCADE,
    started_at   TIMESTAMPTZ NOT NULL,
    confirmed_at TIMESTAMPTZ NOT NULL,
    ended_at     TIMESTAMPTZ,
    recovered    BOOLEAN NOT NULL DEFAULT false, -- false with an end: the check was paused or changed
    reason       TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS monitor_outage_check ON monitor_outage (check_id, started_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS monitor_outage_open ON monitor_outage (check_id) WHERE ended_at IS NULL;

-- The proof of every monitored domain. Never exported: another dashboard has another proof.
CREATE TABLE IF NOT EXISTS monitor_domain (
    domain    TEXT PRIMARY KEY,
    token     TEXT NOT NULL,
    proved_at TIMESTAMPTZ NOT NULL,
    tried_at  TIMESTAMPTZ NOT NULL,
    lost      BOOLEAN NOT NULL DEFAULT false
);
