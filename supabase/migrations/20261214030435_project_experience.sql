-- One workspace per installation. A project has a shared document and
-- each member's private document. Only the server can access any of them.
CREATE TABLE IF NOT EXISTS pm.project_experience (
  document_key text PRIMARY KEY,
  project_id uuid REFERENCES pm.projects(id) ON DELETE CASCADE,
  member_id uuid REFERENCES pm.team_members(id) ON DELETE CASCADE,
  revision integer NOT NULL CHECK (revision >= 0),
  document jsonb NOT NULL CHECK (jsonb_typeof(document) = 'object'),
  CHECK (document_key = CASE
    WHEN project_id IS NULL THEN 'workspace'
    WHEN member_id IS NULL THEN 'project:' || project_id::text
    ELSE 'personal:' || project_id::text || ':' || member_id::text
  END),
  CHECK (project_id IS NOT NULL OR member_id IS NULL)
);
ALTER TABLE pm.project_experience ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON pm.project_experience FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON pm.project_experience TO service_role;
CREATE INDEX IF NOT EXISTS project_experience_project_idx ON pm.project_experience(project_id);
CREATE INDEX IF NOT EXISTS project_experience_member_idx ON pm.project_experience(member_id);
INSERT INTO pm.project_experience (document_key, revision, document)
VALUES ('workspace', 0, '{"history":[]}') ON CONFLICT DO NOTHING;

-- A personal save must still see the same workspace policy that authorized
-- its pin. Project writes share the lock, while policy changes wait for them.
CREATE OR REPLACE FUNCTION pm.save_project_experience(
  p_key text, p_project uuid, p_member uuid, p_revision integer,
  p_workspace_revision integer, p_document jsonb
) RETURNS boolean
LANGUAGE plpgsql SET search_path = pm AS $$
BEGIN
  IF p_project IS NOT NULL THEN
    PERFORM 1 FROM pm.project_experience WHERE document_key = 'workspace'
      AND revision = p_workspace_revision FOR SHARE;
    IF NOT FOUND THEN RETURN false; END IF;
    PERFORM 1 FROM pm.projects WHERE id = p_project AND deleted_at IS NULL FOR SHARE;
    IF NOT FOUND THEN RETURN false; END IF;
  END IF;

  IF p_revision = 0 AND p_project IS NOT NULL THEN
    INSERT INTO pm.project_experience (document_key, project_id, member_id, revision, document)
      VALUES (p_key, p_project, p_member, 1, p_document)
      ON CONFLICT DO NOTHING;
  ELSE
    UPDATE pm.project_experience SET revision = revision + 1, document = p_document
      WHERE document_key = p_key AND revision = p_revision;
  END IF;
  RETURN FOUND;
