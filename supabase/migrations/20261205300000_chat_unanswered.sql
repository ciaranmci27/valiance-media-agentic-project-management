-- Unanswered chat: a person's message no agent answered is said so, on every
-- channel, instead of leaving them waiting.
--
-- 1. chat_messages.status gains 'unanswered' for a request: no agent claimed
--    it within two minutes of arriving, or its claim ran out without a reply
--    or a handled mark. A late reply still works (it becomes replied).
-- 2. pm.chat_unanswered_kick(), every minute from pg_cron: while a request
--    is overdue, asks the app to sweep (POST /api/internal/chat/unanswered,
--    the app's scheduler secret, as notification deliveries). The app marks
--    each one once and tells the person (in the app; in their chat app), and
--    the agent's owners once an hour per agent. Idle minutes make no request.
-- 3. An index for that check: open requests by when they arrived.
-- 4. pm.mark_unanswered_chat(): the marking itself, one statement that
--    re-tests each request as it marks it (a claim that lands meanwhile is
--    never marked) and returns the ones it marked. Two minutes when the
--    agent shows no sign of working; ten while it does (a live lease on any
--    open conversation or request; never a heartbeat, which host scripts
--    publish even while an agent is hung), so a busy agent does not lose
--    requests. chat_messages.missed records which:
--    true for a request marked while the agent showed no sign of working,
--    the only kind that counts toward Not responding.
-- 5. pm.chat_timelines is read only while AI agents is on, as every other
--    chat table (a restrictive module policy, as its realtime feed).
--
-- Additive and safe to run twice. The previous release's code never writes
-- 'unanswered' and lists requests by the statuses it knows.

-- ---------------------------------------------------------------------------
-- 1. The status
-- ---------------------------------------------------------------------------
ALTER TABLE pm.chat_messages DROP CONSTRAINT IF EXISTS chat_messages_direction_status;
ALTER TABLE pm.chat_messages
  ADD CONSTRAINT chat_messages_direction_status CHECK (
    (direction = 'inbound' AND status IN ('pending', 'notified', 'replied', 'handled', 'unrouted', 'context', 'unanswered'))
    OR (direction = 'outbound' AND status IN ('sent', 'failed'))
  );

ALTER TABLE pm.chat_messages ADD COLUMN IF NOT EXISTS missed boolean;
COMMENT ON COLUMN pm.chat_messages.missed IS
  'For a request marked unanswered: true when its agent showed no sign of working then (a true miss, counted toward Not responding), false when it was busy past the longer wait. Null otherwise.';

-- ---------------------------------------------------------------------------
-- 3. Open requests by arrival (the sweep and its kick read only these)
-- ---------------------------------------------------------------------------
CREATE INDEX IF NOT EXISTS idx_chat_messages_open_requests
  ON pm.chat_messages (created_at)
  WHERE direction = 'inbound' AND status IN ('pending', 'notified') AND agent_id IS NOT NULL;

-- ---------------------------------------------------------------------------
-- 4. The marking
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION pm.mark_unanswered_chat(p_limit integer DEFAULT 200)
RETURNS TABLE (id uuid, connection_id uuid, agent_id uuid, member_id uuid, claimed_at timestamptz, created_at timestamptz, missed boolean)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pm
AS $$
BEGIN
  RETURN QUERY
  WITH open AS (
    SELECT m.id, m.agent_id, m.chat_conversation_id, m.claimed_at, m.claim_expires_at, m.created_at
    FROM pm.chat_messages m
    WHERE m.direction = 'inbound' AND m.status IN ('pending', 'notified') AND m.agent_id IS NOT NULL
      AND m.is_request AND m.created_at > now() - interval '1 day'
  ), busy AS (
    SELECT DISTINCT o.agent_id FROM open o
    WHERE EXISTS (SELECT 1 FROM pm.chat_conversations c WHERE c.holder_agent_id = o.agent_id AND c.claim_expires_at > now())
       OR EXISTS (SELECT 1 FROM pm.chat_messages x WHERE x.agent_id = o.agent_id AND x.direction = 'inbound' AND x.status IN ('pending', 'notified') AND x.claim_expires_at > now())
  ), due AS (
    SELECT o.id, (o.agent_id NOT IN (SELECT b.agent_id FROM busy b)) AS miss
    FROM open o
    WHERE (o.claimed_at IS NOT NULL AND o.claim_expires_at <= now())
       OR (o.claimed_at IS NULL
           AND o.created_at <= now() - CASE WHEN o.agent_id IN (SELECT b.agent_id FROM busy b) THEN interval '10 minutes' ELSE interval '2 minutes' END
           AND NOT EXISTS (SELECT 1 FROM pm.chat_conversations c
                           WHERE c.id = o.chat_conversation_id AND c.holder_agent_id = o.agent_id AND c.claim_expires_at > now()))
    ORDER BY o.created_at
    LIMIT greatest(1, least(coalesce(p_limit, 200), 500))
  )
  UPDATE pm.chat_messages m
  SET status = 'unanswered', missed = due.miss
  FROM due
  WHERE m.id = due.id
    -- Re-tested as it is marked: a reply, a handled mark or a claim that landed meanwhile wins.
    AND m.status IN ('pending', 'notified')
    AND (m.claimed_at IS NULL OR m.claim_expires_at <= now())
  RETURNING m.id, m.connection_id, m.agent_id, m.member_id, m.claimed_at, m.created_at, m.missed;
END;
$$;

REVOKE ALL ON FUNCTION pm.mark_unanswered_chat(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION pm.mark_unanswered_chat(integer) TO service_role;

-- ---------------------------------------------------------------------------
-- 2. The kick
-- ---------------------------------------------------------------------------
-- Whether any request is overdue: unclaimed two minutes after it arrived, or
-- claimed and its lease ran out. Only the last day counts (older ones were
-- swept, or arrived before this update). Returns the pg_net request id, or null.
CREATE OR REPLACE FUNCTION pm.chat_unanswered_kick()
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pm
AS $$
DECLARE
  app_url text;
  secret text;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pm.chat_messages m
    WHERE m.direction = 'inbound' AND m.status IN ('pending', 'notified') AND m.agent_id IS NOT NULL
      AND m.is_request AND m.created_at > now() - interval '1 day'
      AND ((m.claimed_at IS NULL AND m.created_at <= now() - interval '2 minutes')
        OR (m.claimed_at IS NOT NULL AND m.claim_expires_at <= now()))
  ) THEN
    RETURN NULL;
  END IF;

  SELECT decrypted_secret INTO app_url FROM vault.decrypted_secrets WHERE name = 'pm_webhook_scheduler_url';
  SELECT decrypted_secret INTO secret FROM vault.decrypted_secrets WHERE name = 'pm_webhook_scheduler_secret';
  IF app_url IS NULL OR secret IS NULL THEN
    RAISE NOTICE 'webhook_scheduler_url or webhook_scheduler_secret is missing from Vault; unanswered chat waits for the app';
    RETURN NULL;
  END IF;

  RETURN net.http_post(
    url := rtrim(app_url, '/') || '/api/internal/chat/unanswered',
    headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || secret),
    body := '{"source":"pg_cron"}'::jsonb,
    timeout_milliseconds := 60000
  );
