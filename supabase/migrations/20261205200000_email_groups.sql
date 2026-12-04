-- Email groups: shared inboxes work like groups, and Settings > Email is by role.
--
-- 1. A shared inbox is read by its members only. Members are people
--    (pm.inbox_access, as before) and groups (pm.inbox_group_access, new: the
--    people in a live group read it for as long as they are in it). Managing
--    inboxes (inbound_email.manage) creates them, changes their settings and
--    chooses their members, but no longer reads every one; an Owner adds
--    themselves in one click. A member's role is Handler when they (or their
--    group) are one of its handlers (pm.inbox_handlers), Member otherwise.
-- 2. Nobody loses access: everyone who read a shared inbox only through
--    inbound_email.manage (on the app or the API) becomes a member of each
--    shared inbox, marked added_by_migration so Settings can tell Owners who
--    was added.
-- 3. Role defaults: Members read the shared inboxes they are in
--    (inbound_email.read) and still never see sending or setup. Admins get
--    inbound_email.manage only in the next release's
--    20261205250000_email_groups_admin_default.sql: on this release's
--    predecessor, managing still reads every shared inbox, so granting it here
--    would open their mail before the new code is live.
-- 4. Two new permissions, Owners by role and grantable:
--    inbound_email.setup (Settings > Email > Mail server: the relay domain and
--    workspace mail rules; module inbox) and agents.hire (hiring an agent;
--    module agents). A person granted inbound_email.manage by name also gets
--    inbound_email.setup, so the relay domain stays theirs. Live keys keep
--    what they could do: a person's key with inbound_email.manage gains
--    inbound_email.setup, and an Owner's key with team.manage gains
--    agents.hire. Agents never get inbound_email.setup.
--    Steps 2 to 4 run once, the first time the column is added, so a re-run
--    never grants again what a workspace took away.
-- 5. Settings shows someone's personal inbox (that it exists, switching it
--    off) to Owners only, and the workspace's addresses, domains and sender
--    rules to whoever manages inboxes or sets up receiving, never to a
--    reader alone.
--
-- Additive and safe to run twice. The previous release's code ignores the
-- new table, column and permissions; it reads shared inboxes as before for
-- every member added here.

