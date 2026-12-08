-- Inbox search reads the emails' text: a search word of three letters or
-- more also matches any email in a thread whose text holds it (a prefix, so
-- "invo" finds "invoice"), in every view.
--
-- - messages.search_text: the email's words for search, from its new part
--   and its full text, cut to the first 100,000 characters (the cut keeps
--   every tsvector well under Postgres's 1 MB limit, so a very long email
--   still saves, and still searches by its opening). A stored generated
--   column: Postgres keeps it current on every insert and update, and a
--   search never works the text out again (an expression index would, for
--   every row a common word matches). Adding it rewrites pm.messages once.
-- - A GIN index on it.
-- - idx_plan_items_waiting: the Inbox list and its badge read every live
--   suggestion still waiting for a person (to count what waits on you); a
--   partial index keeps that read to those rows, however long the history.
-- - pm.inbox_body_search(inbox ids, tsquery text) answers the threads with
--   such an email, as one array (one row, so no row cap cuts it short). The
--   server calls it (service role only); the list it feeds is already a
--   REST route and an MCP tool (GET /api/v1/inbox/threads?q=, list_inbox_threads).
--
-- Additive and safe to run twice.

ALTER TABLE pm.messages ADD COLUMN IF NOT EXISTS search_text tsvector
  GENERATED ALWAYS AS (to_tsvector('simple'::regconfig, left(coalesce(new_text, '') || ' ' || coalesce(text_body, ''), 100000))) STORED;

COMMENT ON COLUMN pm.messages.search_text IS
  'What Inbox search reads in the email''s text: its new part and full text, first 100,000 characters (simple config). Generated.';

CREATE INDEX IF NOT EXISTS idx_email_messages_body_search ON pm.messages USING gin (search_text);

CREATE INDEX IF NOT EXISTS idx_plan_items_waiting ON pm.plan_items (conversation_id)
  WHERE mode = 'live' AND state IN ('pending', 'accepting');

CREATE OR REPLACE FUNCTION pm.inbox_body_search(p_inbox_ids uuid[], p_query text)
RETURNS uuid[]
LANGUAGE sql
STABLE
SET search_path = pm
AS $$
  SELECT coalesce(array_agg(DISTINCT m.thread_id), '{}'::uuid[])
  FROM pm.messages m
  WHERE m.inbox_id = ANY(p_inbox_ids)
    AND m.search_text @@ to_tsquery('simple'::regconfig, p_query);
$$;

COMMENT ON FUNCTION pm.inbox_body_search(uuid[], text) IS
  'The threads in these inboxes with an email whose text (messages.search_text) matches the tsquery. Inbox search; service role only.';

REVOKE ALL ON FUNCTION pm.inbox_body_search(uuid[], text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION pm.inbox_body_search(uuid[], text) TO service_role;