END $$;
REVOKE ALL ON FUNCTION pm.save_project_experience(text,uuid,uuid,integer,integer,jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION pm.save_project_experience(text,uuid,uuid,integer,integer,jsonb) TO service_role;

-- Recheck the run project during the write, even when a caller has opted
-- into moving a manually adjusted deadline. A task can move after preview.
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
      m ? 'expected_due_date' AS checked, m ->> 'expected_due_date' AS expected
    FROM jsonb_array_elements(coalesce(p_moves, '[]'::jsonb)) AS m
  ),
  moved AS (
    UPDATE pm.tasks t
    SET due_date = to_char(w.due_date, 'YYYY-MM-DD')
    FROM wanted w, pm.task_template_run_tasks l
    WHERE t.id = w.task_id
      AND t.project_id = v_run.project_id
      AND l.run_id = p_run_id AND l.task_id = t.id
      AND t.deleted_at IS NULL
      AND t.status <> 'done'
      AND NOT t.fixed_date AND (NOT w.checked OR w.expected IS NOT DISTINCT FROM t.due_date)
      AND (w.force OR left(t.due_date, 10) IS NOT DISTINCT FROM to_char(l.planned_due_date, 'YYYY-MM-DD'))
    RETURNING t.id, w.due_date
  ),
  planned AS (
    UPDATE pm.task_template_run_tasks l
    SET planned_due_date = moved.due_date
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
  SET key_dates = coalesce(p_key_dates, '{}'::jsonb), start_date = coalesce(p_start_date, start_date)
  WHERE id = p_run_id;

  IF p_initiative IS NOT NULL AND p_initiative ? 'id' AND (p_initiative ? 'to' OR NOT p_initiative ? 'start_to') THEN
    UPDATE pm.initiatives
    SET target_date = nullif(p_initiative ->> 'to', '')::date
    WHERE id = (p_initiative ->> 'id')::uuid
      AND id = v_run.initiative_id AND project_id = v_run.project_id
      AND deleted_at IS NULL
      AND target_date IS NOT DISTINCT FROM nullif(p_initiative ->> 'from', '')::date;
    v_initiative_moved := FOUND;
  END IF;
  -- Its start follows the earliest key date, under the same rule.
  IF p_initiative IS NOT NULL AND p_initiative ? 'id' AND p_initiative ? 'start_to' THEN
    UPDATE pm.initiatives
    SET start_date = nullif(p_initiative ->> 'start_to', '')::date
    WHERE id = (p_initiative ->> 'id')::uuid
      AND id = v_run.initiative_id AND project_id = v_run.project_id
      AND deleted_at IS NULL
      AND start_date IS NOT DISTINCT FROM nullif(p_initiative ->> 'start_from', '')::date;
    v_start_moved := FOUND;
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

-- Optional delivery details. Internal project fields are never portal fields.
ALTER TABLE pm.projects
  ADD COLUMN IF NOT EXISTS project_brief text NOT NULL DEFAULT '' CHECK (length(project_brief) <= 4000),
  ADD COLUMN IF NOT EXISTS lead_id uuid REFERENCES pm.team_members ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS delivery_health text CHECK (delivery_health IN ('on_track','at_risk','off_track')),
  ADD COLUMN IF NOT EXISTS health_note text NOT NULL DEFAULT '' CHECK (length(health_note) <= 2000),
  ADD COLUMN IF NOT EXISTS health_updated_at timestamptz,
  ADD COLUMN IF NOT EXISTS schedule_calendar jsonb;
GRANT SELECT (project_brief,lead_id,delivery_health,health_note,health_updated_at,schedule_calendar) ON pm.projects TO authenticated;

CREATE OR REPLACE FUNCTION pm.stamp_delivery_health() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  IF (NEW.delivery_health,NEW.health_note) IS DISTINCT FROM (OLD.delivery_health,OLD.health_note) THEN
    NEW.health_updated_at := now();
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION pm.stamp_delivery_health() FROM PUBLIC, anon, authenticated;
CREATE OR REPLACE TRIGGER stamp_delivery_health BEFORE UPDATE OF delivery_health,health_note ON pm.projects
  FOR EACH ROW EXECUTE FUNCTION pm.stamp_delivery_health();

ALTER TABLE pm.tasks
  ADD COLUMN IF NOT EXISTS start_date date,
  ADD COLUMN IF NOT EXISTS milestone boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS fixed_date boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS buffer_days integer NOT NULL DEFAULT 0 CHECK (buffer_days BETWEEN 0 AND 365),
  ADD COLUMN IF NOT EXISTS baseline_start date,
  ADD COLUMN IF NOT EXISTS baseline_due text,
  ADD COLUMN IF NOT EXISTS delay_note text CHECK (length(delay_note) BETWEEN 1 AND 1000),
  ADD COLUMN IF NOT EXISTS delayed_since timestamptz,
  ADD COLUMN IF NOT EXISTS reviewer_id uuid REFERENCES pm.team_members ON DELETE SET NULL;

-- History is task-scoped, including after a move. Old project notes stay private.
CREATE TABLE IF NOT EXISTS pm.task_schedule_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  task_id uuid NOT NULL REFERENCES pm.tasks ON DELETE CASCADE,
  project_id uuid NOT NULL REFERENCES pm.projects ON DELETE CASCADE,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  previous_start date, previous_due text, start_date date, due_date text,
  note text, kind text NOT NULL CHECK (kind IN ('delay','resolved','dates')),
  batch_id uuid, actor_id uuid REFERENCES pm.team_members ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS task_schedule_history ON pm.task_schedule_events(task_id, recorded_at DESC);
ALTER TABLE pm.task_schedule_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON pm.task_schedule_events FROM PUBLIC, anon, authenticated;
GRANT SELECT ON pm.task_schedule_events TO authenticated, service_role;
GRANT INSERT ON pm.task_schedule_events TO service_role;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='pm' AND tablename='task_schedule_events' AND policyname='read_task_history') THEN
    CREATE POLICY read_task_history ON pm.task_schedule_events FOR SELECT TO authenticated
    USING (EXISTS (SELECT 1 FROM pm.tasks t WHERE t.id = task_id AND t.project_id = task_schedule_events.project_id AND t.deleted_at IS NULL));
  END IF;
END $$;

CREATE OR REPLACE FUNCTION pm.task_plan_dates() RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog AS $$
BEGIN
  IF NEW.start_date IS NOT NULL AND NEW.due_date IS NOT NULL AND NEW.start_date > NEW.due_date::date THEN
    RAISE EXCEPTION 'The due date is before the start date.' USING ERRCODE='22023';
  END IF;
  IF TG_OP='INSERT' THEN
    NEW.baseline_start := NEW.start_date;
    NEW.baseline_due := NEW.due_date;
    NEW.delayed_since := CASE WHEN NEW.delay_note IS NOT NULL THEN now() END;
  ELSE
    NEW.baseline_start := coalesce(OLD.baseline_start, OLD.start_date, NEW.start_date);
    NEW.baseline_due := coalesce(OLD.baseline_due, OLD.due_date, NEW.due_date);
    NEW.delayed_since := CASE WHEN NEW.delay_note IS NOT NULL THEN coalesce(OLD.delayed_since,now()) END;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION pm.task_plan_dates() FROM PUBLIC, anon, authenticated;
CREATE OR REPLACE TRIGGER task_plan_dates BEFORE INSERT OR UPDATE OF start_date,due_date,baseline_start,baseline_due,delay_note,delayed_since
  ON pm.tasks FOR EACH ROW EXECUTE FUNCTION pm.task_plan_dates();

