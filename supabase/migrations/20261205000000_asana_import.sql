-- Import from Asana: copy a workspace's projects, tasks, subtasks, comments,
-- attachments and dependencies into the app, as often as you like, without
-- ever changing or removing anything already here.
--
-- 1. data.import: a new core permission (Settings > Data > Import from
--    Asana, and its API and MCP routes). Owners hold it by role, as they hold
--    every permission; no other role gets it by default, and no key carries
--    it until someone adds it. Core, so it has no permission_modules row
--    (only module permissions have one).
-- 2. The Asana token is one more app secret (asana_token), sealed with the
--    app key by the server like the others.
-- 3. pm.import_jobs: one row per import run, with where it got to (cursor),
--    what it added, skipped and could not add, and a lease so only one
--    worker moves it at a time. At most one open run (running or paused) per
--    source. Members holding data.import read it (live progress); only the
--    server writes it.
-- 4. pm.import_sources: every row an import made, by its id in the source
--    (an Asana gid). A re-run creates only what has no row here, so nothing
--    already imported is ever made twice or overwritten, and a row deleted in
--    the app keeps its entry: the next run sees it was deleted and leaves it
--    deleted. Server only.
-- 5. pm.import_apply: writes one batch of imported rows and their entries in
--    one transaction, each row on its own (one that fails is reported and
--    the rest go in). While it runs, the team activity log, webhook events
--    and task update marks are not written for the imported rows (one import
--    would otherwise send thousands of them); the person who started it gets
--    one summary notice from the server instead.
-- 6. pm.import_jobs_kick: while a run is waiting for a worker, pg_cron wakes
--    the app every minute with the scheduler secret (as schedules do), so an
--    import finishes even when nobody has the page open.
--
-- Additive and safe to run twice. The previous release's code never reads
-- the new tables, and the guards only act inside pm.import_apply.

-- ---------------------------------------------------------------------------
-- 2. The Asana token as an app secret
-- ---------------------------------------------------------------------------
ALTER TABLE pm.app_secrets DROP CONSTRAINT IF EXISTS app_secrets_name_check;
ALTER TABLE pm.app_secrets ADD CONSTRAINT app_secrets_name_check CHECK (name IN (
  'resend_api_key',
  'resend_webhook_secret',
  'github_token',
  'github_repo',
  'webhook_scheduler_secret',
  'asana_token'
));

