-- The test accounts the plugin reports as usable: ["student", "trainer"] or fewer. NULL = the plugin is too old to say.
ALTER TABLE site_pairing ADD COLUMN IF NOT EXISTS accounts JSONB;
