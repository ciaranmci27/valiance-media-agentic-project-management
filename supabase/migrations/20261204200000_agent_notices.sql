-- Agent notices live in AI Agents.
--
-- Notifications is for what happens to a person's work and team; everything
-- about agents (an agent went offline, came back or spent its budget, its
-- suggestions, goals, autonomous work and messages, an assistant that stopped
-- working, an agent's question that expired, a reply draft it wrote) shows in
-- the AI Agents home instead, for everyone who has it. One list each, so the
-- bell and the AI Agents entry never count the same thing.
--
-- - pm.notification_is_agent(category): whether a notice is about agents.
--   Mirrors isAgentCategory (src/lib/notifications.ts).
-- - pm.notification_scoped_feed, _unread_count, _view_count, _open_updates,
--   _update_groups, _group_total and _group_rows: the Updates reads of
--   20261127003300 with p_scope last: NULL or 'all' (every Update, as the
--   unscoped functions answer), 'team' (everything but agent notices:
--   Notifications for someone with AI Agents) or 'agents' (agent notices
--   alone: the AI Agents home). New names rather than a new argument on the
--   old ones, so no call is ever ambiguous between two versions. Server only.
--
-- Additive and safe to run twice: new functions only, every one CREATE OR
-- REPLACE. The unscoped functions are left as they are, so the previous
-- release's code reads the same answers as before.

CREATE OR REPLACE FUNCTION pm.notification_is_agent(p_category text)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
SET search_path = pm
AS $$
  SELECT coalesce(p_category IN (
    'agent_suggestions', 'agent_goals', 'agent_autonomous', 'agent_activity', 'agent_message',
    'agent_offline', 'agent_back', 'agent_budget', 'assistant_alert',
    'question', 'question_asked', 'question_expired', 'approval_requested', 'reply_draft', 'findings_nudge'
  ), false)
$$;

REVOKE ALL ON FUNCTION pm.notification_is_agent(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION pm.notification_is_agent(text) TO service_role;

-- Whether a notice belongs to a scope: all (or none named), team, agents.
CREATE OR REPLACE FUNCTION pm.notification_in_scope(p_category text, p_scope text)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
SET search_path = pm
AS $$
  SELECT CASE coalesce(p_scope, 'all')
    WHEN 'team' THEN NOT pm.notification_is_agent(p_category)
    WHEN 'agents' THEN pm.notification_is_agent(p_category)
    ELSE true
  END
$$;

REVOKE ALL ON FUNCTION pm.notification_in_scope(text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION pm.notification_in_scope(text, text) TO service_role;

-- How many Updates a member's view holds in a scope: the same rows
-- pm.notification_scoped_feed lists, without paging.
CREATE OR REPLACE FUNCTION pm.notification_scoped_view_count(p_member_id uuid, p_view text DEFAULT 'updates', p_scope text DEFAULT NULL)
RETURNS integer
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pm
AS $$
  SELECT count(*)::integer
  FROM pm.team_member_notifications n
  WHERE n.user_id = p_member_id
    AND n.cleared_at IS NULL
    AND NOT pm.notification_is_receipt(n.category)
    AND NOT pm.notification_announces_block(n.user_id, n.entity_type, n.entity_id, n.category, n.actor_id)
    AND pm.notification_in_scope(n.category, p_scope)
    AND CASE p_view
      WHEN 'done' THEN n.done_at IS NOT NULL
      WHEN 'unread' THEN n.done_at IS NULL AND NOT n.is_read
      ELSE n.done_at IS NULL
    END
    AND NOT EXISTS (
      SELECT 1 FROM pm.member_snoozes s
      WHERE s.member_id = p_member_id AND s.item_kind = 'notification' AND s.item_id = n.id AND s.until > now()
    )
$$;

REVOKE ALL ON FUNCTION pm.notification_scoped_view_count(uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION pm.notification_scoped_view_count(uuid, text, text) TO service_role;

-- A member's open Updates in a scope (not done, receipts, cleared and
-- snoozed left out), narrowed to notices from agents and to some projects
-- when asked.
CREATE OR REPLACE FUNCTION pm.notification_scoped_open_updates(
  p_member_id uuid,
  p_from_agents boolean DEFAULT false,
  p_project_ids uuid[] DEFAULT NULL,
  p_scope text DEFAULT NULL
) RETURNS SETOF pm.team_member_notifications
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pm
AS $$
  SELECT n.*
  FROM pm.team_member_notifications n
  WHERE n.user_id = p_member_id
    AND n.cleared_at IS NULL
    AND n.done_at IS NULL
    AND NOT pm.notification_is_receipt(n.category)
    AND NOT pm.notification_announces_block(n.user_id, n.entity_type, n.entity_id, n.category, n.actor_id)
    AND pm.notification_in_scope(n.category, p_scope)
    AND NOT EXISTS (
      SELECT 1 FROM pm.member_snoozes s
      WHERE s.member_id = p_member_id AND s.item_kind = 'notification' AND s.item_id = n.id AND s.until > now()
    )
    AND (NOT coalesce(p_from_agents, false)
      OR EXISTS (SELECT 1 FROM pm.team_members a WHERE a.id = n.actor_id AND a.role = 'agent'))
    AND (p_project_ids IS NULL OR cardinality(p_project_ids) = 0 OR n.project_id = ANY (p_project_ids))
$$;

REVOKE ALL ON FUNCTION pm.notification_scoped_open_updates(uuid, boolean, uuid[], text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION pm.notification_scoped_open_updates(uuid, boolean, uuid[], text) TO service_role;

-- Updates grouped, in a scope: the latest row of each group with how many
-- it holds and how many are unread, newest group first, keyset paged on the
-- latest row's (created_at, id).
CREATE OR REPLACE FUNCTION pm.notification_scoped_update_groups(
  p_member_id uuid,
  p_limit integer DEFAULT 30,
  p_before_at timestamptz DEFAULT NULL,
  p_before_id uuid DEFAULT NULL,
  p_from_agents boolean DEFAULT false,
  p_project_ids uuid[] DEFAULT NULL,
  p_scope text DEFAULT NULL
) RETURNS TABLE (
  id uuid,
  title text,
  message text,
  link text,
  is_read boolean,
  entity_type text,
  entity_id text,
  category text,
  project_id uuid,
  actor_id uuid,
  created_at timestamptz,
  group_key text,
  group_count integer,
  unread_count integer
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pm
AS $$
  WITH ranked AS (
    SELECT o.*,
      pm.notification_group_key(o.entity_type, o.entity_id, o.id) AS gkey,
      row_number() OVER (PARTITION BY pm.notification_group_key(o.entity_type, o.entity_id, o.id) ORDER BY o.created_at DESC, o.id DESC) AS rn,
      count(*) OVER (PARTITION BY pm.notification_group_key(o.entity_type, o.entity_id, o.id)) AS cnt,
      count(*) FILTER (WHERE NOT o.is_read) OVER (PARTITION BY pm.notification_group_key(o.entity_type, o.entity_id, o.id)) AS unread
    FROM pm.notification_scoped_open_updates(p_member_id, p_from_agents, p_project_ids, p_scope) o
  )
  SELECT r.id, r.title, r.message, r.link, r.is_read, r.entity_type, r.entity_id, r.category, r.project_id, r.actor_id,
    r.created_at, r.gkey, r.cnt::integer, r.unread::integer
  FROM ranked r
  WHERE r.rn = 1
    AND (p_before_at IS NULL OR (r.created_at, r.id) < (p_before_at, coalesce(p_before_id, 'ffffffff-ffff-ffff-ffff-ffffffffffff'::uuid)))
  ORDER BY r.created_at DESC, r.id DESC
  LIMIT least(greatest(coalesce(p_limit, 30), 1), 100)
$$;

REVOKE ALL ON FUNCTION pm.notification_scoped_update_groups(uuid, integer, timestamptz, uuid, boolean, uuid[], text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION pm.notification_scoped_update_groups(uuid, integer, timestamptz, uuid, boolean, uuid[], text) TO service_role;

-- How many groups those Updates make, with the same filters and scope.
CREATE OR REPLACE FUNCTION pm.notification_scoped_group_total(
  p_member_id uuid,
  p_from_agents boolean DEFAULT false,
  p_project_ids uuid[] DEFAULT NULL,
  p_scope text DEFAULT NULL
) RETURNS integer
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pm
AS $$
  SELECT count(DISTINCT pm.notification_group_key(o.entity_type, o.entity_id, o.id))::integer
  FROM pm.notification_scoped_open_updates(p_member_id, p_from_agents, p_project_ids, p_scope) o
$$;

REVOKE ALL ON FUNCTION pm.notification_scoped_group_total(uuid, boolean, uuid[], text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION pm.notification_scoped_group_total(uuid, boolean, uuid[], text) TO service_role;

-- One group's open Updates in a scope, newest first, keyset paged on (created_at, id).
CREATE OR REPLACE FUNCTION pm.notification_scoped_group_rows(
  p_member_id uuid,
  p_group_key text,
  p_limit integer DEFAULT 30,
  p_before_at timestamptz DEFAULT NULL,
  p_before_id uuid DEFAULT NULL,
  p_scope text DEFAULT NULL
) RETURNS SETOF pm.team_member_notifications
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pm
AS $$
  SELECT o.*
  FROM pm.notification_scoped_open_updates(p_member_id, false, NULL, p_scope) o
  WHERE pm.notification_group_key(o.entity_type, o.entity_id, o.id) = p_group_key
    AND (p_before_at IS NULL OR (o.created_at, o.id) < (p_before_at, coalesce(p_before_id, 'ffffffff-ffff-ffff-ffff-ffffffffffff'::uuid)))
  ORDER BY o.created_at DESC, o.id DESC
  LIMIT least(greatest(coalesce(p_limit, 30), 1), 100)
$$;

REVOKE ALL ON FUNCTION pm.notification_scoped_group_rows(uuid, text, integer, timestamptz, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION pm.notification_scoped_group_rows(uuid, text, integer, timestamptz, uuid, text) TO service_role;

-- A member's Updates in a scope: view updates (not done), unread, or done
-- (newest done first). Receipts, cleared and snoozed rows never show.
-- Keyset paged on (created_at, id), or (done_at, id) for done.
CREATE OR REPLACE FUNCTION pm.notification_scoped_feed(
  p_member_id uuid,
  p_view text DEFAULT 'updates',
  p_limit integer DEFAULT 30,
  p_before_at timestamptz DEFAULT NULL,
  p_before_id uuid DEFAULT NULL,
  p_scope text DEFAULT NULL
) RETURNS SETOF pm.team_member_notifications
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pm
AS $$
  SELECT n.*
  FROM pm.team_member_notifications n
  WHERE n.user_id = p_member_id
    AND n.cleared_at IS NULL
    AND NOT pm.notification_is_receipt(n.category)
    AND NOT pm.notification_announces_block(n.user_id, n.entity_type, n.entity_id, n.category, n.actor_id)
    AND pm.notification_in_scope(n.category, p_scope)
    AND CASE p_view
      WHEN 'done' THEN n.done_at IS NOT NULL
      WHEN 'unread' THEN n.done_at IS NULL AND NOT n.is_read
      ELSE n.done_at IS NULL
    END
    AND NOT EXISTS (
      SELECT 1 FROM pm.member_snoozes s
      WHERE s.member_id = p_member_id AND s.item_kind = 'notification' AND s.item_id = n.id AND s.until > now()
    )
    AND (
      p_before_at IS NULL
      OR (CASE WHEN p_view = 'done' THEN n.done_at ELSE n.created_at END, n.id) < (p_before_at, coalesce(p_before_id, 'ffffffff-ffff-ffff-ffff-ffffffffffff'::uuid))
    )
  ORDER BY CASE WHEN p_view = 'done' THEN n.done_at ELSE n.created_at END DESC, n.id DESC
  LIMIT least(greatest(coalesce(p_limit, 30), 1), 100)
$$;

REVOKE ALL ON FUNCTION pm.notification_scoped_feed(uuid, text, integer, timestamptz, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION pm.notification_scoped_feed(uuid, text, integer, timestamptz, uuid, text) TO service_role;

-- How many of a member's Updates in a scope are unread: the bell's count
-- (scope team for someone with AI Agents), or the AI home's (scope agents).
CREATE OR REPLACE FUNCTION pm.notification_scoped_unread_count(p_member_id uuid, p_scope text DEFAULT NULL)
RETURNS integer
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pm
AS $$
  SELECT count(*)::integer
  FROM pm.team_member_notifications n
  WHERE n.user_id = p_member_id
    AND n.cleared_at IS NULL
    AND n.done_at IS NULL
    AND NOT n.is_read
    AND NOT pm.notification_is_receipt(n.category)
    AND NOT pm.notification_announces_block(n.user_id, n.entity_type, n.entity_id, n.category, n.actor_id)
    AND pm.notification_in_scope(n.category, p_scope)
    AND NOT EXISTS (
      SELECT 1 FROM pm.member_snoozes s
      WHERE s.member_id = p_member_id AND s.item_kind = 'notification' AND s.item_id = n.id AND s.until > now()
    )
$$;

REVOKE ALL ON FUNCTION pm.notification_scoped_unread_count(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION pm.notification_scoped_unread_count(uuid, text) TO service_role;
