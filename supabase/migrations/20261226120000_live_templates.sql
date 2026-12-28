-- Task templates: every version kept, a run written whole and only once,
-- start dates that move with due dates, schedules that stop when their
-- template moves to another project, and work already started from a template
-- that can be changed, and changed back.
--
-- Additive and safe to run twice. The previous release's code keeps working:
-- it saves templates, records runs and moves their dates as before.
SET LOCAL lock_timeout = '5s';

-- -- Dates that follow each other ------------------------------------------
-- A step's date_rule lives in items. What it needs beside it: the lead times
-- a run fills in, and where a date that lands on a day off goes.
ALTER TABLE pm.task_templates ADD COLUMN IF NOT EXISTS inputs jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(inputs) = 'array');
ALTER TABLE pm.task_templates ADD COLUMN IF NOT EXISTS day_off text CHECK (day_off IN ('next', 'previous', 'keep'));
COMMENT ON COLUMN pm.task_templates.inputs IS
  'Lead times a run fills in, which steps'' date rules add or take off: [{ "key", "label", "unit" (weeks or days), "default", "required" }].';
COMMENT ON COLUMN pm.task_templates.day_off IS
  'Where a calculated date that lands on a day off goes: next working day, previous, or keep. Null: the project''s setting, else the workspace''s.';
ALTER TABLE pm.task_template_runs ADD COLUMN IF NOT EXISTS inputs jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(inputs) = 'object');
COMMENT ON COLUMN pm.task_template_runs.inputs IS
  'The run''s lead times by key: { "print_lead": 3 }, null when left blank. snapshot holds the template''s inputs and the day_off the run started with.';
ALTER TABLE pm.schedules ADD COLUMN IF NOT EXISTS inputs jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(inputs) = 'object');
COMMENT ON COLUMN pm.schedules.inputs IS
  'Template schedules: the lead times each run uses, by key (left out: the template''s default).';

-- The workspace's own working days, which a project follows until it sets its own.
ALTER TABLE pm.business_settings ADD COLUMN IF NOT EXISTS working_calendar jsonb CHECK (jsonb_typeof(working_calendar) = 'object');
COMMENT ON COLUMN pm.business_settings.working_calendar IS
  'Settings > Workspace > Working days: { "weekdays" (0 Sunday to 6 Saturday), "holidays", "day_off" (next, previous, keep or null) }. Null: Monday to Friday, no holidays.';

