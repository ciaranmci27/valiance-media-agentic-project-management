-- Quotes in in-app chat: a person quotes parts of messages in their
-- conversation with an agent, each with a reply of its own.
--
-- 1. pm.chat_messages.quotes: what a message quotes, in order (at most 5):
--    [{ message_id, excerpt, note, from, author }]. The server checks each
--    excerpt is in a message of the same person's conversation with the
--    same agent before it stores it. Null when it quotes nothing.
--    At most 40000 characters as text: room for the most the API takes
--    (5 excerpts of 1000, 8000 of replies) with quotes and backslashes
--    escaped; the server answers 422 quotes_too_long before anything bigger.
-- 2. pm.chat_messages.quote_notes: the replies under its quotes joined by
--    line breaks (generated from quotes by pm.chat_quote_notes), so search
--    finds what a person wrote under a quote. Excerpts are not searched:
--    they copy other messages and would double every hit.
-- 3. pm.apply_data_retention (daily) blanks a message's quotes with its
--    text. The body is the previous one (20261206400000_assistant_setup.sql)
--    with only the chat step changed: SET text = '', quotes = NULL, for a
--    message with text or quotes.
--
-- Additive and safe to run twice. The previous release's code never reads
-- or writes the new columns.

-- ---------------------------------------------------------------------------
-- 1. Quotes
-- ---------------------------------------------------------------------------
ALTER TABLE pm.chat_messages ADD COLUMN IF NOT EXISTS quotes jsonb;
ALTER TABLE pm.chat_messages DROP CONSTRAINT IF EXISTS chat_messages_quotes_check;
ALTER TABLE pm.chat_messages
  ADD CONSTRAINT chat_messages_quotes_check CHECK (quotes IS NULL OR (
    jsonb_typeof(quotes) = 'array' AND jsonb_array_length(quotes) BETWEEN 1 AND 5 AND length(quotes::text) <= 40000));

-- ---------------------------------------------------------------------------
-- 2. The replies under quotes, for search
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION pm.chat_quote_notes(p_quotes jsonb)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path = pm
AS $$
  SELECT CASE WHEN jsonb_typeof(p_quotes) = 'array' THEN (
    SELECT nullif(string_agg(q.value ->> 'note', E'\n' ORDER BY q.ord), '')
    FROM jsonb_array_elements(p_quotes) WITH ORDINALITY AS q(value, ord)
    WHERE coalesce(q.value ->> 'note', '') <> ''
  ) END
$$;