-- ---------------------------------------------------------------------------
-- 1. Group members of a shared inbox
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS pm.inbox_group_access (
  inbox_id uuid NOT NULL REFERENCES pm.inboxes(id) ON DELETE CASCADE,
  group_id uuid NOT NULL REFERENCES pm.groups(id) ON DELETE CASCADE,
  created_by uuid REFERENCES pm.team_members(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (inbox_id, group_id)
);
CREATE INDEX IF NOT EXISTS idx_inbox_group_access_group ON pm.inbox_group_access (group_id);

COMMENT ON TABLE pm.inbox_group_access IS
  'Groups that are members of a shared inbox: the people in a live group read it while they are in it. Written by the server only.';

ALTER TABLE pm.inbox_group_access ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS inbox_group_access_select ON pm.inbox_group_access;
CREATE POLICY inbox_group_access_select ON pm.inbox_group_access FOR SELECT TO authenticated
  USING (pm.can_read_inbox(inbox_group_access.inbox_id) OR pm.can_manage_inbox(inbox_group_access.inbox_id));

DROP POLICY IF EXISTS inbox_group_access_module_on ON pm.inbox_group_access;
CREATE POLICY inbox_group_access_module_on ON pm.inbox_group_access AS RESTRICTIVE FOR ALL TO authenticated
  USING ((select pm.module_enabled('inbox')));

REVOKE ALL ON pm.inbox_group_access FROM PUBLIC, anon, authenticated;
GRANT SELECT ON pm.inbox_group_access TO authenticated;
GRANT ALL ON pm.inbox_group_access TO service_role;

-- ---------------------------------------------------------------------------
-- 2. Nobody loses access: managers who read shared inboxes become members
-- ---------------------------------------------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'pm' AND table_name = 'inbox_access' AND column_name = 'added_by_migration'
  ) THEN
    ALTER TABLE pm.inbox_access ADD COLUMN added_by_migration boolean NOT NULL DEFAULT false;

    -- Who held inbound_email.manage before this release, on either channel:
    -- an Owner, a per-member allow, or a role default with no per-member deny.
    INSERT INTO pm.inbox_access (inbox_id, member_id, added_by_migration)
    SELECT i.id, m.id, true
    FROM pm.inboxes i
    CROSS JOIN pm.team_members m
    WHERE i.owner_member_id IS NULL
      AND (
        m.role = 'owner'
        OR EXISTS (
          SELECT 1 FROM (VALUES ('app'), ('api')) AS ch(channel)
          WHERE COALESCE(
            (SELECT o.effect = 'allow' FROM pm.team_member_permissions o
             WHERE o.member_id = m.id AND o.permission_key = 'inbound_email.manage' AND o.access_channel = ch.channel),
            EXISTS (SELECT 1 FROM pm.role_permissions r
                    WHERE r.role = m.role AND r.permission_key = 'inbound_email.manage' AND r.access_channel = ch.channel)
          )
        )
      )
      -- Already reading it through a group that handles it: nothing to add.
      AND NOT EXISTS (
        SELECT 1 FROM pm.inbox_handlers h
        JOIN pm.group_members gm ON gm.group_id = h.handler_group_id
        JOIN pm.groups g ON g.id = h.handler_group_id AND g.deleted_at IS NULL
        WHERE h.inbox_id = i.id AND gm.member_id = m.id
      )
    ON CONFLICT (inbox_id, member_id) DO NOTHING;

    -- Members read the shared inboxes they are in (inbound_email.read only
    -- ever opens inboxes someone added them to).
    INSERT INTO pm.role_permissions (role, permission_key, access_channel) VALUES
      ('member', 'inbound_email.read', 'app')
    ON CONFLICT DO NOTHING;

    -- A person given inbound_email.manage by name keeps the relay domain; never an agent.
    INSERT INTO pm.team_member_permissions (member_id, permission_key, access_channel, effect, created_by)
    SELECT grant_row.member_id, 'inbound_email.setup', grant_row.access_channel, grant_row.effect, grant_row.created_by
    FROM pm.team_member_permissions grant_row
    JOIN pm.team_members member ON member.id = grant_row.member_id
    WHERE grant_row.permission_key = 'inbound_email.manage' AND grant_row.effect = 'allow' AND member.role <> 'agent'
    ON CONFLICT DO NOTHING;

    -- A connected app's key never changes its access (api_keys_guard); here it
    -- keeps the same reach under the new names, so the guard is set aside for
    -- these updates alone. Each scope is still checked against the key's member.
    ALTER TABLE pm.api_keys DISABLE TRIGGER api_keys_guard;

    UPDATE pm.api_keys key
    SET scopes = key.scopes || ARRAY['inbound_email.setup']
    WHERE key.revoked_at IS NULL
      AND key.scopes @> ARRAY['inbound_email.manage']
      AND NOT key.scopes @> ARRAY['inbound_email.setup']
      AND EXISTS (SELECT 1 FROM pm.team_members member WHERE member.id = key.team_member_id AND member.role <> 'agent');

    UPDATE pm.api_keys key
    SET scopes = key.scopes || ARRAY['agents.hire']
    WHERE key.revoked_at IS NULL
      AND key.scopes @> ARRAY['team.manage']
      AND NOT key.scopes @> ARRAY['agents.hire']
      AND EXISTS (SELECT 1 FROM pm.team_members member WHERE member.id = key.team_member_id AND member.role = 'owner');

    ALTER TABLE pm.api_keys ENABLE TRIGGER api_keys_guard;
  END IF;
END;
$$;

COMMENT ON COLUMN pm.inbox_access.added_by_migration IS
  'Added by 20261205200000_email_groups.sql so nobody who read the inbox by managing inboxes lost it. Cleared when its members are next changed.';