-- -- Groups of templates ---------------------------------------------------
-- Templates for the same kind of work, kept together. One in Trash leaves its
-- templates where they are, and takes them back when it is restored.
CREATE TABLE IF NOT EXISTS pm.template_groups (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 80),
  created_by uuid REFERENCES pm.team_members(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  deleted_by uuid REFERENCES pm.team_members(id) ON DELETE SET NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_template_groups_name ON pm.template_groups (lower(name)) WHERE deleted_at IS NULL;
COMMENT ON TABLE pm.template_groups IS 'Groups of task templates (Product launches). Read and written by the server only.';
DROP TRIGGER IF EXISTS forbid_hard_delete ON pm.template_groups;
CREATE TRIGGER forbid_hard_delete BEFORE DELETE ON pm.template_groups
  FOR EACH ROW EXECUTE FUNCTION pm.forbid_hard_delete();
DROP TRIGGER IF EXISTS forbid_truncate ON pm.template_groups;
CREATE TRIGGER forbid_truncate BEFORE TRUNCATE ON pm.template_groups
  FOR EACH STATEMENT EXECUTE FUNCTION pm.forbid_hard_delete();
ALTER TABLE pm.template_groups ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON pm.template_groups FROM PUBLIC, anon, authenticated;
GRANT ALL ON pm.template_groups TO service_role;

-- Where a template is listed, not what it makes: no version of its own.
ALTER TABLE pm.task_templates ADD COLUMN IF NOT EXISTS group_id uuid REFERENCES pm.template_groups(id);
CREATE INDEX IF NOT EXISTS idx_task_templates_group ON pm.task_templates (group_id) WHERE group_id IS NOT NULL;

-- Whether its last change was saved by the template's page as someone typed.
ALTER TABLE pm.task_templates ADD COLUMN IF NOT EXISTS autosaved boolean NOT NULL DEFAULT false;

-- As before, and a change to the lead times or the day-off setting is a new version.
CREATE OR REPLACE FUNCTION pm.handle_task_template_before_write()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pm
AS $$
BEGIN
  NEW.name := btrim(NEW.name);
  IF TG_OP = 'INSERT' THEN
    NEW.version := 1;
  ELSE
    NEW.created_by := OLD.created_by;
    NEW.created_at := OLD.created_at;
    IF (NEW.name, NEW.description, NEW.project_id, NEW.fields, NEW.items, NEW.key_dates, NEW.roles, NEW.guidance, NEW.inputs, NEW.day_off)
       IS DISTINCT FROM (OLD.name, OLD.description, OLD.project_id, OLD.fields, OLD.items, OLD.key_dates, OLD.roles, OLD.guidance, OLD.inputs, OLD.day_off) THEN
      NEW.version := OLD.version + 1;
    ELSE
      NEW.version := OLD.version;
      NEW.autosaved := OLD.autosaved;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION pm.handle_task_template_before_write() FROM PUBLIC, anon, authenticated;

-- -- Template versions -----------------------------------------------------
-- What the template held at each version, written by the trigger below, so
-- no save can lose another one. What one person's page saves by itself within
-- half an hour is one version: it moves on to the newest number, so a number
-- in between may have none.
CREATE TABLE IF NOT EXISTS pm.task_template_versions (
  template_id uuid NOT NULL REFERENCES pm.task_templates(id),
  version integer NOT NULL,
  content jsonb NOT NULL CHECK (jsonb_typeof(content) = 'object'),
  saved_by uuid REFERENCES pm.team_members(id) ON DELETE SET NULL,
  saved_at timestamptz NOT NULL DEFAULT now(),
  started_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (template_id, version)
);
ALTER TABLE pm.task_template_versions ADD COLUMN IF NOT EXISTS started_at timestamptz NOT NULL DEFAULT now();
COMMENT ON TABLE pm.task_template_versions IS
  'Every version of a task template, as it was saved. Written by the database, never by hand. Server only.';

DROP TRIGGER IF EXISTS forbid_hard_delete ON pm.task_template_versions;
CREATE TRIGGER forbid_hard_delete BEFORE DELETE ON pm.task_template_versions
  FOR EACH ROW EXECUTE FUNCTION pm.forbid_hard_delete();
DROP TRIGGER IF EXISTS forbid_truncate ON pm.task_template_versions;
CREATE TRIGGER forbid_truncate BEFORE TRUNCATE ON pm.task_template_versions
  FOR EACH STATEMENT EXECUTE FUNCTION pm.forbid_hard_delete();

ALTER TABLE pm.task_template_versions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON pm.task_template_versions FROM PUBLIC, anon, authenticated;
GRANT ALL ON pm.task_template_versions TO service_role;

-- The columns a version holds: what the template makes, not who or when.
CREATE OR REPLACE FUNCTION pm.task_template_content(p_template pm.task_templates)
RETURNS jsonb
LANGUAGE sql
STABLE
SET search_path = pg_catalog
AS $$
  SELECT to_jsonb(p_template) - ARRAY['id', 'version', 'autosaved', 'group_id', 'created_by', 'updated_by', 'created_at', 'updated_at', 'deleted_at', 'deleted_by'];
$$;
REVOKE ALL ON FUNCTION pm.task_template_content(pm.task_templates) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION pm.keep_task_template_version()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
BEGIN
  -- Still the same sitting: the version it began takes this in. Any other save (a restore, the API) stands alone.
  -- Whose version it is comes from the version: the template also names whoever moved it to a group since.
  IF TG_OP = 'UPDATE' AND NEW.version > OLD.version AND NEW.autosaved AND OLD.autosaved THEN
    UPDATE pm.task_template_versions
    SET version = NEW.version, content = pm.task_template_content(NEW), saved_at = now()
    WHERE template_id = NEW.id AND version = OLD.version AND saved_by = NEW.updated_by
      AND started_at > now() - interval '30 minutes';
    IF FOUND THEN RETURN NULL; END IF;
  END IF;
  INSERT INTO pm.task_template_versions (template_id, version, content, saved_by)
  VALUES (NEW.id, NEW.version, pm.task_template_content(NEW), coalesce(NEW.updated_by, NEW.created_by))
  ON CONFLICT (template_id, version) DO NOTHING;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION pm.keep_task_template_version() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS keep_task_template_version ON pm.task_templates;
CREATE TRIGGER keep_task_template_version
  AFTER INSERT OR UPDATE ON pm.task_templates
  FOR EACH ROW EXECUTE FUNCTION pm.keep_task_template_version();

-- Templates from before: their current version is the first one kept.
INSERT INTO pm.task_template_versions (template_id, version, content, saved_by, saved_at, started_at)
SELECT t.id, t.version, pm.task_template_content(t), coalesce(t.updated_by, t.created_by), t.updated_at, t.updated_at
FROM pm.task_templates t
ON CONFLICT (template_id, version) DO NOTHING;

-- -- Schedules follow the template -----------------------------------------
-- A template that belongs to one project makes tasks only there, so its
-- schedules in other projects cannot run. They pause at once and say why,
-- instead of failing on their next dates.
CREATE OR REPLACE FUNCTION pm.stop_moved_template_schedules()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
BEGIN
  UPDATE pm.schedules
  SET status = 'paused', paused_reason = 'template_moved', updated_at = now()
  WHERE template_id = NEW.id AND project_id <> NEW.project_id
    AND status = 'active' AND deleted_at IS NULL;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION pm.stop_moved_template_schedules() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS stop_moved_template_schedules ON pm.task_templates;
CREATE TRIGGER stop_moved_template_schedules
  AFTER UPDATE OF project_id ON pm.task_templates
  FOR EACH ROW WHEN (NEW.project_id IS NOT NULL AND NEW.project_id IS DISTINCT FROM OLD.project_id)
  EXECUTE FUNCTION pm.stop_moved_template_schedules();

-- -- What a run first planned ---------------------------------------------
-- The start each step was planned for, beside its due date, so a step with
-- only a start knows whether a person moved it. Null on runs from before.
ALTER TABLE pm.task_template_run_tasks ADD COLUMN IF NOT EXISTS planned_start_date date;
-- The key dates a run was made with, kept from the first change on, so a
-- change can always be taken back. Null: they never changed.
ALTER TABLE pm.task_template_runs ADD COLUMN IF NOT EXISTS original_key_dates jsonb CHECK (jsonb_typeof(original_key_dates) = 'object');

-- The finish the run was started with. Null on runs from before: the last date its steps first had.
ALTER TABLE pm.task_template_runs ADD COLUMN IF NOT EXISTS original_finish date;

-- How often each template was used in each project, so a count covers only the
-- projects its reader can open. Read by the server only.
CREATE OR REPLACE VIEW pm.task_template_project_run_stats WITH (security_invoker = true) AS
  SELECT template_id, project_id, count(*)::integer AS runs, max(created_at) AS last_run_at
  FROM pm.task_template_runs
  GROUP BY template_id, project_id;
REVOKE ALL ON pm.task_template_project_run_stats FROM PUBLIC, anon, authenticated;
GRANT SELECT ON pm.task_template_project_run_stats TO service_role;

-- A guest is not told where else a template was used, whatever they are granted.
DROP POLICY IF EXISTS task_template_runs_select ON pm.task_template_runs;
CREATE POLICY task_template_runs_select ON pm.task_template_runs FOR SELECT TO authenticated
  USING (
    task_template_runs.run_by = pm.current_team_member_id()
    OR (
      (pm.has_permission('templates.manage') OR pm.has_permission('tasks.create'))
      AND coalesce(pm.current_team_member_role(), '') <> 'guest'
      AND pm.can_access_project(task_template_runs.project_id)
    )
  );

-- -- One run for one request -----------------------------------------------
ALTER TABLE pm.task_template_runs ADD COLUMN IF NOT EXISTS request_key text CHECK (length(request_key) BETWEEN 1 AND 200);
COMMENT ON COLUMN pm.task_template_runs.request_key IS
  'The request that made the run (a hash). The same request within a day answers this run instead of making another.';
CREATE UNIQUE INDEX IF NOT EXISTS idx_task_template_runs_request ON pm.task_template_runs (request_key) WHERE request_key IS NOT NULL;

-- Notices about a run ("4 steps for you in Autumn range").
ALTER TABLE pm.team_member_notifications
  DROP CONSTRAINT IF EXISTS team_member_notifications_entity_type_check;
ALTER TABLE pm.team_member_notifications
  ADD CONSTRAINT team_member_notifications_entity_type_check
    CHECK (entity_type IN ('task', 'project', 'lead', 'comment', 'member', 'contact', 'suggestion', 'goal', 'question', 'invoice', 'reminder', 'webhook', 'schedule', 'ai_server', 'time_entry', 'billing_plan', 'template_run', 'late_steps', 'unanswered_steps'));

-- Uses a template in one transaction: the run's section (p_section, null for
-- none), every task and subtask through save_task, their blockers, the run
-- with its links, and one notice for each person who got steps. If any part
-- fails, nothing was written.
--   p_run      the run's columns, as record_task_template_run takes them,
--              with inputs, request_key, and notice { name, template, project, actor }
--              (left out: nobody is told)
--   p_tasks    [{ key, columns, assignee_ids, depends_on, subtasks: [{ key, columns, assignee_ids }] }]
--              each may say skipped: true (made in Trash, so it can be put
--              back) and planned_due_date, planned_start_date (what the
--              template gives it, when its own dates were typed)
-- Answers { run_id, replayed, initiative, tasks }.
CREATE OR REPLACE FUNCTION pm.create_task_template_run(p_run jsonb, p_section jsonb, p_tasks jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = pm
AS $$
DECLARE
  v_request text := nullif(p_run ->> 'request_key', '');
  v_project uuid := (p_run ->> 'project_id')::uuid;
  v_section pm.initiatives%ROWTYPE;
  v_run uuid;
  v_task jsonb;
  v_sub jsonb;
  v_saved jsonb;
  v_parent uuid;
  v_ids jsonb := '{}'::jsonb;
  v_links jsonb := '[]'::jsonb;
  v_tasks jsonb := '[]'::jsonb;
  v_link text;
  v_person record;
  v_trash jsonb := jsonb_build_object('deleted_at', now(), 'deleted_by', nullif(p_run ->> 'run_by', ''));
BEGIN
  IF v_request IS NOT NULL THEN
    -- The same request sent twice at once waits here for the first.
    PERFORM pg_advisory_xact_lock(hashtext('pm.template_run'), hashtext(v_request));
    SELECT id INTO v_run FROM pm.task_template_runs WHERE request_key = v_request AND created_at > now() - interval '24 hours';
    IF FOUND THEN
      RETURN jsonb_build_object('run_id', v_run, 'replayed', true);
    END IF;
    UPDATE pm.task_template_runs SET request_key = NULL WHERE request_key = v_request;
  END IF;

  IF p_section IS NOT NULL AND jsonb_typeof(p_section) = 'object' THEN
    INSERT INTO pm.initiatives (project_id, name, description, owner_member_id, owner_group_id, status, start_date, target_date, sort_order, created_by)
    SELECT v_project, s.name, coalesce(s.description, ''), s.owner_member_id, s.owner_group_id, coalesce(s.status, 'active'), s.start_date, s.target_date,
      coalesce((SELECT max(i.sort_order) + 1 FROM pm.initiatives i WHERE i.project_id = v_project AND i.deleted_at IS NULL), 0), s.created_by
    FROM jsonb_populate_record(NULL::pm.initiatives, p_section) s
    RETURNING * INTO v_section;
  END IF;

  FOR v_task IN SELECT value FROM jsonb_array_elements(p_tasks) LOOP
    v_saved := pm.save_task(NULL,
      (v_task -> 'columns') || CASE WHEN v_section.id IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('initiative_id', v_section.id) END
        || CASE WHEN v_task -> 'skipped' = 'true'::jsonb THEN v_trash ELSE '{}'::jsonb END,
      ARRAY(SELECT jsonb_array_elements_text(v_task -> 'assignee_ids')::uuid)) -> 'task';
    v_parent := (v_saved ->> 'id')::uuid;
    v_ids := v_ids || jsonb_build_object(v_task ->> 'key', v_parent);
    v_links := v_links || (jsonb_build_object('task_id', v_parent, 'item_key', v_task ->> 'key', 'planned_due_date', v_saved -> 'due_date',
      'planned_start_date', v_saved -> 'start_date') || (v_task - ARRAY['key', 'columns', 'assignee_ids', 'depends_on', 'subtasks', 'skipped']));
    v_tasks := v_tasks || (v_saved || jsonb_build_object('assignee_ids', v_task -> 'assignee_ids'));
    FOR v_sub IN SELECT value FROM jsonb_array_elements(coalesce(v_task -> 'subtasks', '[]'::jsonb)) LOOP
      v_saved := pm.save_task(NULL, (v_sub -> 'columns') || jsonb_build_object('parent_task_id', v_parent)
          || CASE WHEN 'true'::jsonb IN (v_task -> 'skipped', v_sub -> 'skipped') THEN v_trash ELSE '{}'::jsonb END,
        ARRAY(SELECT jsonb_array_elements_text(v_sub -> 'assignee_ids')::uuid)) -> 'task';
      v_links := v_links || (jsonb_build_object('task_id', v_saved -> 'id', 'item_key', v_sub ->> 'key', 'planned_due_date', v_saved -> 'due_date',
        'planned_start_date', v_saved -> 'start_date') || (v_sub - ARRAY['key', 'columns', 'assignee_ids', 'skipped']));
      v_tasks := v_tasks || (v_saved || jsonb_build_object('assignee_ids', v_sub -> 'assignee_ids'));
    END LOOP;
  END LOOP;

  -- A step may wait on one listed after it, so blockers come once every task is there.
  INSERT INTO pm.task_dependencies (task_id, blocked_by_task_id)
  SELECT DISTINCT (v_ids ->> (t.value ->> 'key'))::uuid, (v_ids ->> d.key)::uuid
  FROM jsonb_array_elements(p_tasks) t, jsonb_array_elements_text(coalesce(t.value -> 'depends_on', '[]'::jsonb)) AS d(key)
  WHERE v_ids ? d.key AND t.value -> 'skipped' IS DISTINCT FROM 'true'::jsonb
    AND EXISTS (SELECT 1 FROM pm.tasks b WHERE b.id = (v_ids ->> d.key)::uuid AND b.deleted_at IS NULL);

  v_run := pm.record_task_template_run(
    p_run || jsonb_build_object('task_ids', (SELECT coalesce(jsonb_agg(l -> 'task_id'), '[]'::jsonb) FROM jsonb_array_elements(v_links) l),
      'initiative_id', coalesce(v_section.id::text, p_run ->> 'initiative_id', '')),
    v_links);
  UPDATE pm.task_template_run_tasks l SET planned_start_date = (v.value ->> 'planned_start_date')::date
  FROM jsonb_array_elements(v_links) v
  WHERE l.run_id = v_run AND l.task_id = (v.value ->> 'task_id')::uuid AND v.value ->> 'planned_start_date' IS NOT NULL;
  UPDATE pm.task_template_runs SET request_key = v_request, inputs = coalesce(p_run -> 'inputs', '{}'::jsonb),
    original_finish = nullif(p_run ->> 'original_finish', '')::date WHERE id = v_run;

  -- One notice for each person, however many steps they got. Agents are woken
  -- by the event feed; whoever uses the template by hand already knows.
  IF jsonb_typeof(p_run -> 'notice') = 'object' THEN
    v_link := '/projects/' || v_project || CASE WHEN v_section.id IS NULL THEN '' ELSE '/initiatives/' || v_section.id END;
    FOR v_person IN
      SELECT m.id, count(*)::int AS steps, (array_agg(t.title ORDER BY t.due_date NULLS LAST, l.n))[1] AS first_title,
        (array_agg(t.due_date ORDER BY t.due_date NULLS LAST, l.n))[1] AS first_due
      FROM jsonb_array_elements(v_links) WITH ORDINALITY AS l(value, n)
      JOIN pm.tasks t ON t.id = (l.value ->> 'task_id')::uuid
      JOIN pm.task_assignees a ON a.task_id = t.id
      JOIN pm.team_members m ON m.id = a.member_id
      WHERE m.status = 'active' AND m.role <> 'agent' AND t.deleted_at IS NULL AND t.status <> 'done'
        AND (p_run ->> 'via' = 'schedule' OR m.id IS DISTINCT FROM nullif(p_run ->> 'run_by', '')::uuid)
        AND m.notification_prefs -> 'task_assignments' IS DISTINCT FROM 'false'::jsonb
      GROUP BY m.id
    LOOP
      PERFORM pm.upsert_notification(v_person.id,
        left(v_person.steps || CASE WHEN v_person.steps = 1 THEN ' step' ELSE ' steps' END || ' for you in ' || (p_run -> 'notice' ->> 'name'), 300),
        left(CASE WHEN v_person.steps = 1 THEN '' ELSE 'First: ' END || v_person.first_title
          || CASE WHEN v_person.first_due IS NULL THEN '' ELSE ', due ' || to_char(left(v_person.first_due, 10)::date, 'FMMon FMDD, YYYY') END
          || '. ' || (p_run -> 'notice' ->> 'project') || '.', 1000),
        v_link, 'template_run', v_run::text, 'task_assignments', v_project, nullif(p_run ->> 'run_by', '')::uuid);
    END LOOP;
  ELSE
    -- Started quietly, with steps that are late already: nobody is asked about those later either.
    INSERT INTO pm.overdue_prompts (task_id, due_date, asked_on, quiet)
    SELECT s.task_id, s.due_date, current_date, true FROM pm.late_template_steps((now() AT TIME ZONE pm.workspace_timezone())::date) s
    JOIN pm.task_template_run_tasks l ON l.task_id = s.task_id AND l.run_id = v_run
    ON CONFLICT DO NOTHING;
  END IF;

  RETURN jsonb_build_object('run_id', v_run, 'replayed', false,
    'initiative', CASE WHEN v_section.id IS NULL THEN NULL ELSE to_jsonb(v_section) END, 'tasks', v_tasks);
END;
$$;
REVOKE ALL ON FUNCTION pm.create_task_template_run(jsonb, jsonb, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION pm.create_task_template_run(jsonb, jsonb, jsonb) TO service_role;

-- -- Changing a run's dates ------------------------------------------------
-- As before, and a task's start date moves with its due date: p_moves is
-- [{ task_id, due_date, force, expected_due_date, start_date, expected_start_date, planned_start_date }].
-- Without start_date (the previous release) a start stays where it is. The
-- section's two dates change in one write, so its end never passes its start
-- on the way.
CREATE OR REPLACE FUNCTION pm.reflow_task_template_run(
  p_run_id uuid,
  p_expected jsonb,
  p_key_dates jsonb,
  p_start_date date,
  p_moves jsonb,
  p_initiative jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = pm
AS $$
DECLARE
  v_run pm.task_template_runs%ROWTYPE;
  v_moved uuid[];
  v_initiative_moved boolean := false;
  v_start_moved boolean := false;
  v_initiative pm.initiatives%ROWTYPE;
  v_start date;
  v_end date;
BEGIN
  SELECT * INTO v_run FROM pm.task_template_runs WHERE id = p_run_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'run_not_found' USING ERRCODE = 'P0002';
  END IF;
  IF v_run.key_dates IS DISTINCT FROM coalesce(p_expected, '{}'::jsonb) THEN
    RAISE EXCEPTION 'run_changed' USING ERRCODE = 'P0001';
  END IF;
  -- The run lives on its initiative: while that is in Trash, nothing moves.
  IF coalesce(v_run.initiative_id,(v_run.snapshot->>'existing_initiative_id')::uuid) IS NOT NULL AND
    NOT EXISTS (SELECT 1 FROM pm.initiatives i
      WHERE i.id=coalesce(v_run.initiative_id,(v_run.snapshot->>'existing_initiative_id')::uuid)
      AND i.project_id=v_run.project_id AND i.deleted_at IS NULL FOR UPDATE) THEN
    RAISE EXCEPTION 'initiative_in_trash' USING ERRCODE = 'P0001';
  END IF;

  WITH wanted AS (
    SELECT (m ->> 'task_id')::uuid AS task_id, (m ->> 'due_date')::date AS due_date, coalesce((m ->> 'force')::boolean, false) AS force,
      m ? 'expected_due_date' AS checked, m ->> 'expected_due_date' AS expected,
      m ? 'start_date' AS starts, (m ->> 'start_date')::date AS start_date,
      m ? 'expected_start_date' AS start_checked, (m ->> 'expected_start_date')::date AS expected_start,
      m ? 'planned_start_date' AS start_planned, (m ->> 'planned_start_date')::date AS planned_start
    FROM jsonb_array_elements(coalesce(p_moves, '[]'::jsonb)) AS m
  ),
  moved AS (
    UPDATE pm.tasks t
    SET due_date = to_char(w.due_date, 'YYYY-MM-DD'),
      start_date = CASE WHEN w.starts THEN w.start_date ELSE t.start_date END
    FROM wanted w, pm.task_template_run_tasks l
    WHERE t.id = w.task_id
      AND t.project_id = v_run.project_id
      AND l.run_id = p_run_id AND l.task_id = t.id
      AND t.deleted_at IS NULL
      AND t.status <> 'done'
      AND NOT t.fixed_date AND (NOT w.checked OR w.expected IS NOT DISTINCT FROM left(t.due_date, 10))
      AND (NOT w.start_checked OR w.expected_start IS NOT DISTINCT FROM t.start_date)
      AND (w.force OR left(t.due_date, 10) IS NOT DISTINCT FROM to_char(l.planned_due_date, 'YYYY-MM-DD'))
    RETURNING t.id, w.due_date, w.start_planned, w.planned_start
  ),
  planned AS (
    UPDATE pm.task_template_run_tasks l
    SET planned_due_date = moved.due_date,
      planned_start_date = CASE WHEN moved.start_planned THEN moved.planned_start ELSE l.planned_start_date END
    FROM moved
    WHERE l.run_id = p_run_id AND l.task_id = moved.id
    RETURNING l.task_id
  )
  SELECT coalesce(array_agg(task_id), '{}') INTO v_moved FROM planned;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_moves) m WHERE m ? 'expected_due_date')
     AND cardinality(v_moved) <> jsonb_array_length(p_moves) THEN
    RAISE EXCEPTION 'Schedule changed. Preview again.' USING ERRCODE='40001';
  END IF;

  UPDATE pm.task_template_runs
  SET key_dates = coalesce(p_key_dates, '{}'::jsonb), start_date = coalesce(p_start_date, start_date),
    original_key_dates = coalesce(original_key_dates, key_dates)
  WHERE id = p_run_id;

  -- The section's end follows the main key date and its start the earliest
  -- one, each only while it still is the old date.
  IF p_initiative IS NOT NULL AND p_initiative ? 'id' THEN
    SELECT * INTO v_initiative FROM pm.initiatives
    WHERE id = (p_initiative ->> 'id')::uuid
      AND id = v_run.initiative_id AND project_id = v_run.project_id
      AND deleted_at IS NULL
    FOR UPDATE;
    IF FOUND THEN
      v_initiative_moved := (p_initiative ? 'to' OR NOT p_initiative ? 'start_to')
        AND v_initiative.target_date IS NOT DISTINCT FROM nullif(p_initiative ->> 'from', '')::date;
      v_start_moved := p_initiative ? 'start_to'
        AND v_initiative.start_date IS NOT DISTINCT FROM nullif(p_initiative ->> 'start_from', '')::date;
      v_end := CASE WHEN v_initiative_moved THEN nullif(p_initiative ->> 'to', '')::date ELSE v_initiative.target_date END;
      v_start := CASE WHEN v_start_moved THEN nullif(p_initiative ->> 'start_to', '')::date ELSE v_initiative.start_date END;
      -- Someone changed the other date since the preview.
      IF v_start > v_end THEN
        RAISE EXCEPTION 'Schedule changed. Preview again.' USING ERRCODE = '40001';
      END IF;
      IF v_initiative_moved OR v_start_moved THEN
        UPDATE pm.initiatives SET target_date = v_end, start_date = v_start WHERE id = v_initiative.id;
      END IF;
    END IF;
  END IF;

  IF v_run.key_dates IS DISTINCT FROM coalesce(p_key_dates, '{}'::jsonb) AND v_run.initiative_id IS NOT NULL THEN
    SELECT * INTO v_initiative FROM pm.initiatives WHERE id = v_run.initiative_id;
    IF FOUND THEN
      PERFORM pm.log_team_activity(
        'initiative.key_dates',
        'initiative',
        v_initiative.id::text,
        v_run.project_id,
        format('Changed the key dates of "%s"', v_initiative.name),
        jsonb_build_object(
          'initiative_id', v_initiative.id,
          'initiative_name', v_initiative.name,
          'run_id', v_run.id,
          'template_id', v_run.template_id,
          'from', v_run.key_dates,
          'to', coalesce(p_key_dates, '{}'::jsonb),
          'moved', coalesce(array_length(v_moved, 1), 0)
        )
      );
    END IF;
  END IF;

  RETURN jsonb_build_object('moved', to_jsonb(v_moved), 'initiative_moved', v_initiative_moved, 'initiative_start_moved', v_start_moved);
END;
$$;

REVOKE ALL ON FUNCTION pm.reflow_task_template_run(uuid, jsonb, jsonb, date, jsonb, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION pm.reflow_task_template_run(uuid, jsonb, jsonb, date, jsonb, jsonb) TO service_role;

-- -- Ready to start --------------------------------------------------------
-- As before, and a guest hears about a step of theirs too, while they can
-- open its project.
CREATE OR REPLACE FUNCTION pm.signal_ready_tasks() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pm.task_dependencies WHERE blocked_by_task_id=NEW.id) THEN RETURN NEW; END IF;
  PERFORM pg_advisory_xact_lock(hashtext('pm.task_graph'),hashtext(NEW.project_id::text));
  IF NEW.status <> 'done' THEN
    UPDATE pm.team_member_notifications n SET cleared_at=now()
    FROM pm.task_dependencies d WHERE d.blocked_by_task_id=NEW.id AND n.entity_id=d.task_id::text
      AND n.entity_type='task' AND n.category='task_updates' AND n.title='Prerequisites complete' AND n.cleared_at IS NULL;
    RETURN NEW;
  END IF;
  INSERT INTO pm.team_member_notifications(user_id,title,message,link,entity_type,entity_id,category,project_id)
    SELECT a.member_id,'Prerequisites complete','Check the start date before beginning work.',
      '/tasks/'||t.id,'task',t.id::text,'task_updates',t.project_id
    FROM pm.task_dependencies d JOIN pm.tasks t ON t.id=d.task_id
    JOIN pm.task_assignees a ON a.task_id=t.id JOIN pm.team_members m ON m.id=a.member_id
    WHERE d.blocked_by_task_id=NEW.id AND t.project_id=NEW.project_id AND t.deleted_at IS NULL AND t.status <> 'done'
      AND (t.parent_task_id IS NULL OR pm.task_is_live(t.parent_task_id))
      AND m.status='active' AND m.role<>'agent'
      AND (m.role<>'guest' OR ((pm.member_has_permission(m.id,'tasks.read','app') OR pm.member_has_permission(m.id,'tasks.read_assigned','app'))
        AND EXISTS (SELECT 1 FROM pm.project_members own WHERE own.project_id=t.project_id AND own.member_id=m.id))) AND m.notification_prefs->'task_updates' IS DISTINCT FROM 'false'::jsonb
      AND NOT EXISTS (SELECT 1 FROM pm.task_dependencies x JOIN pm.tasks b ON b.id=x.blocked_by_task_id
        WHERE x.task_id=t.id AND b.deleted_at IS NULL AND b.status <> 'done'
          AND (b.parent_task_id IS NULL OR pm.task_is_live(b.parent_task_id)))
  ON CONFLICT (user_id,entity_type,entity_id,pm.notification_is_receipt(category)) WHERE is_read=false
  DO UPDATE SET title=excluded.title,message=excluded.message,link=excluded.link,category=excluded.category,
    project_id=excluded.project_id,actor_id=excluded.actor_id,created_at=now(),cleared_at=NULL,done_at=NULL;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION pm.signal_ready_tasks() FROM PUBLIC, anon, authenticated;

-- ==========================================================================
-- Work already started from a template
-- ==========================================================================

-- -- When a step was really finished ---------------------------------------
-- completed_at is when someone ticked it. The day the work was finished can
-- be another one, and what follows a step counts from that.
ALTER TABLE pm.tasks ADD COLUMN IF NOT EXISTS finished_on date;
COMMENT ON COLUMN pm.tasks.finished_on IS
  'The day the work was finished: the day it was marked done unless someone says otherwise. Null while it is open, and on tasks finished before this was kept.';
-- The run that made the task, so a screen knows a step without asking.
-- Written by the database (link_template_run_tasks), never by a browser.
ALTER TABLE pm.tasks ADD COLUMN IF NOT EXISTS template_run_id uuid REFERENCES pm.task_template_runs(id);
-- When a task that joined by hand left again. A step the template made never does.
ALTER TABLE pm.task_template_run_tasks ADD COLUMN IF NOT EXISTS left_at timestamptz;
CREATE INDEX IF NOT EXISTS idx_tasks_template_run ON pm.tasks (template_run_id) WHERE template_run_id IS NOT NULL;

CREATE OR REPLACE FUNCTION pm.keep_finished_on()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  v_zone text;
BEGIN
  IF NEW.status IS DISTINCT FROM 'done' THEN
    NEW.finished_on := NULL;
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.status = 'done' THEN
    -- A day already said is changed, never taken away, except by undoing the change that said it.
    IF nullif(current_setting('pm.template_change', true), '') IS NULL THEN
      NEW.finished_on := coalesce(NEW.finished_on, OLD.finished_on);
    END IF;
  ELSIF NEW.finished_on IS NULL THEN
    SELECT m.timezone INTO v_zone FROM pm.team_members m WHERE m.id = pm.activity_actor();
    BEGIN
      NEW.finished_on := (coalesce(NEW.completed_at, now()) AT TIME ZONE coalesce(nullif(v_zone, ''), pm.workspace_timezone()))::date;
    EXCEPTION WHEN invalid_parameter_value THEN
      NEW.finished_on := (coalesce(NEW.completed_at, now()) AT TIME ZONE pm.workspace_timezone())::date;
    END;
  END IF;
  -- Today somewhere on earth is as far as it goes.
  IF NEW.finished_on > (now() AT TIME ZONE 'UTC' + interval '14 hours')::date THEN
    RAISE EXCEPTION 'The day it was finished cannot be in the future.' USING ERRCODE = '22023';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION pm.keep_finished_on() FROM PUBLIC, anon, authenticated;
-- After tasks_before_insert and tasks_before_update, which set completed_at.
DROP TRIGGER IF EXISTS tasks_finished_on ON pm.tasks;
CREATE TRIGGER tasks_finished_on BEFORE INSERT OR UPDATE OF status, finished_on ON pm.tasks
  FOR EACH ROW EXECUTE FUNCTION pm.keep_finished_on();

-- As before; linking a task to its run is not an edit.
CREATE OR REPLACE FUNCTION pm.handle_task_before_update()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF new.status = 'done' AND old.status IS DISTINCT FROM 'done' THEN
    new.completed_at = now();
    new.claimed_by = NULL;
    new.claimed_at = NULL;
    new.claim_expires_at = NULL;
    new.claim_assigned = false;
  ELSIF new.status IS DISTINCT FROM 'done' THEN
    new.completed_at = NULL;
  END IF;

  IF new.dedupe_key IS NOT NULL AND new.status <> 'done' AND new.deleted_at IS NULL
     AND (old.status = 'done' OR old.deleted_at IS NOT NULL OR new.project_id IS DISTINCT FROM old.project_id)
     AND EXISTS (
       SELECT 1 FROM pm.tasks t
       WHERE t.project_id = new.project_id AND t.dedupe_key = new.dedupe_key
         AND t.status <> 'done' AND t.deleted_at IS NULL AND t.id <> new.id
     ) THEN
    new.dedupe_key = NULL;
  END IF;

  IF (to_jsonb(new) - ARRAY['sort_order', 'updated_at', 'claimed_by', 'claimed_at', 'claim_expires_at', 'claim_assigned', 'template_run_id'])
     IS DISTINCT FROM (to_jsonb(old) - ARRAY['sort_order', 'updated_at', 'claimed_by', 'claimed_at', 'claim_expires_at', 'claim_assigned', 'template_run_id']) THEN
    new.updated_at = now();
  ELSE
    new.updated_at = old.updated_at;
  END IF;

  RETURN new;
END;
$$;

-- As before, and a browser cannot say a task came from a template.
CREATE OR REPLACE FUNCTION pm.tasks_server_fields()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pm
AS $$
BEGIN
  IF current_user <> 'authenticated' THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' THEN
    NEW.created_at := now();
    NEW.completed_at := CASE WHEN NEW.status = 'done' THEN now() END;
    NEW.claimed_by := NULL;
    NEW.claimed_at := NULL;
    NEW.claim_expires_at := NULL;
    NEW.claim_assigned := false;
    NEW.occurrences := 1;
    NEW.last_occurred_at := NULL;
    NEW.template_run_id := NULL;
    RETURN NEW;
  END IF;
  NEW.created_at := OLD.created_at;
  IF NEW.status IS NOT DISTINCT FROM OLD.status THEN
    NEW.completed_at := OLD.completed_at;
  END IF;
  IF NEW.claimed_by IS NOT NULL
     AND (NEW.claimed_by, NEW.claimed_at, NEW.claim_expires_at, NEW.claim_assigned)
       IS DISTINCT FROM (OLD.claimed_by, OLD.claimed_at, OLD.claim_expires_at, OLD.claim_assigned) THEN
    NEW.claimed_by := OLD.claimed_by;
    NEW.claimed_at := OLD.claimed_at;
    NEW.claim_expires_at := OLD.claim_expires_at;
    NEW.claim_assigned := OLD.claim_assigned;
  END IF;
  NEW.occurrences := OLD.occurrences;
  NEW.last_occurred_at := OLD.last_occurred_at;
  NEW.template_run_id := OLD.template_run_id;
  RETURN NEW;
END;
$$;

-- As before, with one entry for a change to a template's steps instead of one per task.
CREATE OR REPLACE FUNCTION pm.log_task_activity()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pm
AS $$
DECLARE
  v_meta jsonb := jsonb_build_object('task_id', NEW.id, 'task_title', NEW.title);
  v_fields text[];
  v_ignore text[] := ARRAY['status', 'sort_order', 'completed_at', 'created_at', 'updated_at', 'deleted_at', 'deleted_by', 'parent_task_id',
    'claimed_by', 'claimed_at', 'claim_expires_at', 'claim_assigned', 'occurrences', 'last_occurred_at', 'template_run_id'];
  v_parent record;
BEGIN
  IF NEW.parent_task_id IS NOT NULL THEN
    SELECT id, title INTO v_parent FROM pm.tasks WHERE id = NEW.parent_task_id;
    v_meta := v_meta || jsonb_build_object('parent_task_id', v_parent.id, 'parent_task_title', v_parent.title);
  END IF;
  IF TG_OP = 'INSERT' THEN
    -- A step left out when a template was used starts in Trash: nothing was added yet.
    IF NEW.deleted_at IS NOT NULL THEN
      RETURN NULL;
    END IF;
    IF NEW.parent_task_id IS NOT NULL THEN
      PERFORM pm.log_team_activity('subtask.added', 'task', NEW.id::text, NEW.project_id,
        format('Added subtask "%s" to "%s"', NEW.title, v_parent.title), v_meta);
    ELSE
      PERFORM pm.log_team_activity('task.created', 'task', NEW.id::text, NEW.project_id,
        format('Created task "%s"', NEW.title), v_meta);
    END IF;
    RETURN NULL;
  END IF;
  -- The Trash trigger logs moves to Trash and restores.
  IF NEW.deleted_at IS DISTINCT FROM OLD.deleted_at THEN
    RETURN NULL;
  END IF;

  IF NEW.status IS DISTINCT FROM OLD.status THEN
    IF NEW.status = 'done' THEN
      PERFORM pm.log_team_activity('task.completed', 'task', NEW.id::text, NEW.project_id,
        format('Completed task "%s"', NEW.title), v_meta);
    ELSIF OLD.status = 'done' THEN
      PERFORM pm.log_team_activity('task.reopened', 'task', NEW.id::text, NEW.project_id,
        format('Reopened task "%s"', NEW.title), v_meta);
    ELSE
      PERFORM pm.log_team_activity('task.moved', 'task', NEW.id::text, NEW.project_id,
        format('Moved task "%s" to %s', NEW.title, pm.activity_status_label(NEW.status)),
        v_meta || jsonb_build_object('from', OLD.status, 'to', NEW.status));
    END IF;
  END IF;

  IF NEW.parent_task_id IS DISTINCT FROM OLD.parent_task_id THEN
    IF NEW.parent_task_id IS NOT NULL THEN
      PERFORM pm.log_team_activity('task.nested', 'task', NEW.id::text, NEW.project_id,
        format('Moved "%s" under "%s"', NEW.title, v_parent.title), v_meta);
    ELSE
      PERFORM pm.log_team_activity('task.promoted', 'task', NEW.id::text, NEW.project_id,
        format('Made "%s" a top-level task', NEW.title), v_meta || jsonb_build_object('from_parent_task_id', OLD.parent_task_id));
    END IF;
  END IF;

  -- A subtask's project follows its parent: the parent's move (or the
  -- nesting above) already says so.
  IF NEW.parent_task_id IS NOT NULL THEN
    v_ignore := v_ignore || ARRAY['project_id', 'project_goal_id', 'initiative_id'];
  END IF;
  -- Ticking a task off says when it was finished; a change to a template's
  -- steps is one entry of its own (pm.change_task_template_run).
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    v_ignore := v_ignore || 'finished_on'::text;
  END IF;
  IF nullif(current_setting('pm.template_change', true), '') IS NOT NULL THEN
    v_ignore := v_ignore || ARRAY['due_date', 'start_date', 'finished_on'];
  END IF;
  v_fields := pm.activity_changed_fields(to_jsonb(NEW), to_jsonb(OLD), v_ignore);
  IF cardinality(v_fields) > 0 THEN
    PERFORM pm.log_team_activity('task.updated', 'task', NEW.id::text, NEW.project_id,
      format('Edited task "%s"', NEW.title), v_meta || jsonb_build_object('fields', to_jsonb(v_fields)));
  END IF;
  RETURN NULL;
END;
$$;

-- As before; linking a task to its run is not an edit.
CREATE OR REPLACE FUNCTION pm.record_task_row_event()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pm
AS $$
DECLARE
  v_ignore text[] := ARRAY['sort_order', 'completed_at', 'created_at', 'updated_at', 'deleted_at', 'deleted_by',
    'created_via', 'created_by_key_id', 'created_note',
    'claimed_by', 'claimed_at', 'claim_expires_at', 'claim_assigned', 'occurrences', 'last_occurred_at', 'template_run_id'];
BEGIN
  IF NEW.deleted_at IS DISTINCT FROM OLD.deleted_at THEN
    RETURN NULL;
  END IF;
  -- A subtask moving with its parent is the parent's change, not its own.
  IF NEW.parent_task_id IS NOT NULL AND NEW.parent_task_id IS NOT DISTINCT FROM OLD.parent_task_id THEN
    v_ignore := v_ignore || ARRAY['project_id', 'project_goal_id', 'initiative_id'];
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    PERFORM pm.record_task_event(NEW.id, 'status');
  ELSIF cardinality(pm.activity_changed_fields(to_jsonb(NEW), to_jsonb(OLD), v_ignore)) > 0 THEN
    PERFORM pm.record_task_event(NEW.id, 'edit');
  END IF;
  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION pm.link_template_run_tasks()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
BEGIN
  UPDATE pm.tasks t SET template_run_id = made.run_id
  FROM made WHERE t.id = made.task_id AND t.template_run_id IS NULL;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION pm.link_template_run_tasks() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS link_template_run_tasks ON pm.task_template_run_tasks;
CREATE TRIGGER link_template_run_tasks AFTER INSERT ON pm.task_template_run_tasks
  REFERENCING NEW TABLE AS made FOR EACH STATEMENT EXECUTE FUNCTION pm.link_template_run_tasks();
UPDATE pm.tasks t SET template_run_id = l.run_id
FROM pm.task_template_run_tasks l WHERE l.task_id = t.id AND l.left_at IS NULL AND t.template_run_id IS NULL;

-- -- What was changed ------------------------------------------------------
-- One row for each change to a run: who, what it came to in words, the finish
-- before and after, and what takes it back. Never edited or removed; taking
-- one back is a change of its own.
CREATE TABLE IF NOT EXISTS pm.task_template_run_changes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id uuid NOT NULL REFERENCES pm.task_template_runs(id),
  actor_id uuid REFERENCES pm.team_members(id) ON DELETE SET NULL,
  via text NOT NULL DEFAULT 'app' CHECK (via IN ('app', 'api', 'mcp', 'schedule')),
  -- change: someone changed it. finished: a step's real finish moved what follows. undo: undoes another.
  kind text NOT NULL CHECK (kind IN ('change', 'finished', 'undo')),
  summary text NOT NULL CHECK (length(summary) BETWEEN 1 AND 500),
  -- What whoever made it wants to say. Why something is late goes in task_delays, which fewer people read.
  note text CHECK (length(note) BETWEEN 1 AND 1000),
  finish_from date,
  finish_to date,
  -- What got later: { task_id (null: the whole plan), from, to, days }, the step it started from. Null: nothing did.
  late jsonb CHECK (jsonb_typeof(late) = 'object'),
  -- What it wrote, and what puts it back, both as change_task_template_run takes them.
  applied jsonb NOT NULL CHECK (jsonb_typeof(applied) = 'object'),
  undo jsonb NOT NULL CHECK (jsonb_typeof(undo) = 'object'),
  undoes uuid UNIQUE REFERENCES pm.task_template_run_changes(id),
  -- The project schedule change it followed. Undoing that takes this back with it.
  schedule_batch uuid REFERENCES pm.schedule_batches(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_task_template_run_changes_run ON pm.task_template_run_changes (run_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_task_template_run_changes_batch ON pm.task_template_run_changes (schedule_batch) WHERE schedule_batch IS NOT NULL;
COMMENT ON TABLE pm.task_template_run_changes IS
  'Every change to work started from a template, and what takes it back. Written by the server only, never changed.';
DROP TRIGGER IF EXISTS forbid_hard_delete ON pm.task_template_run_changes;
CREATE TRIGGER forbid_hard_delete BEFORE DELETE ON pm.task_template_run_changes
  FOR EACH ROW EXECUTE FUNCTION pm.forbid_hard_delete();
DROP TRIGGER IF EXISTS forbid_truncate ON pm.task_template_run_changes;
CREATE TRIGGER forbid_truncate BEFORE TRUNCATE ON pm.task_template_run_changes
  FOR EACH STATEMENT EXECUTE FUNCTION pm.forbid_hard_delete();
ALTER TABLE pm.task_template_run_changes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON pm.task_template_run_changes FROM PUBLIC, anon, authenticated;
GRANT ALL ON pm.task_template_run_changes TO service_role;

-- Runs as they stand, in one read: each one's own row, its section, and every
-- step with its task's dates, people and whether it is there. fingerprint
-- covers everything a change is worked out from, so a change made from an
-- older read is refused. p_light is for a list of many: no fingerprint, and of
-- the template only what dates and names its steps.
CREATE OR REPLACE FUNCTION pm.template_run_states(p_runs uuid[], p_light boolean DEFAULT false)
RETURNS TABLE (run_id uuid, state jsonb)
LANGUAGE sql
STABLE
SET search_path = pg_catalog
AS $$
  WITH run AS (
    SELECT r.*, coalesce(r.initiative_id, (r.snapshot ->> 'existing_initiative_id')::uuid) AS section_id
    FROM pm.task_template_runs r WHERE r.id = ANY (p_runs)
  ), step AS (
    SELECT l.run_id, l.item_key,
      jsonb_build_object(
        'item_key', l.item_key, 'task_id', t.id, 'project_id', t.project_id, 'parent_task_id', t.parent_task_id,
        'trashed', t.deleted_at IS NOT NULL OR parent.deleted_at IS NOT NULL,
        -- Not when it went together with its parent: then it comes back with it.
        'own_trash', t.deleted_at IS NOT NULL AND t.deleted_at IS DISTINCT FROM parent.deleted_at,
        'done', t.status = 'done', 'finished_on', t.finished_on, 'due_date', left(t.due_date, 10), 'start_date', t.start_date,
        'planned_due_date', l.planned_due_date, 'planned_start_date', l.planned_start_date, 'fixed_date', t.fixed_date,
        'assignee_ids', ARRAY(SELECT a.member_id FROM pm.task_assignees a WHERE a.task_id = t.id ORDER BY 1)
      ) AS facts,
      jsonb_build_object(
        'title', t.title, 'status', t.status, 'created_by', t.created_by, 'baseline_due', left(t.baseline_due, 10),
        'delayed', t.delayed_since IS NOT NULL AND t.status <> 'done',
        'made_skipped', t.deleted_at IS NOT DISTINCT FROM t.created_at,
        'blocked_by', ARRAY(
          SELECT d.blocked_by_task_id FROM pm.task_dependencies d JOIN pm.tasks b ON b.id = d.blocked_by_task_id
          LEFT JOIN pm.tasks bp ON bp.id = b.parent_task_id
          WHERE d.task_id = t.id AND b.deleted_at IS NULL AND bp.deleted_at IS NULL AND b.status <> 'done' ORDER BY 1)
      ) AS about
    FROM pm.task_template_run_tasks l
    JOIN pm.tasks t ON t.id = l.task_id
    LEFT JOIN pm.tasks parent ON parent.id = t.parent_task_id
    WHERE l.run_id = ANY (p_runs) AND l.left_at IS NULL
  ), steps AS (
    SELECT step.run_id, jsonb_agg(facts || about ORDER BY item_key) AS shown, jsonb_agg(facts ORDER BY item_key) AS facts FROM step GROUP BY step.run_id
  )
  SELECT run.id, jsonb_build_object(
    'run', CASE WHEN p_light THEN
      to_jsonb(run) - ARRAY['section_id', 'request_key', 'snapshot', 'field_values', 'task_ids']
        || jsonb_build_object('snapshot', (run.snapshot - ARRAY['items', 'draft', 'guidance', 'fields']) || jsonb_build_object('items', (
          SELECT coalesce(jsonb_agg((item.value - ARRAY['description', 'tags', 'priority', 'subtasks']) || jsonb_build_object('subtasks', (
              SELECT coalesce(jsonb_agg(sub.value - ARRAY['description', 'tags', 'priority'] ORDER BY sub.n), '[]'::jsonb)
              FROM jsonb_array_elements(CASE WHEN jsonb_typeof(item.value -> 'subtasks') = 'array' THEN item.value -> 'subtasks' ELSE '[]'::jsonb END) WITH ORDINALITY AS sub(value, n))) ORDER BY item.n), '[]'::jsonb)
          FROM jsonb_array_elements(CASE WHEN jsonb_typeof(run.snapshot -> 'items') = 'array' THEN run.snapshot -> 'items' ELSE '[]'::jsonb END) WITH ORDINALITY AS item(value, n))))
      ELSE to_jsonb(run) - ARRAY['section_id', 'request_key'] END,
    'section', CASE WHEN section.id IS NOT NULL THEN to_jsonb(section) END,
    'steps', coalesce(steps.shown, '[]'::jsonb),
    'fingerprint', CASE WHEN NOT p_light THEN md5(jsonb_build_array(
      run.key_dates, run.inputs, run.role_members, run.snapshot -> 'items', run.project_id,
      CASE WHEN section.id IS NOT NULL THEN jsonb_build_array(section.id, section.start_date, section.target_date, section.owner_member_id, section.owner_group_id, section.deleted_at IS NULL) END,
      steps.facts)::text) END)
  FROM run
  LEFT JOIN pm.initiatives section ON section.id = run.section_id
  LEFT JOIN steps ON steps.run_id = run.id;
$$;
REVOKE ALL ON FUNCTION pm.template_run_states(uuid[], boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION pm.template_run_states(uuid[], boolean) TO service_role;

-- One of them. Null: no such run.
CREATE OR REPLACE FUNCTION pm.template_run_state(p_run uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SET search_path = pg_catalog
AS $$
  SELECT s.state FROM pm.template_run_states(ARRAY[p_run]) s;
$$;
REVOKE ALL ON FUNCTION pm.template_run_state(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION pm.template_run_state(uuid) TO service_role;

-- The runs someone can list. p_projects: the ones they can open (null: all).
-- p_member: only with a step of theirs (null: any). open: a step is still to
-- do, in a section and a project that are not finished. Nothing in Trash.
CREATE OR REPLACE FUNCTION pm.listed_template_runs(p_projects uuid[], p_member uuid)
RETURNS TABLE (id uuid, template_id uuid, group_id uuid, created_at timestamptz, open boolean)
LANGUAGE sql
STABLE
SET search_path = pg_catalog
AS $$
  SELECT r.id, r.template_id, template.group_id, r.created_at,
    coalesce(section.status, '') <> 'done' AND project.archived_at IS NULL AND project.status <> 'completed' AND EXISTS (
      SELECT 1 FROM pm.task_template_run_tasks l
      JOIN pm.tasks t ON t.id = l.task_id
      LEFT JOIN pm.tasks parent ON parent.id = t.parent_task_id
      WHERE l.run_id = r.id AND l.left_at IS NULL AND t.project_id = r.project_id AND t.status <> 'done' AND t.deleted_at IS NULL AND parent.deleted_at IS NULL)
  FROM pm.task_template_runs r
  JOIN pm.projects project ON project.id = r.project_id AND project.deleted_at IS NULL
  JOIN pm.task_templates template ON template.id = r.template_id
  LEFT JOIN pm.initiatives section ON section.id = coalesce(r.initiative_id, (r.snapshot ->> 'existing_initiative_id')::uuid)
  WHERE (p_projects IS NULL OR r.project_id = ANY (p_projects))
    AND section.deleted_at IS NULL
    AND (p_member IS NULL OR EXISTS (
      SELECT 1 FROM pm.task_template_run_tasks l JOIN pm.tasks t ON t.id = l.task_id
      WHERE l.run_id = r.id AND l.left_at IS NULL AND (t.created_by = p_member OR EXISTS (SELECT 1 FROM pm.task_assignees a WHERE a.task_id = t.id AND a.member_id = p_member))));
$$;
REVOKE ALL ON FUNCTION pm.listed_template_runs(uuid[], uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION pm.listed_template_runs(uuid[], uuid) TO service_role;

-- A page of them, newest first: { total, ids }.
CREATE OR REPLACE FUNCTION pm.find_template_runs(p_projects uuid[], p_member uuid, p_template uuid, p_group uuid, p_open boolean, p_limit integer, p_offset integer)
RETURNS jsonb
LANGUAGE sql
STABLE
SET search_path = pg_catalog
AS $$
  WITH wanted AS (
    SELECT r.id, r.created_at FROM pm.listed_template_runs(p_projects, p_member) r
    WHERE r.open = p_open AND (p_template IS NULL OR r.template_id = p_template) AND (p_group IS NULL OR r.group_id = p_group)
  )
  SELECT jsonb_build_object('total', (SELECT count(*) FROM wanted), 'ids', (
    SELECT coalesce(jsonb_agg(page.id ORDER BY page.created_at DESC, page.id), '[]'::jsonb)
    FROM (SELECT id, created_at FROM wanted ORDER BY created_at DESC, id LIMIT p_limit OFFSET p_offset) page));
$$;
REVOKE ALL ON FUNCTION pm.find_template_runs(uuid[], uuid, uuid, uuid, boolean, integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION pm.find_template_runs(uuid[], uuid, uuid, uuid, boolean, integer, integer) TO service_role;

-- How much unfinished work each group has: { group id: count }.
CREATE OR REPLACE FUNCTION pm.count_group_runs(p_projects uuid[], p_member uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SET search_path = pg_catalog
AS $$
  SELECT coalesce(jsonb_object_agg(g.group_id, g.n), '{}'::jsonb)
  FROM (SELECT r.group_id, count(*) AS n FROM pm.listed_template_runs(p_projects, p_member) r WHERE r.open AND r.group_id IS NOT NULL GROUP BY r.group_id) g;
$$;
REVOKE ALL ON FUNCTION pm.count_group_runs(uuid[], uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION pm.count_group_runs(uuid[], uuid) TO service_role;

-- As before, and one line of activity for a change to a run, seen only by people who read every task there.
CREATE OR REPLACE FUNCTION pm.can_read_activity(
  p_entity_type text,
  p_entity_id text,
  p_project_id uuid,
  p_actor uuid,
  p_metadata jsonb
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pm
AS $$
  SELECT CASE
    WHEN p_project_id IS NOT NULL AND NOT pm.project_is_live(p_project_id) THEN false
    WHEN p_actor = pm.current_team_member_id() THEN true
    WHEN p_entity_type = 'reminder' AND p_project_id IS NULL THEN false
    WHEN pm.has_permission('audit.read') THEN true
    -- A change to work started from a template names steps the reader may not have.
    WHEN p_metadata ->> 'run_id' IS NOT NULL AND p_metadata ->> 'change_id' IS NOT NULL THEN
      p_project_id IS NOT NULL AND pm.has_permission('tasks.read')
      AND (pm.has_permission('projects.read_all') OR (pm.has_permission('projects.read') AND pm.can_access_project(p_project_id)))
    WHEN p_project_id IS NULL THEN CASE
      WHEN p_entity_type = 'contact' THEN pm.has_permission('contacts.read_all')
      WHEN p_metadata ? 'lead_id' THEN pm.can_access_lead((p_metadata ->> 'lead_id')::uuid)
      ELSE false
    END
    WHEN NOT (pm.has_permission('projects.read_all')
      OR (pm.has_permission('projects.read') AND pm.can_access_project(p_project_id))) THEN false
    ELSE CASE
      WHEN p_entity_type IN ('task', 'subtask', 'comment') THEN
        pm.has_permission('tasks.read')
        OR coalesce(pm.can_access_task((p_metadata ->> 'task_id')::uuid), false)
      WHEN p_entity_type = 'time_entry' THEN pm.has_permission('time.read_all')
      WHEN p_entity_type IN ('invoice', 'payment', 'hourly_rate', 'retainer', 'retainer_amount') THEN pm.has_permission('invoices.read')
      WHEN p_entity_type = 'credential' THEN pm.has_permission('credentials.manage')
      WHEN p_entity_type = 'file' THEN pm.has_permission('files.read')
      WHEN p_entity_type IN ('portal_update', 'portal_update_attachment') THEN pm.has_permission('portal.read')
      WHEN p_entity_type = 'communication' THEN pm.has_permission('communications.read')
      WHEN p_entity_type = 'contact' THEN pm.has_permission('contacts.read') OR pm.has_permission('contacts.read_all')
      WHEN p_entity_type = 'initiative_entry' THEN
        pm.has_permission('initiatives.read')
        AND coalesce(pm.current_team_member_role(), '') <> 'guest'
      ELSE true
    END
  END
$$;

CREATE OR REPLACE FUNCTION pm.log_trash_activity()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pm
AS $$
DECLARE
  rec jsonb := to_jsonb(NEW);
  v_entity text := pm.activity_entity_type(TG_TABLE_NAME);
  v_project uuid;
  v_label text;
  v_meta jsonb := jsonb_build_object('record_type', TG_TABLE_NAME);
  v_restored boolean := NEW.deleted_at IS NULL;
  v_currency text;
BEGIN
  -- Skipping a step, or putting one back: the change to the run says it, once.
  IF nullif(current_setting('pm.template_change', true), '') IS NOT NULL THEN
    RETURN NULL;
  END IF;
  v_label := coalesce(
    nullif(rec ->> 'title', ''), nullif(rec ->> 'name', ''), nullif(rec ->> 'label', ''),
    nullif(rec ->> 'invoice_number', ''), nullif(rec ->> 'field_key', ''),
    nullif(left(rec ->> 'text', 80), ''), nullif(left(rec ->> 'description', 80), ''));

  IF TG_TABLE_NAME = 'projects' THEN
    v_project := NEW.id;
  ELSIF rec ? 'project_id' THEN
    v_project := nullif(rec ->> 'project_id', '')::uuid;
  END IF;

  IF rec ? 'task_id' THEN
    v_meta := v_meta || jsonb_build_object('task_id', rec ->> 'task_id');
    IF v_project IS NULL THEN
      SELECT project_id INTO v_project FROM pm.tasks WHERE id = (rec ->> 'task_id')::uuid;
    END IF;
  END IF;
  IF TG_TABLE_NAME = 'tasks' THEN
    v_meta := v_meta || jsonb_build_object('task_id', NEW.id);
  END IF;
  IF rec ? 'invoice_id' AND v_project IS NULL THEN
    SELECT project_id, invoice_number, currency INTO v_project, v_label, v_currency
    FROM pm.project_invoices WHERE id = (rec ->> 'invoice_id')::uuid;
    v_label := pm.format_money((rec ->> 'amount')::numeric, v_currency, true) || ' on ' || coalesce(v_label, 'an invoice');
  END IF;
  IF rec ? 'update_id' AND v_project IS NULL THEN
    SELECT project_id INTO v_project FROM pm.portal_updates WHERE id = (rec ->> 'update_id')::uuid;
  END IF;
  IF rec ? 'retainer_id' AND v_project IS NULL THEN
    SELECT project_id INTO v_project FROM pm.project_retainers WHERE id = (rec ->> 'retainer_id')::uuid;
  END IF;
  IF TG_TABLE_NAME = 'entity_files' THEN
    IF rec ->> 'entity_type' = 'project' THEN
      v_project := (rec ->> 'entity_id')::uuid;
    ELSIF rec ->> 'entity_type' = 'task' THEN
      SELECT project_id INTO v_project FROM pm.tasks WHERE id = (rec ->> 'entity_id')::uuid;
      v_meta := v_meta || jsonb_build_object('task_id', rec ->> 'entity_id');
    ELSIF rec ->> 'entity_type' = 'lead' THEN
      v_meta := v_meta || jsonb_build_object('lead_id', rec ->> 'entity_id');
    END IF;
  END IF;
  IF TG_TABLE_NAME = 'leads' THEN
    v_meta := v_meta || jsonb_build_object('lead_id', NEW.id);
  ELSIF rec ? 'lead_id' THEN
    v_meta := v_meta || jsonb_build_object('lead_id', rec ->> 'lead_id');
  END IF;
  IF TG_TABLE_NAME = 'project_time_entries' THEN
    v_label := pm.activity_hours_label(pm.time_entry_worked_hours(NEW.segments, NEW.start_time, NEW.end_time))
      || ' from ' || pm.activity_member_name(NEW.member_id);
  END IF;

  PERFORM pm.log_team_activity(
    CASE WHEN v_restored THEN 'record.restored' ELSE 'record.trashed' END,
    v_entity, NEW.id::text, v_project,
    format('%s %s%s%s',
      CASE WHEN v_restored THEN 'Restored' ELSE 'Moved' END,
      pm.activity_entity_noun(v_entity),
      CASE WHEN v_label IS NULL THEN '' ELSE format(' "%s"', v_label) END,
      CASE WHEN v_restored THEN '' ELSE ' to Trash' END),
    v_meta);
  RETURN NULL;
END;
$$;

-- Whether a project is still exactly as this person's schedule change left it, so its Undo would be taken.
CREATE OR REPLACE FUNCTION pm.schedule_unchanged(p_project uuid, p_actor uuid, p_batch uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path = pg_catalog
AS $$
  SELECT EXISTS (SELECT 1 FROM pm.schedule_batches b WHERE b.id = p_batch AND b.project_id = p_project AND b.actor_id = p_actor
    AND b.saved_hash = encode(sha256(convert_to(pm.schedule_snapshot(p_project)::text, 'UTF8')), 'hex'));
$$;
REVOKE ALL ON FUNCTION pm.schedule_unchanged(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION pm.schedule_unchanged(uuid, uuid, uuid) TO service_role;
GRANT UPDATE ON pm.schedule_batches TO service_role;

-- Writes one change to a run, all of it or none: the one way a run that has
-- started changes. The server works out p_ops from template_run_state and
-- sends the fingerprint it read, so two people changing a run at once never
-- mix: the second is refused (run_changed) and works it out again.
--   p_ops      { tasks: [{ task_id, due_date, start_date, finished_on, planned_due_date, planned_start_date }] (only what changes),
--                trash: [task_id], restore: [task_id], attach: [{ task_id, item_key }], detach: [task_id] (an attach taken back), link: [[task_id, blocked_by_task_id]],
--                assign: [{ task_id, add: [member_id], remove: [member_id] }],
--                run: { key_dates, inputs, role_members, items, start_date }, section: { start_date, target_date } }
--   p_change   { via, kind, summary, note, finish_from, finish_to, late, undo, undoes, event,
--                schedule_batch: the project schedule change this follows, or takes back with it,
--                delay: why it is late, as record_task_delay takes it, notices: [{ member_id, title, message, category }] }
CREATE OR REPLACE FUNCTION pm.change_task_template_run(p_run uuid, p_fingerprint text, p_actor uuid, p_ops jsonb, p_change jsonb)
RETURNS uuid
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE
  v_run pm.task_template_runs%ROWTYPE;
  v_id uuid := gen_random_uuid();
  v_wanted integer;
  v_count integer;
  v_link text;
  v_section uuid;
  v_notice jsonb;
  v_batch uuid := nullif(p_change ->> 'schedule_batch', '')::uuid;
  v_follows boolean := false;
BEGIN
  SELECT * INTO v_run FROM pm.task_template_runs WHERE id = p_run FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'run_not_found' USING ERRCODE = 'P0002';
  END IF;
  v_section := coalesce(v_run.initiative_id, (v_run.snapshot ->> 'existing_initiative_id')::uuid);
  PERFORM 1 FROM pm.initiatives WHERE id = v_section FOR UPDATE;
  PERFORM 1 FROM pm.tasks WHERE id IN (SELECT task_id FROM pm.task_template_run_tasks WHERE run_id = p_run) ORDER BY id FOR UPDATE;
  IF pm.template_run_state(p_run) ->> 'fingerprint' IS DISTINCT FROM p_fingerprint THEN
    RAISE EXCEPTION 'run_changed' USING ERRCODE = '40001';
  END IF;

  -- Still exactly as that schedule change left it: this becomes part of what its Undo expects to find.
  -- Anything else changed since, and its Undo stays refused.
  v_follows := v_batch IS NOT NULL AND pm.schedule_unchanged(v_run.project_id, p_actor, v_batch);

  PERFORM set_config('pm.schedule_batch', v_id::text, true);
  PERFORM set_config('pm.schedule_actor', coalesce(p_actor::text, ''), true);
  PERFORM set_config('pm.schedule_reason', '', true);
  PERFORM set_config('pm.template_change', v_id::text, true);

  -- A task added by hand that now follows one of the steps. It must be in the run's project and in no other run.
  INSERT INTO pm.task_template_run_tasks (run_id, task_id, item_key, planned_due_date, planned_start_date)
  SELECT p_run, t.id, a.item_key, left(t.due_date, 10)::date, t.start_date
  FROM jsonb_to_recordset(coalesce(p_ops -> 'attach', '[]'::jsonb)) AS a(task_id uuid, item_key text)
  JOIN pm.tasks t ON t.id = a.task_id AND t.project_id = v_run.project_id AND t.deleted_at IS NULL
    AND (t.template_run_id IS NULL OR t.template_run_id = p_run)
  ON CONFLICT (run_id, task_id) DO UPDATE SET left_at = NULL, planned_due_date = excluded.planned_due_date, planned_start_date = excluded.planned_start_date
    WHERE pm.task_template_run_tasks.left_at IS NOT NULL;
  UPDATE pm.tasks t SET template_run_id = p_run
  FROM jsonb_to_recordset(coalesce(p_ops -> 'attach', '[]'::jsonb)) AS a(task_id uuid, item_key text)
  WHERE t.id = a.task_id AND t.project_id = v_run.project_id AND t.template_run_id IS NULL;

  -- Back from Trash: a step before its subtasks.
  UPDATE pm.tasks SET deleted_at = NULL, deleted_by = NULL
  WHERE deleted_at IS NOT NULL AND parent_task_id IS NULL AND id IN (SELECT x::uuid FROM jsonb_array_elements_text(coalesce(p_ops -> 'restore', '[]'::jsonb)) x);
  UPDATE pm.tasks SET deleted_at = NULL, deleted_by = NULL
  WHERE deleted_at IS NOT NULL AND id IN (SELECT x::uuid FROM jsonb_array_elements_text(coalesce(p_ops -> 'restore', '[]'::jsonb)) x);

  v_wanted := jsonb_array_length(coalesce(p_ops -> 'tasks', '[]'::jsonb));
  IF v_wanted > 0 THEN
    WITH wanted AS (
      SELECT (m.value ->> 'task_id')::uuid AS id, m.value AS v FROM jsonb_array_elements(p_ops -> 'tasks') m
    ), planned AS (
      UPDATE pm.task_template_run_tasks l
      SET planned_due_date = CASE WHEN w.v ? 'planned_due_date' THEN (w.v ->> 'planned_due_date')::date ELSE l.planned_due_date END,
        planned_start_date = CASE WHEN w.v ? 'planned_start_date' THEN (w.v ->> 'planned_start_date')::date ELSE l.planned_start_date END
      FROM wanted w WHERE l.run_id = p_run AND l.task_id = w.id
    )
    UPDATE pm.tasks t
    SET due_date = CASE WHEN w.v ? 'due_date' THEN w.v ->> 'due_date' ELSE t.due_date END,
      start_date = CASE WHEN w.v ? 'start_date' THEN (w.v ->> 'start_date')::date ELSE t.start_date END,
      finished_on = CASE WHEN w.v ? 'finished_on' THEN (w.v ->> 'finished_on')::date ELSE t.finished_on END
    FROM wanted w
    WHERE t.id = w.id AND t.project_id = v_run.project_id
      AND EXISTS (SELECT 1 FROM pm.task_template_run_tasks l WHERE l.run_id = p_run AND l.task_id = t.id);
    GET DIAGNOSTICS v_count = ROW_COUNT;
    IF v_count <> v_wanted THEN
      RAISE EXCEPTION 'run_changed' USING ERRCODE = '40001';
    END IF;
  END IF;

  -- What a step left out from the start would have waited on.
  INSERT INTO pm.task_dependencies (task_id, blocked_by_task_id)
  SELECT (pair.value ->> 0)::uuid, (pair.value ->> 1)::uuid
  FROM jsonb_array_elements(coalesce(p_ops -> 'link', '[]'::jsonb)) pair
  ON CONFLICT DO NOTHING;

  DELETE FROM pm.task_assignees a
  USING jsonb_array_elements(coalesce(p_ops -> 'assign', '[]'::jsonb)) w, jsonb_array_elements_text(coalesce(w.value -> 'remove', '[]'::jsonb)) gone
  WHERE a.task_id = (w.value ->> 'task_id')::uuid AND a.member_id = gone::uuid;
  INSERT INTO pm.task_assignees (task_id, member_id)
  SELECT DISTINCT (w.value ->> 'task_id')::uuid, given::uuid
  FROM jsonb_array_elements(coalesce(p_ops -> 'assign', '[]'::jsonb)) w, jsonb_array_elements_text(coalesce(w.value -> 'add', '[]'::jsonb)) given
  ON CONFLICT (task_id, member_id) DO NOTHING;

  -- Only a task that joined by hand leaves again: its key is no step of the template's.
  UPDATE pm.task_template_run_tasks l SET left_at = now()
  WHERE l.run_id = p_run AND l.left_at IS NULL AND l.item_key LIKE 'added\_%' AND l.task_id IN (SELECT x::uuid FROM jsonb_array_elements_text(coalesce(p_ops -> 'detach', '[]'::jsonb)) x);
  UPDATE pm.tasks SET template_run_id = NULL
  WHERE template_run_id = p_run AND id IN (SELECT x::uuid FROM jsonb_array_elements_text(coalesce(p_ops -> 'detach', '[]'::jsonb)) x);

  UPDATE pm.tasks SET deleted_at = now(), deleted_by = p_actor
  WHERE deleted_at IS NULL AND id IN (SELECT x::uuid FROM jsonb_array_elements_text(coalesce(p_ops -> 'trash', '[]'::jsonb)) x);

  IF jsonb_typeof(p_ops -> 'run') = 'object' THEN
    UPDATE pm.task_template_runs r
    SET key_dates = coalesce(p_ops -> 'run' -> 'key_dates', r.key_dates),
      original_key_dates = CASE WHEN coalesce(p_ops -> 'run' -> 'key_dates', r.key_dates) IS DISTINCT FROM r.key_dates
        THEN coalesce(r.original_key_dates, r.key_dates) ELSE r.original_key_dates END,
      start_date = coalesce((p_ops -> 'run' ->> 'start_date')::date, r.start_date),
      inputs = coalesce(p_ops -> 'run' -> 'inputs', r.inputs),
      role_members = coalesce(p_ops -> 'run' -> 'role_members', r.role_members),
      snapshot = CASE WHEN p_ops -> 'run' ? 'items' THEN jsonb_set(r.snapshot, '{items}', p_ops -> 'run' -> 'items') ELSE r.snapshot END
    WHERE r.id = p_run;
  END IF;
  -- Only a section the run made follows it.
  IF jsonb_typeof(p_ops -> 'section') = 'object' AND v_run.initiative_id IS NOT NULL THEN
    UPDATE pm.initiatives i
    SET start_date = CASE WHEN p_ops -> 'section' ? 'start_date' THEN (p_ops -> 'section' ->> 'start_date')::date ELSE i.start_date END,
      target_date = CASE WHEN p_ops -> 'section' ? 'target_date' THEN (p_ops -> 'section' ->> 'target_date')::date ELSE i.target_date END
    WHERE i.id = v_run.initiative_id;
  END IF;

  INSERT INTO pm.task_template_run_changes (id, run_id, actor_id, via, kind, summary, note, finish_from, finish_to, late, applied, undo, undoes, schedule_batch)
  VALUES (v_id, p_run, p_actor, coalesce(p_change ->> 'via', 'app'), p_change ->> 'kind', p_change ->> 'summary', nullif(p_change ->> 'note', ''),
    nullif(p_change ->> 'finish_from', '')::date, nullif(p_change ->> 'finish_to', '')::date,
    CASE WHEN jsonb_typeof(p_change -> 'late') = 'object' THEN p_change -> 'late' END, p_ops, p_change -> 'undo', nullif(p_change ->> 'undoes', '')::uuid, CASE WHEN v_follows THEN v_batch END);
  IF v_follows THEN
    UPDATE pm.schedule_batches SET saved_hash = encode(sha256(convert_to(pm.schedule_snapshot(v_run.project_id)::text, 'UTF8')), 'hex') WHERE id = v_batch;
  END IF;

  -- It names steps, so only people who read every task see it (can_read_activity).
  PERFORM pm.log_team_activity('template.run_changed', CASE WHEN v_section IS NULL THEN 'project' ELSE 'initiative' END,
    coalesce(v_section, v_run.project_id)::text, v_run.project_id, p_change ->> 'summary',
    jsonb_build_object('run_id', p_run, 'change_id', v_id, 'initiative_id', v_section, 'template_id', v_run.template_id));

  IF jsonb_typeof(p_change -> 'delay') = 'object' THEN
    PERFORM pm.record_task_delay(p_actor, (p_change -> 'delay') || jsonb_build_object('run_id', p_run, 'change_id', v_id));
  END IF;

  -- A step marked late, given its date by the change this takes back: late again.
  IF nullif(p_change ->> 'undoes', '') IS NOT NULL THEN
    PERFORM set_config('pm.delay_write', 'on', true);
    UPDATE pm.tasks t SET delayed_since = d.delayed_since FROM pm.task_delays d
    WHERE d.change_id = (p_change ->> 'undoes')::uuid AND d.corrects IS NULL AND d.delayed_since IS NOT NULL
      AND t.id = d.task_id AND t.delayed_since IS NULL AND t.status <> 'done';
    PERFORM set_config('pm.delay_write', '', true);
  END IF;

  -- One notice for each person, however many of their steps changed. Agents are woken by the event feed.
  v_link := '/projects/' || v_run.project_id || CASE WHEN v_section IS NULL THEN '' ELSE '/initiatives/' || v_section END;
  FOR v_notice IN SELECT value FROM jsonb_array_elements(coalesce(p_change -> 'notices', '[]'::jsonb)) LOOP
    IF EXISTS (SELECT 1 FROM pm.team_members m WHERE m.id = (v_notice ->> 'member_id')::uuid AND m.status = 'active' AND m.role <> 'agent'
        AND m.id IS DISTINCT FROM p_actor AND m.notification_prefs -> (v_notice ->> 'category') IS DISTINCT FROM 'false'::jsonb) THEN
      PERFORM pm.upsert_notification((v_notice ->> 'member_id')::uuid, left(v_notice ->> 'title', 300), left(v_notice ->> 'message', 1000),
        v_link, 'template_run', p_run::text, v_notice ->> 'category', v_run.project_id, p_actor);
    END IF;
  END LOOP;

  IF jsonb_typeof(p_change -> 'event') = 'object' THEN
    PERFORM pm.emit_webhook_event('template.run_changed', 'template_run', p_run, ARRAY[v_run.project_id],
      ARRAY(SELECT jsonb_array_elements_text(coalesce(p_change -> 'event' -> 'member_ids', '[]'::jsonb))::uuid),
      (p_change -> 'event') - 'member_ids' || jsonb_build_object('change_id', v_id, 'project_id', v_run.project_id, 'actor_id', p_actor));
  END IF;
  PERFORM set_config('pm.schedule_batch', '', true);
  PERFORM set_config('pm.template_change', '', true);
  RETURN v_id;
END;
$$;
REVOKE ALL ON FUNCTION pm.change_task_template_run(uuid, text, uuid, jsonb, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION pm.change_task_template_run(uuid, text, uuid, jsonb, jsonb) TO service_role;

-- ==========================================================================
-- Why work is late
-- ==========================================================================

-- -- The reasons people pick from ------------------------------------------
-- The workspace's own list: named, ordered and archived by whoever manages
-- templates. Never removed, so a delay keeps the reason it was given.
CREATE TABLE IF NOT EXISTS pm.delay_reasons (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (name = btrim(name) AND length(name) BETWEEN 1 AND 80),
  sort_order integer NOT NULL DEFAULT 0,
  needs_details boolean NOT NULL DEFAULT false,
  -- The first date was wrong, nothing was held up: reported apart from days lost.
  correction boolean NOT NULL DEFAULT false,
  archived_at timestamptz,
  created_by uuid REFERENCES pm.team_members(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_delay_reasons_name ON pm.delay_reasons (lower(name)) WHERE archived_at IS NULL;
COMMENT ON TABLE pm.delay_reasons IS 'Why work is late, as this workspace says it. Archived, never removed.';
DROP TRIGGER IF EXISTS forbid_hard_delete ON pm.delay_reasons;
CREATE TRIGGER forbid_hard_delete BEFORE DELETE ON pm.delay_reasons
  FOR EACH ROW EXECUTE FUNCTION pm.forbid_hard_delete();
ALTER TABLE pm.delay_reasons ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON pm.delay_reasons FROM PUBLIC, anon, authenticated;
GRANT ALL ON pm.delay_reasons TO service_role;
-- Fixed ids: a second run brings back nothing a workspace renamed or archived.
INSERT INTO pm.delay_reasons (id, name, sort_order, needs_details, correction) VALUES
  ('de1a7000-0000-4000-8000-000000000001', 'Waiting on a supplier or vendor', 1, false, false),
  ('de1a7000-0000-4000-8000-000000000002', 'Waiting on a customer or client', 2, false, false),
  ('de1a7000-0000-4000-8000-000000000003', 'Waiting on approval or a decision', 3, false, false),
  ('de1a7000-0000-4000-8000-000000000004', 'Waiting on another team or an earlier step', 4, false, false),
  ('de1a7000-0000-4000-8000-000000000005', 'Rework or quality problem', 5, false, false),
  ('de1a7000-0000-4000-8000-000000000006', 'Test or inspection result', 6, false, false),
  ('de1a7000-0000-4000-8000-000000000007', 'Scope or requirements changed', 7, false, false),
  ('de1a7000-0000-4000-8000-000000000008', 'Shipping, freight or customs', 8, false, false),
  ('de1a7000-0000-4000-8000-000000000009', 'Parts, materials or stock', 9, false, false),
  ('de1a7000-0000-4000-8000-000000000010', 'Not enough people or time', 10, false, false),
  ('de1a7000-0000-4000-8000-000000000011', 'Budget or payment', 11, false, false),
  ('de1a7000-0000-4000-8000-000000000012', 'Legal or compliance', 12, false, false),
  ('de1a7000-0000-4000-8000-000000000013', 'Holiday or closure', 13, false, false),
  ('de1a7000-0000-4000-8000-000000000014', 'Started or ordered late', 14, false, false),
  ('de1a7000-0000-4000-8000-000000000015', 'Priority changed', 15, false, false),
  ('de1a7000-0000-4000-8000-000000000016', 'Original date was wrong', 16, false, true),
  ('de1a7000-0000-4000-8000-000000000017', 'Other', 17, true, false)
ON CONFLICT DO NOTHING;

ALTER TABLE pm.business_settings ADD COLUMN IF NOT EXISTS delay_settings jsonb CHECK (jsonb_typeof(delay_settings) = 'object');
COMMENT ON COLUMN pm.business_settings.delay_settings IS
  'How delays are asked about: { "reason_required" (false), "details_required" (false), "tell_owner_after": working days without an answer, null for never (2) }.';

-- Admins and members see why work is late. Guests, agents and API keys do not until someone gives it to them.
INSERT INTO pm.role_permissions (role, permission_key, access_channel) VALUES
  ('admin', 'delays.view', 'app'), ('admin', 'delays.view', 'api'),
  ('member', 'delays.view', 'app'), ('member', 'delays.view', 'api')
ON CONFLICT DO NOTHING;

-- -- What was said ----------------------------------------------------------
-- One row each time someone says why. Correcting adds a row that names the
-- one it corrects; what holds is the row nothing corrects. Only the server
-- reads it, for people with View delays.
CREATE TABLE IF NOT EXISTS pm.task_delays (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- Null: the whole plan got later, not one step.
  -- Checked at commit: a task can be made with a note already on it.
  task_id uuid REFERENCES pm.tasks(id) DEFERRABLE INITIALLY DEFERRED,
  project_id uuid NOT NULL REFERENCES pm.projects(id),
  run_id uuid REFERENCES pm.task_template_runs(id),
  change_id uuid REFERENCES pm.task_template_run_changes(id),
  reason_id uuid REFERENCES pm.delay_reasons(id),
  -- Who it waits on: a member, a role of the run, or anyone else by name. It never changes who has the task.
  waiting_member_id uuid REFERENCES pm.team_members(id) ON DELETE SET NULL,
  waiting_role text CHECK (length(waiting_role) BETWEEN 1 AND 80),
  waiting_name text CHECK (length(waiting_name) BETWEEN 1 AND 120),
  details text CHECK (length(details) BETWEEN 1 AND 1000),
  -- Its own dates. to is null while nobody knows; days are working days.
  due_from date,
  due_to date,
  days integer,
  -- The task was marked late since then when this gave it a date. Undoing the change puts that back.
  delayed_since timestamptz,
  corrects uuid UNIQUE REFERENCES pm.task_delays(id),
  actor_id uuid REFERENCES pm.team_members(id) ON DELETE SET NULL,
  via text NOT NULL DEFAULT 'app' CHECK (via IN ('app', 'api', 'mcp')),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (task_id IS NOT NULL OR change_id IS NOT NULL),
  CHECK (corrects IS NOT NULL OR reason_id IS NOT NULL OR waiting_name IS NOT NULL OR details IS NOT NULL)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_task_delays_change ON pm.task_delays (change_id) WHERE corrects IS NULL;
CREATE INDEX IF NOT EXISTS idx_task_delays_task ON pm.task_delays (task_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_task_delays_run ON pm.task_delays (run_id) WHERE run_id IS NOT NULL;
COMMENT ON TABLE pm.task_delays IS
  'Why work is late: the reason, who it waits on and the details, each time someone said so. A correction is a row of its own. Read by the server for people with View delays (delays.view).';
DROP TRIGGER IF EXISTS forbid_hard_delete ON pm.task_delays;
CREATE TRIGGER forbid_hard_delete BEFORE DELETE ON pm.task_delays
  FOR EACH ROW EXECUTE FUNCTION pm.forbid_hard_delete();
DROP TRIGGER IF EXISTS forbid_truncate ON pm.task_delays;
CREATE TRIGGER forbid_truncate BEFORE TRUNCATE ON pm.task_delays
  FOR EACH STATEMENT EXECUTE FUNCTION pm.forbid_hard_delete();
ALTER TABLE pm.task_delays ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON pm.task_delays FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON pm.task_delays TO service_role;

-- -- The note on a task ------------------------------------------------------
-- tasks.delay_note is still written (null: resolved) and never kept there,
-- where everyone who opens the task would read it: the words go to
-- task_delays. delayed_since stays, and says only that it is late.
CREATE OR REPLACE FUNCTION pm.task_plan_dates() RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog AS $$
BEGIN
  IF NEW.start_date IS NOT NULL AND NEW.due_date IS NOT NULL AND NEW.start_date > NEW.due_date::date THEN
    RAISE EXCEPTION 'The due date is before the start date.' USING ERRCODE='22023';
  END IF;
  IF TG_OP='INSERT' THEN
    NEW.baseline_start := NEW.start_date;
    NEW.baseline_due := NEW.due_date;
    NEW.delayed_since := NULL;
  ELSE
    NEW.baseline_start := coalesce(OLD.baseline_start, OLD.start_date, NEW.start_date);
    NEW.baseline_due := coalesce(OLD.baseline_due, OLD.due_date, NEW.due_date);
    -- Only a delay sets or clears it: keep_delay_note and record_task_delay.
    IF current_setting('pm.delay_write', true) IS DISTINCT FROM 'on' THEN
      NEW.delayed_since := OLD.delayed_since;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION pm.task_plan_dates() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION pm.keep_delay_note() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog AS $$
DECLARE
  v_actor uuid := coalesce(nullif(current_setting('pm.schedule_actor', true), '')::uuid, pm.activity_actor());
  v_note text := nullif(btrim(NEW.delay_note), '');
BEGIN
  NEW.delay_note := NULL;
  IF v_note IS NOT NULL THEN
    INSERT INTO pm.task_delays (task_id, project_id, details, due_from, actor_id)
    VALUES (NEW.id, NEW.project_id, left(v_note, 1000), CASE WHEN NEW.due_date ~ '^\d{4}-\d\d-\d\d' THEN left(NEW.due_date, 10)::date END, v_actor);
    IF TG_OP = 'INSERT' THEN
      NEW.delayed_since := now();
      RETURN NEW;
    END IF;
    NEW.delayed_since := coalesce(OLD.delayed_since, now());
  ELSIF TG_OP = 'INSERT' OR OLD.delayed_since IS NULL THEN
    RETURN NEW;
  ELSE
    NEW.delayed_since := NULL;
  END IF;
  INSERT INTO pm.task_schedule_events (task_id, project_id, previous_start, previous_due, start_date, due_date, kind, note, actor_id)
  VALUES (NEW.id, NEW.project_id, NEW.start_date, NEW.due_date, NEW.start_date, NEW.due_date,
    CASE WHEN v_note IS NULL THEN 'resolved' ELSE 'delay' END, left(v_note, 1000), v_actor);
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION pm.keep_delay_note() FROM PUBLIC, anon, authenticated;
-- After task_plan_dates. It runs whenever a write names delay_note, also with null over null: that resolves the delay.
DROP TRIGGER IF EXISTS task_plan_delay ON pm.tasks;
CREATE TRIGGER task_plan_delay BEFORE INSERT OR UPDATE OF delay_note ON pm.tasks
  FOR EACH ROW EXECUTE FUNCTION pm.keep_delay_note();

-- A note in a task's date history says why it is late too. Guests never read
-- one, nor does anyone without View delays; the dates themselves show without it.
DROP POLICY IF EXISTS read_task_history ON pm.task_schedule_events;
CREATE POLICY read_task_history ON pm.task_schedule_events FOR SELECT TO authenticated
  USING (
    (note IS NULL OR ((SELECT pm.has_permission('delays.view')) AND (SELECT pm.current_team_member_role()) IS DISTINCT FROM 'guest'))
    AND EXISTS (SELECT 1 FROM pm.tasks t WHERE t.id = task_id AND t.project_id = task_schedule_events.project_id AND t.deleted_at IS NULL)
  );

-- Notes from before move the same way. Nobody edited those tasks, so their
-- updated_at, activity and webhooks stay as they are.
DO $do$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pm.tasks WHERE delay_note IS NOT NULL) THEN
    RETURN;
  END IF;
  INSERT INTO pm.task_delays (task_id, project_id, details, due_from, actor_id, created_at)
  SELECT t.id, t.project_id, t.delay_note, CASE WHEN t.due_date ~ '^\d{4}-\d\d-\d\d' THEN left(t.due_date, 10)::date END,
    (SELECT e.actor_id FROM pm.task_schedule_events e WHERE e.task_id = t.id AND e.kind = 'delay' ORDER BY e.recorded_at DESC LIMIT 1),
    coalesce(t.delayed_since, now())
  FROM pm.tasks t WHERE t.delay_note IS NOT NULL;
  SET CONSTRAINTS ALL IMMEDIATE;
  ALTER TABLE pm.tasks DISABLE TRIGGER USER;
  UPDATE pm.tasks SET delay_note = NULL WHERE delay_note IS NOT NULL;
  ALTER TABLE pm.tasks ENABLE TRIGGER USER;
END;
$do$;

-- -- Saying why ---------------------------------------------------------------
-- The one way the server writes a delay. p_delay:
--   { task_id, run_id, change_id, reason_id, waiting_member_id, waiting_role, waiting_name, details, days, due_from, due_to, via,
--     corrects: the delay it puts right (only what was said changes; its task, change and dates stay),
--     new_due: also move this task's own due date, which must still be due_from }
-- A delay with no new date leaves the task marked late; one with a date answers it.
CREATE OR REPLACE FUNCTION pm.record_task_delay(p_actor uuid, p_delay jsonb)
RETURNS uuid
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE
  v_id uuid := gen_random_uuid();
  v_old pm.task_delays%ROWTYPE;
  v_task pm.tasks%ROWTYPE;
  v_row pm.task_delays%ROWTYPE;
  v_project uuid;
BEGIN
  v_row := jsonb_populate_record(NULL::pm.task_delays, p_delay);
  IF v_row.corrects IS NOT NULL THEN
    -- Two people putting the same one right: corrects is unique, so the second is refused.
    SELECT * INTO v_old FROM pm.task_delays WHERE id = v_row.corrects;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'delay_not_found' USING ERRCODE = 'P0002';
    END IF;
    v_row.task_id := v_old.task_id; v_row.run_id := v_old.run_id; v_row.change_id := v_old.change_id;
    v_row.days := v_old.days; v_row.due_from := v_old.due_from; v_row.due_to := v_old.due_to;
    v_project := v_old.project_id;
  END IF;
  IF v_row.task_id IS NOT NULL THEN
    SELECT * INTO v_task FROM pm.tasks WHERE id = v_row.task_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'task_not_found' USING ERRCODE = 'P0002';
    END IF;
    v_project := coalesce(v_project, v_task.project_id);
  ELSE
    v_project := coalesce(v_project, (SELECT r.project_id FROM pm.task_template_runs r WHERE r.id = v_row.run_id));
  END IF;

  INSERT INTO pm.task_delays (id, task_id, project_id, run_id, change_id, reason_id, waiting_member_id, waiting_role, waiting_name, details, due_from, due_to, days, delayed_since, corrects, actor_id, via)
  VALUES (v_id, v_row.task_id, v_project, v_row.run_id, v_row.change_id, v_row.reason_id, v_row.waiting_member_id, v_row.waiting_role, v_row.waiting_name, v_row.details,
    v_row.due_from, v_row.due_to, v_row.days, v_task.delayed_since, v_row.corrects, p_actor, coalesce(v_row.via, 'app'));

  IF v_row.corrects IS NULL AND v_row.task_id IS NOT NULL THEN
    PERFORM set_config('pm.delay_write', 'on', true);
    IF p_delay ? 'new_due' THEN
      IF left(v_task.due_date, 10) IS DISTINCT FROM p_delay ->> 'due_from' OR v_task.status = 'done' OR v_task.deleted_at IS NOT NULL THEN
        RAISE EXCEPTION 'task_changed' USING ERRCODE = '40001';
      END IF;
      -- Its line in the date history finds the reason by this.
      PERFORM set_config('pm.schedule_batch', v_id::text, true);
      PERFORM set_config('pm.schedule_actor', coalesce(p_actor::text, ''), true);
      PERFORM set_config('pm.schedule_reason', '', true);
      UPDATE pm.tasks SET due_date = p_delay ->> 'new_due', delayed_since = NULL WHERE id = v_task.id;
      PERFORM set_config('pm.schedule_batch', '', true);
    ELSIF v_row.due_to IS NOT NULL THEN
      UPDATE pm.tasks SET delayed_since = NULL WHERE id = v_task.id AND delayed_since IS NOT NULL;
    ELSE
      UPDATE pm.tasks SET delayed_since = now() WHERE id = v_task.id AND delayed_since IS NULL AND status <> 'done';
      INSERT INTO pm.task_schedule_events (task_id, project_id, previous_start, previous_due, start_date, due_date, kind, batch_id, actor_id)
      VALUES (v_task.id, v_task.project_id, v_task.start_date, v_task.due_date, v_task.start_date, v_task.due_date, 'delay', v_id, p_actor);
    END IF;
    PERFORM set_config('pm.delay_write', '', true);
  END IF;

  -- What was said stays out of it: whoever may know reads the delay by its id.
  PERFORM pm.emit_webhook_event('task.delay_recorded', 'task_delay', v_id, ARRAY[v_project],
    ARRAY(SELECT a.member_id FROM pm.task_assignees a WHERE a.task_id = v_row.task_id),
    jsonb_build_object('delay_id', v_id, 'task_id', v_row.task_id, 'run_id', v_row.run_id, 'change_id', v_row.change_id, 'project_id', v_project,
      'days', v_row.days, 'due_from', v_row.due_from, 'due_to', v_row.due_to, 'corrects', v_row.corrects, 'actor_id', p_actor));
  RETURN v_id;
END;
$$;
REVOKE ALL ON FUNCTION pm.record_task_delay(uuid, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION pm.record_task_delay(uuid, jsonb) TO service_role;

-- Delays across tasks, newest first, each once as it stands now: { total, ids }.
-- p_filter: task_id, run_id, template_id, group_id, reason_id, member_id (who
-- it waits on), from and to (the day it was said, in the workspace's time).
-- Left out: one whose change was undone, and work in Trash.
CREATE OR REPLACE FUNCTION pm.find_task_delays(p_projects uuid[], p_filter jsonb, p_limit integer, p_offset integer)
RETURNS jsonb
LANGUAGE sql
STABLE
SET search_path = pg_catalog
AS $$
  WITH wanted AS (
    SELECT d.id, d.created_at
    FROM pm.task_delays d
    JOIN pm.projects project ON project.id = d.project_id AND project.deleted_at IS NULL
    LEFT JOIN pm.tasks t ON t.id = d.task_id
    LEFT JOIN pm.task_template_runs r ON r.id = d.run_id
    LEFT JOIN pm.initiatives section ON section.id = coalesce(r.initiative_id, (r.snapshot ->> 'existing_initiative_id')::uuid)
    LEFT JOIN pm.task_templates template ON template.id = r.template_id
    WHERE (p_projects IS NULL OR d.project_id = ANY (p_projects))
      -- The task is still in the project it was said in, which is the one its reader can open.
      AND (d.task_id IS NULL OR (t.project_id = d.project_id AND pm.task_is_live(t.id)))
      AND section.deleted_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM pm.task_delays later WHERE later.corrects = d.id)
      AND NOT EXISTS (SELECT 1 FROM pm.task_template_run_changes u WHERE u.undoes = d.change_id)
      AND (p_filter ->> 'task_id' IS NULL OR d.task_id = (p_filter ->> 'task_id')::uuid)
      AND (p_filter ->> 'run_id' IS NULL OR d.run_id = (p_filter ->> 'run_id')::uuid)
      AND (p_filter ->> 'template_id' IS NULL OR r.template_id = (p_filter ->> 'template_id')::uuid)
      AND (p_filter ->> 'group_id' IS NULL OR template.group_id = (p_filter ->> 'group_id')::uuid)
      AND (p_filter ->> 'reason_id' IS NULL OR d.reason_id = (p_filter ->> 'reason_id')::uuid)
      AND (p_filter ->> 'member_id' IS NULL OR d.waiting_member_id = (p_filter ->> 'member_id')::uuid)
      AND (p_filter ->> 'from' IS NULL OR (d.created_at AT TIME ZONE pm.workspace_timezone())::date >= (p_filter ->> 'from')::date)
      AND (p_filter ->> 'to' IS NULL OR (d.created_at AT TIME ZONE pm.workspace_timezone())::date <= (p_filter ->> 'to')::date)
  )
  SELECT jsonb_build_object('total', (SELECT count(*) FROM wanted), 'ids', (
    SELECT coalesce(jsonb_agg(page.id ORDER BY page.created_at DESC, page.id), '[]'::jsonb)
    FROM (SELECT id, created_at FROM wanted ORDER BY created_at DESC, id LIMIT p_limit OFFSET p_offset) page));
$$;
REVOKE ALL ON FUNCTION pm.find_task_delays(uuid[], jsonb, integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION pm.find_task_delays(uuid[], jsonb, integer, integer) TO service_role;

-- -- Asking for a new date ---------------------------------------------------
-- A step of started work that passes its due date: whoever has it is asked
-- once for a new date (one notice, however many steps), and when nobody
-- answers in time the work's owner is told once.
SELECT set_config('pm.first_overdue_prompts', (to_regclass('pm.overdue_prompts') IS NULL)::text, false);
CREATE TABLE IF NOT EXISTS pm.overdue_prompts (
  task_id uuid NOT NULL REFERENCES pm.tasks(id) ON DELETE CASCADE,
  -- The date it missed: a new one is a new question.
  due_date date NOT NULL,
  asked_on date NOT NULL,
  told_owner_on date,
  -- It was late before anyone could be asked (an update, work started quietly), so nobody was.
  quiet boolean NOT NULL DEFAULT false,
  PRIMARY KEY (task_id, due_date)
);
COMMENT ON TABLE pm.overdue_prompts IS 'Which late steps someone was asked about, so nobody is asked twice.';
ALTER TABLE pm.overdue_prompts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON pm.overdue_prompts FROM PUBLIC, anon, authenticated;
GRANT ALL ON pm.overdue_prompts TO service_role;

-- Steps of started work past their due date with no word on why, and who answers for each.
CREATE OR REPLACE FUNCTION pm.late_template_steps(p_today date)
RETURNS TABLE (task_id uuid, title text, due_date date, project_id uuid, owner_id uuid, run_name text)
LANGUAGE sql
STABLE
SET search_path = pg_catalog
AS $$
  SELECT t.id, t.title, left(t.due_date, 10)::date, t.project_id, CASE WHEN r.initiative_id IS NULL THEN r.run_by ELSE coalesce(section.owner_member_id, r.run_by) END,
    coalesce(section.name, r.snapshot ->> 'name', 'Template')
  FROM pm.tasks t
  JOIN pm.task_template_runs r ON r.id = t.template_run_id AND r.project_id = t.project_id
  JOIN pm.projects project ON project.id = t.project_id AND project.deleted_at IS NULL AND project.archived_at IS NULL AND coalesce(project.status, 'active') = 'active'
  LEFT JOIN pm.initiatives section ON section.id = t.initiative_id
  WHERE t.status <> 'done' AND t.deleted_at IS NULL AND t.delayed_since IS NULL
    AND t.due_date ~ '^\d{4}-\d\d-\d\d' AND left(t.due_date, 10) < p_today::text
    AND (t.parent_task_id IS NULL OR pm.task_is_live(t.parent_task_id))
    AND (section.id IS NULL OR (section.deleted_at IS NULL AND section.status IN ('planned', 'active')));
$$;
REVOKE ALL ON FUNCTION pm.late_template_steps(date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION pm.late_template_steps(date) TO service_role;

-- Whether a day is worked: the workspace's calendar, else Monday to Friday. Weekdays count from Sunday, 0.
CREATE OR REPLACE FUNCTION pm.is_working_day(p_day date, p_calendar jsonb)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
SET search_path = pg_catalog
AS $$
  SELECT CASE WHEN jsonb_array_length(coalesce(p_calendar -> 'weekdays', '[]'::jsonb)) = 0 THEN extract(dow FROM p_day) BETWEEN 1 AND 5
    ELSE p_calendar -> 'weekdays' @> to_jsonb(extract(dow FROM p_day)::integer) END
    AND NOT coalesce(p_calendar -> 'holidays', '[]'::jsonb) ? p_day::text;
$$;
REVOKE ALL ON FUNCTION pm.is_working_day(date, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION pm.is_working_day(date, jsonb) TO service_role;

CREATE OR REPLACE FUNCTION pm.ask_about_late_steps(p_now timestamptz DEFAULT now())
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pm
AS $$
DECLARE
  v_zone text := pm.workspace_timezone();
  v_today date := (p_now AT TIME ZONE v_zone)::date;
  v_calendar jsonb;
  v_settings jsonb;
  v_wait integer;
  v_told_to date := v_today;
  v_person record;
  v_sent integer := 0;
  v_pass text;
  v_asked boolean;
BEGIN
  SELECT b.working_calendar, b.delay_settings INTO v_calendar, v_settings FROM pm.business_settings b LIMIT 1;
  -- Between 8 in the morning and 6 in the evening of a working day.
  IF extract(hour FROM p_now AT TIME ZONE v_zone) NOT BETWEEN 8 AND 17 OR NOT pm.is_working_day(v_today, v_calendar) THEN
    RETURN 0;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtext('pm.ask_about_late_steps'));
  v_wait := CASE WHEN v_settings ? 'tell_owner_after' THEN (v_settings ->> 'tell_owner_after')::integer ELSE 2 END;
  -- The day a question must be from to have had its working days.
  FOR v_step IN 1..coalesce(v_wait, 0) LOOP
    v_told_to := v_told_to - 1;
    WHILE NOT pm.is_working_day(v_told_to, v_calendar) LOOP v_told_to := v_told_to - 1; END LOOP;
  END LOOP;

  -- One round of questions a day: what turns late after it waits for tomorrow's.
  v_asked := EXISTS (SELECT 1 FROM pm.overdue_prompts WHERE asked_on = v_today AND NOT quiet);
  CREATE TEMP TABLE IF NOT EXISTS late_step_news (pass text, person uuid, task_id uuid, title text, due_date date, project_id uuid, run_name text) ON COMMIT DROP;
  TRUNCATE late_step_news;
  -- Whoever has it; the work's owner when that is nobody, or only an agent.
  INSERT INTO late_step_news
  SELECT 'ask', person.id, s.task_id, s.title, s.due_date, s.project_id, s.run_name
  FROM pm.late_template_steps(v_today) s
  CROSS JOIN LATERAL (
    SELECT m.id FROM pm.task_assignees a JOIN pm.team_members m ON m.id = a.member_id WHERE a.task_id = s.task_id AND m.status = 'active' AND m.role <> 'agent'
    UNION
    SELECT s.owner_id WHERE NOT EXISTS (SELECT 1 FROM pm.task_assignees a JOIN pm.team_members m ON m.id = a.member_id WHERE a.task_id = s.task_id AND m.status = 'active' AND m.role <> 'agent')
  ) person
  WHERE NOT v_asked AND NOT EXISTS (SELECT 1 FROM pm.overdue_prompts o WHERE o.task_id = s.task_id AND o.due_date = s.due_date);
  IF v_wait IS NOT NULL THEN
    INSERT INTO late_step_news
    SELECT 'tell', s.owner_id, s.task_id, s.title, s.due_date, s.project_id, s.run_name
    FROM pm.late_template_steps(v_today) s
    JOIN pm.overdue_prompts o ON o.task_id = s.task_id AND o.due_date = s.due_date AND o.told_owner_on IS NULL AND NOT o.quiet AND o.asked_on <= v_told_to
    -- Not the one who was asked.
    WHERE NOT EXISTS (SELECT 1 FROM pm.task_assignees a WHERE a.task_id = s.task_id AND a.member_id = s.owner_id);
  END IF;

  -- An owner who was the one asked is not told on top of it.
  INSERT INTO pm.overdue_prompts (task_id, due_date, asked_on, told_owner_on)
  SELECT s.task_id, s.due_date, v_today, CASE WHEN EXISTS (SELECT 1 FROM late_step_news n WHERE n.pass = 'ask' AND n.task_id = s.task_id AND n.person = s.owner_id) THEN v_today END
  FROM pm.late_template_steps(v_today) s WHERE NOT v_asked ON CONFLICT DO NOTHING;
  UPDATE pm.overdue_prompts o SET told_owner_on = v_today FROM late_step_news n WHERE n.pass = 'tell' AND n.task_id = o.task_id AND n.due_date = o.due_date;

  FOREACH v_pass IN ARRAY ARRAY['ask', 'tell'] LOOP
    FOR v_person IN
      SELECT n.person, count(*)::integer AS steps, (array_agg(n.title ORDER BY n.due_date, n.title))[1] AS first, min(n.due_date) AS due,
        (array_agg(n.task_id ORDER BY n.due_date, n.title))[1] AS task_id,
        CASE WHEN count(DISTINCT n.project_id) = 1 THEN (array_agg(n.project_id))[1] END AS project_id
      FROM late_step_news n JOIN pm.team_members m ON m.id = n.person
      WHERE n.pass = v_pass AND m.status = 'active' AND m.role <> 'agent' AND m.notification_prefs -> 'task_updates' IS DISTINCT FROM 'false'::jsonb
      GROUP BY n.person
    LOOP
      PERFORM pm.upsert_notification(v_person.person,
        CASE WHEN v_pass = 'ask' THEN CASE WHEN v_person.steps = 1 THEN 'When will this be done?' ELSE v_person.steps || ' steps need a new date' END
          ELSE CASE WHEN v_person.steps = 1 THEN 'A late step has no new date' ELSE v_person.steps || ' late steps have no new date' END END,
        left(v_person.first, 200) || ' was due ' || to_char(v_person.due, 'FMMonth FMDD') || CASE WHEN v_person.steps = 1 THEN '.' ELSE ', and ' || (v_person.steps - 1) || ' more.' END,
        CASE WHEN v_person.steps = 1 OR v_pass = 'tell' THEN '/tasks/' || v_person.task_id ELSE '/my-tasks' END,
        CASE WHEN v_pass = 'ask' THEN 'late_steps' ELSE 'unanswered_steps' END, v_person.person::text, 'task_updates', v_person.project_id, NULL::uuid);
      v_sent := v_sent + 1;
    END LOOP;
  END LOOP;
  RETURN v_sent;
END;
$$;
REVOKE ALL ON FUNCTION pm.ask_about_late_steps(timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION pm.ask_about_late_steps(timestamptz) TO service_role;

-- Steps that were late before anyone was asked: they show in My tasks, and
-- nobody gets a pile of notices for the upgrade. Only when this made the table:
-- run again, it leaves steps that got late since to be asked about.
INSERT INTO pm.overdue_prompts (task_id, due_date, asked_on, quiet)
SELECT s.task_id, s.due_date, current_date, true FROM pm.late_template_steps(current_date) s
WHERE current_setting('pm.first_overdue_prompts', true) = 'true'
ON CONFLICT DO NOTHING;

-- Supabase only: skipped where pg_cron is unavailable. Re-running cron.schedule
-- updates the job in place.
DO $do$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_available_extensions WHERE name = 'pg_cron') THEN
    RAISE NOTICE 'pg_cron is not available; nobody will be asked about late steps here';
    RETURN;
  END IF;
  CREATE EXTENSION IF NOT EXISTS pg_cron;
  PERFORM cron.schedule('pm-late-steps', '7 * * * *', $job$SELECT pm.ask_about_late_steps();$job$);
END;
$do$;

-- -- Several timers at once --------------------------------------------------
-- Owners, admins and members keep timers on several projects running. Whoever
-- it is taken from has one: starting another pauses it.
INSERT INTO pm.permission_modules (permission_key, module_id) VALUES ('time.run_several', 'time')
ON CONFLICT (permission_key) DO UPDATE SET module_id = EXCLUDED.module_id;
INSERT INTO pm.role_permissions (role, permission_key, access_channel) VALUES
  ('admin', 'time.run_several', 'app'), ('member', 'time.run_several', 'app')
ON CONFLICT DO NOTHING;

-- -- What new time on a billed project starts as --------------------------------
-- Billable ('client') until someone who manages billing says otherwise. On a
-- project that bills no client new time stays 'internal', whatever this holds.
ALTER TABLE pm.projects ADD COLUMN IF NOT EXISTS default_work_type text NOT NULL DEFAULT 'client' CHECK (default_work_type IN ('client', 'internal'));
COMMENT ON COLUMN pm.projects.default_work_type IS
  'What new time starts as while the project is billed to a client: client (billable) or internal (non-billable). Read through pm.default_work_type.';

CREATE OR REPLACE FUNCTION pm.default_work_type(p_project_id uuid)
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT COALESCE((
    SELECT CASE WHEN project.bills_client AND NOT project.is_home THEN project.default_work_type ELSE 'internal' END
    FROM pm.projects project WHERE project.id = p_project_id
  ), 'internal')
$$;
REVOKE ALL ON FUNCTION pm.default_work_type(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION pm.default_work_type(uuid) TO service_role;

-- As before, and the new choice needs billing.manage too.
CREATE OR REPLACE FUNCTION pm.protect_project_billing_fields()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pm
AS $$
BEGIN
  IF auth.role() = 'service_role' OR pm.has_permission('billing.manage', 'app') THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW.hourly_rate IS NOT NULL OR NEW.budget_type IS NOT NULL OR NEW.budget_value IS NOT NULL
      OR NEW.billing_address IS NOT NULL OR NEW.billing_email IS NOT NULL OR NEW.tax_rate IS NOT NULL
      OR NEW.client_time_billing IS DISTINCT FROM 'included'
      OR NEW.bills_client OR NEW.fixed_price IS NOT NULL OR NEW.default_work_type <> 'client' THEN
      RAISE EXCEPTION 'Billing permission required';
    END IF;
  ELSIF NEW.hourly_rate IS DISTINCT FROM OLD.hourly_rate
    OR NEW.budget_type IS DISTINCT FROM OLD.budget_type
    OR NEW.budget_value IS DISTINCT FROM OLD.budget_value
    OR NEW.billing_address IS DISTINCT FROM OLD.billing_address
    OR NEW.billing_email IS DISTINCT FROM OLD.billing_email
    OR NEW.tax_rate IS DISTINCT FROM OLD.tax_rate
    OR NEW.invoice_pdf_options IS DISTINCT FROM OLD.invoice_pdf_options
    OR NEW.client_time_billing IS DISTINCT FROM OLD.client_time_billing
    OR NEW.fixed_price IS DISTINCT FROM OLD.fixed_price
    OR NEW.default_work_type IS DISTINCT FROM OLD.default_work_type
    OR (NEW.bills_client IS DISTINCT FROM OLD.bills_client
      AND COALESCE(current_setting('pm.retainer_bills_project', true), '') <> 'on') THEN
    RAISE EXCEPTION 'Billing permission required';
  END IF;

  RETURN NEW;
END;
$$;

-- -- What bills next, as the drafting job will do it ----------------------------
-- The same dates and amounts the job makes from the hours there are: limits,
-- the minimum, the last day, a backlog of several drafts, and what a limit
-- leaves for the next one. First what the job still owes for a day that passed:
-- after a resume, or a fee that started before today.
CREATE OR REPLACE FUNCTION pm.billing_forecast_internal(p_project_id uuid, p_from date, p_until date, p_plan jsonb DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pm
AS $$
DECLARE
  plan pm.project_billing_plans;
  items jsonb := '[]'::jsonb;
  r record;
  p record;
  handled record;
  inv_id uuid;
  inv_number text;
  inv_status text;
  inv_currency text;
  inv_amount numeric;
  period_status text;
  d date;
  prev date;
  pace numeric;
  so_far jsonb;
  first_hours boolean := true;
  est numeric;
  today date := pm.workspace_today();
  mode text;
  rate numeric;
  balance numeric;
  carried numeric := 0;
  first_draft jsonb;
  clock numeric;
  reached boolean;
  allowed numeric;
  stop_on date;
  listed integer := 0;
  merged jsonb := '[]'::jsonb;
  open_period record;
  drafts boolean;
  drafts_hours boolean;
  restarts boolean;
  saved_plan pm.project_billing_plans;
  owed date;
BEGIN
  -- A reader's own day may be one ahead of the workspace's: today still counts.
  IF p_from = today + 1 THEN p_from := today; END IF;
  SELECT NOT pr.is_home AND pr.status = 'active' AND pr.archived_at IS NULL AND pr.deleted_at IS NULL
           AND COALESCE((p_plan->>'bills_client')::boolean, pr.bills_client),
         COALESCE(p_plan->>'client_time_billing', pr.client_time_billing) = 'hourly',
         NOT (pr.bills_client AND pr.client_time_billing = 'hourly')
  INTO drafts, drafts_hours, restarts
  FROM pm.projects pr WHERE pr.id = p_project_id;
  drafts := COALESCE(drafts, false);
  drafts_hours := drafts AND COALESCE(drafts_hours, false);

  -- The saved plan, or the one being edited (live preview before Save).
  SELECT * INTO plan FROM pm.project_billing_plans WHERE project_id = p_project_id;
  IF p_plan IS NOT NULL THEN
    saved_plan := plan;
    plan := jsonb_populate_record(COALESCE(plan, ROW(p_project_id, 0, 'manual', '{1}', 2, NULL, NULL, 'none', NULL, 0, true, false, NULL, NULL, NULL, now(), now(), pm.workspace_currency())::pm.project_billing_plans), p_plan);
    plan.every_weeks := GREATEST(1, COALESCE(plan.every_weeks, 1));
    plan.days_of_month := COALESCE(plan.days_of_month, '{}');
    -- As saving does: another trigger, or hours billed again, starts today.
    IF plan.hours_trigger <> 'manual' AND (plan.starts_on IS NULL
      OR (plan.starts_on IS NOT DISTINCT FROM saved_plan.starts_on AND plan.hours_trigger IS DISTINCT FROM saved_plan.hours_trigger)
      OR (plan.starts_on < today AND drafts_hours AND restarts)) THEN
      plan.starts_on := today;
    END IF;
  END IF;

  -- Retainers: each period whose bill date falls in the window.
  FOR r IN SELECT * FROM pm.project_retainers WHERE project_id = p_project_id AND deleted_at IS NULL ORDER BY start_date LOOP
    FOR p IN SELECT * FROM pm.retainer_periods(r.id, p_from - 62, p_until) LOOP
      CONTINUE WHEN p.bill_date < p_from OR p.bill_date > p_until;
      -- An invoiced period shows what its line says, not today's settings.
      SELECT rp.status, i.id, i.invoice_number, i.status, i.currency,
             (SELECT (li->>'amount')::numeric FROM jsonb_array_elements(i.line_items) li WHERE li->>'id' = rp.line_item_id LIMIT 1)
      INTO period_status, inv_id, inv_number, inv_status, inv_currency, inv_amount
      FROM pm.retainer_period_record(r.id, p.period_start) rp
      LEFT JOIN pm.project_invoices i ON i.id = rp.invoice_id AND i.deleted_at IS NULL;
      IF inv_id IS NULL AND period_status IS NULL THEN
        CONTINUE WHEN NOT drafts;
        SELECT * INTO open_period FROM pm.retainer_open_periods(r.id, p.period_start, p.period_start) o WHERE o.period_key = p.period_start;
        CONTINUE WHEN NOT FOUND;
        p.bill_date := open_period.bill_date;
        p.amount := open_period.amount;
        p.prorated := open_period.prorated;
        IF open_period.skipped THEN period_status := 'skipped'; END IF;
      END IF;
      items := items || jsonb_build_object(
        'date', p.bill_date,
        'source', 'retainer',
        'currency', COALESCE(inv_currency, r.currency),
        'status', CASE
          WHEN inv_id IS NOT NULL THEN inv_status
          WHEN period_status = 'skipped' THEN 'skipped'
          WHEN r.status = 'paused' THEN 'paused'
          ELSE 'upcoming' END,
        'invoice_id', inv_id,
        'invoice_number', inv_number,
        'line', jsonb_build_object(
          'kind', 'retainer',
          'label', r.name || CASE WHEN p.prorated THEN ' (prorated)' ELSE '' END,
          'amount', COALESCE(inv_amount, p.amount),
          'estimated', false,
          'note', CASE WHEN r.end_date IS NOT NULL AND p.period_end = r.end_date THEN 'Last invoice: the retainer ends ' || to_char(r.end_date, 'Mon FMDD, YYYY') END
        )
      );
    END LOOP;
  END LOOP;

  -- Months that came due before the window and are on no invoice: the next run
  -- drafts them together, dated today.
  IF drafts AND p_from <= today THEN
    FOR p IN
      SELECT due.*, rt.currency, max(due.bill_date) OVER (PARTITION BY rt.currency) AS last_due
      FROM pm.retainer_due_periods_internal(p_project_id, today) due
      JOIN pm.project_retainers rt ON rt.id = due.retainer_id
      WHERE due.retainer_status = 'active'
      ORDER BY due.period_start, due.retainer_name
    LOOP
      CONTINUE WHEN p.bill_date >= p_from;
      items := items || jsonb_build_object('date', GREATEST(p.last_due, today), 'source', 'retainer', 'currency', p.currency, 'status', 'upcoming',
        'line', jsonb_build_object('kind', 'retainer', 'label', p.retainer_name || CASE WHEN p.prorated THEN ' (prorated)' ELSE '' END, 'amount', p.amount, 'estimated', false,
          'note', 'Due ' || to_char(p.bill_date, 'Mon FMDD, YYYY') || ', drafted within the hour'));
    END LOOP;
  END IF;

  -- Hours: the pace of approved client work over the last 90 days, per day.
  SELECT COALESCE(sum(pm.time_entry_worked_hours(e.segments, e.start_time, e.end_time) * e.hourly_rate), 0) / 90,
         sum(pm.time_entry_worked_hours(e.segments, e.start_time, e.end_time) * e.hourly_rate)
           / NULLIF(sum(pm.time_entry_worked_hours(e.segments, e.start_time, e.end_time)) FILTER (WHERE e.hourly_rate > 0), 0)
  INTO pace, rate
  FROM pm.project_time_entries e
  WHERE e.project_id = p_project_id AND e.end_time IS NOT NULL AND e.work_type <> 'internal'
    AND e.approval_status = 'approved' AND e.deleted_at IS NULL AND e.start_time >= now() - interval '90 days';
  so_far := pm.invoice_hours_draft_internal(p_project_id, 'all');
  -- What is unbilled, carried from date to date as the job would leave it. An
  -- hours limit is priced at what the unbilled hours cost on average.
  balance := COALESCE((so_far->>'amount')::numeric, 0);
  rate := COALESCE(balance / NULLIF((so_far->>'hours')::numeric, 0), rate);
  mode := CASE WHEN plan.cap_value IS NULL THEN 'all' ELSE COALESCE(plan.cap_mode, 'all') END;
  IF mode NOT IN ('amount', 'hours') THEN mode := 'all'; END IF;

  IF plan.project_id IS NOT NULL AND plan.hours_trigger IN ('days_of_month', 'every_weeks') THEN
    prev := today;
    -- The last date that passed without a run (hours were paused then) is
    -- drafted first, for the hours before it.
    IF drafts_hours AND NOT plan.paused AND p_from <= today THEN owed := pm.billing_plan_last_date(plan, today); END IF;
    IF owed >= p_from THEN owed := NULL; END IF;
    FOR d IN SELECT owed WHERE owed IS NOT NULL
      UNION ALL SELECT * FROM pm.billing_plan_dates(plan, p_from, p_until)
    LOOP
      -- A drafted invoice since moved to Trash reads as if it was deleted.
      SELECT r2.*, i.id AS live_invoice_id, i.status AS live_status, i.invoice_number AS live_number,
             i.currency AS live_currency INTO handled
      FROM pm.project_billing_runs r2
      LEFT JOIN pm.project_invoices i ON i.id = r2.invoice_id AND i.deleted_at IS NULL
      WHERE r2.project_id = p_project_id AND r2.run_key = 'day:' || to_char(d, 'YYYY-MM-DD');
      IF FOUND THEN
        CONTINUE WHEN d = owed;
        items := items || jsonb_build_object('date', d, 'source', 'hours',
          'currency', COALESCE(handled.live_currency, plan.currency),
          'status', CASE WHEN handled.live_invoice_id IS NOT NULL THEN handled.live_status ELSE handled.outcome END,
          'invoice_id', handled.live_invoice_id,
          'invoice_number', handled.live_number,
          'line', jsonb_build_object('kind', 'hours', 'label', 'Hours', 'amount', handled.amount, 'estimated', false,
            'note', CASE WHEN handled.pending_hours > 0 THEN round(handled.pending_hours, 2) || ' h awaiting approval left out' END));
        CONTINUE;
      END IF;
      CONTINUE WHEN NOT drafts_hours;
      balance := balance + pace * GREATEST(0, d - prev);
      allowed := CASE mode WHEN 'amount' THEN LEAST(balance, plan.cap_value)
                           WHEN 'hours' THEN LEAST(balance, COALESCE(plan.cap_value * rate, balance)) ELSE balance END;
      IF first_hours THEN
        -- What the job would draft from the hours there are now.
        first_draft := pm.invoice_hours_draft_internal(p_project_id, mode, CASE WHEN mode <> 'all' THEN plan.cap_value END, NULL,
          d::timestamp AT TIME ZONE pm.workspace_timezone());
        est := COALESCE((first_draft->>'amount')::numeric, 0);
        -- On the day itself nothing more is added, and what was logged today waits.
        IF d <= today THEN allowed := est; END IF;
        CONTINUE WHEN d <= today AND est <= 0;
      ELSE
        est := round(allowed, 2);
      END IF;
      -- Too small even with what this pace adds by then: the hours wait.
      IF GREATEST(est, allowed) < plan.min_amount THEN
        items := items || jsonb_build_object('date', d, 'source', 'hours', 'currency', plan.currency,
          'status', CASE WHEN plan.paused THEN 'paused' ELSE 'below_minimum' END,
          'line', jsonb_build_object('kind', 'hours', 'label', CASE WHEN d <= today THEN 'Hours' ELSE 'Hours (est.)' END,
            'amount', CASE WHEN d <= today THEN est ELSE round(balance, 2) END, 'estimated', true,
            'note', 'Under the ' || pm.format_money(plan.min_amount, plan.currency) || ' minimum; the hours wait for the next draft'));
        carried := balance;
      ELSE
        items := items || jsonb_build_object('date', d, 'source', 'hours', 'currency', plan.currency,
          'status', CASE WHEN plan.paused THEN 'paused' ELSE 'upcoming' END,
          'line', jsonb_build_object('kind', 'hours', 'label', CASE WHEN d <= today THEN 'Hours' WHEN first_hours THEN 'Hours so far' ELSE 'Hours (est.)' END,
            'amount', est, 'estimated', true,
            'note', CASE WHEN d <= today
              THEN round((first_draft->>'hours')::numeric, 2) || ' h from before ' || to_char(d, 'Mon FMDD') || CASE WHEN plan.paused THEN '' ELSE ', drafted within the hour' END
              WHEN first_hours
              THEN round(COALESCE((so_far->>'hours')::numeric, 0), 2) || ' h unbilled now; more may be added before ' || to_char(d, 'Mon FMDD')
              WHEN carried > 0.005 THEN 'With ' || pm.format_money(round(carried, 2), plan.currency) || ' left from the draft before, at the last 90 days'' pace'
              ELSE 'At the last 90 days'' pace' END));
        -- What is added by then goes on it too, up to the limit, which leaves the rest.
        balance := GREATEST(0, balance - GREATEST(est, allowed));
        carried := balance;
      END IF;
      first_hours := false;
      prev := GREATEST(d, today);
    END LOOP;
  ELSIF drafts_hours AND plan.project_id IS NOT NULL AND plan.hours_trigger IN ('reaches_amount', 'fixed_blocks') AND plan.trigger_amount IS NOT NULL THEN
    -- The job looks every hour: while enough is unbilled it drafts again the
    -- same day, then waits for the rest at this pace. Never past the last day.
    clock := GREATEST(0, COALESCE(plan.starts_on, today) - today);
    balance := balance + pace * clock;
    stop_on := LEAST(p_until, COALESCE(plan.ends_on, p_until));
    LOOP
      reached := balance + 0.005 >= plan.trigger_amount;
      IF NOT reached THEN
        EXIT WHEN pace <= 0;
        clock := clock + (plan.trigger_amount - balance) / pace;
        balance := plan.trigger_amount;
      END IF;
      EXIT WHEN clock > stop_on - today OR listed >= 400;
      d := today + ceil(round(clock, 6))::integer;
      allowed := CASE mode WHEN 'amount' THEN LEAST(balance, plan.cap_value)
                           WHEN 'hours' THEN LEAST(balance, COALESCE(plan.cap_value * rate, balance)) ELSE balance END;
      est := round(CASE
        WHEN plan.hours_trigger = 'fixed_blocks' THEN plan.trigger_amount
        WHEN mode = 'hours' AND listed = 0 AND clock = 0
          THEN (pm.invoice_hours_draft_internal(p_project_id, 'hours', plan.cap_value)->>'amount')::numeric
        ELSE allowed END, 2);
      EXIT WHEN COALESCE(est, 0) <= 0;
      IF d >= p_from THEN
        items := items || jsonb_build_object('date', d, 'source', 'hours', 'currency', plan.currency,
          'status', CASE WHEN plan.paused THEN 'paused' ELSE 'upcoming' END,
          'line', jsonb_build_object('kind', 'hours',
            'label', CASE WHEN plan.hours_trigger = 'fixed_blocks' THEN 'Block of hours' ELSE 'Hours' END || CASE WHEN reached THEN '' ELSE ' (est. date)' END,
            'amount', est, 'estimated', true,
            'note', CASE WHEN reached THEN 'Unbilled hours have reached ' || pm.format_money(plan.trigger_amount, plan.currency)
              ELSE 'When unbilled hours reach ' || pm.format_money(plan.trigger_amount, plan.currency) || ', at the last 90 days'' pace' END));
      END IF;
      balance := GREATEST(0, balance - est);
      listed := listed + 1;
    END LOOP;
  END IF;

  -- Only scheduled hours can ride on a retainer. Keep paused and skipped
  -- periods separate, and let actual invoice ids outrank today's plan settings.
  WITH entries AS (
    SELECT item->>'date' AS bill_date, item->>'currency' AS currency,
           item->>'status' AS status, item->>'source' AS source,
           item->>'invoice_id' AS invoice_id, item->>'invoice_number' AS invoice_number,
           item->'line' AS line, ord
    FROM jsonb_array_elements(items) WITH ORDINALITY AS entry(item, ord)
  ), invoices AS (
    SELECT bill_date, currency, status, invoice_id, invoice_number, min(ord) AS first_ord,
           string_agg(DISTINCT source, ',' ORDER BY source DESC) AS sources,
           jsonb_agg(line ORDER BY ord) AS lines,
           COALESCE(sum((line->>'amount')::numeric) FILTER (WHERE NOT (line->>'estimated')::boolean), 0) AS exact,
           COALESCE(sum((line->>'amount')::numeric) FILTER (WHERE (line->>'estimated')::boolean), 0) AS estimated
    FROM entries
    GROUP BY bill_date, currency, status, invoice_id, invoice_number,
      CASE WHEN invoice_id IS NULL AND NOT (status = 'upcoming' AND plan.combine_with_retainer
             AND plan.hours_trigger IN ('days_of_month', 'every_weeks')) THEN source END,
      -- Hours billed by amount make an invoice each time, also twice in a day.
      CASE WHEN invoice_id IS NULL AND source = 'hours' AND plan.hours_trigger IN ('reaches_amount', 'fixed_blocks') THEN ord END
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'date', bill_date, 'currency', currency, 'sources', sources, 'status', status,
    'invoice_id', invoice_id, 'invoice_number', invoice_number, 'lines', lines,
    'exact', exact, 'estimated', estimated
  ) ORDER BY bill_date, currency, sources, status, invoice_id, first_ord), '[]'::jsonb)
  INTO merged FROM invoices;
  RETURN merged;
END;
$$;
