-- Instant agent actions: a retried click never does the work twice, and
-- approving a suggestion is all or nothing.
--
-- 1. pm.member_idempotency_keys: the app's own Idempotency-Key store, for
--    signed-in members (the API's store, pm.api_idempotency_keys, is per API
--    key). One row per member and key for 24 hours: the claim, then the 2xx
--    answer a retry gets back. pm.claim_member_idempotency_key claims in one
--    statement, so two racing retries cannot both run; a claim left running
--    for 10 minutes (a request that died) is taken over. Expired rows go
--    hourly with the API's (pm.cleanup_api_idempotency_keys now clears both).
-- 2. pm.approve_task_suggestion: approving a suggestion in one transaction:
--    the claim (pending or needs_info to approved), the task with its
--    assignee, criteria and blockers (pm.save_task), its parent, and the
--    link back to the suggestion. Any failure undoes all of it, so a
--    suggestion is never left approved with no task. Refusing the agent it
--    goes to (agent_not_available, agent_ask_first) fails it; any other
--    trouble assigning saves the task unassigned, as before.
-- 3. pm.chat_unanswered_kick does nothing while the AI agents module is off:
--    no agent answers chat then, so there is nothing to sweep.
--
-- Additive and safe to run twice. The previous release's code reads neither.

-- ---------------------------------------------------------------------------
-- 1. Idempotency keys for members
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS pm.member_idempotency_keys (
  member_id uuid NOT NULL REFERENCES pm.team_members(id) ON DELETE CASCADE,
  idempotency_key text NOT NULL,
  -- sha256 of the method, path, query string and body.
  request_hash text NOT NULL,
  state text NOT NULL DEFAULT 'in_flight',
  response_status integer,
  response_body text,
  started_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  expires_at timestamptz NOT NULL DEFAULT (now() + interval '24 hours'),
  PRIMARY KEY (member_id, idempotency_key)
);

ALTER TABLE pm.member_idempotency_keys DROP CONSTRAINT IF EXISTS member_idempotency_keys_state_check;
ALTER TABLE pm.member_idempotency_keys
  ADD CONSTRAINT member_idempotency_keys_state_check CHECK (state IN ('in_flight', 'completed'));
ALTER TABLE pm.member_idempotency_keys DROP CONSTRAINT IF EXISTS member_idempotency_keys_key_length;
ALTER TABLE pm.member_idempotency_keys
  ADD CONSTRAINT member_idempotency_keys_key_length CHECK (length(idempotency_key) BETWEEN 1 AND 200);
ALTER TABLE pm.member_idempotency_keys DROP CONSTRAINT IF EXISTS member_idempotency_keys_completed_has_response;
ALTER TABLE pm.member_idempotency_keys
  ADD CONSTRAINT member_idempotency_keys_completed_has_response CHECK (
    state <> 'completed' OR (response_status BETWEEN 200 AND 299 AND response_body IS NOT NULL AND completed_at IS NOT NULL));

CREATE INDEX IF NOT EXISTS idx_member_idempotency_keys_expires ON pm.member_idempotency_keys (expires_at);

COMMENT ON TABLE pm.member_idempotency_keys IS
  'One row per member and Idempotency-Key for 24 hours: the claim, then the 2xx answer a retry from the app gets back. Service role only.';

ALTER TABLE pm.member_idempotency_keys ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON pm.member_idempotency_keys FROM PUBLIC, anon, authenticated;
GRANT ALL ON pm.member_idempotency_keys TO service_role;

