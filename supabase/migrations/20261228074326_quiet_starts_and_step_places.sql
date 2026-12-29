-- Work started quietly (notify: false) stays quiet: its steps do not read as
-- new to the people who have them or to whoever started it, and what changes
-- on them later still does. A late step's notice says which piece of work the
-- step is in, since many runs of one template have steps by the same name.
--
-- Safe to run twice. Older code keeps working with it.
SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION pm.late_template_steps(p_today date)
RETURNS TABLE (task_id uuid, title text, due_date date, project_id uuid, owner_id uuid, run_name text)
LANGUAGE sql
STABLE
SET search_path = pg_catalog
AS $$
  SELECT t.id, t.title, left(t.due_date, 10)::date, t.project_id, CASE WHEN r.initiative_id IS NULL THEN r.run_by ELSE coalesce(section.owner_member_id, r.run_by) END,
    coalesce(section.name, r.snapshot ->> 'run_name', r.snapshot ->> 'name', 'Template')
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
      SELECT n.person, count(*)::integer AS steps, (array_agg(left(n.run_name, 120) || ': ' || left(n.title, 200) ORDER BY n.due_date, n.title, n.task_id))[1] AS first, min(n.due_date) AS due,
        (array_agg(n.task_id ORDER BY n.due_date, n.title, n.task_id))[1] AS task_id,
        CASE WHEN count(DISTINCT n.project_id) = 1 THEN (array_agg(n.project_id))[1] END AS project_id
      FROM late_step_news n JOIN pm.team_members m ON m.id = n.person
      WHERE n.pass = v_pass AND m.status = 'active' AND m.role <> 'agent' AND m.notification_prefs -> 'task_updates' IS DISTINCT FROM 'false'::jsonb
      GROUP BY n.person
    LOOP
      PERFORM pm.upsert_notification(v_person.person,
        CASE WHEN v_pass = 'ask' THEN CASE WHEN v_person.steps = 1 THEN 'When will this be done?' ELSE v_person.steps || ' steps need a new date' END
          ELSE CASE WHEN v_person.steps = 1 THEN 'A late step has no new date' ELSE v_person.steps || ' late steps have no new date' END END,
        -- Many runs of one template have steps by the same name, so it says which.
        v_person.first || ' was due ' || to_char(v_person.due, 'FMMonth FMDD') || CASE WHEN v_person.steps = 1 THEN '.' ELSE ', and ' || (v_person.steps - 1) || ' more.' END,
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
    -- Nor do its steps read as new to whoever has them or made them; what changes on them from here does.
    INSERT INTO pm.task_views (task_id, member_id, seen_at)
    SELECT t.id, person.id, now()
    FROM pm.task_template_run_tasks l
    JOIN pm.tasks t ON t.id = l.task_id
    CROSS JOIN LATERAL (
      SELECT a.member_id AS id FROM pm.task_assignees a WHERE a.task_id IN (t.id, t.parent_task_id)
      UNION
      SELECT t.created_by WHERE t.created_by IS NOT NULL
    ) person
    WHERE l.run_id = v_run
    ON CONFLICT DO NOTHING;
  END IF;

  RETURN jsonb_build_object('run_id', v_run, 'replayed', false,
    'initiative', CASE WHEN v_section.id IS NULL THEN NULL ELSE to_jsonb(v_section) END, 'tasks', v_tasks);
END;
$$;
REVOKE ALL ON FUNCTION pm.create_task_template_run(jsonb, jsonb, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION pm.create_task_template_run(jsonb, jsonb, jsonb) TO service_role;
