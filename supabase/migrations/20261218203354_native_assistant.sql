-- Do not rewrite existing credentials. The default grants no scopes.
ALTER TABLE pm.api_keys ALTER COLUMN permissions SET DEFAULT 'scoped';
COMMENT ON COLUMN pm.api_keys.permissions IS
  'Explicit scopes limit agent keys. read_only restricts writes, connection belongs to Connect AI. Never issue full.';

-- The service records an explicit handover of one independent connection.
-- An existing hosted agent has no such consent by default.
ALTER TABLE pm.team_members ADD COLUMN IF NOT EXISTS runtime_takeover_key_id uuid;

CREATE OR REPLACE FUNCTION pm.guard_runtime_takeover()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF NEW.runtime_takeover_key_id IS NOT NULL AND NOT NEW.runtime_hosted THEN
    RAISE EXCEPTION 'runtime_takeover_requires_host' USING ERRCODE = '23514';
  END IF;
  IF NEW.runtime_takeover_key_id IS DISTINCT FROM OLD.runtime_takeover_key_id
    AND (auth.uid() IS NOT NULL OR current_user IN ('authenticated','anon')) THEN
    RAISE EXCEPTION 'runtime_takeover_service_only' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION pm.guard_runtime_takeover() FROM PUBLIC, anon, authenticated;
CREATE OR REPLACE TRIGGER guard_runtime_takeover BEFORE INSERT OR UPDATE ON pm.team_members
  FOR EACH ROW EXECUTE FUNCTION pm.guard_runtime_takeover();

-- NULL distinguishes a runtime which has not declared its local schedules.
ALTER TABLE pm.assistant_key_support ADD COLUMN IF NOT EXISTS local_routines text[];

-- A service call, import or rotation must not mint another obsolete agent key.
-- Existing rows remain readable until their owners explicitly convert them.
CREATE OR REPLACE FUNCTION pm.guard_agent_key_format()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NEW.permissions = 'full'
    AND (TG_OP = 'INSERT' OR OLD.permissions IS DISTINCT FROM NEW.permissions
      OR OLD.team_member_id IS DISTINCT FROM NEW.team_member_id)
    AND EXISTS (SELECT 1 FROM pm.team_members WHERE id = NEW.team_member_id AND role = 'agent') THEN
    RAISE EXCEPTION 'agent_key_format' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION pm.guard_agent_key_format() FROM PUBLIC, anon, authenticated;
CREATE OR REPLACE TRIGGER guard_agent_key_format BEFORE INSERT OR UPDATE OF permissions,team_member_id ON pm.api_keys
  FOR EACH ROW EXECUTE FUNCTION pm.guard_agent_key_format();

-- Preserve a hosted company key's limits when a server collects again
-- after expiry. Other connections and replaced keys cannot set the limits.
CREATE OR REPLACE FUNCTION pm.keep_runtime_key_scopes()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  agent pm.team_members;
BEGIN
  IF NEW.scopes IS NOT DISTINCT FROM OLD.scopes OR NEW.permissions <> 'scoped'
    OR NEW.revoked_at IS NOT NULL OR NEW.expires_at <= now()
    OR EXISTS (SELECT 1 FROM pm.api_keys WHERE rotated_from = NEW.id) THEN
    RETURN NEW;
  END IF;
  SELECT * INTO agent FROM pm.team_members
    WHERE id = NEW.team_member_id AND role = 'agent' AND runtime_hosted AND delegate_of IS NULL
    FOR UPDATE;
  IF NOT FOUND OR (agent.runtime_takeover_key_id IS DISTINCT FROM NEW.id
    AND NOT EXISTS (SELECT 1 FROM pm.api_keys WHERE id = NEW.created_by_key_id AND ai_server)) THEN
    RETURN NEW;
  END IF;

  -- If two independent server keys are current, neither may set the
  -- next collection's scope. Leave collection blocked until Owner review.
  IF EXISTS (
    SELECT 1 FROM pm.api_keys k JOIN pm.api_keys issuer ON issuer.id = k.created_by_key_id
    WHERE k.team_member_id = NEW.team_member_id AND k.id <> NEW.id AND issuer.ai_server
      AND k.revoked_at IS NULL AND (k.expires_at IS NULL OR k.expires_at > now())
      AND NOT EXISTS (SELECT 1 FROM pm.api_keys successor WHERE successor.rotated_from = k.id)
  ) THEN
    UPDATE pm.team_members SET runtime_key_scopes = '{}' WHERE id = NEW.team_member_id;
  ELSE
    -- Keep an existing narrower ceiling for unchanged scopes. Only an
    -- explicit addition to this key can add to that ceiling.
    UPDATE pm.team_members SET runtime_key_scopes = ARRAY(
      SELECT DISTINCT scope FROM unnest(NEW.scopes) scope
      WHERE agent.runtime_key_scopes IS NULL OR scope = ANY(agent.runtime_key_scopes)
        OR NOT scope = ANY(OLD.scopes)
      ORDER BY scope
    ) WHERE id = NEW.team_member_id;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION pm.keep_runtime_key_scopes() FROM PUBLIC, anon, authenticated;