CREATE OR REPLACE FUNCTION pm.record_task_schedule() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog AS $$
DECLARE
  v_batch uuid := nullif(current_setting('pm.schedule_batch',true),'')::uuid;
BEGIN
  INSERT INTO pm.task_schedule_events(task_id,project_id,previous_start,previous_due,start_date,due_date,kind,note,batch_id,actor_id)
  VALUES (NEW.id,NEW.project_id,OLD.start_date,OLD.due_date,NEW.start_date,NEW.due_date,
    CASE WHEN NEW.delay_note IS NOT DISTINCT FROM OLD.delay_note THEN 'dates'
         WHEN NEW.delay_note IS NULL THEN 'resolved' ELSE 'delay' END,
    CASE WHEN NEW.delay_note IS DISTINCT FROM OLD.delay_note THEN NEW.delay_note
         WHEN v_batch IS NOT NULL THEN nullif(current_setting('pm.schedule_reason',true),'') END,
    v_batch, nullif(current_setting('pm.schedule_actor',true),'')::uuid);
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION pm.record_task_schedule() FROM PUBLIC, anon, authenticated;
CREATE OR REPLACE TRIGGER record_task_schedule AFTER UPDATE OF start_date,due_date,delay_note ON pm.tasks
  FOR EACH ROW WHEN ((OLD.start_date, OLD.due_date, OLD.delay_note) IS DISTINCT FROM (NEW.start_date, NEW.due_date, NEW.delay_note))
  EXECUTE FUNCTION pm.record_task_schedule();

-- Serialize changes to a project's graph. The recursive UNION also terminates
-- if an older installation already has an unrelated cycle.
CREATE OR REPLACE FUNCTION pm.guard_task_dependency() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog AS $$
DECLARE
  v_project uuid;
BEGIN
  SELECT project_id INTO v_project FROM pm.tasks WHERE id=CASE WHEN TG_OP='DELETE' THEN OLD.task_id ELSE NEW.task_id END;
  PERFORM pg_advisory_xact_lock(hashtext('pm.task_graph'), hashtext(v_project::text));
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  IF NOT EXISTS (SELECT 1 FROM pm.tasks a JOIN pm.tasks b ON b.project_id=a.project_id
      WHERE a.id=NEW.task_id AND b.id=NEW.blocked_by_task_id AND a.project_id=v_project
      AND a.deleted_at IS NULL AND b.deleted_at IS NULL) THEN
    RAISE EXCEPTION 'Dependencies must be live tasks in the same project.' USING ERRCODE='22023';
  END IF;
  IF EXISTS (WITH RECURSIVE chain(id) AS (
    SELECT NEW.blocked_by_task_id
    UNION SELECT d.blocked_by_task_id FROM pm.task_dependencies d JOIN chain c ON c.id=d.task_id
  ) SELECT 1 FROM chain WHERE id=NEW.task_id) THEN
    RAISE EXCEPTION 'This dependency creates a cycle.' USING ERRCODE='22023';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION pm.guard_task_dependency() FROM PUBLIC, anon, authenticated;
-- Check the graph only after the caller's row policy accepts the write.
CREATE OR REPLACE TRIGGER guard_task_dependency AFTER INSERT OR UPDATE OR DELETE ON pm.task_dependencies
  FOR EACH ROW EXECUTE FUNCTION pm.guard_task_dependency();

-- Serialize completions with dependency edits. A later prerequisite reopening
-- clears the old notice. Titles never reveal another task's contents.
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
      AND m.status='active' AND m.role NOT IN ('agent','guest') AND m.notification_prefs->'task_updates' IS DISTINCT FROM 'false'::jsonb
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
CREATE OR REPLACE TRIGGER signal_ready_tasks AFTER UPDATE OF status ON pm.tasks
  FOR EACH ROW WHEN (NEW.deleted_at IS NULL AND (OLD.status='done') IS DISTINCT FROM (NEW.status='done'))
  EXECUTE FUNCTION pm.signal_ready_tasks();

-- Only the service can request a whole graph. The API checks project reach,
-- tasks.manage_all and workspace mode before asking for a plan.
CREATE OR REPLACE FUNCTION pm.schedule_snapshot(p_project uuid) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = pg_catalog AS $$
  SELECT jsonb_build_object('calendar', p.schedule_calendar, 'tasks', coalesce((
    SELECT jsonb_agg(jsonb_build_object('id',t.id,'title',t.title,'status',t.status,
      'start_date',t.start_date,'due_date',t.due_date,'updated_at',t.updated_at,
      'milestone',t.milestone,'buffer_days',t.buffer_days,'fixed_date',t.fixed_date,
      'blocked_by_ids',ARRAY(SELECT d.blocked_by_task_id FROM pm.task_dependencies d
         JOIN pm.tasks b ON b.id=d.blocked_by_task_id WHERE d.task_id=t.id AND b.deleted_at IS NULL
           AND (b.parent_task_id IS NULL OR pm.task_is_live(b.parent_task_id)) ORDER BY 1),
      'assignees',ARRAY(SELECT a.member_id FROM pm.task_assignees a WHERE a.task_id=t.id ORDER BY 1)
      ) ORDER BY t.id) FROM pm.tasks t WHERE t.project_id=p.id AND t.deleted_at IS NULL
        AND (t.parent_task_id IS NULL OR pm.task_is_live(t.parent_task_id))
    ),'[]'::jsonb))
  FROM pm.projects p WHERE p.id=p_project AND p.deleted_at IS NULL;
