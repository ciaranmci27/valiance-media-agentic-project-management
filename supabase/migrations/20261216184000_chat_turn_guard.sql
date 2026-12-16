-- Keep only ids, counts and an idempotency hash here. Message retention still
-- removes the actual text, quotes and files from their usual columns.
ALTER TABLE pm.chat_messages ADD COLUMN IF NOT EXISTS turn_guard jsonb;

-- Runs before link_chat_conversation, taking locks in chat_start's order.
-- The existing conversation lease protects any tools still stopping.
CREATE OR REPLACE FUNCTION pm.guard_chat_turn()
RETURNS trigger LANGUAGE plpgsql SET search_path = pm AS $$
DECLARE
  parent pm.chat_messages%ROWTYPE;
  interrupt uuid := (NEW.turn_guard->>'interrupt_of')::uuid;
  cutoff timestamptz;
  stopped timestamptz := clock_timestamp();
  answered boolean;
BEGIN
  -- Includes legacy replies and a delayed approval, even if their lease check
  -- ran before the interrupt. Ordinary Stop can still save partial text.
  IF NEW.direction = 'outbound' THEN
    IF NOT EXISTS (SELECT 1 FROM pm.chat_connections WHERE id = NEW.connection_id AND provider = 'app') THEN
      RETURN NEW;
    END IF;
    SELECT turn_guard, status INTO parent.turn_guard, parent.status
      FROM pm.chat_messages WHERE id = NEW.reply_to_id FOR UPDATE;
    IF parent.turn_guard ? 'superseded_by'
      OR (parent.turn_guard ? 'interrupt_of' AND parent.status IN ('replied','handled')) THEN
      RAISE EXCEPTION 'chat_superseded' USING ERRCODE = 'PCT01';
    END IF;
    RETURN NEW;
  END IF;

  SELECT * INTO parent FROM pm.chat_messages
    WHERE id = coalesce(interrupt, (NEW.turn_guard->>'after_reply_to')::uuid)
      AND direction = 'inbound' AND is_request AND is_direct
      AND member_id = NEW.member_id AND agent_id = NEW.agent_id
      AND connection_id = NEW.connection_id AND conversation_id = NEW.conversation_id
      AND EXISTS (SELECT 1 FROM pm.chat_connections WHERE id = NEW.connection_id AND provider = 'app' AND enabled)
    FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'chat_target_missing' USING ERRCODE = 'PCT02';
  END IF;
  PERFORM 1 FROM pm.chat_conversations WHERE id = parent.chat_conversation_id FOR UPDATE;
  SELECT context_reset_at INTO cutoff FROM pm.chat_timelines
    WHERE member_id = NEW.member_id AND agent_id = NEW.agent_id FOR UPDATE;
  IF parent.created_at < cutoff OR parent.stop_requested_at IS NOT NULL OR NEW.status <> 'pending'
    OR EXISTS (
      SELECT 1 FROM pm.chat_messages m
      WHERE m.connection_id = parent.connection_id AND m.conversation_id = parent.conversation_id
        AND m.created_at >= parent.created_at AND m.dedupe_key LIKE 'app:notice:topic:%'
    ) OR EXISTS (
      SELECT 1 FROM pm.chat_messages m
      WHERE m.connection_id = parent.connection_id AND m.conversation_id = parent.conversation_id
        AND m.member_id = NEW.member_id AND m.agent_id = NEW.agent_id
        AND m.direction = 'inbound' AND m.is_request AND m.id <> parent.id
        AND ((m.created_at, m.id) > (parent.created_at, parent.id)
          OR m.status IN ('pending','notified') OR (m.status = 'unanswered' AND m.created_at > now() - interval '24 hours'))
    ) THEN
    RAISE EXCEPTION 'chat_turn_changed' USING ERRCODE = 'PCT03';
  END IF;
  -- The fallback reply path can commit an answer before marking its request.
  SELECT EXISTS (
      SELECT 1 FROM pm.chat_messages m
      WHERE m.connection_id = parent.connection_id AND m.conversation_id = parent.conversation_id
        AND m.reply_to_id = parent.id AND m.direction = 'outbound' AND m.status = 'sent'
        AND m.member_id = NEW.member_id AND m.agent_id = NEW.agent_id AND m.stop_requested_at IS NULL
        AND m.dedupe_key IS NULL
  ) INTO answered;
  IF interrupt IS NULL THEN
    IF parent.status <> 'replied' OR NOT answered THEN
      RAISE EXCEPTION 'chat_reply_missing' USING ERRCODE = 'PCT03';
    END IF;
    RETURN NEW;
  END IF;
  IF answered OR parent.status NOT IN ('pending','notified') THEN
    RAISE EXCEPTION 'chat_turn_closed' USING ERRCODE = 'PCT03';
  END IF;
  NEW.turn_guard := NEW.turn_guard || jsonb_build_object(
    'prior', coalesce(parent.turn_guard->'prior','[]'::jsonb) || to_jsonb(parent.id),
    'own_files', coalesce(jsonb_array_length(NEW.attachments),0),
    'attempt_at', parent.claimed_at, 'conversation', parent.chat_conversation_id, 'stopped_at', stopped);
  IF jsonb_array_length(NEW.turn_guard->'prior') > 20 THEN
    RAISE EXCEPTION 'chat_turn_limit' USING ERRCODE = 'PCT04';
  END IF;
  IF parent.attachments IS NOT NULL THEN
    NEW.attachments := coalesce(NEW.attachments,'[]'::jsonb) || parent.attachments;
    IF jsonb_array_length(NEW.attachments) > 10 THEN
      RAISE EXCEPTION 'chat_file_limit' USING ERRCODE = 'PCT04';
    END IF;
  END IF;

  UPDATE pm.chat_messages SET status = 'handled', handled_at = stopped, stop_requested_at = stopped,
    turn_guard = coalesce(turn_guard, '{}'::jsonb) || jsonb_build_object('superseded_by', NEW.id)
  WHERE id = parent.id;
  INSERT INTO pm.event_feed (event_type, member_id, agent_id, subject_type, subject_id, data)
    VALUES ('chat.stop', NEW.agent_id, NEW.agent_id, 'chat_message', parent.id, jsonb_build_object(
      'message', jsonb_build_object('id', parent.id, 'conversation_id', parent.chat_conversation_id, 'instance_id', parent.claim_instance),
      'stop_requested_at', stopped));
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION pm.guard_chat_turn() FROM PUBLIC, anon, authenticated;
CREATE OR REPLACE TRIGGER guard_chat_turn
  BEFORE INSERT ON pm.chat_messages FOR EACH ROW
  WHEN (NEW.turn_guard IS NOT NULL OR (NEW.direction = 'outbound' AND NEW.reply_to_id IS NOT NULL AND NEW.dedupe_key IS NULL))
  EXECUTE FUNCTION pm.guard_chat_turn();
