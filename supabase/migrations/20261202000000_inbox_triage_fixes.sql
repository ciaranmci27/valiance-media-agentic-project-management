-- Inbox triage fixes.
--
-- Delivery: mail to a plus-tag address (name+tag@domain) reads as mail to
-- name@domain, and an inbox's aliases (addresses that forward to it) count as
-- ours. delivery_of compared the To and Cc headers to your addresses exactly
-- and left aliases out, so mail written to name+demo@ was recorded as a blind
-- copy (bcc) and triage only filed it. Addresses now compare lowercased and
-- without a plus tag, on both sides. Stored messages whose delivery reads
-- differently now are recomputed.
--
-- Additive and safe to run twice. The previous release's code calls the same
-- function with the same arguments.

-- A message's delivery and audience, from its recipients.
CREATE OR REPLACE FUNCTION pm.delivery_of(p_message_id uuid, p_forwarded boolean)
RETURNS TABLE (delivery text, audience_size integer)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pm
AS $$
  -- Addresses compare without a plus tag, case-insensitively: name+tag@domain
  -- is name@domain.
  WITH ours AS (
    SELECT regexp_replace(lower(btrim(address)), '\+[^@]*@', '@') AS address FROM pm.inboxes
    UNION SELECT regexp_replace(lower(btrim(routing_address)), '\+[^@]*@', '@') FROM pm.inboxes
    UNION SELECT regexp_replace(lower(btrim(alias)), '\+[^@]*@', '@') FROM pm.inboxes, unnest(aliases) AS alias
    UNION SELECT regexp_replace(lower(btrim(routing_address)), '\+[^@]*@', '@') FROM pm.endpoints WHERE routing_address IS NOT NULL
    UNION SELECT regexp_replace(lower(btrim(public_address)), '\+[^@]*@', '@') FROM pm.endpoints WHERE public_address IS NOT NULL
    UNION SELECT regexp_replace(lower(btrim(email)), '\+[^@]*@', '@') FROM pm.team_members WHERE email IS NOT NULL AND btrim(email) <> ''
  ),
  recipients AS (
    SELECT p.kind, lower(p.address) AS address,
      (regexp_replace(lower(btrim(p.address)), '\+[^@]*@', '@') IN (SELECT address FROM ours)
        OR split_part(lower(p.address), '@', 2) IN (SELECT domain FROM pm.own_domains)) IS TRUE AS is_ours
    FROM pm.participants p
    WHERE p.message_id = p_message_id AND p.kind IN ('to', 'cc')
  )
  SELECT
    CASE
      WHEN m.auto_mail_reason IS NOT NULL THEN 'broadcast'
      WHEN p_forwarded THEN 'forwarded'
      WHEN EXISTS (SELECT 1 FROM recipients WHERE kind = 'to' AND is_ours) THEN
        CASE WHEN (SELECT count(DISTINCT address) FROM recipients WHERE NOT is_ours) >= 3 THEN 'group' ELSE 'direct' END
      WHEN EXISTS (SELECT 1 FROM recipients WHERE kind = 'cc' AND is_ours) THEN 'cc'
      ELSE 'bcc'
    END,
    (SELECT count(DISTINCT address)::integer FROM recipients)
  FROM pm.messages m
  WHERE m.id = p_message_id
$$;

REVOKE ALL ON FUNCTION pm.delivery_of(uuid, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION pm.delivery_of(uuid, boolean) TO service_role;

-- Stored messages read their delivery again.
ALTER TABLE pm.messages DISABLE TRIGGER set_email_messages_updated_at;
UPDATE pm.messages m
SET delivery = d.delivery, audience_size = d.audience_size
FROM pm.messages x
CROSS JOIN LATERAL pm.delivery_of(x.id, x.routing_basis = 'forwarded_original') d
WHERE m.id = x.id AND m.status <> 'receiving'
  AND (m.delivery IS DISTINCT FROM d.delivery OR m.audience_size IS DISTINCT FROM d.audience_size);
ALTER TABLE pm.messages ENABLE TRIGGER set_email_messages_updated_at;