$$;
REVOKE ALL ON FUNCTION pm.schedule_snapshot(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION pm.schedule_snapshot(uuid) TO service_role;

-- Store the expected state as a digest. Only the original actor may undo
-- a batch, and any later edit invalidates that action.
CREATE TABLE IF NOT EXISTS pm.schedule_batches (
  id uuid PRIMARY KEY,
  project_id uuid NOT NULL REFERENCES pm.projects ON DELETE CASCADE,
  actor_id uuid REFERENCES pm.team_members ON DELETE SET NULL,
  saved_hash text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE pm.schedule_batches ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON pm.schedule_batches FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON pm.schedule_batches TO service_role;
CREATE INDEX IF NOT EXISTS task_schedule_batch ON pm.task_schedule_events(batch_id) WHERE batch_id IS NOT NULL;

CREATE OR REPLACE FUNCTION pm.apply_schedule(p_project uuid,p_actor uuid,p_snapshot jsonb,p_moves jsonb,p_reason text)
RETURNS uuid LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE
  v_count integer;
  v_batch uuid := gen_random_uuid();
BEGIN
  PERFORM 1 FROM pm.projects WHERE id=p_project AND deleted_at IS NULL FOR UPDATE;
  IF NOT FOUND OR p_snapshot IS NULL OR jsonb_array_length(p_moves)=0 THEN RETURN NULL; END IF;
  PERFORM 1 FROM pm.tasks WHERE project_id=p_project AND deleted_at IS NULL ORDER BY id FOR UPDATE;
  PERFORM pg_advisory_xact_lock(hashtext('pm.task_graph'),hashtext(p_project::text));
  IF pm.schedule_snapshot(p_project) IS DISTINCT FROM p_snapshot THEN RETURN NULL; END IF;
  PERFORM set_config('pm.schedule_batch',v_batch::text,true);
  PERFORM set_config('pm.schedule_actor',p_actor::text,true);
  PERFORM set_config('pm.schedule_reason',coalesce(p_reason,''),true);
  UPDATE pm.tasks t SET start_date=m.start_date,due_date=m.due_date
    FROM jsonb_to_recordset(p_moves) AS m(id uuid,start_date date,due_date text)
    WHERE t.id=m.id AND t.project_id=p_project AND t.deleted_at IS NULL
      AND (t.parent_task_id IS NULL OR pm.task_is_live(t.parent_task_id)) AND NOT t.fixed_date AND t.status <> 'done';
  GET DIAGNOSTICS v_count=ROW_COUNT;
  IF v_count <> jsonb_array_length(p_moves) THEN RAISE EXCEPTION 'The schedule changed. Preview again.'; END IF;
  INSERT INTO pm.team_member_notifications(user_id,title,message,link,entity_type,entity_id,category,project_id,actor_id)
    SELECT DISTINCT a.member_id,'Project dates changed','Review the new dates for your work.',
      '/projects/'||p_project||'?tab=tasks','project',p_project::text,'task_updates',p_project,p_actor
    FROM jsonb_to_recordset(p_moves) AS m(id uuid) JOIN pm.task_assignees a ON a.task_id=m.id
    JOIN pm.team_members tm ON a.member_id=tm.id WHERE tm.status='active' AND tm.role NOT IN ('agent','guest')
      AND a.member_id<>p_actor AND tm.notification_prefs->'task_updates' IS DISTINCT FROM 'false'::jsonb
  ON CONFLICT (user_id,entity_type,entity_id,pm.notification_is_receipt(category)) WHERE is_read=false
  DO UPDATE SET title=excluded.title,message=excluded.message,link=excluded.link,category=excluded.category,
    project_id=excluded.project_id,actor_id=excluded.actor_id,created_at=now(),cleared_at=NULL,done_at=NULL;
  INSERT INTO pm.schedule_batches(id,project_id,actor_id,saved_hash)
    VALUES (v_batch,p_project,p_actor,encode(sha256(convert_to(pm.schedule_snapshot(p_project)::text,'UTF8')),'hex'));
  RETURN v_batch;
END;
$$;
REVOKE ALL ON FUNCTION pm.apply_schedule(uuid,uuid,jsonb,jsonb,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION pm.apply_schedule(uuid,uuid,jsonb,jsonb,text) TO service_role;

CREATE OR REPLACE FUNCTION pm.undo_schedule(p_project uuid,p_actor uuid,p_batch uuid)
RETURNS boolean LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE
  v_state jsonb := pm.schedule_snapshot(p_project);
  v_moves jsonb;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pm.schedule_batches WHERE project_id=p_project AND actor_id=p_actor AND id=p_batch
    AND saved_hash=encode(sha256(convert_to(v_state::text,'UTF8')),'hex')) THEN RETURN false; END IF;
  SELECT jsonb_agg(jsonb_build_object('id',task_id,'start_date',previous_start,'due_date',previous_due)) INTO v_moves
    FROM pm.task_schedule_events WHERE batch_id=p_batch AND project_id=p_project;
  IF v_moves IS NULL THEN RETURN false; END IF;
  RETURN pm.apply_schedule(p_project,p_actor,v_state,v_moves,'Undo date change') IS NOT NULL;
END;
$$;
REVOKE ALL ON FUNCTION pm.undo_schedule(uuid,uuid,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION pm.undo_schedule(uuid,uuid,uuid) TO service_role;

-- A reviewer is only a handoff within the assigned team. It grants no access.
CREATE OR REPLACE FUNCTION pm.check_task_reviewer() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog AS $$
BEGIN
  IF NEW.reviewer_id IS NOT DISTINCT FROM OLD.reviewer_id THEN RETURN NEW; END IF;
  IF auth.uid() IS NOT NULL AND NOT pm.has_permission('tasks.manage_all') THEN
    RAISE EXCEPTION 'Only task managers choose reviewers.' USING ERRCODE='42501';
  END IF;
  IF NEW.reviewer_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM pm.task_assignees a JOIN pm.team_members m ON m.id=a.member_id
    WHERE a.task_id=NEW.id AND m.id=NEW.reviewer_id AND m.status='active' AND m.role NOT IN ('agent','guest')
  ) THEN RAISE EXCEPTION 'Choose a person assigned to this task.' USING ERRCODE='22023'; END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION pm.check_task_reviewer() FROM PUBLIC,anon,authenticated;
CREATE OR REPLACE TRIGGER check_task_reviewer BEFORE INSERT OR UPDATE OF reviewer_id ON pm.tasks
  FOR EACH ROW EXECUTE FUNCTION pm.check_task_reviewer();

CREATE OR REPLACE FUNCTION pm.clear_unassigned_reviewer() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog AS $$
BEGIN
  UPDATE pm.tasks t SET reviewer_id=NULL WHERE t.id=OLD.task_id AND t.reviewer_id=OLD.member_id
    AND NOT EXISTS (SELECT 1 FROM pm.task_assignees a WHERE a.task_id=t.id AND a.member_id=t.reviewer_id);
  RETURN OLD;
END;
$$;
REVOKE ALL ON FUNCTION pm.clear_unassigned_reviewer() FROM PUBLIC,anon,authenticated;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname='clear_unassigned_reviewer' AND tgrelid='pm.task_assignees'::regclass) THEN
    CREATE CONSTRAINT TRIGGER clear_unassigned_reviewer AFTER DELETE OR UPDATE ON pm.task_assignees
      DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION pm.clear_unassigned_reviewer();
  END IF;
END $$;

-- A move cannot strand a live edge in a different project. Check after a
-- save_task call has replaced its old links, including when restoring work.
CREATE OR REPLACE FUNCTION pm.check_moved_task_links() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog AS $$
BEGIN
  IF NEW.deleted_at IS NOT NULL OR (NEW.project_id=OLD.project_id AND OLD.deleted_at IS NULL) THEN RETURN NEW; END IF;
  PERFORM pg_advisory_xact_lock(hashtext('pm.task_graph'),hashtext(OLD.project_id::text));
  IF EXISTS (
    SELECT 1 FROM pm.task_dependencies d
    JOIN pm.tasks a ON a.id=d.task_id JOIN pm.tasks b ON b.id=d.blocked_by_task_id
    WHERE (a.id=NEW.id OR b.id=NEW.id) AND a.deleted_at IS NULL AND b.deleted_at IS NULL AND a.project_id<>b.project_id
  ) THEN RAISE EXCEPTION 'Check dependencies before moving or restoring this task.' USING ERRCODE='22023'; END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION pm.check_moved_task_links() FROM PUBLIC,anon,authenticated;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname='check_moved_task_links' AND tgrelid='pm.tasks'::regclass) THEN
    CREATE CONSTRAINT TRIGGER check_moved_task_links AFTER UPDATE OF project_id,deleted_at ON pm.tasks
      DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION pm.check_moved_task_links();
  END IF;
