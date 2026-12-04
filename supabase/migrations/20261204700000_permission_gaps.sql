-- Permission gaps: every action reachable, safely, over the API and MCP.
--
-- 1. Initiatives get their own permissions, and nobody gains or loses
--    access by it. initiatives.read is the log (reading and writing it, as
--    tasks.read was; never a guest's, and initiatives.manage never opens
--    it); initiatives.manage creates and edits them (as tasks.create did). Reading initiatives still follows the
--    project, and Trash stays projects.manage's or the creator's. Every role
--    and per-member override on tasks.read is copied to initiatives.read on
--    the same channel, allow or deny, and on tasks.create to
--    initiatives.manage; live API keys gain initiatives.read where they hold
--    tasks.read and initiatives.manage where they hold tasks.create, a
--    connected app's key included. The log's row policy, its activity and
--    can_trash_record follow. Both permissions are core (no module row).
-- 2. Settings > Email scopes are real: keys that carried inbound_email.triage
--    (the scope its writes needed) gain inbound_email.manage; its reads still
--    take inbound_email.read. Keys of people (a connected app's included)
--    that reached their own inbox with tasks.read gain inbound_email.personal,
--    which every role holding it in the app now holds on the API as well.
-- 3. Team pay and credential sharing over the API: two functions the server
--    calls with the service role after its own checks (people only,
--    payouts.manage or credentials.manage), each doing what the app's RPC
--    does in one transaction, naming who acted.
--
-- Additive and safe to run twice. The previous release's code ignores the
-- new permissions; its initiative checks (tasks.create, tasks.read) still
-- hold for everyone the seeds below cover.

-- ---------------------------------------------------------------------------
-- 1. Initiative permissions: role defaults and per-member overrides
-- ---------------------------------------------------------------------------
INSERT INTO pm.role_permissions (role, permission_key, access_channel)
SELECT role, 'initiatives.read', access_channel
FROM pm.role_permissions
WHERE permission_key = 'tasks.read'
ON CONFLICT DO NOTHING;

INSERT INTO pm.role_permissions (role, permission_key, access_channel)
SELECT role, 'initiatives.manage', access_channel
FROM pm.role_permissions
WHERE permission_key = 'tasks.create'
ON CONFLICT DO NOTHING;

INSERT INTO pm.team_member_permissions (member_id, permission_key, access_channel, effect, created_by)
SELECT member_id, 'initiatives.read', access_channel, effect, created_by
FROM pm.team_member_permissions
WHERE permission_key = 'tasks.read'
ON CONFLICT DO NOTHING;

INSERT INTO pm.team_member_permissions (member_id, permission_key, access_channel, effect, created_by)
SELECT member_id, 'initiatives.manage', access_channel, effect, created_by
FROM pm.team_member_permissions
WHERE permission_key = 'tasks.create'
ON CONFLICT DO NOTHING;

-- ---------------------------------------------------------------------------
-- 2. inbound_email.personal on the API wherever it is held in the app
-- ---------------------------------------------------------------------------
INSERT INTO pm.role_permissions (role, permission_key, access_channel)
SELECT role, 'inbound_email.personal', 'api'
FROM pm.role_permissions
WHERE permission_key = 'inbound_email.personal' AND access_channel = 'app' AND role <> 'agent'
ON CONFLICT DO NOTHING;

INSERT INTO pm.team_member_permissions (member_id, permission_key, access_channel, effect, created_by)
SELECT override.member_id, 'inbound_email.personal', 'api', override.effect, override.created_by
FROM pm.team_member_permissions override
JOIN pm.team_members member ON member.id = override.member_id
WHERE override.permission_key = 'inbound_email.personal' AND override.access_channel = 'app' AND member.role <> 'agent'
ON CONFLICT DO NOTHING;

-- ---------------------------------------------------------------------------
-- Live keys gain the scopes that now gate what they could already do. A
-- connected app's key never changes its access (api_keys_guard); here it
-- keeps the same reach under the new names, so the guard is set aside for
-- these updates alone. Each scope is still checked against the key's member.
-- ---------------------------------------------------------------------------
ALTER TABLE pm.api_keys DISABLE TRIGGER api_keys_guard;

UPDATE pm.api_keys
SET scopes = scopes || ARRAY['initiatives.read']
WHERE revoked_at IS NULL
  AND scopes @> ARRAY['tasks.read']
  AND NOT scopes @> ARRAY['initiatives.read'];

UPDATE pm.api_keys
SET scopes = scopes || ARRAY['initiatives.manage']
WHERE revoked_at IS NULL
  AND scopes @> ARRAY['tasks.create']
  AND NOT scopes @> ARRAY['initiatives.manage'];

UPDATE pm.api_keys
SET scopes = scopes || ARRAY['inbound_email.manage']
WHERE revoked_at IS NULL
  AND scopes @> ARRAY['inbound_email.triage']
  AND NOT scopes @> ARRAY['inbound_email.manage'];

UPDATE pm.api_keys key
SET scopes = key.scopes || ARRAY['inbound_email.personal']
WHERE key.revoked_at IS NULL
  AND key.scopes @> ARRAY['tasks.read']
  AND NOT key.scopes @> ARRAY['inbound_email.personal']
  AND EXISTS (SELECT 1 FROM pm.team_members member WHERE member.id = key.team_member_id AND member.role <> 'agent');

ALTER TABLE pm.api_keys ENABLE TRIGGER api_keys_guard;

-- ---------------------------------------------------------------------------
-- Initiatives: row policies, activity and Trash read the new permissions
-- ---------------------------------------------------------------------------
-- Initiatives themselves stay readable by whoever can open the project (as
-- 20261126000100 has it); only the log reads the new permission.
DROP POLICY IF EXISTS initiatives_select ON pm.initiatives;
CREATE POLICY initiatives_select ON pm.initiatives FOR SELECT TO authenticated
  USING (pm.can_access_project(initiatives.project_id));

DROP POLICY IF EXISTS initiative_entries_select ON pm.initiative_entries;
CREATE POLICY initiative_entries_select ON pm.initiative_entries FOR SELECT TO authenticated
  USING (
    pm.can_access_project(initiative_entries.project_id)
    AND pm.has_permission('initiatives.read')
    AND coalesce(pm.current_team_member_role(), '') <> 'guest'
    AND EXISTS (
      SELECT 1 FROM pm.initiatives i
      WHERE i.id = initiative_entries.initiative_id AND i.deleted_at IS NULL
    )
  );

-- The log's activity reads like the log: initiatives.read, never a guest's.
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

CREATE OR REPLACE FUNCTION pm.can_trash_record(p_table text, p_id uuid)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pm
AS $$
DECLARE
  me uuid := pm.current_team_member_id();
  allowed boolean := false;
BEGIN
  IF me IS NULL THEN
    RETURN false;
  END IF;
  CASE p_table
    WHEN 'projects' THEN
      SELECT pm.has_permission('projects.manage') AND (
        pm.has_permission('projects.read_all')
        OR EXISTS (SELECT 1 FROM pm.project_members WHERE project_id = p_id AND member_id = me)
      ) INTO allowed;
    WHEN 'tasks' THEN
      -- A subtask can also go by whoever manages its parent as an assignee.
      SELECT pm.can_access_project(project_id) AND (
        pm.has_permission('tasks.manage_all') OR (
          parent_task_id IS NOT NULL AND pm.has_permission('tasks.manage_assigned') AND EXISTS (
            SELECT 1 FROM pm.task_assignees assignment
            WHERE assignment.task_id = tasks.parent_task_id AND assignment.member_id = me
          )
        )
      ) INTO allowed FROM pm.tasks WHERE id = p_id;
    WHEN 'task_comments' THEN
      SELECT pm.can_access_task(task_id) AND (user_id = me OR pm.has_permission('tasks.manage_all'))
      INTO allowed FROM pm.task_comments WHERE id = p_id;
    WHEN 'task_files' THEN
      SELECT pm.can_access_task(task_id) AND (added_by = me OR pm.has_permission('files.manage'))
      INTO allowed FROM pm.task_files WHERE id = p_id;
    WHEN 'reminders' THEN
      SELECT pm.can_see_reminder(owner_id, project_id, task_id)
        AND (owner_id = me OR created_by = me OR pm.has_permission('tasks.manage_all'))
      INTO allowed FROM pm.reminders WHERE id = p_id;
    WHEN 'project_credentials' THEN
      SELECT pm.has_permission('credentials.manage') AND pm.can_access_project(project_id)
      INTO allowed FROM pm.project_credentials WHERE id = p_id;
    WHEN 'entity_files' THEN
      SELECT pm.can_access_file_entity(entity_type, entity_id) AND (
        pm.has_permission('files.manage') OR (uploaded_by = me AND visibility = 'internal')
      ) INTO allowed FROM pm.entity_files WHERE id = p_id;
    WHEN 'portal_updates' THEN
      SELECT pm.has_permission('portal.manage') AND pm.can_access_project(project_id)
      INTO allowed FROM pm.portal_updates WHERE id = p_id;
    WHEN 'portal_update_attachments' THEN
      SELECT pm.has_permission('portal.manage') AND pm.can_access_project(update_row.project_id)
      INTO allowed
      FROM pm.portal_update_attachments attachment
      JOIN pm.portal_updates update_row ON update_row.id = attachment.update_id
      WHERE attachment.id = p_id AND update_row.deleted_at IS NULL;
    WHEN 'contacts' THEN
      SELECT pm.has_permission('contacts.manage') INTO allowed;
    WHEN 'leads' THEN
      SELECT pm.has_permission('leads.manage') INTO allowed;
    WHEN 'lead_interactions' THEN
      SELECT pm.has_permission('leads.manage') AND pm.can_access_lead(lead_id)
      INTO allowed FROM pm.lead_interactions WHERE id = p_id;
    WHEN 'lead_proposals' THEN
      SELECT pm.has_permission('leads.manage') AND pm.can_access_lead(lead_id)
      INTO allowed FROM pm.lead_proposals WHERE id = p_id;
    WHEN 'lead_fields' THEN
      SELECT pm.has_permission('leads.manage') AND pm.can_access_lead(lead_id)
      INTO allowed FROM pm.lead_fields WHERE id = p_id;
    WHEN 'project_time_entries' THEN
      SELECT pm.can_access_project(project_id) AND (
        pm.has_permission('time.manage_all') OR (
          pm.has_permission('time.manage_own')
          AND member_id = me
          AND approval_status IN ('draft', 'pending', 'rejected')
        )
      ) INTO allowed FROM pm.project_time_entries WHERE id = p_id;
    WHEN 'project_invoices' THEN
      SELECT pm.has_permission('invoices.manage') AND pm.can_access_project(project_id)
      INTO allowed FROM pm.project_invoices WHERE id = p_id;
    WHEN 'invoice_payments' THEN
      -- People remove only payments recorded by hand, as remove_invoice_payment.
      SELECT (pm.has_permission('invoices.record_payments') OR pm.has_permission('invoices.manage'))
        AND pm.can_access_project(invoice.project_id)
        AND invoice.deleted_at IS NULL
        AND payment.recorded_via = 'app'
      INTO allowed
      FROM pm.invoice_payments payment
      JOIN pm.project_invoices invoice ON invoice.id = payment.invoice_id
      WHERE payment.id = p_id;
    WHEN 'project_hourly_rates' THEN
      SELECT pm.has_permission('billing.manage') AND pm.can_access_project(project_id)
      INTO allowed FROM pm.project_hourly_rates WHERE id = p_id;
    WHEN 'project_retainers' THEN
      SELECT pm.has_permission('invoices.manage') AND pm.can_access_project(project_id)
      INTO allowed FROM pm.project_retainers WHERE id = p_id;
    WHEN 'project_retainer_amounts' THEN
      SELECT pm.has_permission('invoices.manage') AND pm.can_access_project(retainer.project_id)
        AND retainer.deleted_at IS NULL
      INTO allowed
      FROM pm.project_retainer_amounts amount
      JOIN pm.project_retainers retainer ON retainer.id = amount.retainer_id
      WHERE amount.id = p_id;
    WHEN 'task_templates' THEN
      -- Company-wide: templates.manage. A project's: whoever manages the
      -- project (projects.manage) or templates.manage, on a project they can open.
      SELECT CASE
          WHEN task_templates.project_id IS NULL THEN pm.has_permission('templates.manage')
          ELSE pm.can_access_project(task_templates.project_id)
            AND (pm.has_permission('templates.manage') OR pm.has_permission('projects.manage'))
        END
      INTO allowed FROM pm.task_templates WHERE id = p_id;
    WHEN 'initiatives' THEN
      -- Whoever manages projects, or whoever made it, on a project they can open.
      SELECT pm.can_access_project(project_id) AND (pm.has_permission('projects.manage') OR created_by = me)
      INTO allowed FROM pm.initiatives WHERE id = p_id;
    WHEN 'initiative_entries' THEN
      -- Its author, or whoever manages projects, while they may use the log (never a guest).
      SELECT pm.can_access_project(project_id)
        AND pm.has_permission('initiatives.read')
        AND coalesce(pm.current_team_member_role(), '') <> 'guest'
        AND (created_by = me OR pm.has_permission('projects.manage'))
      INTO allowed FROM pm.initiative_entries WHERE id = p_id;
    WHEN 'groups' THEN
      -- An Owner or whoever holds Manage groups, as the groups routes.
      SELECT pm.has_permission('groups.manage') AND EXISTS (SELECT 1 FROM pm.groups WHERE id = p_id) INTO allowed;
    ELSE
      allowed := false;
  END CASE;
  RETURN coalesce(allowed, false);
END;
$$;

-- ---------------------------------------------------------------------------
-- 3. Team pay and credential sharing for the API (service role only)
-- ---------------------------------------------------------------------------

-- A payout and its allocations, as record_team_member_payout, recorded by
-- p_created_by. The route has already checked payouts.manage, that the
-- caller is a person and that the payee may be paid.
CREATE OR REPLACE FUNCTION pm.record_team_member_payout_for_api(
  p_created_by uuid,
  p_member_id uuid,
  p_payment_date text,
  p_amount numeric,
  p_payment_method text,
  p_reference text,
  p_notes text,
  p_allocations jsonb
)
RETURNS pm.team_member_payouts
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pm
AS $$
DECLARE
  payout_row pm.team_member_payouts;
  allocation jsonb;
BEGIN
  IF p_amount IS NULL OR p_amount <= 0 OR jsonb_typeof(p_allocations) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'A positive payout and allocations are required';
  END IF;

  INSERT INTO pm.team_member_payouts (
    member_id, payment_date, amount, payment_method, reference, notes, created_by
  ) VALUES (
    p_member_id, p_payment_date::date, p_amount, COALESCE(p_payment_method, ''),
    COALESCE(p_reference, ''), COALESCE(p_notes, ''), p_created_by
  ) RETURNING * INTO payout_row;

  FOR allocation IN SELECT value FROM jsonb_array_elements(p_allocations)
  LOOP
    INSERT INTO pm.team_member_payout_allocations (
      payout_id, time_entry_id, adjustment_id, share_earning_id, allocated_amount
    ) VALUES (
      payout_row.id,
      NULLIF(allocation->>'time_entry_id', '')::uuid,
      NULLIF(allocation->>'adjustment_id', '')::uuid,
      NULLIF(allocation->>'share_earning_id', '')::uuid,
      (allocation->>'allocated_amount')::numeric
    );
  END LOOP;

  PERFORM pm.validate_team_member_payout(payout_row.id);
  RETURN payout_row;
END;
$$;

REVOKE ALL ON FUNCTION pm.record_team_member_payout_for_api(uuid, uuid, text, numeric, text, text, text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION pm.record_team_member_payout_for_api(uuid, uuid, text, numeric, text, text, text, jsonb) TO service_role;

-- Who a credential is shared with, as set_credential_members, granted by
-- p_granted_by. The route has already checked credentials.manage, the
-- project and that the caller is a person. Only the project's members.
CREATE OR REPLACE FUNCTION pm.set_credential_members_for_api(
  p_granted_by uuid,
  p_credential_id uuid,
  p_member_ids uuid[]
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pm
AS $$
DECLARE
  credential_project_id uuid;
BEGIN
  SELECT project_id INTO credential_project_id
  FROM pm.project_credentials WHERE id = p_credential_id AND deleted_at IS NULL;
  IF credential_project_id IS NULL THEN
    RAISE EXCEPTION 'Credential not found';
  END IF;
  IF EXISTS (
    SELECT 1 FROM unnest(COALESCE(p_member_ids, ARRAY[]::uuid[])) requested(member_id)
    WHERE NOT EXISTS (
      SELECT 1 FROM pm.project_members assignment
      WHERE assignment.project_id = credential_project_id
        AND assignment.member_id = requested.member_id
    )
  ) THEN
    RAISE EXCEPTION 'Credentials can only be shared with assigned project members';
  END IF;

  DELETE FROM pm.project_credential_members WHERE credential_id = p_credential_id;
  INSERT INTO pm.project_credential_members (credential_id, member_id, granted_by)
  SELECT p_credential_id, requested.member_id, p_granted_by
  FROM unnest(COALESCE(p_member_ids, ARRAY[]::uuid[])) requested(member_id)
  ON CONFLICT DO NOTHING;
END;
$$;

REVOKE ALL ON FUNCTION pm.set_credential_members_for_api(uuid, uuid, uuid[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION pm.set_credential_members_for_api(uuid, uuid, uuid[]) TO service_role;

-- ---------------------------------------------------------------------------
-- 4. The public Updates list in a scope (GET /api/v1/notifications?scope=)
-- ---------------------------------------------------------------------------
-- notification_updates_list narrowed to a scope (team or agents, as
-- pm.notification_in_scope), the scoped twin the API calls when a key asks
-- for one; 'all' calls the original as before.
CREATE OR REPLACE FUNCTION pm.notification_scoped_updates_list(
  p_member_id uuid,
  p_view text,
  p_category text DEFAULT NULL,
  p_entity_type text DEFAULT NULL,
  p_is_read boolean DEFAULT NULL,
  p_limit integer DEFAULT 25,
  p_offset integer DEFAULT 0,
  p_scope text DEFAULT NULL
) RETURNS TABLE (item jsonb, total integer)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pm
AS $$
  WITH listed AS (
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
      AND (p_category IS NULL OR n.category = p_category)
      AND (p_entity_type IS NULL OR n.entity_type = p_entity_type)
      AND (p_is_read IS NULL OR n.is_read = p_is_read)
      AND NOT EXISTS (
        SELECT 1 FROM pm.member_snoozes s
        WHERE s.member_id = p_member_id AND s.item_kind = 'notification' AND s.item_id = n.id AND s.until > now()
      )
  )
  SELECT to_jsonb(l), (count(*) OVER ())::integer
  FROM listed l
  ORDER BY CASE WHEN p_view = 'done' THEN l.done_at ELSE l.created_at END DESC, l.id DESC
  LIMIT least(greatest(coalesce(p_limit, 25), 1), 100)
  OFFSET greatest(coalesce(p_offset, 0), 0)
$$;

REVOKE ALL ON FUNCTION pm.notification_scoped_updates_list(uuid, text, text, text, boolean, integer, integer, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION pm.notification_scoped_updates_list(uuid, text, text, text, boolean, integer, integer, text) TO service_role;
