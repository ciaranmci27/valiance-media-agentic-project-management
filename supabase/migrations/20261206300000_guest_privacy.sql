-- A Guest (a client) sees only the people on their own projects.
--
-- pm.get_team_directory() is callable by every signed-in member (installs'
-- own code may call it from the browser). It answered every member's name,
-- picture, role and status to anyone holding team.read on the app, and
-- Guests hold team.read by default. Now a Guest gets only themselves and the
-- members of the live projects they are on, each person as 'member' and each
-- agent as 'agent' (the kind, never the role behind it). Everyone else reads
-- it as before.
--
-- The read rules on pm.agent_owners, pm.groups, pm.group_members,
-- pm.agent_owner_groups and pm.agent_audience no longer let a guest's
-- team.read read every row (below).
--
-- No permission row changes: a Guest keeps team.read, and what it returns
-- to them is narrowed here and in the server's reads (lib/team/guest-reach).
--
-- Additive and safe to run twice: CREATE OR REPLACE FUNCTION with the same
-- signature keeps its grants, and each policy is dropped and made again. The
-- previous release's code never calls the function, and staff read these
-- tables exactly as before.

CREATE OR REPLACE FUNCTION pm.get_team_directory()
RETURNS TABLE (id uuid, name text, avatar text, role text, status text)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pm
AS $$
  WITH me AS (
    SELECT pm.current_team_member_id() AS id,
           coalesce(pm.current_team_member_role() = 'guest', false) AS guest
  )
  SELECT member.id, member.name, member.avatar,
         CASE WHEN me.guest AND member.id <> me.id
              THEN (CASE WHEN member.role = 'agent' THEN 'agent' ELSE 'member' END)
              ELSE member.role END,
         member.status
  FROM pm.team_members member
  CROSS JOIN me
  WHERE member.id = me.id
     OR (NOT me.guest AND pm.has_permission('team.read', 'app'))
     OR (me.guest AND pm.has_permission('team.read', 'app') AND EXISTS (
          SELECT 1
          FROM pm.project_members theirs
          JOIN pm.project_members mine ON mine.project_id = theirs.project_id
          JOIN pm.projects project ON project.id = theirs.project_id
          WHERE theirs.member_id = member.id
            AND mine.member_id = me.id
            AND project.deleted_at IS NULL))
  ORDER BY member.name
$$;

-- ---------------------------------------------------------------------------
-- Who owns, works with and belongs to what, never for a guest
-- ---------------------------------------------------------------------------
-- These five read rules let team.read read every row. A guest holds team.read
-- by default, so their own sign-in could read the agents' owners and
-- audiences and every group with its members straight from the database.
-- team.read now counts for everyone but a guest; every other arm (their own
-- rows, the groups they are in) stays exactly as it was, and staff read
-- exactly what they did.

DROP POLICY IF EXISTS agent_owners_select ON pm.agent_owners;
CREATE POLICY agent_owners_select ON pm.agent_owners FOR SELECT TO authenticated
  USING ((pm.has_permission('team.read') AND coalesce(pm.current_team_member_role(), '') <> 'guest') OR member_id = pm.current_team_member_id() OR agent_id = pm.current_team_member_id());

DROP POLICY IF EXISTS groups_select ON pm.groups;
CREATE POLICY groups_select ON pm.groups FOR SELECT TO authenticated
  USING ((pm.has_permission('team.read') AND coalesce(pm.current_team_member_role(), '') <> 'guest') OR pm.has_permission('team.manage') OR EXISTS (SELECT 1 FROM pm.group_members gm WHERE gm.group_id = groups.id AND gm.member_id = pm.current_team_member_id()));

DROP POLICY IF EXISTS group_members_select ON pm.group_members;
CREATE POLICY group_members_select ON pm.group_members FOR SELECT TO authenticated
  USING ((pm.has_permission('team.read') AND coalesce(pm.current_team_member_role(), '') <> 'guest') OR pm.has_permission('team.manage') OR member_id = pm.current_team_member_id());

DROP POLICY IF EXISTS agent_owner_groups_select ON pm.agent_owner_groups;
CREATE POLICY agent_owner_groups_select ON pm.agent_owner_groups FOR SELECT TO authenticated
  USING ((pm.has_permission('team.read') AND coalesce(pm.current_team_member_role(), '') <> 'guest') OR agent_id = pm.current_team_member_id() OR EXISTS (SELECT 1 FROM pm.group_members gm WHERE gm.group_id = agent_owner_groups.group_id AND gm.member_id = pm.current_team_member_id()));

DROP POLICY IF EXISTS agent_audience_select ON pm.agent_audience;
CREATE POLICY agent_audience_select ON pm.agent_audience FOR SELECT TO authenticated
  USING ((pm.has_permission('team.read') AND coalesce(pm.current_team_member_role(), '') <> 'guest') OR agent_id = pm.current_team_member_id());