END $$;

-- Asana task plans use the same per-field ownership as existing import fields.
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
  v_start date;
  v_milestone boolean;
  v_take_due boolean;
  v_take_start boolean;
  v_done_at timestamptz;
  v_text text;
  v_assignees uuid[];
  v_current uuid;
  v_target uuid;
  v_desc text;
  v_init uuid;
  v_ini pm.initiatives;
  v_name text;
  v_order integer;
  v_ini_status text;
  v_seen boolean;
BEGIN
  IF p_kind NOT IN ('project', 'initiative', 'task', 'comment', 'file', 'dependency') THEN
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
    v_seen := false;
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
        -- Counted already in this run (a page read again, a task listed in another project): nothing new.
        v_seen := v_map.seen_job_id IS NOT DISTINCT FROM p_job_id;
        IF v_map.job_id = p_job_id THEN
          v_status := 'again';
        ELSIF pm.import_entity_live(v_map.entity_type, v_map.entity_id, v_other) THEN
          v_status := CASE WHEN v_seen THEN 'again' ELSE 'present' END;
        ELSE
          v_status := 'deleted';
        END IF;
        IF v_status = 'deleted' AND v_job.restore_deleted AND NOT v_seen THEN
          -- Brought back on purpose: the deletion's entry goes, and the row is made again below.
          DELETE FROM pm.import_sources WHERE source = v_job.source AND external_id = v_row ->> 'external_id';
          v_status := NULL;
          v_entity := NULL;
        END IF;
      END IF;

      -- A project already here: its Asana members who match join it (nobody is removed).
      IF v_status IN ('present', 'again') AND p_kind = 'project' AND jsonb_typeof(v_row -> 'member_ids') = 'array' THEN
        INSERT INTO pm.project_members (project_id, member_id)
        SELECT v_entity, m.id
        FROM pm.team_members m
        WHERE m.status = 'active' AND m.role <> 'agent'
          AND m.id::text IN (SELECT jsonb_array_elements_text(v_row -> 'member_ids'))
        ON CONFLICT DO NOTHING;
      END IF;

      -- An initiative already here (or made earlier in this run): its name,
      -- order and (when the row says) status follow Asana while the app
      -- still holds what the import last wrote. A create_only row (sent
      -- before the project's tasks, so they can join it) changes nothing.
      IF v_status IN ('present', 'again') AND p_kind = 'initiative' AND coalesce(v_row ->> 'create_only', '') <> 'true' THEN
        v_snap := coalesce(v_map.snapshot, '{}'::jsonb);
        v_next := v_snap;
        v_changed := false;
        SELECT * INTO v_ini FROM pm.initiatives WHERE id = v_entity FOR UPDATE;
        v_name := left(coalesce(nullif(btrim(v_row ->> 'name'), ''), 'Untitled section'), 120);
        v_order := coalesce((v_row ->> 'sort_order')::integer, v_ini.sort_order);
        IF v_snap ? 'name' THEN
          v_mine := v_ini.name = v_snap ->> 'name';
        ELSE
          v_mine := v_ini.name = v_name;
        END IF;
        IF v_mine THEN
          IF v_ini.name <> v_name THEN
            v_ini.name := v_name;
            v_changed := true;
          END IF;
          v_next := v_next || jsonb_build_object('name', v_name);
        ELSE
          v_next := v_next - 'name';
        END IF;
        IF v_snap ? 'sort_order' THEN
          v_mine := v_ini.sort_order::text = v_snap ->> 'sort_order';
        ELSE
          v_mine := v_ini.sort_order = v_order;
        END IF;
        IF v_mine THEN
          IF v_ini.sort_order <> v_order THEN
            v_ini.sort_order := v_order;
            v_changed := true;
          END IF;
          v_next := v_next || jsonb_build_object('sort_order', v_order);
        ELSE
          v_next := v_next - 'sort_order';
        END IF;
        IF v_row ->> 'status' IN ('active', 'done') THEN
          v_ini_status := v_row ->> 'status';
          IF v_snap ? 'status' THEN
            v_mine := v_ini.status = v_snap ->> 'status';
          ELSE
            v_mine := v_ini.status = v_ini_status;
          END IF;
          IF v_mine THEN
            IF v_ini.status <> v_ini_status THEN
              v_ini.status := v_ini_status;
              v_changed := true;
            END IF;
            v_next := v_next || jsonb_build_object('status', v_ini_status);
          ELSE
            v_next := v_next - 'status';
          END IF;
        END IF;
        IF v_changed THEN
          UPDATE pm.initiatives SET name = v_ini.name, sort_order = v_ini.sort_order, status = v_ini.status WHERE id = v_entity;
          -- Made earlier in this same run: still counted once, as added.
          IF v_status = 'present' THEN
            v_status := 'updated';
          END IF;
        END IF;
        IF v_next IS DISTINCT FROM v_map.snapshot THEN
          UPDATE pm.import_sources SET snapshot = v_next WHERE source = v_job.source AND external_id = v_row ->> 'external_id';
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

          -- Respect local edits independently. A changed deadline must never
          -- invalidate a local start (or vice versa). Retry on a later run.
          v_take_due := v_cur.due_date IS NOT DISTINCT FROM
            CASE WHEN v_snap ? 'due_date' THEN v_snap ->> 'due_date' ELSE v_due END;
          IF NOT v_take_due THEN
            v_due := v_cur.due_date;
            v_next := v_next - 'due_date';
          END IF;

          v_take_start := false;
          v_start := v_cur.start_date;
          IF v_row ? 'start_date' THEN
            v_start := (v_row ->> 'start_date')::date;
            v_take_start := v_cur.start_date IS NOT DISTINCT FROM
              CASE WHEN v_snap ? 'start_date' THEN (v_snap ->> 'start_date')::date ELSE v_start END;
            IF NOT v_take_start THEN
              v_start := v_cur.start_date;
              v_next := v_next - 'start_date';
            END IF;
          END IF;

          IF v_start IS NULL OR v_due IS NULL OR v_start <= v_due::date THEN
            IF v_cur.due_date IS DISTINCT FROM v_due OR v_cur.start_date IS DISTINCT FROM v_start THEN
              v_cur.due_date := v_due;
              v_cur.start_date := v_start;
              v_changed := true;
            END IF;
            IF v_take_due THEN
              v_next := v_next || jsonb_build_object('due_date', v_due);
            END IF;
            IF v_take_start THEN
              v_next := v_next || jsonb_build_object('start_date', v_start);
            END IF;
          END IF;

          IF v_row ? 'milestone' THEN
            v_milestone := (v_row ->> 'milestone')::boolean;
            IF v_cur.milestone = (CASE WHEN v_snap ? 'milestone' THEN (v_snap ->> 'milestone')::boolean ELSE v_milestone END) THEN
              IF v_cur.milestone <> v_milestone THEN
                v_cur.milestone := v_milestone;
                v_changed := true;
              END IF;
              v_next := v_next || jsonb_build_object('milestone', v_milestone);
            ELSE
              v_next := v_next - 'milestone';
            END IF;
          END IF;

          -- The description: Asana's notes and details block, while the app holds what the import wrote.
          IF v_row ? 'description' THEN
            v_desc := left(coalesce(v_row ->> 'description', ''), 50000);
            IF v_snap ? 'description' THEN
              v_mine := v_cur.description IS NOT DISTINCT FROM (v_snap ->> 'description');
            ELSE
              v_mine := v_cur.description IS NOT DISTINCT FROM v_desc;
            END IF;
            IF v_mine THEN
              IF v_cur.description IS DISTINCT FROM v_desc THEN
                v_cur.description := v_desc;
                v_changed := true;
              END IF;
              v_next := v_next || jsonb_build_object('description', v_desc);
            ELSE
              v_next := v_next - 'description';
            END IF;
          END IF;

          -- The initiative its Asana section makes (top-level tasks; a subtask has its parent's).
          -- Without the key the row has no section to go by, and the app's stands. Never tracked
          -- before (imported before initiatives): an empty one is filled. Changed here: marked
          -- initiative_off, and tracked again only once the app agrees with Asana.
          IF v_row ? 'initiative_external_id' AND v_cur.parent_task_id IS NULL THEN
            v_init := NULL;
            IF coalesce(v_row ->> 'initiative_external_id', '') <> '' THEN
              SELECT i.id INTO v_init
              FROM pm.import_sources s JOIN pm.initiatives i ON i.id = s.entity_id
              WHERE s.source = v_job.source AND s.external_id = v_row ->> 'initiative_external_id' AND s.entity_type = 'initiative'
                AND i.deleted_at IS NULL AND i.project_id = v_cur.project_id;
            END IF;
            IF v_snap ? 'initiative_id' THEN
              v_mine := v_cur.initiative_id IS NOT DISTINCT FROM (v_snap ->> 'initiative_id')::uuid;
            ELSIF v_snap ? 'initiative_off' THEN
              v_mine := v_cur.initiative_id IS NOT DISTINCT FROM v_init;
            ELSE
              v_mine := v_cur.initiative_id IS NULL OR v_cur.initiative_id = v_init;
            END IF;
            IF v_mine THEN
              IF v_cur.initiative_id IS DISTINCT FROM v_init THEN
                v_cur.initiative_id := v_init;
                v_changed := true;
              END IF;
              v_next := (v_next - 'initiative_off') || jsonb_build_object('initiative_id', v_init);
            ELSE
              v_next := (v_next - 'initiative_id') || jsonb_build_object('initiative_off', true);
            END IF;
          END IF;

          IF v_changed THEN
            UPDATE pm.tasks
            SET title = v_cur.title, description = v_cur.description, status = v_cur.status, completed_at = v_cur.completed_at,
                start_date = v_cur.start_date, due_date = v_cur.due_date, milestone = v_cur.milestone,
                initiative_id = v_cur.initiative_id, updated_at = now()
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

      -- A file whose download failed was saved as a link: once downloaded,
      -- that link becomes the file, while it is still as the import wrote it.
      -- Tried once whatever happens; a link changed here stays a link.
      IF v_status = 'present' AND p_kind = 'file' AND coalesce(v_map.snapshot ->> 'retry_download', '') = 'true'
         AND v_row ->> 'kind' = 'upload' THEN
        BEGIN
          UPDATE pm.task_files
          SET kind = 'upload', storage_path = v_row ->> 'storage_path', sha256 = v_row ->> 'sha256', url = NULL,
              mime_type = coalesce(nullif(v_row ->> 'mime_type', ''), 'application/octet-stream'),
              file_size = greatest(coalesce((v_row ->> 'file_size')::bigint, 0), 0)
          WHERE id = v_entity AND kind = 'link' AND deleted_at IS NULL AND url = v_map.snapshot ->> 'url';
          IF FOUND THEN
            v_status := 'updated';
          END IF;
        EXCEPTION WHEN unique_violation THEN
          -- The task already has these very bytes: the link stays.
          NULL;
        END;
        UPDATE pm.import_sources SET snapshot = '{}'::jsonb WHERE source = v_job.source AND external_id = v_row ->> 'external_id';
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

      ELSIF p_kind = 'initiative' THEN
        SELECT * INTO v_map FROM pm.import_sources WHERE source = v_job.source AND external_id = v_row ->> 'project_external_id';
        IF v_map.external_id IS NULL THEN
          v_status := 'failed';
          v_reason := 'Its project was not imported';
        ELSIF NOT pm.import_entity_live('project', v_map.entity_id) THEN
          v_status := 'deleted';
          v_reason := 'Its project was deleted here';
        ELSE
          INSERT INTO pm.initiatives (project_id, name, status, sort_order, created_by)
          VALUES (
            v_map.entity_id,
            left(coalesce(nullif(btrim(v_row ->> 'name'), ''), 'Untitled section'), 120),
            CASE WHEN v_row ->> 'status' = 'done' THEN 'done' ELSE 'active' END,
            coalesce((v_row ->> 'sort_order')::integer, 0),
            v_job.created_by
          )
          RETURNING id, name, status, sort_order INTO v_entity, v_name, v_ini_status, v_order;
          v_new_snap := jsonb_build_object('name', v_name, 'sort_order', v_order, 'status', v_ini_status);
          v_status := 'added';
        END IF;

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
            -- One level deep: under a subtask, it joins that subtask's parent.
            SELECT coalesce(parent_task_id, id), project_id INTO v_parent, v_project FROM pm.tasks WHERE id = v_map.entity_id;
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
          v_init := NULL;
          IF v_parent IS NULL AND coalesce(v_row ->> 'initiative_external_id', '') <> '' THEN
            SELECT i.id INTO v_init
            FROM pm.import_sources s JOIN pm.initiatives i ON i.id = s.entity_id
            WHERE s.source = v_job.source AND s.external_id = v_row ->> 'initiative_external_id' AND s.entity_type = 'initiative'
              AND i.deleted_at IS NULL AND i.project_id = v_project;
          END IF;
          SELECT coalesce(max(sort_order), 0) + 1 INTO v_sort FROM pm.tasks WHERE project_id = v_project;
          INSERT INTO pm.tasks (project_id, parent_task_id, initiative_id, title, description, status, priority, start_date, due_date, milestone, tags,
                                created_by, created_at, completed_at, created_note, sort_order)
          VALUES (
            v_project,
            v_parent,
            v_init,
            left(coalesce(nullif(btrim(v_row ->> 'title'), ''), 'Untitled task'), 500),
            left(coalesce(v_row ->> 'description', ''), 50000),
            CASE WHEN v_row ->> 'status' IN ('backlog', 'todo', 'in_progress', 'in_review', 'done') THEN v_row ->> 'status' ELSE 'todo' END,
            CASE WHEN v_row ->> 'priority' IN ('low', 'medium', 'high', 'urgent') THEN v_row ->> 'priority' ELSE 'medium' END,
            (v_row ->> 'start_date')::date,
            nullif(v_row ->> 'due_date', ''),
            coalesce((v_row ->> 'milestone')::boolean, false),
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
          SELECT jsonb_build_object('title', title, 'description', description, 'status', status, 'completed_at', completed_at,
                                    'due_date', due_date, 'assignee_id', v_member, 'asana_assignee', v_row -> 'asana_assignee')
                 || CASE WHEN v_row ? 'start_date' THEN jsonb_build_object('start_date', start_date) ELSE '{}'::jsonb END
                 || CASE WHEN v_row ? 'milestone' THEN jsonb_build_object('milestone', milestone) ELSE '{}'::jsonb END
                 || CASE WHEN v_row ? 'initiative_external_id' AND parent_task_id IS NULL
                         THEN jsonb_build_object('initiative_id', initiative_id) ELSE '{}'::jsonb END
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
            -- A download that failed: a later run tries it again.
            IF coalesce(v_row ->> 'retry_download', '') = 'true' AND coalesce(v_row ->> 'kind', '') <> 'upload' THEN
              v_new_snap := jsonb_build_object('retry_download', true, 'url', v_row ->> 'url');
            END IF;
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
    -- A file already here counts as what it is here.
    IF p_kind = 'file' AND v_status IN ('present', 'updated', 'deleted') AND v_entity IS NOT NULL THEN
      SELECT CASE WHEN kind = 'upload' THEN 'file' ELSE 'link' END INTO v_counted FROM pm.task_files WHERE id = v_entity;
      v_counted := coalesce(v_counted, 'file');
    END IF;
    -- A project's initiatives are sent first only to make the missing ones (counted when added), then
    -- again once its tasks are read, to bring them up to date with their status (counted then).
    -- An entry already here counts once per run: the first time this run meets it.
    IF v_status IN ('added', 'updated', 'present', 'deleted') AND NOT v_seen
       AND NOT (coalesce(v_row ->> 'create_only', '') = 'true' AND v_status IN ('present', 'deleted')) THEN
      IF v_status <> 'added' THEN
        UPDATE pm.import_sources SET seen_job_id = p_job_id WHERE source = v_job.source AND external_id = v_row ->> 'external_id';
      END IF;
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
