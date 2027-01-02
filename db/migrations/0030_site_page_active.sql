-- Entered pages can be switched off and say whether a test found them. Never edit this file.
ALTER TABLE site_page ADD COLUMN IF NOT EXISTS active BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE site_page ADD COLUMN IF NOT EXISTS found BOOLEAN NOT NULL DEFAULT false;
