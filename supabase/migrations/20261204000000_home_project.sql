-- The home project.
--
-- A workspace often has work that belongs to no client project yet: a lead's
-- follow-up, an internal task, a reminder. The home project holds it: one
-- per workspace, a real project flagged is_home, named after the workspace
-- (Settings > Workspace > Brand) until an Owner renames it. It is internal:
-- no client, no client portal, no invoices, and time on it is internal work.
-- While the workspace setting uses it, it cannot be moved to Trash, archived
-- or completed. With the setting on "Projects only" it is hidden, never
-- deleted, and its tasks come back when the setting includes it again.
--
-- It is the company's shared catch-all: every active person but a guest can
-- open it, and so can every agent that handles a shared inbox (directly or
-- through a handler group). The access comes as project membership, kept in
-- step by triggers (project_members.home_rule marks the rows the rule gave),
-- so every check that reads membership agrees. Anyone else is added by hand,
-- as on any project.
--
-- Triage files work with no fitting project on it: a message in a shared
-- inbox that maps to no project (no project on the conversation, no project
-- address, no mapping candidate) may touch the home project, filed as
-- guessed. A message that maps to a client project never reaches it, so the
-- home project is only ever the fallback. Mail in a personal inbox never
-- falls back to it: its work would become visible to the whole team.
--
-- business_settings.projects_mode (Owners only):
--   projects_only      the home project is hidden
--   projects_and_home  the default, for every workspace, existing ones too
--   home_only          stored for a later release; reads as projects_and_home
--
-- Additive and safe to run twice. The previous release's code never reads
-- the new columns; it lists the home project as an ordinary project, and the
-- database refuses what the home project may never do.

-- 1. The setting.
ALTER TABLE pm.business_settings
  ADD COLUMN IF NOT EXISTS projects_mode text NOT NULL DEFAULT 'projects_and_home';
ALTER TABLE pm.business_settings DROP CONSTRAINT IF EXISTS business_settings_projects_mode_check;
ALTER TABLE pm.business_settings
  ADD CONSTRAINT business_settings_projects_mode_check CHECK (projects_mode IN ('projects_only', 'projects_and_home', 'home_only'));
COMMENT ON COLUMN pm.business_settings.projects_mode IS
  'Settings > Workspace > Projects: projects_only hides the home project (never deletes it); projects_and_home (the default) shows it first; home_only is kept for a later release and reads as projects_and_home. Owners only.';

-- Only an Owner changes it. The app's own server (service role) and direct
-- database sessions pass; the API checks the Owner itself.
CREATE OR REPLACE FUNCTION pm.business_settings_projects_mode_owner()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF auth.role() = 'service_role' OR auth.uid() IS NULL THEN
    RETURN NEW;
  END IF;
  IF (TG_OP = 'INSERT' AND NEW.projects_mode IS DISTINCT FROM 'projects_and_home')
     OR (TG_OP = 'UPDATE' AND NEW.projects_mode IS DISTINCT FROM OLD.projects_mode) THEN
    IF COALESCE(pm.current_team_member_role(), '') <> 'owner' THEN
      RAISE EXCEPTION 'Only an Owner can change this setting' USING ERRCODE = '42501';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION pm.business_settings_projects_mode_owner() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS business_settings_projects_mode_owner ON pm.business_settings;
CREATE TRIGGER business_settings_projects_mode_owner
  BEFORE INSERT OR UPDATE ON pm.business_settings
  FOR EACH ROW EXECUTE FUNCTION pm.business_settings_projects_mode_owner();

-- 2. The home project: at most one.
ALTER TABLE pm.projects
  ADD COLUMN IF NOT EXISTS is_home boolean NOT NULL DEFAULT false;
COMMENT ON COLUMN pm.projects.is_home IS
  'The workspace''s home project: internal work that belongs to no client project. At most one; made by pm.ensure_home_project, never by hand.';
CREATE UNIQUE INDEX IF NOT EXISTS projects_one_home ON pm.projects (is_home) WHERE is_home;
-- Signed-in members read it beside the project's other columns (the app marks it).
GRANT SELECT (is_home) ON pm.projects TO authenticated;

