-- One person's own project preferences, for every project (Settings > Preferences).
--
-- 1. pm.project_experience takes a fourth kind of document: 'member:<id>', with
--    a member and no project. The two unnamed checks become one named check.
-- 2. pm.save_project_experience() saves it under the same workspace policy
--    check as a personal project view. A changed preference applies everywhere,
--    so it clears the same choice remembered in that person's single projects.
-- 3. pm.plan_items: a signed-in member's own query reads only the columns live
--    updates need. The text of a suggestion comes from the server, which
--    withholds what that person has no permission for.
--
-- Additive, one function's body replaced, and safe to run twice. The previous
-- release's code asks for documents by key, so it never sees the new kind, and
-- reads pm.plan_items only through the server.
SET LOCAL lock_timeout = '5s';

DO $$
DECLARE
  v_name text;
BEGIN
  FOR v_name IN
    SELECT conname FROM pg_constraint
    WHERE conrelid = 'pm.project_experience'::regclass AND contype = 'c'
      AND conname <> 'project_experience_key_check'
      AND pg_get_constraintdef(oid) LIKE '%project_id IS%'
  LOOP
    EXECUTE format('ALTER TABLE pm.project_experience DROP CONSTRAINT %I', v_name);
  END LOOP;
END $$;
ALTER TABLE pm.project_experience DROP CONSTRAINT IF EXISTS project_experience_key_check;
ALTER TABLE pm.project_experience ADD CONSTRAINT project_experience_key_check CHECK (document_key = CASE
  WHEN project_id IS NULL AND member_id IS NULL THEN 'workspace'
  WHEN project_id IS NULL THEN 'member:' || member_id::text
  WHEN member_id IS NULL THEN 'project:' || project_id::text
  ELSE 'personal:' || project_id::text || ':' || member_id::text
END);

-- A personal save must still see the same workspace policy that authorized
-- its pin. Project writes share the lock, while policy changes wait for them.
CREATE OR REPLACE FUNCTION pm.save_project_experience(
  p_key text, p_project uuid, p_member uuid, p_revision integer,
  p_workspace_revision integer, p_document jsonb
) RETURNS boolean
LANGUAGE plpgsql SET search_path = pm AS $$
DECLARE
  v_before jsonb;
  v_after jsonb := coalesce(p_document->'start', '{}');
  v_changed text[];
  v_saved boolean;
BEGIN
  IF p_project IS NOT NULL OR p_member IS NOT NULL THEN
    PERFORM 1 FROM pm.project_experience WHERE document_key = 'workspace'
      AND revision = p_workspace_revision FOR SHARE;
    IF NOT FOUND THEN RETURN false; END IF;
  END IF;
  IF p_project IS NOT NULL THEN
    PERFORM 1 FROM pm.projects WHERE id = p_project AND deleted_at IS NULL FOR SHARE;
    IF NOT FOUND THEN RETURN false; END IF;
  END IF;
  SELECT coalesce(document->'start', '{}') INTO v_before
    FROM pm.project_experience WHERE document_key = p_key FOR UPDATE;

  IF p_revision = 0 AND (p_project IS NOT NULL OR p_member IS NOT NULL) THEN
    INSERT INTO pm.project_experience (document_key, project_id, member_id, revision, document)
      VALUES (p_key, p_project, p_member, 1, p_document)
      ON CONFLICT DO NOTHING;
  ELSE
    UPDATE pm.project_experience SET revision = revision + 1, document = p_document
      WHERE document_key = p_key AND revision = p_revision;
  END IF;
  v_saved := FOUND;

  -- Someone's preference for every project replaces what single projects
  -- remembered for the same choice. Layout and grouping are one choice.
  IF v_saved AND p_project IS NULL AND p_member IS NOT NULL THEN
    v_before := coalesce(v_before, '{}');
    SELECT coalesce(array_agg(k), '{}') INTO v_changed
      FROM unnest(ARRAY['landing', 'layout', 'group', 'scope', 'foldDone']) AS k
      WHERE v_before->k IS DISTINCT FROM v_after->k;
    IF v_changed && ARRAY['layout', 'group'] THEN v_changed := v_changed || ARRAY['layout', 'group']; END IF;
    UPDATE pm.project_experience SET revision = revision + 1,
        document = CASE WHEN (document->'start') - v_changed = '{}' THEN document - 'start'
          ELSE jsonb_set(document, '{start}', (document->'start') - v_changed) END
      WHERE member_id = p_member AND project_id IS NOT NULL AND document->'start' ?| v_changed;
  END IF;
  RETURN v_saved;
END $$;
REVOKE ALL ON FUNCTION pm.save_project_experience(text,uuid,uuid,integer,integer,jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION pm.save_project_experience(text,uuid,uuid,integer,integer,jsonb) TO service_role;

-- -- Suggestions from an email: columns, not the whole row ------------------
REVOKE SELECT ON pm.plan_items FROM authenticated;
GRANT SELECT (id, plan_id, conversation_id, position, state, created_at, updated_at) ON pm.plan_items TO authenticated;
-- A database that moved from 1.x still answers to the old names through views.
DO $$
DECLARE
  v_view regclass;
BEGIN
  FOR v_view IN SELECT c.oid FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE c.relname = 'plan_items' AND c.relkind = 'v' AND n.nspname IN ('public', 'communications')
  LOOP
    EXECUTE format('REVOKE SELECT ON %s FROM authenticated', v_view);
  END LOOP;
END $$;