REVOKE ALL ON FUNCTION pm.chat_quote_notes(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION pm.chat_quote_notes(jsonb) TO service_role;

ALTER TABLE pm.chat_messages
  ADD COLUMN IF NOT EXISTS quote_notes text GENERATED ALWAYS AS (pm.chat_quote_notes(quotes)) STORED;

-- Retention finds messages that still hold quotes.
CREATE INDEX IF NOT EXISTS idx_chat_messages_created_quotes
  ON pm.chat_messages (created_at) WHERE quotes IS NOT NULL;

-- ---------------------------------------------------------------------------
-- 3. Retention blanks quotes with the text
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION pm.apply_data_retention()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pm
AS $$
DECLARE
  batch constant integer := 5000;
  max_rounds constant integer := 20;
  s record;
  v_cutoff timestamptz;
  v_n integer;
  v_round integer;
  v_deliveries integer := 0;
  v_events integer := 0;
  v_health integer := 0;
  v_activities integer := 0;
  v_runs integer := 0;
  v_chat integer := 0;
  v_memories integer := 0;
BEGIN
  IF NOT pg_try_advisory_xact_lock(hashtext('pm.apply_data_retention')) THEN
    RETURN jsonb_build_object('skipped', true);
  END IF;
  SELECT webhook_retention_days, agent_health_history_days, agent_activity_retention_days,
    agent_run_retention_days, chat_retention_days
  INTO s FROM pm.business_settings LIMIT 1;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('skipped', true);
  END IF;

  -- Webhooks: finished deliveries, then events no delivery needs any more.
  IF s.webhook_retention_days IS NOT NULL THEN
    v_cutoff := now() - make_interval(days => s.webhook_retention_days);
    v_round := 0;
    LOOP
      DELETE FROM pm.webhook_deliveries WHERE id IN (
        SELECT d.id FROM pm.webhook_deliveries d
        WHERE d.status IN ('succeeded', 'failed') AND d.created_at < v_cutoff
        LIMIT batch);
      GET DIAGNOSTICS v_n = ROW_COUNT;
      v_deliveries := v_deliveries + v_n;
      v_round := v_round + 1;
      EXIT WHEN v_n < batch OR v_round >= max_rounds;
    END LOOP;
    v_round := 0;
    LOOP
      DELETE FROM pm.webhook_events WHERE id IN (
        SELECT ev.id FROM pm.webhook_events ev
        WHERE ev.created_at < v_cutoff
          AND NOT EXISTS (SELECT 1 FROM pm.webhook_deliveries d WHERE d.webhook_event_id = ev.id)
        LIMIT batch);
      GET DIAGNOSTICS v_n = ROW_COUNT;
      v_events := v_events + v_n;
      v_round := v_round + 1;
      EXIT WHEN v_n < batch OR v_round >= max_rounds;
    END LOOP;
  END IF;

  -- Uptime history: the newest row per agent stays, so its state is known.
  IF s.agent_health_history_days IS NOT NULL THEN
    v_cutoff := now() - make_interval(days => s.agent_health_history_days);
    v_round := 0;
    LOOP
      DELETE FROM pm.agent_health_history WHERE id IN (
        SELECT h.id FROM pm.agent_health_history h
        WHERE h.changed_at < v_cutoff
          AND EXISTS (SELECT 1 FROM pm.agent_health_history newer
                      WHERE newer.member_id = h.member_id AND newer.changed_at > h.changed_at)
        LIMIT batch);
      GET DIAGNOSTICS v_n = ROW_COUNT;
      v_health := v_health + v_n;
      v_round := v_round + 1;
      EXIT WHEN v_n < batch OR v_round >= max_rounds;
    END LOOP;
  END IF;

  -- Agent events: billing events (what agent time was billed from) stay.
  IF s.agent_activity_retention_days IS NOT NULL THEN
    v_cutoff := now() - make_interval(days => s.agent_activity_retention_days);
    v_round := 0;
    LOOP
      DELETE FROM pm.agent_activities WHERE id IN (
        SELECT a.id FROM pm.agent_activities a
        WHERE a.created_at < v_cutoff AND a.activity_type NOT LIKE 'billing.%'
        LIMIT batch);
      GET DIAGNOSTICS v_n = ROW_COUNT;
      v_activities := v_activities + v_n;
      v_round := v_round + 1;
      EXIT WHEN v_n < batch OR v_round >= max_rounds;
    END LOOP;
  END IF;

  -- Finished runs, unless an unfinished run, an open delegation or a pending
  -- delivery still needs them.
  IF s.agent_run_retention_days IS NOT NULL THEN
    v_cutoff := now() - make_interval(days => s.agent_run_retention_days);
    PERFORM set_config('pm.data_retention', 'on', true);
    v_round := 0;
    LOOP
      DELETE FROM pm.agent_runs WHERE id IN (
        SELECT r.id FROM pm.agent_runs r
        WHERE r.status <> 'running' AND r.finished_at < v_cutoff
          AND NOT EXISTS (SELECT 1 FROM pm.agent_runs c
                          WHERE (c.parent_run_id = r.id OR c.root_run_id = r.id) AND c.status IN ('running', 'waiting'))
          -- The whole tree goes together: none of it while any run in it is
          -- unfinished or finished inside the window.
          AND NOT EXISTS (SELECT 1 FROM pm.agent_runs o
                          WHERE (o.id = coalesce(r.root_run_id, r.id) OR o.root_run_id = coalesce(r.root_run_id, r.id))
                            AND (o.finished_at IS NULL OR o.finished_at >= v_cutoff))
          AND NOT EXISTS (SELECT 1 FROM pm.task_delegations dl JOIN pm.tasks t ON t.id = dl.task_id
                          WHERE dl.run_id = r.id AND t.status <> 'done' AND t.deleted_at IS NULL)
          AND NOT EXISTS (SELECT 1 FROM pm.webhook_events ev JOIN pm.webhook_deliveries d ON d.webhook_event_id = ev.id
                          WHERE ev.resource_type = 'run' AND ev.resource_id = r.id AND d.status IN ('pending', 'delivering'))
        LIMIT batch);
      GET DIAGNOSTICS v_n = ROW_COUNT;
      v_runs := v_runs + v_n;
      v_round := v_round + 1;
      EXIT WHEN v_n < batch OR v_round >= max_rounds;
    END LOOP;
    PERFORM set_config('pm.data_retention', 'off', true);
  END IF;

  -- Chat text is blanked, the row stays: its dedupe key (a provider retry,
  -- the one on-hold notice) and its place in the thread still count. A
  -- message still waiting for its assistant, or for a delivery, keeps it.
  IF s.chat_retention_days IS NOT NULL THEN
    v_cutoff := now() - make_interval(days => s.chat_retention_days);
    v_round := 0;
    LOOP
      UPDATE pm.chat_messages SET text = '', quotes = NULL WHERE id IN (
        SELECT m.id FROM pm.chat_messages m
        WHERE (m.text <> '' OR m.quotes IS NOT NULL) AND m.created_at < v_cutoff
          AND NOT (m.direction = 'inbound' AND m.status IN ('pending', 'notified'))
          AND NOT EXISTS (SELECT 1 FROM pm.webhook_events ev JOIN pm.webhook_deliveries d ON d.webhook_event_id = ev.id
                          WHERE ev.resource_type = 'chat_message' AND ev.resource_id = m.id AND d.status IN ('pending', 'delivering'))
        LIMIT batch);
      GET DIAGNOSTICS v_n = ROW_COUNT;
      v_chat := v_chat + v_n;
      v_round := v_round + 1;
      EXIT WHEN v_n < batch OR v_round >= max_rounds;
    END LOOP;
  END IF;

  -- A person's forgotten memories (AI > Your assistant, Forget): Undo brings
  -- them back for a day, then they go for good. Always on: they are the
  -- person's, and they asked for them gone.
  v_round := 0;
  LOOP
    DELETE FROM pm.project_context WHERE id IN (
      SELECT c.id FROM pm.project_context c
      WHERE c.scope_type = 'member' AND NOT c.is_active AND c.updated_at < now() - interval '24 hours'
      LIMIT batch);
    GET DIAGNOSTICS v_n = ROW_COUNT;
    v_memories := v_memories + v_n;
    v_round := v_round + 1;
    EXIT WHEN v_n < batch OR v_round >= max_rounds;
  END LOOP;

  IF v_deliveries + v_events + v_health + v_activities + v_runs + v_chat + v_memories > 0 THEN
    INSERT INTO pm.api_audit_log (method, endpoint, entity_type, request_body, status_code, via)
    VALUES ('DELETE', '/app/data/retention', 'business_settings', jsonb_build_object(
      'webhook_deliveries', v_deliveries, 'webhook_events', v_events, 'agent_health_history', v_health,
      'agent_activities', v_activities, 'agent_runs', v_runs, 'chat_texts', v_chat, 'forgotten_memories', v_memories), 200, 'app');
  END IF;
  RETURN jsonb_build_object(
    'webhook_deliveries', v_deliveries,
    'webhook_events', v_events,
    'agent_health_history', v_health,
    'agent_activities', v_activities,
    'agent_runs', v_runs,
    'chat_texts', v_chat,
    'forgotten_memories', v_memories
  );
END;
$$;

REVOKE ALL ON FUNCTION pm.apply_data_retention() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION pm.apply_data_retention() TO service_role;