-- ---------------------------------------------------------------------------
-- 3. Import runs
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS pm.import_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source text NOT NULL DEFAULT 'asana' CHECK (source IN ('asana')),
  status text NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'paused', 'cancelled', 'finished', 'failed')),
  created_by uuid REFERENCES pm.team_members(id) ON DELETE SET NULL,
  -- The Asana workspace, and the projects chosen in it ([{ id, name }]).
  workspace_id text NOT NULL CHECK (length(workspace_id) BETWEEN 1 AND 64),
  workspace_name text NOT NULL DEFAULT '',
  selection jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(selection) = 'array'),
  -- Asana people and the member each one matched by email ([{ id, name, email, member_id }]).
  people jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(people) = 'array'),
  -- Bring back rows imported before and deleted here since (an explicit choice when starting; off by default).
  restore_deleted boolean NOT NULL DEFAULT false,
  -- Where the run got to: { project (index), stage, offset, done (tasks of this page finished) }.
  cursor jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(cursor) = 'object'),
  -- Dependencies whose other task was not imported yet ([{ external_id, task, blocker }]).
  pending jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(pending) = 'array'),
  -- { added: { project: 2, task: 40, ... }, present: {...}, deleted: {...}, skipped: { dependency: 1 } }
  counts jsonb NOT NULL DEFAULT '{"added": {}, "present": {}, "deleted": {}, "skipped": {}}'::jsonb CHECK (jsonb_typeof(counts) = 'object'),
  -- The first 500 rows that could not be imported ([{ type, id, name, reason }]) and how many there were.
  failures jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(failures) = 'array'),
  failure_count integer NOT NULL DEFAULT 0 CHECK (failure_count >= 0),
  -- Asana people on imported work with no member of the same email ([{ id, name, email, items }]).
  unmatched jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(unmatched) = 'array'),
  -- { projects_done, projects_total, project_name, tasks_seen, stalls (calls in a row that got no further) }
  progress jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(progress) = 'object'),
  -- What it is waiting on, in plain words (Asana's rate limit, a rejected token).
  message text CHECK (message IS NULL OR length(message) <= 500),
  -- A worker holds the run until then; another may pick it up after.
  lease_until timestamptz,
  -- Which worker holds it (pm.import_job_claim): its writes name it, so one that overran never writes over the next.
  lease_token uuid,
  -- Asana asked to wait (429 Retry-After): no worker picks it up before then.
  wait_until timestamptz,
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE pm.import_jobs IS
  'One run of Import from Asana (Settings > Data): its choices, where it got to, and what it added, skipped and could not add. Written by the server only; members with data.import read it.';

-- A database that ran an earlier draft of this file gets the newer column too.
ALTER TABLE pm.import_jobs ADD COLUMN IF NOT EXISTS restore_deleted boolean NOT NULL DEFAULT false;
ALTER TABLE pm.import_jobs ADD COLUMN IF NOT EXISTS lease_token uuid;

CREATE UNIQUE INDEX IF NOT EXISTS import_jobs_one_open ON pm.import_jobs (source) WHERE status IN ('running', 'paused');
CREATE INDEX IF NOT EXISTS import_jobs_recent ON pm.import_jobs (started_at DESC);

ALTER TABLE pm.import_jobs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON pm.import_jobs FROM PUBLIC, anon, authenticated;
-- Live sync reads the row a member may see: the progress screen follows it.
GRANT SELECT ON pm.import_jobs TO authenticated;
GRANT ALL ON pm.import_jobs TO service_role;

DROP POLICY IF EXISTS import_jobs_select ON pm.import_jobs;
CREATE POLICY import_jobs_select ON pm.import_jobs FOR SELECT TO authenticated
  USING (pm.has_permission('data.import'));

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    IF NOT EXISTS (SELECT 1 FROM pg_publication_tables
                   WHERE pubname = 'supabase_realtime' AND schemaname = 'pm' AND tablename = 'import_jobs') THEN
      ALTER PUBLICATION supabase_realtime ADD TABLE pm.import_jobs;
    END IF;
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- 4. What each import made, by its id in the source
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS pm.import_sources (
  source text NOT NULL CHECK (source IN ('asana')),
  external_id text NOT NULL CHECK (length(external_id) BETWEEN 1 AND 200),
  entity_type text NOT NULL CHECK (entity_type IN ('project', 'task', 'comment', 'file', 'dependency')),
  -- The row it made (a dependency: the blocked task). No foreign key on
  -- purpose: the entry outlives its row, so a deletion is never undone.
  entity_id uuid NOT NULL,
  job_id uuid REFERENCES pm.import_jobs(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (source, external_id)
);

COMMENT ON TABLE pm.import_sources IS
  'Every row an import made, by its id in the source (an Asana gid). A re-run creates only what is not here; an entry whose row was deleted keeps it deleted. Server only.';

CREATE INDEX IF NOT EXISTS import_sources_entity ON pm.import_sources (entity_type, entity_id);

ALTER TABLE pm.import_sources ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON pm.import_sources FROM PUBLIC, anon, authenticated;
GRANT ALL ON pm.import_sources TO service_role;

-- ---------------------------------------------------------------------------
-- 5. Quiet while importing
-- ---------------------------------------------------------------------------
-- Set only inside pm.import_apply (transaction-local): the activity log,
-- webhook events and task update marks skip the imported rows.
CREATE OR REPLACE FUNCTION pm.skip_during_import()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pm
AS $$
BEGIN
  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION pm.skip_during_import() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS skip_during_import ON pm.activities;
CREATE TRIGGER skip_during_import BEFORE INSERT ON pm.activities
  FOR EACH ROW WHEN (current_setting('pm.bulk_import', true) = 'on')
  EXECUTE FUNCTION pm.skip_during_import();

DROP TRIGGER IF EXISTS skip_during_import ON pm.task_events;
CREATE TRIGGER skip_during_import BEFORE INSERT ON pm.task_events
  FOR EACH ROW WHEN (current_setting('pm.bulk_import', true) = 'on')
  EXECUTE FUNCTION pm.skip_during_import();

DROP TRIGGER IF EXISTS skip_during_import ON pm.webhook_events;
CREATE TRIGGER skip_during_import BEFORE INSERT ON pm.webhook_events
  FOR EACH ROW WHEN (current_setting('pm.bulk_import', true) = 'on')
  EXECUTE FUNCTION pm.skip_during_import();

DROP TRIGGER IF EXISTS skip_during_import ON pm.webhook_deliveries;
CREATE TRIGGER skip_during_import BEFORE INSERT ON pm.webhook_deliveries
  FOR EACH ROW WHEN (current_setting('pm.bulk_import', true) = 'on')
  EXECUTE FUNCTION pm.skip_during_import();

-- Whether the row an entry points at is still in the app (not in Trash).
CREATE OR REPLACE FUNCTION pm.import_entity_live(p_type text, p_id uuid, p_other uuid DEFAULT NULL)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pm
AS $$
  SELECT CASE p_type
    WHEN 'project' THEN EXISTS (SELECT 1 FROM pm.projects WHERE id = p_id AND deleted_at IS NULL)
    WHEN 'task' THEN EXISTS (
      SELECT 1 FROM pm.tasks t JOIN pm.projects p ON p.id = t.project_id
      WHERE t.id = p_id AND t.deleted_at IS NULL AND p.deleted_at IS NULL)
    WHEN 'comment' THEN EXISTS (
      SELECT 1 FROM pm.task_comments c JOIN pm.tasks t ON t.id = c.task_id
      WHERE c.id = p_id AND c.deleted_at IS NULL AND t.deleted_at IS NULL)
    WHEN 'file' THEN EXISTS (
      SELECT 1 FROM pm.task_files f JOIN pm.tasks t ON t.id = f.task_id
      WHERE f.id = p_id AND f.deleted_at IS NULL AND t.deleted_at IS NULL)
    WHEN 'dependency' THEN EXISTS (
      SELECT 1 FROM pm.task_dependencies WHERE task_id = p_id AND blocked_by_task_id = p_other)
    ELSE false
  END
$$;

REVOKE ALL ON FUNCTION pm.import_entity_live(text, uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION pm.import_entity_live(text, uuid, uuid) TO service_role;

-- ---------------------------------------------------------------------------
-- The writer: one batch of one kind, each row with its entry
-- ---------------------------------------------------------------------------
-- p_kind project, task, comment, file or dependency; p_rows an array of
-- objects, each with external_id and the fields its kind needs (the server
-- builds them: src/lib/import/asana/rows.ts). Answers { stopped, rows: [{
-- external_id, status, entity_id, reason }] } with status added, present
-- (already imported and still here), deleted (imported, then deleted in the
-- app; or its project or parent task was), again (this run made it before
-- a restart), waiting (a dependency whose other task is not imported yet) or
-- failed. Counts and failures go on the run in the same transaction. A run
-- that is no longer running, or a worker whose lease (p_lease, the token
-- pm.import_job_claim answered) was taken over, writes nothing (stopped).
--
-- With the run's restore_deleted (chosen when starting it), a row whose app
-- record was deleted is imported again: its old entry goes and the new row
-- gets one, in this transaction. The deleted record itself is left as it is
-- (in Trash); nothing that still exists is touched.
DROP FUNCTION IF EXISTS pm.import_apply(uuid, text, jsonb);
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
          IF coalesce(v_row ->> 'assignee_id', '') <> '' THEN
            SELECT id INTO v_member FROM pm.team_members
            WHERE id::text = v_row ->> 'assignee_id' AND status = 'active' AND role <> 'agent';
            IF v_member IS NOT NULL THEN
              -- Assigning needs the project: the person joins it (nothing is taken away).
              INSERT INTO pm.project_members (project_id, member_id) VALUES (v_project, v_member) ON CONFLICT DO NOTHING;
              INSERT INTO pm.task_assignees (task_id, member_id) VALUES (v_entity, v_member) ON CONFLICT DO NOTHING;
            END IF;
          END IF;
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
          RETURNING id INTO v_entity;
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
        INSERT INTO pm.import_sources (source, external_id, entity_type, entity_id, job_id)
        VALUES (v_job.source, v_row ->> 'external_id', p_kind, v_entity, p_job_id);
      END IF;
    EXCEPTION WHEN others THEN
      v_status := 'failed';
      v_reason := left(SQLERRM, 300);
      v_entity := NULL;
    END;

    v_counted := coalesce(nullif(v_row ->> 'count_as', ''), p_kind);
    IF v_status IN ('added', 'present', 'deleted') THEN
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

-- Takes the run for one worker until the lease ends: only a running run,
-- nobody else's lease live, and not while Asana asked to wait. Answers a
-- new lease token (null when not taken): the worker's writes name it, so
-- one that overran its lease never writes over the worker after it.
DROP FUNCTION IF EXISTS pm.import_job_claim(uuid, integer);
CREATE OR REPLACE FUNCTION pm.import_job_claim(p_job_id uuid, p_seconds integer)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pm
AS $$
DECLARE
  v_token uuid := gen_random_uuid();
BEGIN
  UPDATE pm.import_jobs
  SET lease_until = now() + make_interval(secs => least(greatest(coalesce(p_seconds, 60), 5), 900)), lease_token = v_token, updated_at = now()
  WHERE id = p_job_id AND status = 'running'
    AND (lease_until IS NULL OR lease_until < now())
    AND (wait_until IS NULL OR wait_until <= now());
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  RETURN v_token;
END;
$$;

REVOKE ALL ON FUNCTION pm.import_job_claim(uuid, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION pm.import_job_claim(uuid, integer) TO service_role;

-- ---------------------------------------------------------------------------
-- 6. The kick: a run waiting for a worker wakes the app
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION pm.import_jobs_kick()
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pm
AS $$
DECLARE
  app_url text;
  secret text;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pm.import_jobs
    WHERE status = 'running'
      AND (lease_until IS NULL OR lease_until < now())
      AND (wait_until IS NULL OR wait_until <= now())
  ) THEN
    RETURN NULL;
  END IF;

  SELECT decrypted_secret INTO app_url FROM vault.decrypted_secrets WHERE name = 'pm_webhook_scheduler_url';
  SELECT decrypted_secret INTO secret FROM vault.decrypted_secrets WHERE name = 'pm_webhook_scheduler_secret';
  IF app_url IS NULL OR secret IS NULL THEN
    RAISE NOTICE 'webhook_scheduler_url or webhook_scheduler_secret is missing from Vault; imports move on while their page is open';
    RETURN NULL;
  END IF;

  RETURN net.http_post(
    url := rtrim(app_url, '/') || '/api/internal/imports/run',
    headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || secret),
    body := '{"source":"pg_cron"}'::jsonb,
    timeout_milliseconds := 60000
  );
END;
$$;

REVOKE ALL ON FUNCTION pm.import_jobs_kick() FROM PUBLIC, anon, authenticated, service_role;

-- Supabase only: skipped where pg_cron or pg_net is unavailable (PGlite).
-- Re-running cron.schedule updates the job in place.
DO $do$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_available_extensions WHERE name = 'pg_cron')
     AND EXISTS (SELECT 1 FROM pg_available_extensions WHERE name = 'pg_net') THEN
    CREATE EXTENSION IF NOT EXISTS pg_cron;
    CREATE EXTENSION IF NOT EXISTS pg_net;
    PERFORM cron.schedule('pm-imports', '* * * * *', $job$SELECT pm.import_jobs_kick();$job$);
  ELSE
    RAISE NOTICE 'pg_cron or pg_net is unavailable here; imports move on while their page is open';
  END IF;
END;
$do$;
