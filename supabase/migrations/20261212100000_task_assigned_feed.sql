-- task.assigned on the event feed: a task given to an agent wakes it.
--
-- One feed row for each agent added to a task's assignees, whoever adds it
-- (the app, REST, MCP, delegate_task in either mode, a reassign, imports),
-- routed to that agent (member_id and agent_id), with the task's ids and
-- who did it (actor_id), so an agent skips an assignment it made itself.
-- People are never routed here (their notifications tell them). Someone
-- already on the task adds nothing: every writer inserts assignees with ON
-- CONFLICT DO NOTHING, which fires no insert trigger. A task in Trash adds
-- nothing. The API serves it only to a caller that asks for it by name
-- (types=task.assigned), so a harness built before it never meets it.
--
-- Server only. Additive and safe to run twice. The previous release's code
-- never lists the new rows: its feed reads only the types it knows.

CREATE OR REPLACE FUNCTION pm.feed_task_assigned()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pm
AS $$
DECLARE
  v_task pm.tasks;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pm.team_members m WHERE m.id = NEW.member_id AND m.role = 'agent') THEN
    RETURN NULL;
  END IF;
  SELECT * INTO v_task FROM pm.tasks WHERE id = NEW.task_id;
  IF NOT FOUND OR v_task.deleted_at IS NOT NULL THEN
    RETURN NULL;
  END IF;
  INSERT INTO pm.event_feed (event_type, member_id, agent_id, project_id, subject_type, subject_id, data)
  VALUES ('task.assigned', NEW.member_id, NEW.member_id, v_task.project_id, 'task', v_task.id, jsonb_build_object(
    'task', jsonb_build_object(
      'id', v_task.id,
      'project_id', v_task.project_id,
      'parent_task_id', v_task.parent_task_id,
      'status', v_task.status
    ),
    'actor_id', pm.webhook_actor_id()
  ));
  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION pm.feed_task_assigned() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS feed_task_assigned ON pm.task_assignees;
CREATE TRIGGER feed_task_assigned
  AFTER INSERT ON pm.task_assignees
  FOR EACH ROW EXECUTE FUNCTION pm.feed_task_assigned();