CREATE OR REPLACE TRIGGER keep_runtime_key_scopes AFTER UPDATE OF scopes ON pm.api_keys
  FOR EACH ROW EXECUTE FUNCTION pm.keep_runtime_key_scopes();

-- Link the file and the exact approved operation in the same transaction.
-- A lost HTTP response can then be checked without replaying an upload.
ALTER TABLE pm.agent_pending_writes ADD COLUMN IF NOT EXISTS shared_photo_id uuid;
ALTER TABLE pm.agent_pending_writes ADD COLUMN IF NOT EXISTS shared_photo_sha text;

CREATE OR REPLACE FUNCTION pm.save_assistant_photo(
  p_write uuid, p_agent uuid, p_person uuid, p_key uuid, p_body jsonb, p_path text,
  p_message uuid, p_index integer, p_ref_sha text, p_project_name text, p_title text,
  p_bytes integer, p_mime text, p_name text, p_object text, p_url text
)
RETURNS uuid LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  request uuid := (p_body->>'request_id')::uuid;
  project uuid := (p_body#>>'{proof,project}')::uuid;
  task uuid := (p_body->>'task_id')::uuid;
  sha text := p_body#>>'{proof,sha}';
  saved uuid;
BEGIN
  IF request IS NULL OR project IS NULL OR sha IS NULL OR sha !~ '^[0-9a-f]{64}$'
    OR p_path IS DISTINCT FROM '/api/v1/chat/messages/' || p_message || '/attachments/' || p_index || '/share'
    OR p_index NOT BETWEEN 0 AND 99 OR p_bytes NOT BETWEEN 1 AND 8388608
    OR p_mime NOT IN ('image/png','image/jpeg','image/webp')
    OR ((task IS NULL) = (p_body->>'project_id' IS NULL))
    OR (task IS NULL AND (p_body->>'project_id')::uuid IS DISTINCT FROM project)
    THEN RAISE EXCEPTION 'PHOTO_CHANGED'; END IF;

  SELECT w.shared_photo_id INTO saved
  FROM pm.agent_pending_writes w
  JOIN pm.questions q ON q.id = w.question_id AND q.kind = 'approval' AND q.asked_by = p_agent
    AND q.asked_to = p_person AND q.answered_by = p_person AND q.status = 'answered'
    AND q.decided_via = 'app' AND q.answer_choice = 'approve' AND q.deleted_at IS NULL
    AND q.action#>>'{details,pending_write_id}' = w.id::text AND q.action#>>'{details,personal_delivery}' = 'true'
  JOIN pm.api_keys k ON k.id = w.api_key_id AND k.team_member_id = p_agent
    AND k.disabled_at IS NULL AND k.revoked_at IS NULL AND k.paused_at IS NULL AND k.permissions = 'scoped'
    AND (k.expires_at IS NULL OR k.expires_at > now())
  JOIN pm.team_members a ON a.id = p_agent AND a.delegate_of = p_person AND a.role = 'agent'
    AND a.status = 'active' AND a.agent_paused_at IS NULL
  JOIN pm.team_members person ON person.id = p_person AND person.role NOT IN ('agent','guest') AND person.status = 'active'
  JOIN pm.assistant_key_support s ON s.api_key_id = p_key AND s.agent_id = p_agent AND s.person_id = p_person
    AND s.reported_at > now() - interval '48 hours'
    AND s.actions @> ARRAY['chat.attachments.read','files.read','files.upload',CASE WHEN task IS NULL THEN 'projects.read' ELSE 'tasks.read' END]
  JOIN pm.assistant_preferences pref ON pref.agent_id = p_agent AND pref.updated_by = p_person
    AND pref.switches->>'share_files' = 'true'
    AND coalesce(pref.switches->>'read_work', 'true') = 'true'
    AND coalesce(pref.switches->>'read_attachments', 'true') = 'true'
  WHERE w.id = p_write AND w.agent_id = p_agent AND w.api_key_id = p_key
    AND w.origin_personal AND w.principal_id = p_person AND w.delegation_token_id IS NULL
    AND w.status = 'running' AND w.method = 'POST' AND w.path = p_path AND w.body = p_body
  FOR UPDATE OF w FOR SHARE OF q,k,a,person,s,pref;
  IF NOT FOUND THEN RAISE EXCEPTION 'PHOTO_CHANGED'; END IF;

  -- Recheck the two direct messages and their provider identity under lock.
  PERFORM 1 FROM pm.chat_messages r
  JOIN pm.chat_messages m ON m.id = p_message AND m.connection_id = r.connection_id
    AND m.conversation_id = r.conversation_id AND m.thread_id IS NOT DISTINCT FROM r.thread_id
    AND m.chat_conversation_id IS NOT DISTINCT FROM r.chat_conversation_id
    AND m.external_user_id = r.external_user_id AND m.identity_id IS NOT DISTINCT FROM r.identity_id
  JOIN pm.chat_connections c ON c.id = m.connection_id AND c.enabled AND c.kind = 'personal'
  WHERE r.id = request AND r.agent_id = p_agent AND r.member_id = p_person
    AND m.agent_id = p_agent AND m.member_id = p_person
    AND m.direction = 'inbound' AND r.direction = 'inbound' AND m.is_request AND r.is_request
    AND r.stop_requested_at IS NULL AND m.stop_requested_at IS NULL
    AND m.created_at BETWEEN now() - interval '24 hours' AND r.created_at
    AND r.created_at <= now() AND encode(sha256(convert_to(m.attachments->p_index->>'ref','UTF8')),'hex') = p_ref_sha
    AND m.status IN ('pending','notified','handled','replied') AND r.status IN ('pending','notified','handled','replied')
    AND ((c.provider = 'app' AND m.is_direct AND r.is_direct AND m.conversation_id = p_person::text
        AND m.external_user_id = p_person::text)
      OR (c.provider IN ('telegram','slack','discord') AND r.is_direct IS NOT FALSE AND m.is_direct IS NOT FALSE
        AND (c.provider <> 'telegram' OR m.conversation_id = m.external_user_id)
        AND EXISTS (SELECT 1 FROM pm.member_identities i WHERE i.id = m.identity_id AND i.member_id = p_person
          AND i.verified_at <= m.created_at AND i.provider = c.provider AND i.external_id = m.external_user_id
          AND i.workspace_id IS NOT DISTINCT FROM (CASE WHEN c.provider = 'slack' THEN c.external_workspace_id END)
          FOR SHARE)))
  FOR SHARE OF m,r,c;
  IF NOT FOUND THEN RAISE EXCEPTION 'PHOTO_CHANGED'; END IF;

  -- Serialise duplicate check and insert for this destination.
  PERFORM 1 FROM pm.projects p WHERE p.id = project AND NOT p.is_home AND p.deleted_at IS NULL
    AND p.status <> 'archived' AND p.name = p_project_name FOR SHARE;
  IF NOT FOUND OR EXISTS (SELECT 1 FROM pm.project_agents WHERE agent_id = p_agent AND project_id = project AND status = 'paused')
    OR EXISTS (SELECT 1 FROM unnest(ARRAY['app','api']) AS channel WHERE
      NOT pm.member_has_permission(p_person, 'files.upload', channel)
      OR NOT pm.member_has_permission(p_person, 'files.read', channel)
      OR NOT (pm.member_has_permission(p_person, 'projects.read_all', channel)
        OR (pm.member_has_permission(p_person, 'projects.read', channel) AND EXISTS (
          SELECT 1 FROM pm.project_members WHERE member_id = p_person AND project_id = project FOR SHARE
        )))) THEN RAISE EXCEPTION 'PHOTO_CHANGED'; END IF;
  PERFORM pg_advisory_xact_lock(hashtext('share-photo:' || coalesce(task,project)::text || sha));
  IF task IS NOT NULL THEN
    PERFORM 1 FROM pm.tasks t WHERE t.id = task AND t.project_id = project AND t.deleted_at IS NULL
      AND t.title = p_title AND (t.parent_task_id IS NULL OR EXISTS (
        SELECT 1 FROM pm.tasks parent WHERE parent.id = t.parent_task_id AND parent.deleted_at IS NULL FOR SHARE
      )) FOR SHARE;
    IF NOT FOUND OR p_object IS DISTINCT FROM project::text || '/' || sha OR p_url IS NOT NULL THEN
      RAISE EXCEPTION 'PHOTO_CHANGED';
    END IF;
    IF saved IS NULL THEN
      INSERT INTO pm.task_files(task_id,kind,name,mime_type,file_size,added_by,storage_path,sha256)
        VALUES (task,'upload',p_name,p_mime,p_bytes,p_agent,p_object,sha)
        ON CONFLICT (task_id,sha256) WHERE kind = 'upload' AND deleted_at IS NULL DO NOTHING;
    END IF;
    SELECT id INTO saved FROM pm.task_files WHERE task_id = task AND kind = 'upload' AND sha256 = sha
      AND storage_path = p_object AND deleted_at IS NULL AND (saved IS NULL OR id = saved) FOR SHARE;
  ELSE
    IF p_url IS NULL OR p_object NOT LIKE 'project/' || project || '/0-' || sha || '.%'
      OR right(p_url,length(p_object)+1) <> '/' || p_object THEN RAISE EXCEPTION 'PHOTO_CHANGED'; END IF;
    IF saved IS NULL THEN
      SELECT id INTO saved FROM pm.entity_files WHERE entity_type = 'project' AND entity_id = project
        AND file_url = p_url AND deleted_at IS NULL ORDER BY created_at LIMIT 1 FOR SHARE;
      IF NOT FOUND THEN
        INSERT INTO pm.entity_files(entity_type,entity_id,name,file_url,file_size,mime_type,visibility,uploaded_by)
          VALUES ('project',project,p_name,p_url,p_bytes,p_mime,'internal',p_agent) RETURNING id INTO saved;
      END IF;
    END IF;
    PERFORM 1 FROM pm.entity_files WHERE id = saved AND entity_type = 'project' AND entity_id = project
      AND file_url = p_url AND visibility = 'internal' AND deleted_at IS NULL FOR SHARE;
  END IF;
  IF NOT FOUND OR saved IS NULL THEN RAISE EXCEPTION 'PHOTO_CHANGED'; END IF;
  UPDATE pm.agent_pending_writes SET shared_photo_id = saved, shared_photo_sha = sha WHERE id = p_write;
  RETURN saved;
END;
$$;
REVOKE ALL ON FUNCTION pm.save_assistant_photo(uuid,uuid,uuid,uuid,jsonb,text,uuid,integer,text,text,text,integer,text,text,text,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION pm.save_assistant_photo(uuid,uuid,uuid,uuid,jsonb,text,uuid,integer,text,text,text,integer,text,text,text,text) TO service_role;
