-- Make a shared inbox someone's personal inbox (Settings > Email, an Owner's
-- action). A company agent that becomes a person's assistant reads only that
-- person's personal inboxes, never a shared one, so the shared inbox only the
-- person and that agent read becomes the person's own.
--
-- 1. pm.make_inbox_personal(inbox, person) is the only way a shared inbox gets
--    an owner. It refuses unless the inbox is shared, the person is active and
--    on the team (owner, admin or member: never an agent or a guest), and
--    everyone who reads the inbox today is that person or one of that
--    person's own agents (its people and agents, the people in its live
--    member and handler groups, its handlers): nobody loses access. Then the
--    inbox is left as a personal inbox made fresh would be: the person's
--    agents read it by name (groups are a shared inbox's idea, so an agent
--    that read or handled it through a group gets its own row), the person
--    reads it as its owner (no access row of their own, and never its main
--    handler: that is one of their agents or nobody), and the routing only a
--    shared inbox uses goes (default assignee, default project, who gets its
--    decisions). Its mail, addresses, switches and triage stay. A personal
--    inbox never goes back to shared here.
-- 2. inboxes_guard_personal: a person still never changes an inbox's owner,
--    and now the server cannot give a shared inbox an owner either, except
--    through that function (pm.inbox_make_personal holds the inbox's id for
--    its one update). A personal inbox changing hands on the server is as
--    before.
--
-- Works with the previous release's code, which never gives a shared inbox an
-- owner. Additive and safe to run twice.

-- ---------------------------------------------------------------------------
-- 1. The guard: a shared inbox gets an owner only through the function
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION pm.inboxes_guard_personal()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pm
AS $$
DECLARE
  v_actor uuid := pm.current_team_member_id();
BEGIN
  IF NEW.owner_member_id IS DISTINCT FROM OLD.owner_member_id THEN
    IF v_actor IS NOT NULL THEN
      RAISE EXCEPTION 'An inbox never changes hands: a shared inbox stays shared, a personal one stays its owner''s.'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF OLD.owner_member_id IS NULL AND COALESCE(current_setting('pm.inbox_make_personal', true), '') <> NEW.id::text THEN
      RAISE EXCEPTION 'A shared inbox becomes someone''s personal inbox only through pm.make_inbox_personal, which checks nobody loses access.'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
  END IF;
  IF v_actor IS NULL THEN
    RETURN NEW;
  END IF;
  IF OLD.owner_member_id IS NULL OR OLD.owner_member_id = v_actor THEN
    RETURN NEW;
  END IF;
  IF (to_jsonb(NEW) - 'enabled' - 'updated_at' - 'routing_address')
     IS DISTINCT FROM (to_jsonb(OLD) - 'enabled' - 'updated_at' - 'routing_address') THEN
    RAISE EXCEPTION 'Only its owner changes a personal inbox. Others may turn it off or on.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION pm.inboxes_guard_personal() FROM PUBLIC, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 2. Make it personal
