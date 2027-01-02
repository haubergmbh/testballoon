-- The website an account belongs to; it signs in nowhere else. '' = not chosen yet, the account is not used.
-- Filled in where it is clear: the one website whose saved tests or monitoring use the account, else the only website there is.
ALTER TABLE sqa_cred ADD COLUMN IF NOT EXISTS domain TEXT NOT NULL DEFAULT '';

WITH used AS (
    SELECT config->>'cred' AS label, lower(domain) AS domain FROM monitor_check WHERE config ? 'cred'
    UNION
    SELECT substr(ref, 6), lower(substring(s.target FROM '^(?:https?://)?([A-Za-z0-9.-]+)'))
    FROM sqa_spec s, LATERAL jsonb_array_elements_text(
        CASE WHEN jsonb_typeof(s.source_meta->'default_identities') = 'array' THEN s.source_meta->'default_identities' ELSE '[]' END) ref
    WHERE ref LIKE 'cred:%'
)
UPDATE sqa_cred c SET domain = COALESCE((
    SELECT CASE count(DISTINCT u.domain)
        WHEN 1 THEN min(u.domain)
        WHEN 0 THEN (SELECT min(t.domain) FROM dash_target t HAVING count(*) = 1)
    END
    FROM used u WHERE u.label = c.label AND u.domain <> ''), '')
WHERE c.domain = '';