-- ---------------------------------------------------------------------------
-- 3. Who reads an inbox: a shared one, its members only
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION pm.can_read_inbox(p_inbox_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pm
AS $$
  SELECT EXISTS (
    SELECT 1 FROM pm.inboxes i
    WHERE i.id = p_inbox_id
      AND CASE
        -- Shared: its members (people, the people in a member group, and
        -- those in a group that handles it), with inbound_email.read or
        -- inbound_email.manage. Managing alone no longer reads it.
        WHEN i.owner_member_id IS NULL THEN
          (pm.has_permission('inbound_email.read', 'app') OR pm.has_permission('inbound_email.manage', 'app'))
          AND (
            EXISTS (
              SELECT 1 FROM pm.inbox_access a
              WHERE a.inbox_id = i.id AND a.member_id = pm.current_team_member_id()
            )
            OR EXISTS (
              SELECT 1 FROM pm.inbox_group_access ga
              JOIN pm.group_members gm ON gm.group_id = ga.group_id
              JOIN pm.groups g ON g.id = ga.group_id AND g.deleted_at IS NULL
              WHERE ga.inbox_id = i.id AND gm.member_id = pm.current_team_member_id()
            )
            OR EXISTS (
              SELECT 1 FROM pm.inbox_handlers h
              JOIN pm.group_members gm ON gm.group_id = h.handler_group_id
              JOIN pm.groups g ON g.id = h.handler_group_id AND g.deleted_at IS NULL
              WHERE h.inbox_id = i.id AND gm.member_id = pm.current_team_member_id()
            )
          )
        -- Personal: its owner and the people it was shared with, while the
        -- Inbox is on; an Owner who manages inboxes only while the workspace
        -- allows Owners to (Admins manage shared inboxes now, never this).
        ELSE
          (
            pm.module_enabled('inbox')
            AND (
              i.owner_member_id = pm.current_team_member_id()
              OR EXISTS (
                SELECT 1 FROM pm.inbox_access a
                WHERE a.inbox_id = i.id AND a.member_id = pm.current_team_member_id()
              )
              OR EXISTS (
                SELECT 1 FROM pm.inbox_handlers h
                JOIN pm.group_members gm ON gm.group_id = h.handler_group_id
                JOIN pm.groups g ON g.id = h.handler_group_id AND g.deleted_at IS NULL
                WHERE h.inbox_id = i.id AND gm.member_id = pm.current_team_member_id()
              )
            )
          )
          OR (
            pm.has_permission('inbound_email.manage', 'app')
            AND COALESCE(pm.current_team_member_role(), '') = 'owner'
            AND COALESCE((SELECT s.owners_read_personal_inboxes FROM pm.business_settings s LIMIT 1), false)
          )
      END
  )
$$;

REVOKE ALL ON FUNCTION pm.can_read_inbox(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION pm.can_read_inbox(uuid) TO authenticated, service_role;

-- Managing is not reading: someone who manages inboxes adds others, and only
-- an Owner adds themselves to a shared inbox. A personal inbox's owner shares
-- it with others, never needs a row for themselves.
DROP POLICY IF EXISTS email_inbox_access_not_self ON pm.inbox_access;
CREATE POLICY email_inbox_access_not_self ON pm.inbox_access AS RESTRICTIVE FOR INSERT TO authenticated
  WITH CHECK (member_id <> pm.current_team_member_id() OR COALESCE(pm.current_team_member_role(), '') = 'owner');
-- Nor by changing a row into their own.
DROP POLICY IF EXISTS email_inbox_access_not_self_update ON pm.inbox_access;
CREATE POLICY email_inbox_access_not_self_update ON pm.inbox_access AS RESTRICTIVE FOR UPDATE TO authenticated
  USING (true)
  WITH CHECK (member_id <> pm.current_team_member_id() OR COALESCE(pm.current_team_member_role(), '') = 'owner');

-- Someone's personal inbox (that it exists, its health, switching it off) is
-- an Owner's to see in Settings, never an Admin's who manages shared inboxes.
DROP POLICY IF EXISTS email_inboxes_select ON pm.inboxes;
CREATE POLICY email_inboxes_select ON pm.inboxes FOR SELECT TO authenticated
  USING (
    pm.can_read_inbox(id)
    OR (pm.has_permission('inbound_email.manage') AND (owner_member_id IS NULL OR COALESCE(pm.current_team_member_role(), '') = 'owner'))
  );
DROP POLICY IF EXISTS email_inboxes_switch_personal ON pm.inboxes;
CREATE POLICY email_inboxes_switch_personal ON pm.inboxes FOR UPDATE TO authenticated
  USING (owner_member_id IS NOT NULL AND pm.has_permission('inbound_email.manage') AND COALESCE(pm.current_team_member_role(), '') = 'owner')
  WITH CHECK (owner_member_id IS NOT NULL AND pm.has_permission('inbound_email.manage') AND COALESCE(pm.current_team_member_role(), '') = 'owner');

-- The workspace's own domains, sender rules and project-less addresses are
-- setup, not mail: whoever manages inboxes or sets up receiving, never a
-- reader alone (Members read shared inboxes now).
DROP POLICY IF EXISTS own_domains_select ON pm.own_domains;
CREATE POLICY own_domains_select ON pm.own_domains FOR SELECT TO authenticated
  USING (pm.has_permission('inbound_email.manage') OR pm.has_permission('inbound_email.setup'));
DROP POLICY IF EXISTS email_sender_rules_select ON pm.sender_rules;
CREATE POLICY email_sender_rules_select ON pm.sender_rules FOR SELECT TO authenticated
  USING (pm.has_permission('inbound_email.manage') OR pm.has_permission('inbound_email.setup'));
DROP POLICY IF EXISTS email_project_addresses_select ON pm.endpoints;
CREATE POLICY email_project_addresses_select ON pm.endpoints FOR SELECT TO authenticated
  USING (
    (project_id IS NULL AND (pm.has_permission('inbound_email.manage') OR pm.has_permission('inbound_email.setup')))
    OR (pm.can_access_project(project_id) AND (pm.has_permission('contacts.read') OR pm.has_permission('inbound_email.read')))
  );

-- ---------------------------------------------------------------------------
-- 4. The new permissions' modules (their defaults, grants and keys are above, once)
-- ---------------------------------------------------------------------------
INSERT INTO pm.permission_modules (permission_key, module_id) VALUES
  ('inbound_email.setup', 'inbox'),
  ('agents.hire', 'agents')
ON CONFLICT (permission_key) DO UPDATE SET module_id = EXCLUDED.module_id;
