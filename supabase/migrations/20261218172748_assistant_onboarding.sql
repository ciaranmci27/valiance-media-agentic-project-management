-- Personal mailbox consent. NULL keeps the original all-inboxes switch.
-- An explicit empty list means none, including inboxes added later.
ALTER TABLE pm.assistant_preferences
  ADD COLUMN IF NOT EXISTS inbox_ids uuid[],
  ADD COLUMN IF NOT EXISTS inbox_person_id uuid;

-- Legacy sorting still follows new mailboxes. Serialize with the person's
-- choice so a concurrent connect cannot re-grant access after a save.
CREATE OR REPLACE FUNCTION pm.assistant_follow_personal_inbox()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_agent uuid;
BEGIN
  IF TG_OP = 'UPDATE' AND OLD.owner_member_id IS NOT NULL AND OLD.owner_member_id IS DISTINCT FROM NEW.owner_member_id THEN
    DELETE FROM pm.inbox_handlers h
    WHERE h.inbox_id = NEW.id AND NOT h.is_primary
      AND h.handler_member_id IN (SELECT a.id FROM pm.team_members a WHERE a.delegate_of = OLD.owner_member_id);
    DELETE FROM pm.inbox_access x
    WHERE x.inbox_id = NEW.id
      AND x.member_id IN (SELECT a.id FROM pm.team_members a WHERE a.delegate_of = OLD.owner_member_id);
  END IF;
  IF NEW.owner_member_id IS NOT NULL AND (TG_OP = 'INSERT' OR OLD.owner_member_id IS DISTINCT FROM NEW.owner_member_id) THEN
    FOR v_agent IN
      SELECT a.id FROM pm.team_members a JOIN pm.assistant_preferences p ON p.agent_id = a.id
      WHERE a.delegate_of = NEW.owner_member_id AND a.role = 'agent' AND p.updated_by = NEW.owner_member_id
        AND p.inbox_ids IS NULL AND p.switches -> 'sort_inbox' = 'true'::jsonb
      ORDER BY a.id FOR UPDATE OF p
    LOOP
      INSERT INTO pm.inbox_access (inbox_id, member_id, created_by)
        VALUES (NEW.id, v_agent, NEW.owner_member_id) ON CONFLICT DO NOTHING;
      INSERT INTO pm.inbox_handlers (inbox_id, handler_member_id, is_primary)
        VALUES (NEW.id, v_agent, false) ON CONFLICT DO NOTHING;
    END LOOP;
  END IF;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION pm.assistant_follow_personal_inbox() FROM PUBLIC, anon, authenticated;

-- A selection changes grants. The separate sorting control changes
-- handlers, and only for legacy users does that also grant or revoke mail.
CREATE OR REPLACE FUNCTION pm.set_assistant_inboxes(
  p_agent_id uuid, p_person_id uuid, p_inbox_ids uuid[], p_expected_at timestamptz,
  p_previous uuid[], p_sort boolean, p_preferences jsonb DEFAULT NULL
) RETURNS integer
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_pref pm.assistant_preferences;
  v_shared uuid[];
  v_ids uuid[];
  v_sort boolean;
