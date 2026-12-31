-- The one weekly test: started without anybody at the dashboard. Never edit this file.
CREATE TABLE IF NOT EXISTS weekly_run (
    id            SMALLINT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
    kind          TEXT NOT NULL,
    spec_uuid     TEXT NOT NULL DEFAULT '',   -- the saved test of kind qa
    domain        TEXT NOT NULL,
    day           SMALLINT NOT NULL CHECK (day BETWEEN 1 AND 7), -- ISO week day, 1 = Monday
    at            TEXT NOT NULL,              -- HH:MM in tz
    tz            TEXT NOT NULL,
    enabled       BOOLEAN NOT NULL DEFAULT true,
    last_slot     TIMESTAMPTZ,                -- the newest appointment that is done, also when the run did not start
    last_run_uuid TEXT NOT NULL DEFAULT '',
    last_reason   TEXT NOT NULL DEFAULT '',
    created_by    TEXT NOT NULL DEFAULT '',
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