-- Whether the workspace setting uses the home project (not "Projects only").
CREATE OR REPLACE FUNCTION pm.home_project_in_use()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT COALESCE((SELECT projects_mode <> 'projects_only' FROM pm.business_settings LIMIT 1), true)
$$;
REVOKE ALL ON FUNCTION pm.home_project_in_use() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION pm.home_project_in_use() TO service_role;

-- The name the home project follows: the workspace's brand name, else core's
-- default brand name (src/lib/brand/defaults.ts, DEFAULT_BRAND.name).
CREATE OR REPLACE FUNCTION pm.home_project_brand_name(p_name text)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  SELECT COALESCE(NULLIF(btrim(p_name), ''), 'Workspace')
$$;
REVOKE ALL ON FUNCTION pm.home_project_brand_name(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION pm.home_project_brand_name(text) TO service_role;

-- The home project's id, made when missing. A second caller racing the first
-- finds the row the first made.
CREATE OR REPLACE FUNCTION pm.ensure_home_project()
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_id uuid;
BEGIN
  SELECT id INTO v_id FROM pm.projects WHERE is_home;
  IF v_id IS NOT NULL THEN RETURN v_id; END IF;
  PERFORM set_config('pm.home_project_insert', 'on', true);
  INSERT INTO pm.projects (name, description, is_home)
  VALUES (
    pm.home_project_brand_name((SELECT name FROM pm.workspace_brand LIMIT 1)),
    'Work that belongs to no client project yet: internal tasks, follow-ups and reminders.',
    true
  )
  ON CONFLICT (is_home) WHERE is_home DO NOTHING
  RETURNING id INTO v_id;
  PERFORM set_config('pm.home_project_insert', '', true);
  IF v_id IS NULL THEN SELECT id INTO v_id FROM pm.projects WHERE is_home; END IF;
  -- Who opens it by rule (pm.sync_home_project_members, defined below; resolved when this runs).
  PERFORM pm.sync_home_project_members();
  RETURN v_id;
END;
$$;
REVOKE ALL ON FUNCTION pm.ensure_home_project() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION pm.ensure_home_project() TO service_role;

-- What the home project may never do or become. It is made only by
-- ensure_home_project; no project becomes it or stops being it; it never
-- goes to Trash, is archived or completed (hidden instead, by the setting);
-- it is never removed.
CREATE OR REPLACE FUNCTION pm.projects_home_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.is_home AND COALESCE(current_setting('pm.home_project_insert', true), '') <> 'on' THEN
      RAISE EXCEPTION 'HOME_PROJECT: the home project is made by the workspace, not by hand' USING ERRCODE = '55000';
    END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'DELETE' THEN
    IF OLD.is_home THEN
      RAISE EXCEPTION 'HOME_PROJECT: % is the workspace''s home project and is never removed', OLD.name USING ERRCODE = '55000';
    END IF;
    RETURN OLD;
  END IF;
  IF NEW.is_home IS DISTINCT FROM OLD.is_home THEN
    RAISE EXCEPTION 'HOME_PROJECT: a project cannot become or stop being the home project' USING ERRCODE = '55000';
  END IF;
  IF OLD.is_home THEN
    IF NEW.deleted_at IS NOT NULL AND OLD.deleted_at IS NULL THEN
      RAISE EXCEPTION 'HOME_PROJECT: % is the workspace''s home project and cannot go to Trash. To hide it, choose Projects only in Settings > Workspace > Projects.', OLD.name USING ERRCODE = '55000';
    END IF;
    IF (NEW.status <> 'active' AND NEW.status IS DISTINCT FROM OLD.status)
       OR (NEW.archived_at IS NOT NULL AND OLD.archived_at IS NULL) THEN
      RAISE EXCEPTION 'HOME_PROJECT: % is the workspace''s home project and stays active. To hide it, choose Projects only in Settings > Workspace > Projects.', OLD.name USING ERRCODE = '55000';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION pm.projects_home_guard() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS projects_home_guard ON pm.projects;
CREATE TRIGGER projects_home_guard
  BEFORE INSERT OR UPDATE OR DELETE ON pm.projects
  FOR EACH ROW EXECUTE FUNCTION pm.projects_home_guard();

-- Hidden, not deleted: while the setting is Projects only, signed-in members
-- do not read the home project or its tasks (the server's lists leave them
-- out too). Nothing is removed; switching back shows them again. Evaluated
-- once per statement (an init plan), not per row.
CREATE OR REPLACE FUNCTION pm.hidden_home_project_id()
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT id FROM pm.projects WHERE is_home AND NOT pm.home_project_in_use()
$$;
REVOKE ALL ON FUNCTION pm.hidden_home_project_id() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION pm.hidden_home_project_id() TO authenticated, service_role;

DROP POLICY IF EXISTS projects_home_hidden ON pm.projects;
CREATE POLICY projects_home_hidden ON pm.projects AS RESTRICTIVE FOR SELECT TO authenticated
  USING (id IS DISTINCT FROM (SELECT pm.hidden_home_project_id()));
DROP POLICY IF EXISTS tasks_home_hidden ON pm.tasks;
CREATE POLICY tasks_home_hidden ON pm.tasks AS RESTRICTIVE FOR SELECT TO authenticated
  USING (project_id IS DISTINCT FROM (SELECT pm.hidden_home_project_id()));

-- Who opens the home project by rule: every active person but a guest, and
-- every active agent that handles a shared inbox (inboxes.handler_member_id,
-- or an inbox_handlers row naming it or a live group it is in).
CREATE OR REPLACE FUNCTION pm.home_project_rule_members()
RETURNS TABLE (member_id uuid)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  RETURN QUERY
  SELECT tm.id FROM pm.team_members tm
  WHERE tm.status = 'active'
    AND (tm.role IN ('owner', 'admin', 'member')
      OR (tm.role = 'agent' AND EXISTS (
        SELECT 1 FROM pm.inboxes i WHERE i.owner_member_id IS NULL AND i.handler_member_id = tm.id)));
  -- Handler rows and handler groups (read only where the table is there).
  IF to_regclass('pm.inbox_handlers') IS NOT NULL THEN
    RETURN QUERY
    SELECT DISTINCT tm.id FROM pm.team_members tm
    JOIN pm.inbox_handlers h ON true
    JOIN pm.inboxes i ON i.id = h.inbox_id AND i.owner_member_id IS NULL
    WHERE tm.status = 'active' AND tm.role = 'agent'
      AND (h.handler_member_id = tm.id
        OR EXISTS (
          SELECT 1 FROM pm.group_members gm
          JOIN pm.groups g ON g.id = gm.group_id
          WHERE gm.group_id = h.handler_group_id AND gm.member_id = tm.id AND g.deleted_at IS NULL));
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION pm.home_project_rule_members() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION pm.home_project_rule_members() TO service_role;

-- The rows the rule gave (home_rule) follow it; rows a person added stay.
ALTER TABLE pm.project_members
  ADD COLUMN IF NOT EXISTS home_rule boolean NOT NULL DEFAULT false;
COMMENT ON COLUMN pm.project_members.home_rule IS
  'Given by the home project''s rule (every active person but a guest, agents that handle a shared inbox), not by a person: removed when the member no longer qualifies.';

CREATE OR REPLACE FUNCTION pm.sync_home_project_members()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_home uuid;
BEGIN
  SELECT id INTO v_home FROM pm.projects WHERE is_home;
  IF v_home IS NULL THEN RETURN; END IF;
  INSERT INTO pm.project_members (project_id, member_id, home_rule)
  SELECT v_home, r.member_id, true FROM pm.home_project_rule_members() r
  ON CONFLICT (project_id, member_id) DO NOTHING;
  DELETE FROM pm.project_members m
  WHERE m.project_id = v_home AND m.home_rule
    AND NOT EXISTS (SELECT 1 FROM pm.home_project_rule_members() r WHERE r.member_id = m.member_id);
END;
$$;
REVOKE ALL ON FUNCTION pm.sync_home_project_members() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION pm.sync_home_project_members() TO service_role;

CREATE OR REPLACE FUNCTION pm.sync_home_project_members_after()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  PERFORM pm.sync_home_project_members();
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION pm.sync_home_project_members_after() FROM PUBLIC, anon, authenticated;

-- The same, only for a change made directly (trigger depth 1): not the
-- sync's own writes, and not a cascade from deleting a member or group,
-- whose rows go with it anyway. A rule member taken off by hand comes back:
-- the rule decides who opens it.
CREATE OR REPLACE FUNCTION pm.sync_home_project_members_direct()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF pg_trigger_depth() > 1 THEN RETURN NULL; END IF;
  PERFORM pm.sync_home_project_members();
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION pm.sync_home_project_members_direct() FROM PUBLIC, anon, authenticated;

-- Whatever changes who qualifies: a person's role or status, an inbox's
-- handler or owner, an inbox's handlers, a group's members or the group.
DROP TRIGGER IF EXISTS sync_home_project_members ON pm.team_members;
-- (Not on delete: members are never hard-deleted, and a delete takes their rows with it.)
CREATE TRIGGER sync_home_project_members
  AFTER INSERT OR UPDATE OF role, status ON pm.team_members
  FOR EACH STATEMENT EXECUTE FUNCTION pm.sync_home_project_members_after();
DROP TRIGGER IF EXISTS sync_home_project_members ON pm.inboxes;
CREATE TRIGGER sync_home_project_members
  AFTER INSERT OR DELETE OR UPDATE OF handler_member_id, owner_member_id ON pm.inboxes
  FOR EACH STATEMENT EXECUTE FUNCTION pm.sync_home_project_members_direct();
DROP TRIGGER IF EXISTS sync_home_project_members ON pm.inbox_handlers;
CREATE TRIGGER sync_home_project_members
  AFTER INSERT OR DELETE OR UPDATE ON pm.inbox_handlers
  FOR EACH STATEMENT EXECUTE FUNCTION pm.sync_home_project_members_direct();
DROP TRIGGER IF EXISTS sync_home_project_members ON pm.group_members;
CREATE TRIGGER sync_home_project_members
  AFTER INSERT OR DELETE OR UPDATE ON pm.group_members
  FOR EACH STATEMENT EXECUTE FUNCTION pm.sync_home_project_members_direct();
DROP TRIGGER IF EXISTS sync_home_project_members ON pm.groups;
CREATE TRIGGER sync_home_project_members
  AFTER DELETE OR UPDATE OF deleted_at ON pm.groups
  FOR EACH STATEMENT EXECUTE FUNCTION pm.sync_home_project_members_direct();

DROP TRIGGER IF EXISTS sync_home_project_members ON pm.project_members;
CREATE TRIGGER sync_home_project_members
  AFTER DELETE ON pm.project_members
  FOR EACH STATEMENT EXECUTE FUNCTION pm.sync_home_project_members_direct();

-- The setting makes the home project when it starts using it.
CREATE OR REPLACE FUNCTION pm.business_settings_ensure_home_project()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF NEW.projects_mode <> 'projects_only' THEN
    PERFORM pm.ensure_home_project();
  END IF;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION pm.business_settings_ensure_home_project() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS business_settings_ensure_home_project ON pm.business_settings;
CREATE TRIGGER business_settings_ensure_home_project
  AFTER INSERT OR UPDATE OF projects_mode ON pm.business_settings
  FOR EACH ROW EXECUTE FUNCTION pm.business_settings_ensure_home_project();

-- 3. The name follows the brand: when the workspace name changes, a home
-- project still named after the old one takes the new one. Renamed by an
-- Owner, it keeps its own name (named back to the workspace's, it follows again).
CREATE OR REPLACE FUNCTION pm.home_project_follow_brand()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_old text := pm.home_project_brand_name(CASE WHEN TG_OP = 'UPDATE' THEN OLD.name END);
  v_new text := pm.home_project_brand_name(NEW.name);
BEGIN
  IF v_old IS DISTINCT FROM v_new THEN
    UPDATE pm.projects SET name = v_new WHERE is_home AND name = v_old;
  END IF;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION pm.home_project_follow_brand() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS home_project_follow_brand ON pm.workspace_brand;
CREATE TRIGGER home_project_follow_brand
  AFTER INSERT OR UPDATE OF name ON pm.workspace_brand
  FOR EACH ROW EXECUTE FUNCTION pm.home_project_follow_brand();

-- 4. Internal only. Time on the home project is internal work (never billed
-- or invoiced); named a_ so it runs before the other time entry triggers
-- read work_type.
CREATE OR REPLACE FUNCTION pm.home_project_internal_time()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF NEW.work_type IS DISTINCT FROM 'internal'
     AND EXISTS (SELECT 1 FROM pm.projects WHERE id = NEW.project_id AND is_home) THEN
    NEW.work_type := 'internal';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION pm.home_project_internal_time() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS a_home_project_internal_time ON pm.project_time_entries;
CREATE TRIGGER a_home_project_internal_time
  BEFORE INSERT OR UPDATE OF work_type, project_id ON pm.project_time_entries
  FOR EACH ROW EXECUTE FUNCTION pm.home_project_internal_time();

-- No invoices, no client portal, no client and no client mail mapping on it.
CREATE OR REPLACE FUNCTION pm.home_project_no_client()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pm.projects WHERE id = NEW.project_id AND is_home) THEN
    RETURN NEW;
  END IF;
  -- Each table's own column is read only in its own branch (plpgsql would
  -- fail on a field another table's row lacks).
  IF TG_TABLE_NAME = 'project_invoices' THEN
    RAISE EXCEPTION 'HOME_PROJECT: the home project is internal and takes no invoices' USING ERRCODE = '55000';
  ELSIF TG_TABLE_NAME = 'portal_settings' THEN
    IF (to_jsonb(NEW) ->> 'enabled')::boolean THEN
      RAISE EXCEPTION 'HOME_PROJECT: the home project is internal and has no client portal' USING ERRCODE = '55000';
    END IF;
  ELSIF TG_TABLE_NAME = 'project_contacts' THEN
    IF (to_jsonb(NEW) ->> 'is_primary_client')::boolean THEN
      RAISE EXCEPTION 'HOME_PROJECT: the home project is internal and has no client' USING ERRCODE = '55000';
    END IF;
  ELSIF TG_TABLE_NAME IN ('client_domains', 'client_addresses') THEN
    RAISE EXCEPTION 'HOME_PROJECT: the home project is internal: client mail maps to client projects' USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION pm.home_project_no_client() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS home_project_no_client ON pm.project_invoices;
CREATE TRIGGER home_project_no_client
  BEFORE INSERT OR UPDATE OF project_id ON pm.project_invoices
  FOR EACH ROW EXECUTE FUNCTION pm.home_project_no_client();
DROP TRIGGER IF EXISTS home_project_no_client ON pm.portal_settings;
CREATE TRIGGER home_project_no_client
  BEFORE INSERT OR UPDATE OF project_id, enabled ON pm.portal_settings
  FOR EACH ROW EXECUTE FUNCTION pm.home_project_no_client();
DROP TRIGGER IF EXISTS home_project_no_client ON pm.project_contacts;
CREATE TRIGGER home_project_no_client
  BEFORE INSERT OR UPDATE OF project_id, is_primary_client ON pm.project_contacts
  FOR EACH ROW EXECUTE FUNCTION pm.home_project_no_client();
DROP TRIGGER IF EXISTS home_project_no_client ON pm.client_domains;
CREATE TRIGGER home_project_no_client
  BEFORE INSERT OR UPDATE OF project_id ON pm.client_domains
  FOR EACH ROW EXECUTE FUNCTION pm.home_project_no_client();
DROP TRIGGER IF EXISTS home_project_no_client ON pm.client_addresses;
CREATE TRIGGER home_project_no_client
  BEFORE INSERT OR UPDATE OF project_id ON pm.client_addresses
  FOR EACH ROW EXECUTE FUNCTION pm.home_project_no_client();

-- 5. Triage: the home project is the fallback scope. A message in a shared
-- inbox may touch it while the setting uses it and nothing maps the message
-- to another project: no other project on its conversation, no project
-- address it came through, no mapping candidate. A personal inbox's mail
-- never does.
CREATE OR REPLACE FUNCTION pm.home_project_fallback(p_message_id uuid)
RETURNS uuid
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_home uuid;
  v_thread uuid;
BEGIN
  SELECT id INTO v_home FROM pm.projects WHERE is_home AND deleted_at IS NULL;
  IF v_home IS NULL OR NOT pm.home_project_in_use() THEN RETURN NULL; END IF;
  -- Shared inboxes only: a personal inbox's mail never lands where the whole team sees it.
  SELECT m.thread_id INTO v_thread FROM pm.messages m
  JOIN pm.inboxes i ON i.id = m.inbox_id AND i.owner_member_id IS NULL
  WHERE m.id = p_message_id;
  IF v_thread IS NULL THEN RETURN NULL; END IF;
  IF EXISTS (SELECT 1 FROM pm.conversation_projects WHERE conversation_id = v_thread AND project_id <> v_home)
     OR EXISTS (
       SELECT 1 FROM pm.message_endpoints me JOIN pm.endpoints e ON e.id = me.endpoint_id
       WHERE me.message_id = p_message_id AND e.project_id IS NOT NULL AND e.project_id <> v_home)
     OR EXISTS (SELECT 1 FROM pm.message_candidates WHERE message_id = p_message_id AND project_id <> v_home) THEN
    RETURN NULL;
  END IF;
  RETURN v_home;
END;
$$;
REVOKE ALL ON FUNCTION pm.home_project_fallback(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION pm.home_project_fallback(uuid) TO service_role;

-- Whether a message may touch a project, and as what: the source it files
-- the project with, or null when it may not. The home project, as the
-- fallback, files as guessed.
CREATE OR REPLACE FUNCTION pm.scope_source(p_message_id uuid, p_project_id uuid)
RETURNS text
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pm
AS $$
DECLARE
  v_message pm.messages;
  v_best text;
  v_existing text;
  v_candidates integer;
BEGIN
  SELECT * INTO v_message FROM pm.messages WHERE id = p_message_id;
  IF NOT FOUND OR p_project_id IS NULL OR v_message.thread_id IS NULL THEN RETURN NULL; END IF;

  SELECT source INTO v_existing FROM pm.conversation_projects
  WHERE conversation_id = v_message.thread_id AND project_id = p_project_id;
  IF v_existing IS NOT NULL AND (v_existing <> 'guessed' OR v_message.sender_member_id IS NOT NULL) THEN
    v_best := v_existing;
  END IF;
  IF NOT pm.project_accepts_messages(p_project_id) THEN RETURN v_best; END IF;

  IF EXISTS (
    SELECT 1 FROM pm.message_endpoints me
    JOIN pm.endpoints e ON e.id = me.endpoint_id
    WHERE me.message_id = p_message_id AND e.project_id = p_project_id
  ) THEN
    v_best := pm.stronger_source(v_best, 'address');
  END IF;
  IF EXISTS (SELECT 1 FROM pm.message_candidates WHERE message_id = p_message_id AND project_id = p_project_id) THEN
    SELECT count(DISTINCT project_id) INTO v_candidates FROM pm.message_candidates WHERE message_id = p_message_id;
    v_best := pm.stronger_source(v_best, CASE WHEN v_candidates = 1 THEN 'mapped' ELSE 'inferred' END);
  END IF;
  -- A person answered the agent's question on this very email.
  IF EXISTS (SELECT 1 FROM pm.answers a WHERE a.message_id = p_message_id) THEN
    v_best := pm.stronger_source(v_best, 'person');
  END IF;
  IF v_message.sender_member_id IS NOT NULL OR (v_message.kind = 'meeting_notes' AND v_message.sender_verified) THEN
    v_best := pm.stronger_source(v_best, 'guessed');
  END IF;
  -- Nothing maps it elsewhere: the home project is the fallback.
  IF v_best IS NULL AND pm.home_project_fallback(p_message_id) = p_project_id THEN
    v_best := 'guessed';
  END IF;
  RETURN v_best;
END;
$$;

-- The scope as the agent reads it, with the home project when it is the
-- fallback (basis home, home_project_id).
CREATE OR REPLACE FUNCTION pm.message_scope(p_message_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pm
AS $$
DECLARE
  v_message pm.messages;
  v_bases text[] := '{}';
  v_answered boolean;
  v_team boolean;
  v_notes boolean;
  v_home uuid;
BEGIN
  SELECT * INTO v_message FROM pm.messages WHERE id = p_message_id;
  IF NOT FOUND OR v_message.thread_id IS NULL THEN
    RETURN jsonb_build_object('bases', '[]'::jsonb, 'projects', '[]'::jsonb, 'any_project', false, 'any_source', NULL, 'home_project_id', NULL);
  END IF;
  v_answered := EXISTS (SELECT 1 FROM pm.answers a WHERE a.message_id = p_message_id);
  v_team := v_message.sender_member_id IS NOT NULL;
  v_notes := v_message.kind = 'meeting_notes' AND v_message.sender_verified;
  v_home := pm.home_project_fallback(p_message_id);
  IF EXISTS (
    SELECT 1 FROM pm.conversation_projects
    WHERE conversation_id = v_message.thread_id AND (source <> 'guessed' OR v_team)
  ) THEN v_bases := array_append(v_bases, 'conversation'); END IF;
  IF EXISTS (SELECT 1 FROM pm.message_endpoints WHERE message_id = p_message_id) THEN v_bases := array_append(v_bases, 'endpoint'); END IF;
  IF EXISTS (SELECT 1 FROM pm.message_candidates WHERE message_id = p_message_id) THEN v_bases := array_append(v_bases, 'mapped'); END IF;
  IF v_team THEN v_bases := array_append(v_bases, 'team'); END IF;
  IF v_notes THEN v_bases := array_append(v_bases, 'meeting_notes'); END IF;
  IF v_answered THEN v_bases := array_append(v_bases, 'answered'); END IF;
  IF v_home IS NOT NULL THEN v_bases := array_append(v_bases, 'home'); END IF;
  RETURN jsonb_build_object(
    'bases', to_jsonb(v_bases),
    'projects', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('project_id', x.project_id, 'source', x.source) ORDER BY x.project_id)
      FROM (
        SELECT p.project_id, pm.scope_source(p_message_id, p.project_id) AS source
        FROM (
          SELECT project_id FROM pm.conversation_projects WHERE conversation_id = v_message.thread_id
          UNION SELECT e.project_id FROM pm.message_endpoints me
            JOIN pm.endpoints e ON e.id = me.endpoint_id WHERE me.message_id = p_message_id
          UNION SELECT project_id FROM pm.message_candidates WHERE message_id = p_message_id
          UNION SELECT v_home WHERE v_home IS NOT NULL
        ) p
      ) x
      WHERE x.source IS NOT NULL
    ), '[]'::jsonb),
    'any_project', v_answered OR v_team OR v_notes,
    'any_source', CASE WHEN v_answered THEN 'person' WHEN v_team OR v_notes THEN 'guessed' END,
    'home_project_id', v_home
  );
END;
$$;

REVOKE ALL ON FUNCTION pm.scope_source(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION pm.scope_source(uuid, uuid) TO service_role;
REVOKE ALL ON FUNCTION pm.message_scope(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION pm.message_scope(uuid) TO service_role;

-- 6. Every workspace gets its home project now (the setting's default uses it).
SELECT pm.ensure_home_project() WHERE pm.home_project_in_use();
SELECT pm.sync_home_project_members();

-- 7. Live: an Owner's change to the setting reaches other open sessions of
-- people who read business_settings (settings.manage), so their project and
-- task lists re-read at once. Others catch up on focus or reconnect.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime')
     AND NOT EXISTS (SELECT 1 FROM pg_publication_tables
                     WHERE pubname = 'supabase_realtime' AND schemaname = 'pm' AND tablename = 'business_settings') THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE pm.business_settings;
  END IF;
END $$;