-- ---------------------------------------------------------------------------
-- The server calls it for an Owner only. Answers { inbox_id, owner_member_id,
-- agent_ids }: the person's agents that read it.
CREATE OR REPLACE FUNCTION pm.make_inbox_personal(p_inbox_id uuid, p_person_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_inbox pm.inboxes%ROWTYPE;
  v_person pm.team_members%ROWTYPE;
  v_losing uuid[];
  v_agents uuid[];
  v_group_handlers uuid[];
BEGIN
  SELECT * INTO v_inbox FROM pm.inboxes WHERE id = p_inbox_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'INBOX_NOT_FOUND: no such inbox' USING ERRCODE = 'P0002';
  END IF;
  IF v_inbox.owner_member_id IS NOT NULL THEN
    RAISE EXCEPTION 'INBOX_ALREADY_PERSONAL: it is someone''s personal inbox already' USING ERRCODE = 'P0001';
  END IF;
  SELECT * INTO v_person FROM pm.team_members WHERE id = p_person_id;
  IF NOT FOUND OR v_person.role NOT IN ('owner', 'admin', 'member') OR COALESCE(v_person.status, 'active') <> 'active' THEN
    RAISE EXCEPTION 'INBOX_PERSON_INVALID: a personal inbox belongs to an active person on the team, never an agent or a guest'
      USING ERRCODE = 'P0001';
  END IF;

  -- Everyone who reads it today, and whether they handle it.
  WITH readers AS (
    SELECT a.member_id, false AS via_group, false AS handles FROM pm.inbox_access a WHERE a.inbox_id = p_inbox_id
    UNION ALL
    SELECT h.handler_member_id, false, true FROM pm.inbox_handlers h
    WHERE h.inbox_id = p_inbox_id AND h.handler_member_id IS NOT NULL
    UNION ALL
    SELECT v_inbox.handler_member_id, false, true WHERE v_inbox.handler_member_id IS NOT NULL
    UNION ALL
    SELECT gm.member_id, true, false FROM pm.inbox_group_access ga
    JOIN pm.groups g ON g.id = ga.group_id AND g.deleted_at IS NULL
    JOIN pm.group_members gm ON gm.group_id = ga.group_id
    WHERE ga.inbox_id = p_inbox_id
    UNION ALL
    SELECT gm.member_id, true, true FROM pm.inbox_handlers h
    JOIN pm.groups g ON g.id = h.handler_group_id AND g.deleted_at IS NULL
    JOIN pm.group_members gm ON gm.group_id = h.handler_group_id
    WHERE h.inbox_id = p_inbox_id
  )
  SELECT
    array_agg(DISTINCT m.id) FILTER (WHERE m.id <> p_person_id AND NOT (m.role = 'agent' AND m.delegate_of = p_person_id)),
    array_agg(DISTINCT m.id) FILTER (WHERE m.id <> p_person_id),
    array_agg(DISTINCT m.id) FILTER (WHERE m.id <> p_person_id AND r.via_group AND r.handles)
  INTO v_losing, v_agents, v_group_handlers
  FROM readers r
  JOIN pm.team_members m ON m.id = r.member_id;

  IF v_losing IS NOT NULL THEN
    RAISE EXCEPTION 'INBOX_READERS_WOULD_LOSE_ACCESS: % would lose access', array_to_string(v_losing, ', ')
      USING ERRCODE = 'P0001', DETAIL = array_to_string(v_losing, ',');
  END IF;
  v_agents := COALESCE(v_agents, '{}');
  v_group_handlers := COALESCE(v_group_handlers, '{}');

  -- The person's agents read it by name, and those that handled it through a group handle it by name.
  INSERT INTO pm.inbox_access (inbox_id, member_id, created_by)
  SELECT p_inbox_id, a.id, p_person_id FROM unnest(v_agents) AS a(id)
  ON CONFLICT DO NOTHING;
  INSERT INTO pm.inbox_handlers (inbox_id, handler_member_id, is_primary)
  SELECT p_inbox_id, a.id, false FROM unnest(v_group_handlers) AS a(id)
  WHERE NOT EXISTS (SELECT 1 FROM pm.inbox_handlers h WHERE h.inbox_id = p_inbox_id AND h.handler_member_id = a.id);
  -- No groups: whoever joins one later never reads someone's personal inbox.
  DELETE FROM pm.inbox_handlers WHERE inbox_id = p_inbox_id AND handler_group_id IS NOT NULL;
  DELETE FROM pm.inbox_group_access WHERE inbox_id = p_inbox_id;
  -- The person reads it as its owner, and has it sorted by their agents.
  DELETE FROM pm.inbox_handlers WHERE inbox_id = p_inbox_id AND handler_member_id = p_person_id AND NOT is_primary;
  DELETE FROM pm.inbox_access WHERE inbox_id = p_inbox_id AND member_id = p_person_id;

  PERFORM set_config('pm.inbox_make_personal', p_inbox_id::text, true);
  UPDATE pm.inboxes SET
    owner_member_id = p_person_id,
    handler_member_id = CASE WHEN handler_member_id = p_person_id THEN NULL ELSE handler_member_id END,
    default_assignee_member_id = NULL,
    default_assignee_group_id = NULL,
    default_project_id = NULL,
    decision_member_id = NULL,
    decision_group_id = NULL,
    updated_at = now()
  WHERE id = p_inbox_id;
  PERFORM set_config('pm.inbox_make_personal', '', true);

  RETURN jsonb_build_object('inbox_id', p_inbox_id, 'owner_member_id', p_person_id, 'agent_ids', to_jsonb(v_agents));
END;
$$;

COMMENT ON FUNCTION pm.make_inbox_personal(uuid, uuid) IS
  'Makes a shared inbox the person''s personal inbox, only when everyone who reads it is that person or their own agents. The only way a shared inbox gets an owner (inboxes_guard_personal). The server calls it for an Owner only.';

REVOKE ALL ON FUNCTION pm.make_inbox_personal(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION pm.make_inbox_personal(uuid, uuid) TO service_role;
