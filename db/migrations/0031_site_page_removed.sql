-- A removed page is remembered, otherwise a test that found it would bring it back. Never edit this file.
ALTER TABLE site_page ADD COLUMN IF NOT EXISTS removed BOOLEAN NOT NULL DEFAULT false;
