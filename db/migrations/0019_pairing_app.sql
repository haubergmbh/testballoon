-- Which system is paired: moodle or wordpress. Never edit this file.
ALTER TABLE site_pairing ADD COLUMN IF NOT EXISTS app TEXT NOT NULL DEFAULT 'moodle';