END;
$$;

REVOKE ALL ON FUNCTION pm.chat_unanswered_kick() FROM PUBLIC, anon, authenticated, service_role;

-- Supabase only: skipped where pg_cron or pg_net is unavailable (PGlite).
-- Re-running cron.schedule updates the job in place.
DO $do$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_available_extensions WHERE name = 'pg_cron')
     AND EXISTS (SELECT 1 FROM pg_available_extensions WHERE name = 'pg_net') THEN
    CREATE EXTENSION IF NOT EXISTS pg_cron;
    CREATE EXTENSION IF NOT EXISTS pg_net;
    PERFORM cron.schedule('pm-chat-unanswered', '* * * * *', $job$SELECT pm.chat_unanswered_kick();$job$);
  ELSE
    RAISE NOTICE 'pg_cron or pg_net is unavailable here; unanswered chat will not be kicked';
  END IF;
END;
$do$;

-- ---------------------------------------------------------------------------
-- 5. Chat timelines follow the AI agents module
-- ---------------------------------------------------------------------------
DROP POLICY IF EXISTS chat_timelines_module_on ON pm.chat_timelines;
CREATE POLICY chat_timelines_module_on ON pm.chat_timelines AS RESTRICTIVE FOR ALL TO authenticated
  USING ((select pm.module_enabled('agents')));
