-- Live chat: an agent's answer in the app shows as it is written, with the
-- real steps it takes, and the person can stop it.
--
-- - pm.chat_messages gains steps (the steps an answer took, a small summary
--   stored once on the reply: at most 30), worked_ms (how long the agent
--   worked on it) and stop_requested_at (the person asked to stop the
--   answer to this request). All nullable; the previous release never reads
--   or writes them.
-- - pm.chat_start: claims a request for an agent's worker in one call (the
--   message and its conversation, as the claim routes do one at a time),
--   with one write to the person's timeline. A stopped request is marked
--   handled instead of being claimed again.
-- - pm.chat_stream_state: what the progress route checks on a cache miss,
--   in one read (the lease, the connection, the agent's autonomy, a live
--   pass for the person).
-- - pm.chat_record_app_reply: an agent's answer in the app in one
--   transaction (the reply with its steps, the request replied and its lease
--   let go, the conversation's lease let go, typing off), with one write to
--   the person's timeline.
-- - pm.touch_chat_timeline and pm.touch_chat_timeline_lease skip while
--   pm.chat_batch is on for the transaction (set only by the two functions
--   above, which touch the timeline once themselves).
-- - Realtime: the private broadcast topic pm:chat:<member id>:<agent id>
--   carries the live text and steps. Policy "pm: chat progress" on
--   realtime.messages lets a signed-in member receive their own topics only
--   (no insert policy: only the server sends, with the service role). Where
--   Realtime is not installed, or the policy cannot be made, this part is
--   skipped and streaming stays off (pm.chat_live_ready answers false).
--
-- Additive and safe to run twice. The previous release's code never calls
-- the new functions; the triggers behave as before when the flag is unset.

ALTER TABLE pm.chat_messages ADD COLUMN IF NOT EXISTS steps jsonb;
ALTER TABLE pm.chat_messages ADD COLUMN IF NOT EXISTS worked_ms integer;
ALTER TABLE pm.chat_messages ADD COLUMN IF NOT EXISTS stop_requested_at timestamptz;

ALTER TABLE pm.chat_messages DROP CONSTRAINT IF EXISTS chat_messages_live_check;
ALTER TABLE pm.chat_messages
  ADD CONSTRAINT chat_messages_live_check CHECK (
    (steps IS NULL OR (CASE WHEN jsonb_typeof(steps) = 'array' THEN jsonb_array_length(steps) <= 30 AND octet_length(steps::text) <= 30000 ELSE false END))
    AND (worked_ms IS NULL OR worked_ms BETWEEN 0 AND 604800000)
  );

COMMENT ON COLUMN pm.chat_messages.steps IS
  'An agent''s answer: the steps it took ([{ id, tool, label, status, started_at, ms, object }], at most 30), stored once with the reply. Null: none recorded.';
COMMENT ON COLUMN pm.chat_messages.worked_ms IS
  'An agent''s answer: how long it worked on it, in milliseconds. Null: not recorded.';
COMMENT ON COLUMN pm.chat_messages.stop_requested_at IS
  'A request: when the person asked to stop its answer. Its worker stops; it is never claimed again. A reply: copied from its request, the answer was stopped part way (the app shows Stopped).';

-- ---------------------------------------------------------------------------
-- The timeline triggers skip inside a batch that touches it once itself
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION pm.touch_chat_timeline()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pm
AS $$
BEGIN
  IF NEW.member_id IS NULL OR NEW.agent_id IS NULL OR NOT coalesce(NEW.is_request, true) THEN
    RETURN NULL;
  END IF;
  IF current_setting('pm.chat_batch', true) = 'on' THEN
    RETURN NULL;
  END IF;
  INSERT INTO pm.chat_timelines AS t (member_id, agent_id, last_message_at, updated_at)
  VALUES (NEW.member_id, NEW.agent_id, NEW.created_at, now())
  ON CONFLICT (member_id, agent_id) DO UPDATE
  SET last_message_at = greatest(t.last_message_at, EXCLUDED.last_message_at),
      updated_at = now();
  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION pm.touch_chat_timeline() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION pm.touch_chat_timeline_lease()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pm
AS $$
BEGIN
  IF current_setting('pm.chat_batch', true) = 'on' THEN
    RETURN NULL;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pm.chat_connections c WHERE c.id = NEW.connection_id AND c.provider = 'app') THEN
    RETURN NULL;
  END IF;
  UPDATE pm.chat_timelines t SET updated_at = now()
  FROM (
    SELECT DISTINCT m.member_id, m.agent_id FROM pm.chat_messages m
    WHERE m.chat_conversation_id = NEW.id AND m.direction = 'inbound' AND m.member_id IS NOT NULL AND m.agent_id IS NOT NULL
    LIMIT 5
  ) s
  WHERE t.member_id = s.member_id AND t.agent_id = s.agent_id;
  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION pm.touch_chat_timeline_lease() FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Start: claim a request and its conversation for one worker, at once