BEGIN
  PERFORM 1 FROM pm.team_members
    WHERE id = p_agent_id AND role = 'agent' AND delegate_of = p_person_id FOR UPDATE;
  IF NOT FOUND OR NOT EXISTS (SELECT 1 FROM pm.team_members WHERE id = p_person_id AND role NOT IN ('guest','agent') AND status = 'active') THEN
    RAISE EXCEPTION 'ASSISTANT_INBOX_DENIED';
  END IF;
  SELECT * INTO v_pref FROM pm.assistant_preferences WHERE agent_id = p_agent_id FOR UPDATE;
  -- Save a sorting change and its mailbox access in the same transaction.
  -- Never replace an intervening mailbox decision, writing style or switch.
  IF p_sort IS NOT NULL THEN
    IF p_inbox_ids IS NOT NULL OR p_preferences->'switches'->'sort_inbox' IS DISTINCT FROM to_jsonb(p_sort)
      OR v_pref.updated_at IS DISTINCT FROM p_expected_at THEN
      RAISE EXCEPTION 'ASSISTANT_INBOX_CHANGED';
    END IF;
    IF v_pref.agent_id IS NULL THEN
      INSERT INTO pm.assistant_preferences (agent_id) VALUES (p_agent_id) RETURNING * INTO v_pref;
    END IF;
    UPDATE pm.assistant_preferences AS saved
      SET switches = patch.switches, tone = patch.tone, personality = patch.personality,
        avatar_tone = patch.avatar_tone, writing_style = patch.writing_style, updated_by = p_person_id
      FROM jsonb_populate_record(v_pref, p_preferences) AS patch
      WHERE saved.agent_id = p_agent_id RETURNING saved.* INTO v_pref;
  END IF;
  v_sort := coalesce(v_pref.updated_by = p_person_id AND v_pref.switches -> 'sort_inbox' = 'true'::jsonb, false);
  SELECT ARRAY(SELECT x.inbox_id FROM pm.inbox_access x JOIN pm.inboxes i ON i.id = x.inbox_id
    WHERE x.member_id = p_agent_id AND i.owner_member_id = p_person_id ORDER BY x.inbox_id FOR UPDATE OF x) INTO v_shared;
  IF p_inbox_ids IS NOT NULL THEN
    IF v_pref.updated_at IS DISTINCT FROM p_expected_at OR v_shared IS DISTINCT FROM p_previous THEN
      RAISE EXCEPTION 'ASSISTANT_INBOX_CHANGED';
    END IF;
    SELECT ARRAY(SELECT id FROM pm.inboxes WHERE id = ANY(p_inbox_ids) AND owner_member_id = p_person_id
      AND (enabled OR id = ANY(v_shared)) ORDER BY id FOR UPDATE) INTO v_ids;
    IF cardinality(v_ids) <> cardinality(p_inbox_ids) THEN
      RAISE EXCEPTION 'ASSISTANT_INBOX_DENIED';
    END IF;
    IF v_pref.agent_id IS NULL THEN
      INSERT INTO pm.assistant_preferences (agent_id, inbox_ids, inbox_person_id)
        VALUES (p_agent_id, v_ids, p_person_id);
    ELSE
      UPDATE pm.assistant_preferences SET inbox_ids = v_ids, inbox_person_id = p_person_id WHERE agent_id = p_agent_id;
    END IF;
  ELSIF p_sort IS DISTINCT FROM v_sort THEN
    RAISE EXCEPTION 'ASSISTANT_INBOX_CHANGED';
  ELSIF v_pref.inbox_ids IS NULL THEN
    SELECT ARRAY(SELECT id FROM pm.inboxes WHERE owner_member_id = p_person_id AND v_sort) INTO v_ids;
  ELSE
    -- Global controls cannot restore a share removed elsewhere.
    SELECT ARRAY(SELECT id FROM pm.inboxes WHERE owner_member_id = p_person_id AND id = ANY(v_shared)
      AND v_pref.inbox_person_id = p_person_id AND id = ANY(v_pref.inbox_ids)) INTO v_ids;
  END IF;
  DELETE FROM pm.inbox_handlers h USING pm.inboxes i
    WHERE h.inbox_id = i.id AND i.owner_member_id = p_person_id AND h.handler_member_id = p_agent_id
      AND (NOT v_sort OR NOT (i.id = ANY(v_ids)))
      AND (NOT h.is_primary OR (p_inbox_ids IS NOT NULL AND NOT (i.id = ANY(v_ids))));
  DELETE FROM pm.inbox_access x USING pm.inboxes i
    WHERE x.inbox_id = i.id AND i.owner_member_id = p_person_id AND x.member_id = p_agent_id AND NOT (i.id = ANY(v_ids));
  INSERT INTO pm.inbox_access (inbox_id, member_id, created_by)
    SELECT unnest(v_ids), p_agent_id, p_person_id ON CONFLICT DO NOTHING;
  IF v_sort THEN
    INSERT INTO pm.inbox_handlers (inbox_id, handler_member_id, is_primary)
      SELECT unnest(v_ids), p_agent_id, false ON CONFLICT DO NOTHING;
  END IF;
  RETURN cardinality(v_ids);
