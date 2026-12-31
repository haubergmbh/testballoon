-- local dashboard accounts. For now one local admin, bootstrapped from
-- DASH_ADMIN_EMAIL/DASH_ADMIN_PASSWORD. Only Argon2id hashes are stored. Never edit this file.
CREATE TABLE IF NOT EXISTS dash_local_account (
    id            BIGSERIAL PRIMARY KEY,
    email         TEXT NOT NULL UNIQUE,
    pw_hash       TEXT NOT NULL,
    must_change   BOOLEAN NOT NULL DEFAULT TRUE,
    session_epoch INTEGER NOT NULL DEFAULT 0,
    failed_count  INTEGER NOT NULL DEFAULT 0,
    locked_until  TIMESTAMPTZ,
    last_login_at TIMESTAMPTZ,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