-- ---------------------------------------------------------------------------
-- Outcomes: claimed or renewed (claimed_at, expires_at, conversation_id,
-- status, member_id), not_found, done (status), stopped (marked handled
-- now), held (subject, holder). The same lease rules as pm.chat_claim:
-- a live lease of another agent or worker is theirs; claiming again renews.
CREATE OR REPLACE FUNCTION pm.chat_start(p_message uuid, p_agent uuid, p_instance text, p_lease_minutes integer DEFAULT 30)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = pm
AS $$
DECLARE
  v_now timestamptz := clock_timestamp();
  v_lease interval := make_interval(mins => least(greatest(coalesce(p_lease_minutes, 30), 1), 240));
  v_status text;
  v_member uuid;
  v_request boolean;
  v_created timestamptz;
  v_instance text;
  v_claimed timestamptz;
  v_expires timestamptz;
  v_stop timestamptz;
  v_conv uuid;
  v_holder uuid;
  v_holder_instance text;
  v_conv_claimed timestamptz;
  v_conv_expires timestamptz;
  v_message_mine boolean;
  v_conv_mine boolean;
BEGIN
  SELECT m.status, m.member_id, m.is_request, m.created_at, m.claim_instance, m.claimed_at, m.claim_expires_at, m.stop_requested_at, m.chat_conversation_id
    INTO v_status, v_member, v_request, v_created, v_instance, v_claimed, v_expires, v_stop, v_conv
  FROM pm.chat_messages m
  WHERE m.id = p_message AND m.direction = 'inbound' AND m.agent_id = p_agent
  FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('outcome', 'not_found');
  END IF;
  IF v_status IN ('replied', 'handled') THEN
    RETURN jsonb_build_object('outcome', 'done', 'status', v_status);
  END IF;
  -- The person asked to stop it: never started again.
  IF v_stop IS NOT NULL THEN
    UPDATE pm.chat_messages
      SET status = 'handled', handled_at = v_now, claim_instance = NULL, claimed_at = NULL, claim_expires_at = NULL
    WHERE id = p_message;
    RETURN jsonb_build_object('outcome', 'stopped', 'stop_requested_at', v_stop);
  END IF;

  v_message_mine := v_expires IS NOT NULL AND v_expires > v_now AND v_instance IS NOT DISTINCT FROM p_instance;
  IF v_expires IS NOT NULL AND v_expires > v_now AND NOT v_message_mine THEN
    RETURN jsonb_build_object('outcome', 'held', 'subject', 'message', 'holder', jsonb_build_object(
      'agent_id', p_agent, 'agent_name', (SELECT t.name FROM pm.team_members t WHERE t.id = p_agent),
      'instance_id', v_instance, 'claimed_at', v_claimed, 'expires_at', v_expires));
  END IF;

  -- A message recorded before the runtime update finds its conversation on first use.
  IF v_conv IS NULL THEN
    v_conv := pm.ensure_chat_conversation(p_message);
  END IF;
  IF v_conv IS NOT NULL THEN
    SELECT c.holder_agent_id, c.holder_instance, c.claimed_at, c.claim_expires_at
      INTO v_holder, v_holder_instance, v_conv_claimed, v_conv_expires
    FROM pm.chat_conversations c WHERE c.id = v_conv
    FOR UPDATE;
    v_conv_mine := v_conv_expires IS NOT NULL AND v_conv_expires > v_now AND v_holder = p_agent AND v_holder_instance IS NOT DISTINCT FROM p_instance;
    IF v_holder IS NOT NULL AND v_conv_expires IS NOT NULL AND v_conv_expires > v_now AND NOT v_conv_mine THEN
      RETURN jsonb_build_object('outcome', 'held', 'subject', 'conversation', 'holder', jsonb_build_object(
        'agent_id', v_holder, 'agent_name', (SELECT t.name FROM pm.team_members t WHERE t.id = v_holder),
        'instance_id', v_holder_instance, 'claimed_at', v_conv_claimed, 'expires_at', v_conv_expires));
    END IF;
  END IF;

  -- Both leases, then the person's timeline once.
  PERFORM set_config('pm.chat_batch', 'on', true);
  UPDATE pm.chat_messages
    SET claim_instance = p_instance, claimed_at = CASE WHEN v_message_mine THEN claimed_at ELSE v_now END, claim_expires_at = v_now + v_lease
  WHERE id = p_message;
  IF v_conv IS NOT NULL THEN
    UPDATE pm.chat_conversations
      SET holder_agent_id = p_agent, holder_instance = p_instance,
          claimed_at = CASE WHEN v_conv_mine THEN claimed_at ELSE v_now END, claim_expires_at = v_now + v_lease
    WHERE id = v_conv;
  END IF;
  PERFORM set_config('pm.chat_batch', 'off', true);
  IF v_member IS NOT NULL AND coalesce(v_request, true) THEN
    INSERT INTO pm.chat_timelines AS t (member_id, agent_id, last_message_at, updated_at)
    VALUES (v_member, p_agent, v_created, now())
    ON CONFLICT (member_id, agent_id) DO UPDATE
    SET last_message_at = greatest(t.last_message_at, EXCLUDED.last_message_at), updated_at = now();
  END IF;

  RETURN jsonb_build_object(
    'outcome', CASE WHEN v_message_mine THEN 'renewed' ELSE 'claimed' END,
    'claimed_at', CASE WHEN v_message_mine THEN v_claimed ELSE v_now END,
    'expires_at', v_now + v_lease,
    'conversation_id', v_conv,
    'status', v_status,
    'member_id', v_member);