END;
$$;
REVOKE ALL ON FUNCTION pm.set_assistant_inboxes(uuid, uuid, uuid[], timestamptz, uuid[], boolean, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION pm.set_assistant_inboxes(uuid, uuid, uuid[], timestamptz, uuid[], boolean, jsonb) TO service_role;

-- Binding changes already clear the preferences. Clear the personal grants
-- too, including when the agent becomes a company agent.
CREATE OR REPLACE FUNCTION pm.clear_assistant_inboxes()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  DELETE FROM pm.inbox_handlers h USING pm.inboxes i
    WHERE h.handler_member_id = OLD.id AND i.id = h.inbox_id AND i.owner_member_id = OLD.delegate_of;
  DELETE FROM pm.inbox_access x USING pm.inboxes i
    WHERE x.member_id = OLD.id AND i.id = x.inbox_id AND i.owner_member_id = OLD.delegate_of;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION pm.clear_assistant_inboxes() FROM PUBLIC, anon, authenticated;
CREATE OR REPLACE TRIGGER clear_assistant_inboxes AFTER UPDATE OF delegate_of ON pm.team_members
  FOR EACH ROW WHEN (OLD.delegate_of IS NOT NULL AND OLD.delegate_of IS DISTINCT FROM NEW.delegate_of)
  EXECUTE FUNCTION pm.clear_assistant_inboxes();

-- Tool support is independent of who renews the key. Older declarations
-- have no stock pilot or assumption of stock schedules.
ALTER TABLE pm.assistant_key_support ADD COLUMN IF NOT EXISTS runtime text NOT NULL DEFAULT 'custom' CHECK (runtime IN ('stock','custom'));
ALTER TABLE pm.assistant_key_support ADD COLUMN IF NOT EXISTS routines text[] NOT NULL DEFAULT '{}';

-- An overlap including a hand-installed key is manual, even when it is
-- the older key. Expiry or withdrawal of the last manual key is not consent
-- for a different host to take over an existing assistant.
CREATE OR REPLACE FUNCTION pm.manual_assistant_ids(p_agents uuid[])
RETURNS uuid[] LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH history AS (
    SELECT k.team_member_id AS agent_id, parent.ai_server IS NOT TRUE AS manual,
      k.revoked_at IS NULL AND (k.expires_at IS NULL OR k.expires_at > now()) AS live,
      row_number() OVER (PARTITION BY k.team_member_id ORDER BY k.created_at DESC, k.id DESC) AS rank
    FROM pm.api_keys k LEFT JOIN pm.api_keys parent ON parent.id = k.created_by_key_id
    WHERE k.team_member_id = ANY(p_agents)
  )
  SELECT ARRAY(SELECT agent_id FROM history GROUP BY agent_id
    HAVING CASE WHEN bool_or(live) THEN bool_or(live AND manual) ELSE bool_or(rank = 1 AND manual) END);
$$;
REVOKE ALL ON FUNCTION pm.manual_assistant_ids(uuid[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION pm.manual_assistant_ids(uuid[]) TO service_role;

-- Only choices saved by the person replace the installation's defaults.
ALTER TABLE pm.assistant_preferences
  ADD COLUMN IF NOT EXISTS routines jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS routine_person_id uuid;

-- Keep one receipt per person, assistant and routine across key rotation.
-- Never store messages, prompts or the contents of a report.
CREATE TABLE IF NOT EXISTS pm.assistant_routine_outcomes (
  agent_id uuid NOT NULL REFERENCES pm.team_members(id) ON DELETE CASCADE,
  person_id uuid NOT NULL REFERENCES pm.team_members(id) ON DELETE CASCADE,
  routine_id text NOT NULL CHECK (routine_id IN ('triage','email-summary','open-asks','invoice-drafts')),
  api_key_id uuid REFERENCES pm.api_keys(id) ON DELETE SET NULL,
  status text NOT NULL CHECK (status IN ('success','failed','skipped')),
  started_at timestamptz NOT NULL,
  finished_at timestamptz NOT NULL CHECK (finished_at >= started_at),
  PRIMARY KEY (agent_id, person_id, routine_id)
);
ALTER TABLE pm.assistant_routine_outcomes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON pm.assistant_routine_outcomes FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON pm.assistant_routine_outcomes TO service_role;

CREATE OR REPLACE FUNCTION pm.record_assistant_routine_outcome(
  p_agent_id uuid, p_person_id uuid, p_key_id uuid, p_id text,
  p_status text, p_started timestamptz, p_finished timestamptz
) RETURNS boolean
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pm.assistant_key_support s
    JOIN pm.team_members a ON a.id = s.agent_id AND a.delegate_of = s.person_id
    JOIN pm.api_keys k ON k.id = s.api_key_id AND k.team_member_id = s.agent_id
    WHERE s.api_key_id = p_key_id AND s.person_id = p_person_id AND s.agent_id = p_agent_id
      AND s.reported_at > now() - interval '48 hours' AND p_id = ANY(s.routines)
      AND k.disabled_at IS NULL AND k.revoked_at IS NULL AND k.paused_at IS NULL
      AND (k.expires_at IS NULL OR k.expires_at > now())
  ) THEN
    RETURN false;
  END IF;
  INSERT INTO pm.assistant_routine_outcomes AS previous
    (agent_id, person_id, api_key_id, routine_id, status, started_at, finished_at)
    VALUES (p_agent_id, p_person_id, p_key_id, p_id, p_status, p_started, p_finished)
    ON CONFLICT (agent_id, person_id, routine_id) DO UPDATE
      SET api_key_id = EXCLUDED.api_key_id, status = EXCLUDED.status,
        started_at = EXCLUDED.started_at, finished_at = EXCLUDED.finished_at
      WHERE EXCLUDED.started_at > previous.started_at;
  RETURN true;
END;
$$;
REVOKE ALL ON FUNCTION pm.record_assistant_routine_outcome(uuid,uuid,uuid,text,text,timestamptz,timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION pm.record_assistant_routine_outcome(uuid,uuid,uuid,text,text,timestamptz,timestamptz) TO service_role;

-- An Owner's private trial records a successful task list read on its
-- original app request. No chat content or access grant is copied.
ALTER TABLE pm.chat_messages
  ADD COLUMN IF NOT EXISTS assistant_lookup_at timestamptz,
  ADD COLUMN IF NOT EXISTS assistant_lookup_key_id uuid REFERENCES pm.api_keys(id) ON DELETE SET NULL;

-- These decisions only supplement missing permissions for one opted-in
-- action on one installation. They never modify a key, role or user grant.
CREATE TABLE IF NOT EXISTS pm.assistant_delegation_defaults (
  setting text PRIMARY KEY,
  mode text NOT NULL CHECK (mode IN ('ask','allow','off')),
  changed_by uuid REFERENCES pm.team_members(id) ON DELETE SET NULL,
  changed_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS pm.assistant_delegations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  agent_id uuid NOT NULL REFERENCES pm.team_members(id) ON DELETE CASCADE,
  person_id uuid NOT NULL REFERENCES pm.team_members(id) ON DELETE CASCADE,
  api_key_id uuid NOT NULL REFERENCES pm.api_keys(id) ON DELETE CASCADE,
  setting text NOT NULL,
  state text NOT NULL CHECK (state IN ('pending','approved','enabled','denied','closed')),
  source text NOT NULL CHECK (source IN ('owner','policy','manual')),
  additions jsonb NOT NULL CHECK (jsonb_typeof(additions) = 'array'),
  decided_by uuid REFERENCES pm.team_members(id) ON DELETE SET NULL,
  changed_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (agent_id, setting)
);
ALTER TABLE pm.assistant_delegation_defaults ENABLE ROW LEVEL SECURITY;
ALTER TABLE pm.assistant_delegations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON pm.assistant_delegation_defaults, pm.assistant_delegations FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON pm.assistant_delegation_defaults, pm.assistant_delegations TO service_role;

-- Keep grants through a rotation initiated by the same standard server
-- with the same scope. Never transfer a manual consent to another key.
CREATE OR REPLACE FUNCTION pm.follow_assistant_connection()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.rotated_from IS NOT NULL AND EXISTS (
      SELECT 1 FROM pm.api_keys old_key JOIN pm.api_keys server ON server.id = old_key.created_by_key_id
      WHERE old_key.id = NEW.rotated_from AND old_key.team_member_id = NEW.team_member_id
      AND old_key.created_by_key_id = NEW.created_by_key_id AND server.ai_server
      AND old_key.permissions = NEW.permissions AND old_key.scopes = NEW.scopes
    ) THEN
      UPDATE pm.assistant_delegations SET api_key_id = NEW.id, changed_at = now()
        WHERE api_key_id = NEW.rotated_from AND agent_id = NEW.team_member_id AND source <> 'manual';
    END IF;
  ELSIF TG_TABLE_NAME = 'api_keys' THEN
    IF OLD.scopes IS DISTINCT FROM NEW.scopes OR OLD.permissions IS DISTINCT FROM NEW.permissions
      OR OLD.team_member_id IS DISTINCT FROM NEW.team_member_id THEN
      UPDATE pm.assistant_delegations SET state = 'closed', changed_at = now() WHERE api_key_id = OLD.id;
    END IF;
  ELSE
    UPDATE pm.assistant_delegations SET state = 'closed', changed_at = now() WHERE agent_id = OLD.id;
  END IF;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION pm.follow_assistant_connection() FROM PUBLIC, anon, authenticated;
CREATE OR REPLACE TRIGGER follow_assistant_connection AFTER INSERT OR UPDATE OF scopes, permissions, team_member_id ON pm.api_keys
  FOR EACH ROW EXECUTE FUNCTION pm.follow_assistant_connection();
CREATE OR REPLACE TRIGGER close_assistant_connection AFTER UPDATE OF delegate_of ON pm.team_members
  FOR EACH ROW WHEN (OLD.delegate_of IS DISTINCT FROM NEW.delegate_of)
  EXECUTE FUNCTION pm.follow_assistant_connection();

-- Save one explicit choice against the exact binding and preview reviewed
-- by the person. Concurrent saves or reassignment require a fresh preview.
CREATE OR REPLACE FUNCTION pm.choose_assistant_access(
  p_agent uuid, p_person uuid, p_key uuid, p_setting text, p_expected uuid, p_seen timestamptz,
  p_state text, p_source text, p_additions jsonb, p_owner uuid, p_switches jsonb,
  p_scopes text[], p_before text
) RETURNS uuid LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  pref pm.assistant_preferences;
  old_row pm.assistant_delegations;
  change_id uuid := gen_random_uuid();
BEGIN
  PERFORM 1 FROM pm.team_members WHERE id = p_agent AND delegate_of = p_person AND role = 'agent' FOR UPDATE;
  IF NOT FOUND OR NOT EXISTS (SELECT 1 FROM pm.team_members WHERE id = p_person AND status = 'active' AND role NOT IN ('guest','agent')) THEN
    RETURN NULL;
  END IF;
  PERFORM 1 FROM pm.api_keys WHERE id = p_key AND team_member_id = p_agent AND revoked_at IS NULL AND disabled_at IS NULL
    AND paused_at IS NULL AND permissions = 'scoped' AND scopes = p_scopes AND (expires_at IS NULL OR expires_at > now()) FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT * INTO old_row FROM pm.assistant_delegations WHERE agent_id = p_agent AND setting = p_setting FOR UPDATE;
  SELECT * INTO pref FROM pm.assistant_preferences WHERE agent_id = p_agent FOR UPDATE;
  IF p_seen IS DISTINCT FROM pref.updated_at OR old_row.id IS DISTINCT FROM p_expected OR old_row.state IS DISTINCT FROM p_before THEN
    RETURN NULL;
  END IF;
  IF p_owner IS NOT NULL AND NOT EXISTS (SELECT 1 FROM pm.team_members WHERE id = p_owner AND role = 'owner' AND status = 'active') THEN
    RETURN NULL;
  END IF;
  IF p_switches IS NOT NULL THEN
    -- Only the mailbox flow can start sorting or change inbox grants.
    IF (p_switches->>'sort_inbox')::boolean IS DISTINCT FROM
      coalesce(pref.updated_by = p_person AND (pref.switches->>'sort_inbox')::boolean, false) THEN
      RETURN NULL;
    END IF;
    INSERT INTO pm.assistant_preferences(agent_id, switches, updated_by) VALUES (p_agent,p_switches,p_person)
      ON CONFLICT (agent_id) DO UPDATE SET switches = EXCLUDED.switches, updated_by = EXCLUDED.updated_by;
  END IF;
  INSERT INTO pm.assistant_delegations(id,agent_id,person_id,api_key_id,setting,state,source,additions,decided_by)
    VALUES(change_id,p_agent,p_person,p_key,p_setting,p_state,p_source,p_additions,p_owner)
    ON CONFLICT (agent_id,setting) DO UPDATE SET id=EXCLUDED.id, person_id=EXCLUDED.person_id,
      api_key_id=EXCLUDED.api_key_id, state=EXCLUDED.state, source=EXCLUDED.source, additions=EXCLUDED.additions,
      decided_by=EXCLUDED.decided_by, changed_at=now();
  RETURN change_id;
END;
$$;
REVOKE ALL ON FUNCTION pm.choose_assistant_access(uuid,uuid,uuid,text,uuid,timestamptz,text,text,jsonb,uuid,jsonb,text[],text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION pm.choose_assistant_access(uuid,uuid,uuid,text,uuid,timestamptz,text,text,jsonb,uuid,jsonb,text[],text) TO service_role;

-- Preparation only. The invitation id identifies a request, never a credential.
CREATE TABLE IF NOT EXISTS pm.ai_server_handoffs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL REFERENCES pm.team_members(id) ON DELETE CASCADE,
  technician_id uuid NOT NULL REFERENCES pm.team_members(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT now() + interval '24 hours',
  revoked_at timestamptz,
  ready_at timestamptz,
  CHECK (owner_id <> technician_id),
  CHECK (revoked_at IS NULL OR ready_at IS NULL)
);
CREATE INDEX IF NOT EXISTS ai_server_handoffs_owner ON pm.ai_server_handoffs(owner_id, created_at DESC);
ALTER TABLE pm.ai_server_handoffs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON pm.ai_server_handoffs FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON pm.ai_server_handoffs TO service_role;

-- The signed-in session route supplies the actor. Check both people again in
-- the transaction, serialize duplicate invites, and close ready/revoke races.
CREATE OR REPLACE FUNCTION pm.ai_server_handoff(p_actor uuid, p_action text, p_id uuid, p_technician uuid)
RETURNS jsonb LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  h pm.ai_server_handoffs%ROWTYPE;
  state text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pm.workspace_modules WHERE module_id = 'agents' AND enabled) THEN RETURN NULL; END IF;
  IF p_action IN ('view', 'ready') THEN
    SELECT i.* INTO h FROM pm.ai_server_handoffs i
      JOIN pm.team_members t ON t.id = i.technician_id AND t.role IN ('owner', 'admin', 'member') AND t.status = 'active'
      JOIN pm.team_members o ON o.id = i.owner_id AND o.role = 'owner' AND o.status = 'active'
      WHERE i.id = p_id AND i.technician_id = p_actor AND i.revoked_at IS NULL AND i.ready_at IS NULL
      FOR UPDATE OF i;
    IF NOT FOUND OR h.expires_at <= clock_timestamp() THEN RETURN NULL; END IF;
    IF p_action = 'view' THEN
      RETURN jsonb_build_object('state', 'pending', 'expires_at', h.expires_at);
    END IF;
    UPDATE pm.ai_server_handoffs SET ready_at = now() WHERE id = h.id;
    PERFORM pm.upsert_notification(h.owner_id, 'IT reported the server is ready',
      'Confirm the host and connect it privately in AI setup.', '/ai?tab=setup#ai-server',
      'ai_server', h.id::text, 'agent_activity', NULL, p_actor);
    RETURN jsonb_build_object('state', 'ready');
  END IF;

  IF p_action = 'invite' THEN
    PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('server-handoff:' || p_actor::text, 0));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pm.team_members WHERE id = p_actor AND role = 'owner' AND status = 'active') THEN RETURN NULL; END IF;
  SELECT * INTO h FROM pm.ai_server_handoffs WHERE owner_id = p_actor ORDER BY created_at DESC LIMIT 1;
  IF p_action = 'invite' THEN
    IF h.revoked_at IS NULL AND h.ready_at IS NULL AND h.expires_at > now() THEN
      RETURN jsonb_build_object('state', 'conflict');
    END IF;
    IF p_actor = p_technician OR NOT EXISTS (SELECT 1 FROM pm.team_members
      WHERE id = p_technician AND role IN ('owner', 'admin', 'member') AND status = 'active') THEN RETURN NULL; END IF;
    INSERT INTO pm.ai_server_handoffs(owner_id, technician_id) VALUES (p_actor, p_technician) RETURNING * INTO h;
    PERFORM pm.upsert_notification(p_technician, 'Prepare a computer for AI',
      'Review the checklist and tell the owner when the computer is ready. This invitation expires in 24 hours.',
      '/ai/server-preparation?id=' || h.id::text, 'ai_server', h.id::text, 'agent_activity', NULL, p_actor);
  ELSIF p_action = 'revoke' THEN
    UPDATE pm.ai_server_handoffs SET revoked_at = now()
      WHERE id = p_id AND owner_id = p_actor AND revoked_at IS NULL AND ready_at IS NULL
      RETURNING * INTO h;
    IF NOT FOUND THEN RETURN NULL; END IF;
    UPDATE pm.team_member_notifications SET cleared_at = now()
      WHERE user_id = h.technician_id AND entity_type = 'ai_server' AND entity_id = h.id::text;
  ELSIF p_action <> 'current' THEN
    RETURN NULL;
  END IF;
  IF h.id IS NULL THEN RETURN jsonb_build_object('state', 'none'); END IF;
  IF h.revoked_at IS NOT NULL THEN state := 'revoked';
  ELSIF h.ready_at IS NOT NULL THEN state := 'ready';
  ELSIF h.expires_at <= now() THEN state := 'expired';
  ELSE state := 'pending';
  END IF;
  RETURN jsonb_build_object('state', state, 'id', h.id, 'technician', h.technician_id, 'expires_at', h.expires_at);
END;
$$;
REVOKE ALL ON FUNCTION pm.ai_server_handoff(uuid, text, uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION pm.ai_server_handoff(uuid, text, uuid, uuid) TO service_role;
