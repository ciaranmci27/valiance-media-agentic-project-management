-- Asana import re-runs bring what is already here up to date.
--
-- 1. pm.import_sources.snapshot: what the import last wrote for a task
--    (title, status with completed_at, due_date, assignee_id, and Asana's
--    assignee as {gid, email, name}) or a comment (user_id, text, and
--    Asana's author as {gid, email, name}). A field is the import's while
--    the app still holds what the import wrote; once someone changes it
--    here, the key is dropped and the app's value stands. Null for rows
--    imported before this release.
-- 2. pm.import_apply: a task or comment already imported and still here is
--    updated field by field, only where the app value still equals the
--    snapshot, and its snapshot is refreshed. Answers the new row status
--    updated (counted under counts.updated). Rows imported before this
--    release, with no snapshot: an empty assignee is filled when Asana's
--    assignee now matches a member, a "From Asana: <name>" comment still
--    exactly as imported moves to the member who now matches (without the
--    prefix), and any other field starts being tracked only when the app
--    already holds what the import would write now. Deleted rows are never
--    touched; restore_deleted works as before. Same signature and grants.
--
-- Additive and safe to run twice. The previous release's code sends rows
-- without the new fields: they still insert as before, and its present rows
-- are only updated where the snapshot says the import owns the field.

ALTER TABLE pm.import_sources ADD COLUMN IF NOT EXISTS snapshot jsonb;

COMMENT ON COLUMN pm.import_sources.snapshot IS
  'What the import last wrote per field (a task or comment), so a re-run updates only what nobody changed here. Null: imported before re-runs updated rows.';

CREATE OR REPLACE FUNCTION pm.import_apply(p_job_id uuid, p_kind text, p_rows jsonb, p_lease uuid DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pm
AS $$
DECLARE
  v_job pm.import_jobs;
  v_row jsonb;
  v_out jsonb := '[]'::jsonb;
  v_status text;
  v_reason text;
  v_entity uuid;
  v_other uuid;
  v_map pm.import_sources;
  v_project uuid;
  v_parent uuid;
  v_task uuid;
  v_member uuid;
  v_author uuid;
  v_counted text;
  v_counts jsonb;
  v_failures jsonb;
  v_failure_count integer;
  v_sort integer;
  v_snap jsonb;
  v_next jsonb;
  v_new_snap jsonb;
  v_changed boolean;
  v_mine boolean;
  v_take boolean;
  v_cur pm.tasks;
  v_comment pm.task_comments;
  v_title text;
  v_new_status text;
  v_due text;
  v_done_at timestamptz;
  v_text text;
  v_assignees uuid[];
  v_current uuid;
  v_target uuid;
BEGIN
  IF p_kind NOT IN ('project', 'task', 'comment', 'file', 'dependency') THEN
    RAISE EXCEPTION 'Unknown import kind %', p_kind USING ERRCODE = '22023';
  END IF;
  SELECT * INTO v_job FROM pm.import_jobs WHERE id = p_job_id FOR UPDATE;
  IF v_job.id IS NULL THEN
    RAISE EXCEPTION 'No such import' USING ERRCODE = 'P0002';
  END IF;
  IF v_job.status <> 'running' OR (p_lease IS NOT NULL AND (v_job.lease_token IS DISTINCT FROM p_lease OR v_job.lease_until IS NULL)) THEN
    RETURN jsonb_build_object('stopped', true, 'rows', '[]'::jsonb);
  END IF;

  PERFORM set_config('pm.bulk_import', 'on', true);
  v_counts := v_job.counts;
  v_failures := v_job.failures;
  v_failure_count := v_job.failure_count;

  FOR v_row IN SELECT value FROM jsonb_array_elements(coalesce(p_rows, '[]'::jsonb)) LOOP
    v_status := NULL;
    v_reason := NULL;
    v_entity := NULL;
    v_other := NULL;
    v_new_snap := NULL;
    BEGIN
      IF coalesce(v_row ->> 'external_id', '') = '' THEN
        RAISE EXCEPTION 'A row has no id';
      END IF;

      IF p_kind = 'dependency' THEN
        SELECT entity_id INTO v_task FROM pm.import_sources WHERE source = v_job.source AND external_id = v_row ->> 'task_external_id';
        SELECT entity_id INTO v_other FROM pm.import_sources WHERE source = v_job.source AND external_id = v_row ->> 'blocker_external_id';
      END IF;

      SELECT * INTO v_map FROM pm.import_sources WHERE source = v_job.source AND external_id = v_row ->> 'external_id';
      IF v_map.external_id IS NOT NULL THEN
        v_entity := v_map.entity_id;
        IF v_map.job_id = p_job_id THEN
          v_status := 'again';
        ELSIF pm.import_entity_live(v_map.entity_type, v_map.entity_id, v_other) THEN
          v_status := 'present';
        ELSE
          v_status := 'deleted';
        END IF;
        IF v_status = 'deleted' AND v_job.restore_deleted THEN
          -- Brought back on purpose: the deletion's entry goes, and the row is made again below.
          DELETE FROM pm.import_sources WHERE source = v_job.source AND external_id = v_row ->> 'external_id';
          v_status := NULL;
          v_entity := NULL;
        END IF;
      END IF;

      -- Already imported and still here: brought up to date field by field.
      -- A field changes only while the app still holds what the import last
      -- wrote (the snapshot); one changed here is dropped from the snapshot
      -- and left alone. Without a snapshot (imported before this), a field
      -- is taken on only where the app already agrees with Asana, an empty
      -- assignee is filled, and a "From Asana" comment still as imported
      -- moves to the member who now matches.
      IF v_status = 'present' AND p_kind IN ('task', 'comment') THEN
        v_snap := coalesce(v_map.snapshot, '{}'::jsonb);
        v_next := v_snap;
        v_changed := false;
        IF p_kind = 'task' THEN
          SELECT * INTO v_cur FROM pm.tasks WHERE id = v_entity FOR UPDATE;
          v_title := left(coalesce(nullif(btrim(v_row ->> 'title'), ''), 'Untitled task'), 500);
          v_new_status := CASE WHEN v_row ->> 'status' IN ('backlog', 'todo', 'in_progress', 'in_review', 'done') THEN v_row ->> 'status' ELSE 'todo' END;
          v_due := nullif(v_row ->> 'due_date', '');

          IF v_snap ? 'title' THEN
            v_mine := v_cur.title = v_snap ->> 'title';
          ELSE
            v_mine := v_cur.title = v_title;
          END IF;
          IF v_mine THEN
            IF v_cur.title <> v_title THEN
              v_cur.title := v_title;
              v_changed := true;
            END IF;
            v_next := v_next || jsonb_build_object('title', v_title);
          ELSE
            v_next := v_next - 'title';
          END IF;

          -- Status and when it was done move together.
          IF v_snap ? 'status' THEN
            v_mine := v_cur.status = v_snap ->> 'status'
              AND v_cur.completed_at IS NOT DISTINCT FROM (v_snap ->> 'completed_at')::timestamptz;
            IF v_mine THEN
              v_done_at := NULL;
              IF v_new_status = 'done' THEN
                v_done_at := coalesce((v_row ->> 'completed_at')::timestamptz, v_cur.completed_at, now());
              END IF;
              IF v_cur.status <> v_new_status OR v_cur.completed_at IS DISTINCT FROM v_done_at THEN
                v_cur.status := v_new_status;
                v_cur.completed_at := v_done_at;
                v_changed := true;
              END IF;
            END IF;
          ELSE
            v_mine := v_cur.status = v_new_status;
          END IF;
          IF v_mine THEN
            v_next := v_next || jsonb_build_object('status', v_cur.status, 'completed_at', v_cur.completed_at);
          ELSE
            v_next := v_next - 'status' - 'completed_at';
          END IF;

          IF v_snap ? 'due_date' THEN
            v_mine := v_cur.due_date IS NOT DISTINCT FROM (v_snap ->> 'due_date');
          ELSE
            v_mine := v_cur.due_date IS NOT DISTINCT FROM v_due;
          END IF;
          IF v_mine THEN
            IF v_cur.due_date IS DISTINCT FROM v_due THEN
              v_cur.due_date := v_due;
              v_changed := true;
            END IF;
            v_next := v_next || jsonb_build_object('due_date', v_due);
          ELSE
            v_next := v_next - 'due_date';
          END IF;

          IF v_changed THEN
            UPDATE pm.tasks
            SET title = v_cur.title, status = v_cur.status, completed_at = v_cur.completed_at, due_date = v_cur.due_date, updated_at = now()
            WHERE id = v_entity;
            -- Finishing stamps now (pm.handle_task_before_update): Asana's own time goes in after.
            IF v_cur.status = 'done' THEN
              UPDATE pm.tasks SET completed_at = v_cur.completed_at
              WHERE id = v_entity AND completed_at IS DISTINCT FROM v_cur.completed_at;
            END IF;
          END IF;

          -- The assignee: one person, the one the import set (or none).
          v_assignees := ARRAY(SELECT member_id FROM pm.task_assignees WHERE task_id = v_entity);
          v_current := NULL;
          IF cardinality(v_assignees) = 1 THEN
            v_current := v_assignees[1];
          END IF;
          v_member := NULL;
          IF coalesce(v_row ->> 'assignee_id', '') <> '' THEN
            SELECT id INTO v_member FROM pm.team_members
            WHERE id::text = v_row ->> 'assignee_id' AND status = 'active' AND role <> 'agent';
          END IF;
          v_target := v_current;
          v_take := false;
          IF v_snap ? 'assignee_id' THEN
            IF cardinality(v_assignees) <= 1 AND v_current IS NOT DISTINCT FROM (v_snap ->> 'assignee_id')::uuid THEN
              v_take := true;
              IF v_member IS NOT NULL THEN
                v_target := v_member;
              ELSIF v_row ? 'asana_assignee'
                    AND (v_row #>> '{asana_assignee,gid}') IS DISTINCT FROM (v_snap #>> '{asana_assignee,gid}') THEN
                -- Unassigned in Asana, or given to someone not on the team.
                v_target := NULL;
              END IF;
            END IF;
          ELSIF v_map.snapshot IS NULL AND cardinality(v_assignees) = 0 THEN
            -- Imported before snapshots: an empty assignee is filled.
            v_take := true;
            v_target := v_member;
          ELSIF v_current = v_member THEN
            -- Changed here before: tracked again only once the app agrees with Asana.
            v_take := true;
          END IF;
          IF v_take THEN
            IF v_target IS DISTINCT FROM v_current THEN
              DELETE FROM pm.task_assignees WHERE task_id = v_entity;
              IF v_target IS NOT NULL THEN
                -- Assigning needs the project: the person joins it (nothing is taken away).
                INSERT INTO pm.project_members (project_id, member_id) VALUES (v_cur.project_id, v_target) ON CONFLICT DO NOTHING;
                INSERT INTO pm.task_assignees (task_id, member_id) VALUES (v_entity, v_target) ON CONFLICT DO NOTHING;
              END IF;
              v_changed := true;
            END IF;
            v_next := v_next || jsonb_build_object('assignee_id', v_target,
              'asana_assignee', CASE WHEN v_row ? 'asana_assignee' THEN v_row -> 'asana_assignee' ELSE v_snap -> 'asana_assignee' END);
          ELSE
            v_next := v_next - 'assignee_id' - 'asana_assignee';
          END IF;

        ELSE
          SELECT * INTO v_comment FROM pm.task_comments WHERE id = v_entity FOR UPDATE;
          v_author := NULL;
          IF coalesce(v_row ->> 'user_id', '') <> '' THEN
            SELECT id INTO v_author FROM pm.team_members WHERE id::text = v_row ->> 'user_id' AND role <> 'agent';
          END IF;
          v_text := left(coalesce(nullif(v_row ->> 'text', ''), '(empty comment)'), 20000);
          IF v_author IS NULL THEN
            -- Nobody here matches now: it stays whose it is here, and keeps the form it was written in
            -- (an author who left the team keeps their comments as they are).
            v_author := v_comment.user_id;
            IF left(v_comment.text, 12) <> 'From Asana: ' THEN
              v_text := left(coalesce(nullif(coalesce(v_row ->> 'plain_text', v_row ->> 'text'), ''), '(empty comment)'), 20000);
            END IF;
          END IF;
          IF v_snap ? 'text' THEN
            v_mine := v_comment.text = v_snap ->> 'text' AND v_comment.user_id::text = v_snap ->> 'user_id';
          ELSE
            v_mine := (v_comment.text = v_text AND v_comment.user_id = v_author)
              OR v_comment.text = left(coalesce(nullif(v_row ->> 'unmatched_text', ''), '(empty comment)'), 20000);
          END IF;
          IF v_mine THEN
            IF v_comment.text <> v_text OR v_comment.user_id <> v_author THEN
              UPDATE pm.task_comments SET text = v_text, user_id = v_author WHERE id = v_entity;
              v_changed := true;
            END IF;
            v_next := v_next || jsonb_build_object('user_id', v_author, 'text', v_text, 'author', v_row -> 'author');
          ELSE
            v_next := v_next - 'user_id' - 'text' - 'author';
          END IF;
        END IF;

        IF v_changed THEN
          v_status := 'updated';
        END IF;
        -- Once through here a row is never "imported before snapshots" again: an emptied snapshot stays '{}'.
        IF v_next IS DISTINCT FROM v_map.snapshot THEN
          UPDATE pm.import_sources SET snapshot = v_next WHERE source = v_job.source AND external_id = v_row ->> 'external_id';
        END IF;
      END IF;

      IF v_status IS NOT NULL THEN
        NULL;
      ELSIF p_kind = 'project' THEN
        INSERT INTO pm.projects (name, description, color, status, start_date, due_date, archived_at, created_by, created_at)
        VALUES (
          left(coalesce(nullif(btrim(v_row ->> 'name'), ''), 'Untitled project'), 200),
          left(coalesce(v_row ->> 'description', ''), 20000),
          coalesce(nullif(v_row ->> 'color', ''), '#6366F1'),
          CASE WHEN v_row ->> 'status' IN ('active', 'completed', 'archived') THEN v_row ->> 'status' ELSE 'active' END,
          nullif(v_row ->> 'start_date', ''),
          nullif(v_row ->> 'due_date', ''),
          CASE WHEN v_row ->> 'status' = 'archived' THEN now() END,
          v_job.created_by,
          coalesce((v_row ->> 'created_at')::timestamptz, now())
        )
        RETURNING id INTO v_entity;
        INSERT INTO pm.project_members (project_id, member_id)
        SELECT v_entity, m.id
        FROM pm.team_members m
        WHERE m.status = 'active' AND m.role <> 'agent'
          AND (m.id = v_job.created_by OR m.id::text IN (SELECT jsonb_array_elements_text(coalesce(v_row -> 'member_ids', '[]'::jsonb))))
        ON CONFLICT DO NOTHING;
        v_status := 'added';

      ELSIF p_kind = 'task' THEN
        v_parent := NULL;
        IF coalesce(v_row ->> 'parent_external_id', '') <> '' THEN
          SELECT * INTO v_map FROM pm.import_sources WHERE source = v_job.source AND external_id = v_row ->> 'parent_external_id';
          IF v_map.external_id IS NULL THEN
            v_status := 'failed';
            v_reason := 'Its parent task was not imported';
          ELSIF NOT pm.import_entity_live('task', v_map.entity_id) THEN
            v_status := 'deleted';
            v_reason := 'Its parent task was deleted here';
          ELSE
            v_parent := v_map.entity_id;
            SELECT project_id INTO v_project FROM pm.tasks WHERE id = v_parent;
          END IF;
        ELSE
          SELECT * INTO v_map FROM pm.import_sources WHERE source = v_job.source AND external_id = v_row ->> 'project_external_id';
          IF v_map.external_id IS NULL THEN
            v_status := 'failed';
            v_reason := 'Its project was not imported';
          ELSIF NOT pm.import_entity_live('project', v_map.entity_id) THEN
            v_status := 'deleted';
            v_reason := 'Its project was deleted here';
          ELSE
            v_project := v_map.entity_id;
          END IF;
        END IF;

        IF v_status IS NULL THEN
          SELECT coalesce(max(sort_order), 0) + 1 INTO v_sort FROM pm.tasks WHERE project_id = v_project;
          INSERT INTO pm.tasks (project_id, parent_task_id, title, description, status, priority, due_date, tags,
                                created_by, created_at, completed_at, created_note, sort_order)
          VALUES (
            v_project,
            v_parent,
            left(coalesce(nullif(btrim(v_row ->> 'title'), ''), 'Untitled task'), 500),
            left(coalesce(v_row ->> 'description', ''), 50000),
            CASE WHEN v_row ->> 'status' IN ('backlog', 'todo', 'in_progress', 'in_review', 'done') THEN v_row ->> 'status' ELSE 'todo' END,
            CASE WHEN v_row ->> 'priority' IN ('low', 'medium', 'high', 'urgent') THEN v_row ->> 'priority' ELSE 'medium' END,
            nullif(v_row ->> 'due_date', ''),
            coalesce(ARRAY(SELECT left(jsonb_array_elements_text(coalesce(v_row -> 'tags', '[]'::jsonb)), 60)), '{}'),
            v_job.created_by,
            coalesce((v_row ->> 'created_at')::timestamptz, now()),
            CASE WHEN v_row ->> 'status' = 'done' THEN coalesce((v_row ->> 'completed_at')::timestamptz, now()) END,
            'Imported from Asana',
            v_sort
          )
          RETURNING id INTO v_entity;
          v_member := NULL;
          IF coalesce(v_row ->> 'assignee_id', '') <> '' THEN
            SELECT id INTO v_member FROM pm.team_members
            WHERE id::text = v_row ->> 'assignee_id' AND status = 'active' AND role <> 'agent';
            IF v_member IS NOT NULL THEN
              -- Assigning needs the project: the person joins it (nothing is taken away).
              INSERT INTO pm.project_members (project_id, member_id) VALUES (v_project, v_member) ON CONFLICT DO NOTHING;
              INSERT INTO pm.task_assignees (task_id, member_id) VALUES (v_entity, v_member) ON CONFLICT DO NOTHING;
            END IF;
          END IF;
          -- What the import wrote, so a later run knows which fields are still its own.
          SELECT jsonb_build_object('title', title, 'status', status, 'completed_at', completed_at, 'due_date', due_date,
                                    'assignee_id', v_member, 'asana_assignee', v_row -> 'asana_assignee')
          INTO v_new_snap FROM pm.tasks WHERE id = v_entity;
          v_status := 'added';
        END IF;

      ELSIF p_kind = 'comment' THEN
        SELECT * INTO v_map FROM pm.import_sources WHERE source = v_job.source AND external_id = v_row ->> 'task_external_id';
        IF v_map.external_id IS NULL THEN
          v_status := 'failed';
          v_reason := 'Its task was not imported';
        ELSIF NOT pm.import_entity_live('task', v_map.entity_id) THEN
          v_status := 'deleted';
          v_reason := 'Its task was deleted here';
        ELSE
          v_author := NULL;
          IF coalesce(v_row ->> 'user_id', '') <> '' THEN
            SELECT id INTO v_author FROM pm.team_members WHERE id::text = v_row ->> 'user_id' AND role <> 'agent';
          END IF;
          v_author := coalesce(v_author, v_job.created_by);
          IF v_author IS NULL THEN
            RAISE EXCEPTION 'Nobody to write it as: the person who started the import is no longer here';
          END IF;
          INSERT INTO pm.task_comments (task_id, user_id, text, created_at)
          VALUES (v_map.entity_id, v_author, left(coalesce(nullif(v_row ->> 'text', ''), '(empty comment)'), 20000),
                  coalesce((v_row ->> 'created_at')::timestamptz, now()))
          RETURNING id, text INTO v_entity, v_text;
          v_new_snap := jsonb_build_object('user_id', v_author, 'text', v_text, 'author', v_row -> 'author');
          v_status := 'added';
        END IF;

      ELSIF p_kind = 'file' THEN
        SELECT * INTO v_map FROM pm.import_sources WHERE source = v_job.source AND external_id = v_row ->> 'task_external_id';
        IF v_map.external_id IS NULL THEN
          v_status := 'failed';
          v_reason := 'Its task was not imported';
        ELSIF NOT pm.import_entity_live('task', v_map.entity_id) THEN
          v_status := 'deleted';
          v_reason := 'Its task was deleted here';
        ELSE
          BEGIN
            INSERT INTO pm.task_files (task_id, kind, storage_path, sha256, url, name, mime_type, file_size, added_by, created_at)
            VALUES (
              v_map.entity_id,
              CASE WHEN v_row ->> 'kind' = 'upload' THEN 'upload' ELSE 'link' END,
              CASE WHEN v_row ->> 'kind' = 'upload' THEN v_row ->> 'storage_path' END,
              CASE WHEN v_row ->> 'kind' = 'upload' THEN v_row ->> 'sha256' END,
              CASE WHEN v_row ->> 'kind' = 'upload' THEN NULL ELSE v_row ->> 'url' END,
              left(coalesce(nullif(btrim(v_row ->> 'name'), ''), 'Attachment'), 255),
              coalesce(nullif(v_row ->> 'mime_type', ''), 'application/octet-stream'),
              greatest(coalesce((v_row ->> 'file_size')::bigint, 0), 0),
              v_job.created_by,
              coalesce((v_row ->> 'created_at')::timestamptz, now())
            )
            RETURNING id INTO v_entity;
            v_status := 'added';
          EXCEPTION WHEN unique_violation THEN
            -- The task already has this very file (or link): that one stands for it.
            SELECT id INTO v_entity FROM pm.task_files
            WHERE task_id = v_map.entity_id AND deleted_at IS NULL
              AND ((v_row ->> 'kind' = 'upload' AND kind = 'upload' AND sha256 = v_row ->> 'sha256')
                OR (v_row ->> 'kind' <> 'upload' AND kind = 'link' AND url = v_row ->> 'url'))
            LIMIT 1;
            IF v_entity IS NULL THEN
              RAISE;
            END IF;
            v_status := 'present';
          END;
        END IF;

      ELSIF p_kind = 'dependency' THEN
        IF v_task IS NULL OR v_other IS NULL THEN
          v_status := 'waiting';
        ELSIF NOT pm.import_entity_live('task', v_task) OR NOT pm.import_entity_live('task', v_other) THEN
          v_status := 'deleted';
          v_reason := 'One of its tasks was deleted here';
        ELSE
          INSERT INTO pm.task_dependencies (task_id, blocked_by_task_id) VALUES (v_task, v_other) ON CONFLICT DO NOTHING;
          v_entity := v_task;
          v_status := 'added';
        END IF;
      END IF;

      -- A new row gets its entry in the same transaction, so it is never made twice.
      IF v_status IN ('added', 'present') AND v_entity IS NOT NULL
         AND NOT EXISTS (SELECT 1 FROM pm.import_sources WHERE source = v_job.source AND external_id = v_row ->> 'external_id') THEN
        INSERT INTO pm.import_sources (source, external_id, entity_type, entity_id, job_id, snapshot)
        VALUES (v_job.source, v_row ->> 'external_id', p_kind, v_entity, p_job_id, v_new_snap);
      END IF;
    EXCEPTION WHEN others THEN
      v_status := 'failed';
      v_reason := left(SQLERRM, 300);
      v_entity := NULL;
    END;

    v_counted := coalesce(nullif(v_row ->> 'count_as', ''), p_kind);
    IF v_status IN ('added', 'updated', 'present', 'deleted') THEN
      v_counts := jsonb_set(
        CASE WHEN v_counts ? v_status THEN v_counts ELSE v_counts || jsonb_build_object(v_status, '{}'::jsonb) END,
        ARRAY[v_status, v_counted],
        to_jsonb(coalesce((v_counts -> v_status ->> v_counted)::integer, 0) + 1),
        true
      );
    ELSIF v_status = 'failed' THEN
      v_failure_count := v_failure_count + 1;
      IF jsonb_array_length(v_failures) < 500 THEN
        v_failures := v_failures || jsonb_build_array(jsonb_build_object(
          'type', v_counted, 'id', v_row ->> 'external_id', 'name', left(coalesce(v_row ->> 'label', ''), 200), 'reason', v_reason));
      END IF;
    END IF;

    v_out := v_out || jsonb_build_array(jsonb_build_object(
      'external_id', v_row ->> 'external_id', 'status', v_status, 'entity_id', v_entity, 'reason', v_reason));
  END LOOP;

  UPDATE pm.import_jobs
  SET counts = v_counts, failures = v_failures, failure_count = v_failure_count, updated_at = now()
  WHERE id = p_job_id;

  RETURN jsonb_build_object('stopped', false, 'rows', v_out);
END;
$$;

REVOKE ALL ON FUNCTION pm.import_apply(uuid, text, jsonb, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION pm.import_apply(uuid, text, jsonb, uuid) TO service_role;
