-- Retiring an agent, and deleting one that never did anything.
--
-- An agent made by mistake, or one the company no longer needs, can now
-- leave AI Agents. Its history (time, comments, runs, activity, audit)
-- always stays.
--
-- - team_members.retired_at and retired_by: when and by whom a company
--   agent was retired. A retired agent is suspended too, so every read that
--   leaves suspended members out (pickers, the chart, host keys) leaves it
--   out as well.
-- - pm.retire_agent(agent, actor): one locked step. It suspends the agent,
--   revokes every live key of it (with the keys they made) and its
--   delegation tokens, removes it from every agent server key
--   (api_keys.host_agent_ids), from handling shared inboxes (a primary
--   handler falls back to none, and the inbox's default assignee and
--   decision taker to none: the workspace Owner, as before any was set),
--   and from the org chart under its own orchestrator. It withdraws its
--   open questions, stops its running and waiting runs (cancelled), frees
--   its task claims and chat leases, and finishes its timers at now (a
--   paused one at its pause), so billed time stays what it worked. An agent
--   that still directs other agents is refused (outcome orchestrates, with
--   their names): they are moved first, so nobody gains access to them by
--   accident. A personal agent is refused (personal): it goes with its
--   person's assistant settings.
-- - pm.restore_agent(agent): the agent is active again. Keys stay revoked
--   and inboxes stay as they are; the Owner makes new keys.
-- - A retired agent is reactivated only by pm.restore_agent: any other
--   write of its status, retired_at or retired_by is refused (55000
--   agent_retired), whoever makes it.
-- - pm.agent_history(agent): every table and column that holds something
--   the agent did or that names it as part of the record (any foreign key
--   to team_members, an install's own tables included), leaving out its own
--   setup (limits, owners, audience, keys, project and group membership,
--   inbox handling, its health and rates). [] means it never did anything.
-- - pm.delete_unused_agent(agent): deletes an agent with no history at all
--   (outcome has_history, with the list, otherwise), after revoking its keys
--   and removing it from agent server keys. Its setup rows go with it.
--   Members are still never deleted any other way: the hard delete guard on
--   team_members lets only this function's own delete through.
--
-- All four are server only. Additive and safe to run twice; the previous
-- release's code never reads the new columns and never retires an agent.

ALTER TABLE pm.team_members
  ADD COLUMN IF NOT EXISTS retired_at timestamptz,
  ADD COLUMN IF NOT EXISTS retired_by uuid REFERENCES pm.team_members(id) ON DELETE SET NULL;

COMMENT ON COLUMN pm.team_members.retired_at IS
  'When this company agent was retired (it is suspended too); null while it is not. Only pm.retire_agent and pm.restore_agent write it.';
COMMENT ON COLUMN pm.team_members.retired_by IS
  'Who retired the agent.';

-- ---------------------------------------------------------------------------
-- Only retire and restore change a retired agent's state
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION pm.team_members_retired_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF coalesce(current_setting('pm.agent_retire', true), '') = NEW.id::text THEN
    RETURN NEW;
  END IF;
  IF NEW.retired_at IS DISTINCT FROM OLD.retired_at OR NEW.retired_by IS DISTINCT FROM OLD.retired_by
    OR (OLD.retired_at IS NOT NULL AND NEW.status IS DISTINCT FROM OLD.status) THEN
    RAISE EXCEPTION 'agent_retired: % is retired; an Owner restores it', OLD.name USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION pm.team_members_retired_guard() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS team_members_retired_guard ON pm.team_members;
CREATE TRIGGER team_members_retired_guard
  BEFORE UPDATE OF status, retired_at, retired_by ON pm.team_members
  FOR EACH ROW EXECUTE FUNCTION pm.team_members_retired_guard();

-- ---------------------------------------------------------------------------
-- What the agent did
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION pm.agent_history(p_agent_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  r record;
  v_found boolean;
  v_out jsonb := '[]'::jsonb;
  -- Its own setup: goes with it, and is never history.
  v_setup text[] := ARRAY[
    'pm.agent_audience.agent_id', 'pm.agent_billing_projects.agent_id', 'pm.agent_billing_settings.agent_id',
    'pm.agent_copy_reservations.agent_id', 'pm.agent_health.member_id', 'pm.agent_health_history.member_id',
    'pm.agent_hire_requests.agent_id', 'pm.agent_instances.agent_id', 'pm.agent_limits.agent_id',
    'pm.agent_owner_groups.agent_id', 'pm.agent_owners.agent_id', 'pm.agent_rate_limit_windows.agent_id',
    'pm.agent_write_windows.agent_id', 'pm.ai_setup_confirms.agent_id', 'pm.api_keys.team_member_id',
    'pm.assistant_preferences.agent_id', 'pm.chat_connection_agents.agent_id', 'pm.delegation_tokens.agent_id',
    'pm.group_members.member_id', 'pm.inbox_access.member_id', 'pm.inbox_handlers.handler_member_id',
    'pm.inboxes.handler_member_id', 'pm.inboxes.default_assignee_member_id', 'pm.inboxes.decision_member_id',
    'pm.member_identities.member_id', 'pm.member_snoozes.member_id', 'pm.notification_deliveries.member_id',
    'pm.project_agents.agent_id', 'pm.project_members.member_id', 'pm.task_claim_instances.agent_id',
    'pm.task_views.member_id', 'pm.team_member_hourly_rates.member_id', 'pm.team_member_notifications.user_id',
    'pm.team_member_permissions.member_id', 'pm.team_members.orchestrator_id', 'pm.team_members.agent_escalate_to',
    'pm.webhook_endpoints.member_id'
  ];
BEGIN
  FOR r IN
    SELECT c.conrelid::regclass AS rel, n.nspname AS schema_name, cl.relname AS table_name, a.attname AS column_name
    FROM pg_catalog.pg_constraint c
    JOIN pg_catalog.pg_class cl ON cl.oid = c.conrelid
    JOIN pg_catalog.pg_namespace n ON n.oid = cl.relnamespace
    JOIN pg_catalog.pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
    WHERE c.contype = 'f' AND c.confrelid = 'pm.team_members'::regclass AND cardinality(c.conkey) = 1
    ORDER BY n.nspname, cl.relname, a.attname
  LOOP
    CONTINUE WHEN (r.schema_name || '.' || r.table_name || '.' || r.column_name) = ANY (v_setup);
    IF r.schema_name = 'pm' AND r.table_name = 'team_members' THEN
      -- Its own row names who suspended or retired it, never something it did.
      EXECUTE format('SELECT EXISTS (SELECT 1 FROM %s WHERE %I = $1 AND id <> $1)', r.rel, r.column_name) INTO v_found USING p_agent_id;
    ELSE
      EXECUTE format('SELECT EXISTS (SELECT 1 FROM %s WHERE %I = $1)', r.rel, r.column_name) INTO v_found USING p_agent_id;
    END IF;
    IF v_found THEN
      v_out := v_out || jsonb_build_array(jsonb_build_object('schema', r.schema_name, 'table', r.table_name, 'column', r.column_name));
    END IF;
  END LOOP;
  RETURN v_out;
END;
$$;

REVOKE ALL ON FUNCTION pm.agent_history(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION pm.agent_history(uuid) TO service_role;

-- ---------------------------------------------------------------------------
-- Retire
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION pm.retire_agent(p_agent_id uuid, p_actor uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_agent pm.team_members;
  v_now timestamptz := now();
  v_iso text := to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
  v_reports jsonb;
  v_key record;
  v_keys integer := 0;
  v_hosts uuid[];
  v_tokens integer := 0;
  v_inboxes uuid[];
  v_questions integer := 0;
  v_runs uuid[];
  v_task record;
  v_claims uuid[] := '{}';
  v_chats integer := 0;
  v_timers uuid[];
BEGIN
  SELECT * INTO v_agent FROM pm.team_members WHERE id = p_agent_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('outcome', 'not_found');
  END IF;
  IF v_agent.role IS DISTINCT FROM 'agent' THEN
    RETURN jsonb_build_object('outcome', 'not_agent');
  END IF;
  IF v_agent.delegate_of IS NOT NULL THEN
    RETURN jsonb_build_object('outcome', 'personal');
  END IF;
  IF v_agent.retired_at IS NOT NULL THEN
    RETURN jsonb_build_object('outcome', 'already_retired', 'retired_at', v_agent.retired_at);
  END IF;
  SELECT coalesce(jsonb_agg(jsonb_build_object('id', r.id, 'name', r.name) ORDER BY r.name, r.id), '[]'::jsonb) INTO v_reports
  FROM pm.team_members r WHERE r.orchestrator_id = p_agent_id;
  IF jsonb_array_length(v_reports) > 0 THEN
    RETURN jsonb_build_object('outcome', 'orchestrates', 'agents', v_reports);
  END IF;

  PERFORM set_config('pm.agent_retire', p_agent_id::text, true);
  UPDATE pm.team_members
  SET status = 'suspended',
      suspended_at = CASE WHEN status = 'suspended' THEN coalesce(suspended_at, v_now) ELSE v_now END,
      suspended_by = CASE WHEN status = 'suspended' THEN coalesce(suspended_by, p_actor) ELSE p_actor END,
      retired_at = v_now,
      retired_by = p_actor,
      orchestrator_id = NULL
  WHERE id = p_agent_id
  RETURNING * INTO v_agent;
  PERFORM set_config('pm.agent_retire', '', true);

  -- Its keys, with the keys they made, and its delegation tokens.
  FOR v_key IN
    SELECT k.id FROM pm.api_keys k WHERE k.team_member_id = p_agent_id AND k.revoked_at IS NULL ORDER BY k.created_at, k.id
  LOOP
    SELECT v_keys + count(*) INTO v_keys FROM pm.revoke_api_key_tree(v_key.id);
  END LOOP;
  UPDATE pm.delegation_tokens SET revoked_at = v_now WHERE agent_id = p_agent_id AND revoked_at IS NULL;
  GET DIAGNOSTICS v_tokens = ROW_COUNT;

  -- Agent server keys stop serving it.
  WITH changed AS (
    UPDATE pm.api_keys SET host_agent_ids = array_remove(host_agent_ids, p_agent_id)
    WHERE host_agent_ids IS NOT NULL AND p_agent_id = ANY (host_agent_ids)
    RETURNING id
  )
  SELECT coalesce(array_agg(id ORDER BY id), '{}') INTO v_hosts FROM changed;

  -- Shared inboxes: it stops handling them; defaults naming it fall back to none.
  WITH handled AS (
    DELETE FROM pm.inbox_handlers WHERE handler_member_id = p_agent_id RETURNING inbox_id
  ), defaults AS (
    UPDATE pm.inboxes
    SET default_assignee_member_id = CASE WHEN default_assignee_member_id = p_agent_id THEN NULL ELSE default_assignee_member_id END,
        decision_member_id = CASE WHEN decision_member_id = p_agent_id THEN NULL ELSE decision_member_id END
    WHERE default_assignee_member_id = p_agent_id OR decision_member_id = p_agent_id
    RETURNING id
  )
  SELECT coalesce(array_agg(DISTINCT inbox_id ORDER BY inbox_id), '{}') INTO v_inboxes
  FROM (SELECT inbox_id FROM handled UNION SELECT id FROM defaults) touched;
  UPDATE pm.inboxes SET handler_member_id = NULL WHERE handler_member_id = p_agent_id;

  -- Its open questions are withdrawn, before its runs stop (a run waiting on one would resume).
  UPDATE pm.questions SET status = 'cancelled', cancelled_by = p_actor, cancelled_at = v_now
  WHERE asked_by = p_agent_id AND status = 'open' AND deleted_at IS NULL;
  GET DIAGNOSTICS v_questions = ROW_COUNT;

  WITH stopped AS (
    UPDATE pm.agent_runs SET status = 'cancelled', finished_at = greatest(v_now, started_at)
    WHERE agent_id = p_agent_id AND status IN ('running', 'waiting')
    RETURNING id
  )
  SELECT coalesce(array_agg(id ORDER BY id), '{}') INTO v_runs FROM stopped;

  -- Task claims (live or run out) and chat leases.
  FOR v_task IN SELECT t.id FROM pm.tasks t WHERE t.claimed_by = p_agent_id ORDER BY t.id LOOP
    PERFORM pm.release_task_claim(v_task.id, p_agent_id, true);
    v_claims := v_claims || v_task.id;
  END LOOP;
  DELETE FROM pm.task_claim_instances WHERE agent_id = p_agent_id;
  UPDATE pm.chat_conversations SET holder_agent_id = NULL, holder_instance = NULL, claimed_at = NULL, claim_expires_at = NULL
  WHERE holder_agent_id = p_agent_id;
  GET DIAGNOSTICS v_chats = ROW_COUNT;
  UPDATE pm.chat_messages SET claim_instance = NULL, claimed_at = NULL, claim_expires_at = NULL
  WHERE agent_id = p_agent_id AND direction = 'inbound' AND claim_expires_at IS NOT NULL;

  -- Timers end now; a paused one ends at its pause. The time worked is kept.
  WITH closed AS (
    UPDATE pm.project_time_entries e
    SET segments = CASE
          WHEN jsonb_typeof(e.segments) = 'array' AND jsonb_array_length(e.segments) > 0 AND (e.segments -> -1 ->> 'end') IS NULL
            THEN jsonb_set(e.segments, ARRAY[(jsonb_array_length(e.segments) - 1)::text, 'end'], to_jsonb(v_iso))
          ELSE e.segments END,
        end_time = CASE
          WHEN jsonb_typeof(e.segments) = 'array' AND jsonb_array_length(e.segments) > 0 AND (e.segments -> -1 ->> 'end') IS NOT NULL
            THEN greatest((e.segments -> -1 ->> 'end')::timestamptz, e.start_time)
          ELSE greatest(v_now, e.start_time) END
    WHERE e.member_id = p_agent_id AND e.end_time IS NULL AND e.deleted_at IS NULL
    RETURNING e.id
  )
  SELECT coalesce(array_agg(id ORDER BY id), '{}') INTO v_timers FROM closed;

  RETURN jsonb_build_object(
    'outcome', 'retired',
    'retired_at', v_agent.retired_at,
    'keys_revoked', v_keys,
    'delegations_revoked', v_tokens,
    'host_key_ids', to_jsonb(v_hosts),
    'inbox_ids', to_jsonb(v_inboxes),
    'questions_withdrawn', v_questions,
    'run_ids', to_jsonb(v_runs),
    'released_task_ids', to_jsonb(v_claims),
    'chat_leases_released', v_chats,
    'time_entry_ids', to_jsonb(v_timers));
END;
$$;

REVOKE ALL ON FUNCTION pm.retire_agent(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION pm.retire_agent(uuid, uuid) TO service_role;

-- ---------------------------------------------------------------------------
-- Restore
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION pm.restore_agent(p_agent_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_agent pm.team_members;
BEGIN
  SELECT * INTO v_agent FROM pm.team_members WHERE id = p_agent_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('outcome', 'not_found');
  END IF;
  IF v_agent.role IS DISTINCT FROM 'agent' THEN
    RETURN jsonb_build_object('outcome', 'not_agent');
  END IF;
  IF v_agent.retired_at IS NULL THEN
    RETURN jsonb_build_object('outcome', 'not_retired');
  END IF;
  PERFORM set_config('pm.agent_retire', p_agent_id::text, true);
  UPDATE pm.team_members
  SET status = 'active', suspended_at = NULL, suspended_by = NULL, retired_at = NULL, retired_by = NULL
  WHERE id = p_agent_id;
  PERFORM set_config('pm.agent_retire', '', true);
  RETURN jsonb_build_object('outcome', 'restored');
END;
$$;

REVOKE ALL ON FUNCTION pm.restore_agent(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION pm.restore_agent(uuid) TO service_role;

-- ---------------------------------------------------------------------------
-- Delete for good, only with no history
-- ---------------------------------------------------------------------------
-- Team members are never deleted, except an unused agent by
-- pm.delete_unused_agent (which marks that one row for its own delete).
CREATE OR REPLACE FUNCTION pm.team_members_forbid_delete()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF coalesce(current_setting('pm.agent_delete', true), '') = OLD.id::text AND OLD.role = 'agent'
    AND current_user NOT IN ('anon', 'authenticated') THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'Rows in % are never permanently deleted. Move them to Trash instead.', TG_TABLE_NAME
    USING ERRCODE = 'P0001', HINT = 'Use soft_delete_record(), or deactivate a team member.';
END;
$$;

REVOKE ALL ON FUNCTION pm.team_members_forbid_delete() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS forbid_hard_delete ON pm.team_members;
CREATE TRIGGER forbid_hard_delete BEFORE DELETE ON pm.team_members
  FOR EACH ROW EXECUTE FUNCTION pm.team_members_forbid_delete();

CREATE OR REPLACE FUNCTION pm.delete_unused_agent(p_agent_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_agent pm.team_members;
  v_reports jsonb;
  v_history jsonb;
  v_key record;
BEGIN
  SELECT * INTO v_agent FROM pm.team_members WHERE id = p_agent_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('outcome', 'not_found');
  END IF;
  IF v_agent.role IS DISTINCT FROM 'agent' THEN
    RETURN jsonb_build_object('outcome', 'not_agent');
  END IF;
  IF v_agent.delegate_of IS NOT NULL THEN
    RETURN jsonb_build_object('outcome', 'personal');
  END IF;
  SELECT coalesce(jsonb_agg(jsonb_build_object('id', r.id, 'name', r.name) ORDER BY r.name, r.id), '[]'::jsonb) INTO v_reports
  FROM pm.team_members r WHERE r.orchestrator_id = p_agent_id;
  IF jsonb_array_length(v_reports) > 0 THEN
    RETURN jsonb_build_object('outcome', 'orchestrates', 'agents', v_reports);
  END IF;
  v_history := pm.agent_history(p_agent_id);
  IF jsonb_array_length(v_history) > 0 THEN
    RETURN jsonb_build_object('outcome', 'has_history', 'history', v_history);
  END IF;
  FOR v_key IN SELECT k.id FROM pm.api_keys k WHERE k.team_member_id = p_agent_id AND k.revoked_at IS NULL LOOP
    PERFORM pm.revoke_api_key_tree(v_key.id);
  END LOOP;
  UPDATE pm.api_keys SET host_agent_ids = array_remove(host_agent_ids, p_agent_id)
  WHERE host_agent_ids IS NOT NULL AND p_agent_id = ANY (host_agent_ids);
  PERFORM set_config('pm.agent_delete', p_agent_id::text, true);
  DELETE FROM pm.team_members WHERE id = p_agent_id;
  PERFORM set_config('pm.agent_delete', '', true);
  RETURN jsonb_build_object('outcome', 'deleted', 'agent', jsonb_build_object('id', v_agent.id, 'name', v_agent.name));
END;
$$;

REVOKE ALL ON FUNCTION pm.delete_unused_agent(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION pm.delete_unused_agent(uuid) TO service_role;