-- Claims a key for one request. state: claimed (run the handler), replay
-- (answer with status and body), mismatch (another request under this key)
-- or in_flight (the first request is still running). An expired row, or a
-- claim left running for 10 minutes, is taken over as a new claim.
CREATE OR REPLACE FUNCTION pm.claim_member_idempotency_key(
  p_member_id uuid,
  p_idempotency_key text,
  p_request_hash text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pm
AS $$
DECLARE
  v_row pm.member_idempotency_keys%ROWTYPE;
BEGIN
  FOR attempt IN 1..3 LOOP
    INSERT INTO pm.member_idempotency_keys (member_id, idempotency_key, request_hash)
    VALUES (p_member_id, p_idempotency_key, p_request_hash)
    ON CONFLICT (member_id, idempotency_key) DO NOTHING;
    IF FOUND THEN
      RETURN jsonb_build_object('state', 'claimed');
    END IF;

    SELECT * INTO v_row FROM pm.member_idempotency_keys
    WHERE member_id = p_member_id AND idempotency_key = p_idempotency_key
    FOR UPDATE;
    -- Released between the insert and the read: try the insert again.
    CONTINUE WHEN NOT FOUND;

    IF v_row.expires_at <= now()
       OR (v_row.state = 'in_flight' AND v_row.started_at <= now() - interval '10 minutes') THEN
      UPDATE pm.member_idempotency_keys
      SET request_hash = p_request_hash, state = 'in_flight', response_status = NULL, response_body = NULL,
          started_at = now(), completed_at = NULL, expires_at = now() + interval '24 hours'
      WHERE member_id = p_member_id AND idempotency_key = p_idempotency_key;
      RETURN jsonb_build_object('state', 'claimed');
    END IF;
    IF v_row.request_hash <> p_request_hash THEN
      RETURN jsonb_build_object('state', 'mismatch');
    END IF;
    IF v_row.state = 'in_flight' THEN
      RETURN jsonb_build_object('state', 'in_flight', 'started_at', v_row.started_at);
    END IF;
    RETURN jsonb_build_object('state', 'replay', 'status', v_row.response_status, 'body', v_row.response_body);
  END LOOP;
  RETURN jsonb_build_object('state', 'in_flight');
END;
$$;

REVOKE ALL ON FUNCTION pm.claim_member_idempotency_key(uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION pm.claim_member_idempotency_key(uuid, text, text) TO service_role;

-- Removes expired keys, the API's and the app's; answers how many. The
-- hourly pm-api-idempotency-cleanup job already calls it.
CREATE OR REPLACE FUNCTION pm.cleanup_api_idempotency_keys()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pm
AS $$
DECLARE
  v_count integer;
  v_members integer;
BEGIN
  DELETE FROM pm.api_idempotency_keys WHERE expires_at <= now();
  GET DIAGNOSTICS v_count = ROW_COUNT;
  DELETE FROM pm.member_idempotency_keys WHERE expires_at <= now();
  GET DIAGNOSTICS v_members = ROW_COUNT;
  RETURN v_count + v_members;
END;
$$;

REVOKE ALL ON FUNCTION pm.cleanup_api_idempotency_keys() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION pm.cleanup_api_idempotency_keys() TO service_role;

-- ---------------------------------------------------------------------------
-- 2. Approving a suggestion in one transaction
-- ---------------------------------------------------------------------------
-- p_task is the new task's columns (pm.save_task's patch), composed by the
-- server from the suggestion and the reviewer's choices; p_criteria and
-- p_blocked_by its criteria and live blockers (NULL for none). p_parent_id
-- is the parent the agent named, already checked: should set_task_parent
-- still refuse it, the task stays top-level, as before. Answers
-- { suggestion, task, criteria, assigned_to, parent_task_id, blocked_by_ids }.
-- A suggestion no longer pending or needs_info raises
-- 'suggestion_already_reviewed' (P0001) and changes nothing.
CREATE OR REPLACE FUNCTION pm.approve_task_suggestion(
  p_suggestion_id uuid,
  p_reviewed_by uuid,
  p_task jsonb,
  p_assignee_id uuid DEFAULT NULL,
  p_criteria text[] DEFAULT NULL,
  p_blocked_by uuid[] DEFAULT NULL,
  p_parent_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pm
AS $$
DECLARE
  v_suggestion pm.task_suggestions%ROWTYPE;
  v_saved jsonb;
  v_task_id uuid;
  v_assigned uuid;
  v_parent uuid;
BEGIN
  UPDATE pm.task_suggestions
  SET status = 'approved', reviewed_by = p_reviewed_by, reviewed_at = now()
  WHERE id = p_suggestion_id AND status IN ('pending', 'needs_info')
  RETURNING * INTO v_suggestion;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'suggestion_already_reviewed: Suggestion has already been reviewed' USING ERRCODE = 'P0001';
  END IF;

  IF p_assignee_id IS NOT NULL THEN
    BEGIN
      v_saved := pm.save_task(NULL, p_task, ARRAY[p_assignee_id], p_criteria, p_blocked_by);
      v_assigned := p_assignee_id;
    EXCEPTION WHEN OTHERS THEN
      -- Refusing to give that agent work makes no task; anything else saves it unassigned.
      IF SQLERRM ~ 'agent_(not_available|ask_first):' THEN
        RAISE;
      END IF;
      v_saved := NULL;
    END;
  END IF;
  IF v_saved IS NULL THEN
    v_saved := pm.save_task(NULL, p_task, NULL, p_criteria, p_blocked_by);
  END IF;
  v_task_id := (v_saved -> 'task' ->> 'id')::uuid;

  IF p_parent_id IS NOT NULL AND p_parent_id <> v_task_id THEN
    BEGIN
      PERFORM pm.set_task_parent(v_task_id, p_parent_id);
      v_parent := p_parent_id;
    EXCEPTION WHEN OTHERS THEN
      v_parent := NULL;
    END;
  END IF;

  UPDATE pm.task_suggestions SET converted_task_id = v_task_id
  WHERE id = p_suggestion_id
  RETURNING * INTO v_suggestion;

  RETURN jsonb_build_object(
    'suggestion', to_jsonb(v_suggestion),
    'task', (SELECT to_jsonb(t) FROM pm.tasks t WHERE t.id = v_task_id),
    'criteria', COALESCE(v_saved -> 'criteria', '[]'::jsonb),
    'assigned_to', v_assigned,
    'parent_task_id', v_parent,
    'blocked_by_ids', COALESCE((
      SELECT jsonb_agg(d.blocked_by_task_id ORDER BY d.blocked_by_task_id)
      FROM pm.task_dependencies d WHERE d.task_id = v_task_id
    ), '[]'::jsonb)
  );
END;
$$;

REVOKE ALL ON FUNCTION pm.approve_task_suggestion(uuid, uuid, jsonb, uuid, text[], uuid[], uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION pm.approve_task_suggestion(uuid, uuid, jsonb, uuid, text[], uuid[], uuid) TO service_role;

-- ---------------------------------------------------------------------------
-- 3. The unanswered chat kick follows the AI agents module
-- ---------------------------------------------------------------------------
-- As before (20261205300000_chat_unanswered.sql), and nothing at all while
-- the AI agents module is off. Returns the pg_net request id, or null.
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
  IF NOT pm.module_enabled('agents') THEN
    RETURN NULL;
  END IF;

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