END;
$$;

REVOKE ALL ON FUNCTION pm.chat_start(uuid, uuid, text, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION pm.chat_start(uuid, uuid, text, integer) TO service_role;

-- ---------------------------------------------------------------------------
-- What a progress post checks, in one read
-- ---------------------------------------------------------------------------
-- The request routed to this agent (null when it is not), its lease, its
-- connection, the agent's autonomy level, and whether a pass for the person
-- was minted since the lease began (a company agent answering a person).
CREATE OR REPLACE FUNCTION pm.chat_stream_state(p_message uuid, p_agent uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SET search_path = pm
AS $$
  SELECT jsonb_build_object(
    'status', m.status,
    'member_id', m.member_id,
    'is_request', m.is_request,
    'claim_instance', m.claim_instance,
    'claimed_at', m.claimed_at,
    'claim_expires_at', m.claim_expires_at,
    'chat_conversation_id', m.chat_conversation_id,
    'stop_requested_at', m.stop_requested_at,
    'provider', c.provider,
    'kind', c.kind,
    'enabled', c.enabled,
    'autonomy', a.autonomy,
    'personal_agent', a.delegate_of IS NOT NULL,
    'pass', m.member_id IS NOT NULL AND m.claimed_at IS NOT NULL AND EXISTS (
      SELECT 1 FROM pm.delegation_tokens d
      WHERE d.agent_id = p_agent AND d.principal_id = m.member_id AND d.revoked_at IS NULL
        AND d.created_at >= m.claimed_at - interval '1 minute'))
  FROM pm.chat_messages m
  JOIN pm.chat_connections c ON c.id = m.connection_id
  JOIN pm.team_members a ON a.id = p_agent
  WHERE m.id = p_message AND m.direction = 'inbound' AND m.agent_id = p_agent;
$$;

REVOKE ALL ON FUNCTION pm.chat_stream_state(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION pm.chat_stream_state(uuid, uuid) TO service_role;

-- ---------------------------------------------------------------------------
-- An answer in the app, in one transaction
-- ---------------------------------------------------------------------------
-- The reply row (with steps and worked_ms when given, and the request's
-- stop_requested_at when the person stopped it), the request replied
-- (and its lease let go when p_release), the conversation's lease let go
-- when this worker holds it, typing off, then the timeline once. Answers
-- the reply's id. The server checked the lease and every gate before.
CREATE OR REPLACE FUNCTION pm.chat_record_app_reply(
  p_message uuid, p_agent uuid, p_instance text, p_text text, p_steps jsonb DEFAULT NULL, p_worked_ms integer DEFAULT NULL, p_release boolean DEFAULT false
)
RETURNS uuid
LANGUAGE plpgsql
SET search_path = pm
AS $$
DECLARE
  v_reply uuid;
  v_now timestamptz := now();
  m record;
BEGIN
  SELECT id, connection_id, conversation_id, member_id, chat_conversation_id, stop_requested_at INTO m
  FROM pm.chat_messages WHERE id = p_message AND direction = 'inbound' AND agent_id = p_agent
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'chat_record_app_reply: no such request for this agent' USING ERRCODE = 'P0002';
  END IF;
  PERFORM set_config('pm.chat_batch', 'on', true);
  INSERT INTO pm.chat_messages (connection_id, direction, status, conversation_id, thread_id, is_direct, member_id, agent_id, reply_to_id, text, steps, worked_ms, stop_requested_at)
  VALUES (m.connection_id, 'outbound', 'sent', m.conversation_id, NULL, true, m.member_id, p_agent, p_message, p_text, p_steps, p_worked_ms, m.stop_requested_at)
  RETURNING id INTO v_reply;
  IF p_release THEN
    UPDATE pm.chat_messages
      SET status = 'replied', handled_at = v_now, claim_instance = NULL, claimed_at = NULL, claim_expires_at = NULL
    WHERE id = p_message;
    IF m.chat_conversation_id IS NOT NULL THEN
      UPDATE pm.chat_conversations
        SET holder_agent_id = NULL, holder_instance = NULL, claimed_at = NULL, claim_expires_at = NULL
      WHERE id = m.chat_conversation_id AND holder_agent_id = p_agent AND holder_instance IS NOT DISTINCT FROM p_instance;
    END IF;
  ELSE
    UPDATE pm.chat_messages SET status = 'replied', handled_at = v_now WHERE id = p_message;
  END IF;
  PERFORM set_config('pm.chat_batch', 'off', true);
  IF m.member_id IS NOT NULL THEN
    INSERT INTO pm.chat_timelines AS t (member_id, agent_id, last_message_at, updated_at, typing_until)
    VALUES (m.member_id, p_agent, v_now, v_now, NULL)
    ON CONFLICT (member_id, agent_id) DO UPDATE
    SET last_message_at = greatest(t.last_message_at, EXCLUDED.last_message_at), updated_at = v_now, typing_until = NULL;
  END IF;
  RETURN v_reply;
END;
$$;

REVOKE ALL ON FUNCTION pm.chat_record_app_reply(uuid, uuid, text, text, jsonb, integer, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION pm.chat_record_app_reply(uuid, uuid, text, text, jsonb, integer, boolean) TO service_role;

-- ---------------------------------------------------------------------------
-- Realtime: each person's own progress topics, private
-- ---------------------------------------------------------------------------
DO $$
BEGIN
  IF to_regclass('realtime.messages') IS NULL
     OR to_regprocedure('realtime.topic()') IS NULL
     OR NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'realtime' AND table_name = 'messages' AND column_name = 'extension') THEN
    RAISE NOTICE 'live chat: Realtime broadcast authorization is not installed here, so answers do not stream';
    RETURN;
  END IF;
  EXECUTE 'DROP POLICY IF EXISTS "pm: chat progress" ON realtime.messages';
  EXECUTE 'CREATE POLICY "pm: chat progress" ON realtime.messages FOR SELECT TO authenticated USING ('
    || 'realtime.messages.extension = ''broadcast'''
    || ' AND split_part(realtime.topic(), '':'', 1) = ''pm'''
    || ' AND split_part(realtime.topic(), '':'', 2) = ''chat'''
    || ' AND split_part(realtime.topic(), '':'', 3) = (SELECT pm.current_team_member_id())::text'
    || ' AND (SELECT pm.module_enabled(''agents'')))';
EXCEPTION WHEN insufficient_privilege THEN
  RAISE NOTICE 'live chat: no permission to add the Realtime policy here, so answers do not stream';
END $$;

-- Whether live answers can stream here: Realtime is installed and the policy is in place.
CREATE OR REPLACE FUNCTION pm.chat_live_ready()
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path = pm
AS $$
  -- Catalog reads only: the server's role may have no USAGE on schema realtime.
  SELECT EXISTS (SELECT 1 FROM pg_catalog.pg_policies WHERE schemaname = 'realtime' AND tablename = 'messages' AND policyname = 'pm: chat progress');
$$;

REVOKE ALL ON FUNCTION pm.chat_live_ready() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION pm.chat_live_ready() TO service_role;
