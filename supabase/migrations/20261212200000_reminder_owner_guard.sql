-- ------------------------------------------------------------
-- Who a reminder is for changes only by the API's rule: an agent or a task
-- manager (tasks.manage_all). Row security lets anyone who can see a shared
-- reminder update it (tick it off, move its date), which also let them give
-- it to someone else, or take it, by writing owner_id directly. This guard
-- refuses that change from a signed-in member who is neither. The service
-- role (the API, MCP and background jobs, no signed-in member) is not
-- touched: the API checks its own rule there.
-- Additive: one function and one trigger; re-runs safely.
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION pm.guard_reminder_owner_change()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pm
AS $$
BEGIN
  IF auth.uid() IS NULL
    OR pm.current_team_member_role() = 'agent'
    OR pm.has_permission('tasks.manage_all') THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'Only an agent or a task manager can change who a reminder is for'
    USING ERRCODE = '42501';
END;
$$;

REVOKE ALL ON FUNCTION pm.guard_reminder_owner_change() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS reminders_guard_owner_change ON pm.reminders;
CREATE TRIGGER reminders_guard_owner_change
  BEFORE UPDATE OF owner_id ON pm.reminders
  FOR EACH ROW
  WHEN (NEW.owner_id IS DISTINCT FROM OLD.owner_id)
  EXECUTE FUNCTION pm.guard_reminder_owner_change();
