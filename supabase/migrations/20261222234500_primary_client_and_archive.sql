-- One archived state per project, and a primary client change that is all or nothing.
SET LOCAL lock_timeout = '5s';

-- A project is archived when status is 'archived' and archived_at is set:
-- always both or neither. Screens write status and the archive route writes
-- archived_at, so the database keeps them together whichever one changed.
ALTER TABLE pm.projects ADD COLUMN IF NOT EXISTS status_before_archive text
  CHECK (status_before_archive IN ('active', 'completed'));
COMMENT ON COLUMN pm.projects.status_before_archive IS
  'The status an archived project had, which unarchiving gives back (active when unknown). Null while it is not archived. Kept by pm.align_project_archive.';

CREATE OR REPLACE FUNCTION pm.align_project_archive()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.status_before_archive := NULL;
    IF NEW.status = 'archived' OR NEW.archived_at IS NOT NULL THEN
      IF NEW.status <> 'archived' THEN NEW.status_before_archive := NEW.status; END IF;
      NEW.status := 'archived';
      NEW.archived_at := COALESCE(NEW.archived_at, now());
    END IF;
    RETURN NEW;
  END IF;

  NEW.status_before_archive := OLD.status_before_archive;
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    -- A status someone chose wins over the date beside it.
    IF NEW.status = 'archived' THEN
      NEW.status_before_archive := OLD.status;
      NEW.archived_at := COALESCE(NEW.archived_at, now());
    ELSE
      NEW.status_before_archive := NULL;
      NEW.archived_at := NULL;
    END IF;
  ELSIF NEW.archived_at IS NOT NULL AND NEW.status <> 'archived' THEN
    NEW.status_before_archive := NEW.status;
    NEW.status := 'archived';
  ELSIF NEW.archived_at IS NULL AND NEW.status = 'archived' THEN
    NEW.status := COALESCE(OLD.status_before_archive, 'active');
    NEW.status_before_archive := NULL;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION pm.align_project_archive() FROM PUBLIC, anon, authenticated;

-- Archiving logs one line, the status change: the remembered status is no edit of its own.
CREATE OR REPLACE FUNCTION pm.log_project_activity()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pm
AS $$
DECLARE
  v_meta jsonb := jsonb_build_object('project_name', NEW.name);
  v_fields text[];
BEGIN
  IF TG_OP = 'INSERT' THEN
    PERFORM pm.log_team_activity('project.created', 'project', NEW.id::text, NEW.id,
      format('Created project "%s"', NEW.name), v_meta);
    RETURN NULL;
  END IF;
  IF NEW.deleted_at IS DISTINCT FROM OLD.deleted_at THEN
    RETURN NULL;
  END IF;

  IF NEW.status IS DISTINCT FROM OLD.status THEN
    PERFORM pm.log_team_activity('project.status', 'project', NEW.id::text, NEW.id,
      CASE NEW.status
        WHEN 'completed' THEN format('Marked project "%s" completed', NEW.name)
        WHEN 'archived' THEN format('Archived project "%s"', NEW.name)
        ELSE format('Set project "%s" back to active', NEW.name)
      END,
      v_meta || jsonb_build_object('from', OLD.status, 'to', NEW.status));
  END IF;

  v_fields := pm.activity_changed_fields(to_jsonb(NEW), to_jsonb(OLD),
    ARRAY['status', 'archived_at', 'status_before_archive', 'created_at', 'updated_at', 'deleted_at', 'deleted_by']);
  IF cardinality(v_fields) > 0 THEN
    PERFORM pm.log_team_activity('project.updated', 'project', NEW.id::text, NEW.id,
      format('Edited project "%s"', NEW.name), v_meta || jsonb_build_object('fields', to_jsonb(v_fields)));
  END IF;
  RETURN NULL;
END;
$$;

-- Existing rows with only one of the two, once. Not edits anyone made, so
-- updated_at and the activity log stay as they are.
ALTER TABLE pm.projects DISABLE TRIGGER set_projects_updated_at;
ALTER TABLE pm.projects DISABLE TRIGGER log_project_activity;

