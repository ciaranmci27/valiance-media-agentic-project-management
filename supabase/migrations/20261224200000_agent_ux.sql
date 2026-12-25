-- Reminders ring by their owner's clock, and email addresses no longer belong to a project.
--
-- pm.send_due_reminders read every reminder in the workspace's zone (the first
-- Owner's), so someone elsewhere was rung at the Owner's 9 am, not their own.
-- It now uses the zone the reminder's owner set, else the workspace's. A zone
-- this database does not know falls back too, so one bad profile never stops
-- everyone's reminders.
--
-- An address linked to a project keeps receiving mail in its inbox, filed by who
-- wrote it. Mail already filed keeps its project. Unlinking matters now that no
-- screen shows the link: deleting a project for good deleted its address too.
--
-- Safe to run twice. Older code keeps working with it.
SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION pm.send_due_reminders(p_now timestamptz DEFAULT now())
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pm
AS $$
DECLARE
  workspace_zone text := pm.workspace_timezone();
  due record;
  due_at timestamptz;
  sent integer := 0;
BEGIN
  FOR due IN
    SELECT r.id, r.owner_id, r.title, r.project_id, r.task_id,
           t.title AS task_title, p.name AS project_name,
           r.remind_on + COALESCE(r.remind_at, time '08:00') AS local_due,
           CASE WHEN o.timezone_set THEN o.timezone END AS owner_zone
    FROM pm.reminders r
    JOIN pm.team_members o ON o.id = r.owner_id
    LEFT JOIN pm.tasks t ON t.id = r.task_id
    LEFT JOIN pm.projects p ON p.id = r.project_id
    WHERE r.status = 'open'
      AND r.deleted_at IS NULL
      AND (r.task_id IS NULL OR t.deleted_at IS NULL)
      AND (r.project_id IS NULL OR p.deleted_at IS NULL)
      AND r.notified_at IS NULL
      -- No zone is more than a day ahead of UTC.
      AND r.remind_on <= (p_now AT TIME ZONE 'UTC')::date + 1
    ORDER BY r.remind_on, r.remind_at NULLS FIRST
    FOR UPDATE OF r SKIP LOCKED
  LOOP
    BEGIN
      due_at := due.local_due AT TIME ZONE COALESCE(due.owner_zone, workspace_zone);
    EXCEPTION WHEN invalid_parameter_value THEN
      due_at := due.local_due AT TIME ZONE workspace_zone;
    END;
    CONTINUE WHEN due_at > p_now;
    PERFORM pm.upsert_notification(
      due.owner_id,
      'Reminder',
      due.title || CASE
        WHEN due.task_title IS NOT NULL THEN ' (' || due.task_title || ')'
        WHEN due.project_name IS NOT NULL THEN ' (' || due.project_name || ')'
        ELSE ''
      END,
      CASE
        WHEN due.task_id IS NOT NULL THEN '/tasks/' || due.task_id::text
        ELSE '/reminders'
      END,
      'reminder',
      due.id::text
    );
    UPDATE pm.reminders SET notified_at = p_now WHERE id = due.id;
    sent := sent + 1;
  END LOOP;
  RETURN sent;
END;
$$;

REVOKE ALL ON FUNCTION pm.send_due_reminders(timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION pm.send_due_reminders(timestamptz) TO service_role;

UPDATE pm.endpoints SET project_id = NULL WHERE project_id IS NOT NULL;