-- Archived by the API, then set back to active or completed on a screen: the
-- later choice stands, so only the leftover date goes.
UPDATE pm.projects p SET archived_at = NULL
WHERE p.archived_at IS NOT NULL AND p.status <> 'archived'
  AND EXISTS (SELECT 1 FROM pm.activities a
    WHERE a.type = 'project.status' AND a.entity_id = p.id::text
      AND a.metadata->>'from' = 'archived' AND a.created_at >= p.archived_at);

-- Archived by the API only: archived, remembering the status it had.
UPDATE pm.projects p SET status_before_archive = p.status, status = 'archived'
WHERE p.archived_at IS NOT NULL AND p.status <> 'archived';

-- Archived on a screen only: dated from the activity log, which also knows the
-- status before, else from the last change.
UPDATE pm.projects p SET
  archived_at = COALESCE(past.created_at, p.updated_at),
  status_before_archive = past.status
FROM pm.projects self
LEFT JOIN LATERAL (
  SELECT a.created_at, CASE WHEN a.metadata->>'from' IN ('active', 'completed') THEN a.metadata->>'from' END AS status
  FROM pm.activities a
  WHERE a.type = 'project.status' AND a.entity_id = self.id::text AND a.metadata->>'to' = 'archived'
  ORDER BY a.created_at DESC LIMIT 1
) past ON true
WHERE self.id = p.id AND p.status = 'archived' AND p.archived_at IS NULL;

ALTER TABLE pm.projects ENABLE TRIGGER set_projects_updated_at;
ALTER TABLE pm.projects ENABLE TRIGGER log_project_activity;

DROP TRIGGER IF EXISTS align_project_archive ON pm.projects;
CREATE TRIGGER align_project_archive
  BEFORE INSERT OR UPDATE ON pm.projects
  FOR EACH ROW EXECUTE FUNCTION pm.align_project_archive();

-- Links a contact to a project (p_link null) or changes a link, with only the
-- fields sent. Making one the primary client releases the current one in the
-- same transaction, so a refusal leaves it in place. Linking a contact that is
-- already linked, as primary, promotes that link. Runs as the caller, whose
-- row policies apply.
CREATE OR REPLACE FUNCTION pm.save_project_contact(p_project uuid, p_link uuid, p_contact uuid, p_fields jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  link pm.project_contacts;
  make_primary boolean := COALESCE((p_fields->>'is_primary_client')::boolean, false);
BEGIN
  -- One change at a time per project: two people picking a client both succeed, the last one stays.
  PERFORM pg_advisory_xact_lock(hashtextextended('project-contacts:' || p_project::text, 0));
  SELECT * INTO link FROM pm.project_contacts pc
  WHERE pc.project_id = p_project
    AND ((p_link IS NOT NULL AND pc.id = p_link) OR (p_link IS NULL AND make_primary AND pc.contact_id = p_contact));
  IF link.id IS NULL AND p_link IS NOT NULL THEN
    RAISE EXCEPTION 'Project contact not found' USING ERRCODE = 'P0002';
  END IF;

  IF make_primary THEN
    UPDATE pm.project_contacts pc SET is_primary_client = false
    WHERE pc.project_id = p_project AND pc.is_primary_client AND pc.id IS DISTINCT FROM link.id;
  END IF;

  IF link.id IS NULL THEN
    INSERT INTO pm.project_contacts (project_id, contact_id, role, custom_role, is_primary_client)
    VALUES (p_project, p_contact, COALESCE(p_fields->>'role', 'Stakeholder'), p_fields->>'custom_role', make_primary)
    RETURNING * INTO link;
  ELSE
    UPDATE pm.project_contacts pc SET
      role = COALESCE(p_fields->>'role', pc.role),
      custom_role = CASE WHEN p_fields ? 'custom_role' THEN p_fields->>'custom_role' ELSE pc.custom_role END,
      is_primary_client = COALESCE((p_fields->>'is_primary_client')::boolean, pc.is_primary_client)
    WHERE pc.id = link.id
    RETURNING * INTO link;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Project contact not found' USING ERRCODE = 'P0002';
    END IF;
  END IF;
  RETURN to_jsonb(link) || jsonb_build_object('contact', (SELECT to_jsonb(c) FROM pm.contacts c WHERE c.id = link.contact_id));
END;
$$;
REVOKE ALL ON FUNCTION pm.save_project_contact(uuid, uuid, uuid, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION pm.save_project_contact(uuid, uuid, uuid, jsonb) TO authenticated, service_role;
