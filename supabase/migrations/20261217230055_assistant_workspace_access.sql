-- A scoped key can prepare an invoice without managing invoices or recording payments.
INSERT INTO pm.permission_modules (permission_key, module_id)
VALUES ('invoices.draft', 'billing') ON CONFLICT (permission_key) DO NOTHING;

-- One private request makes at most one invoice, even after an interrupted approval,
-- key rotation, or removal of an invoice. Keep the chat link out of invoice reads.
CREATE TABLE IF NOT EXISTS pm.assistant_invoice_requests (
  request_id uuid PRIMARY KEY,
  invoice_id uuid UNIQUE NOT NULL,
  request_hash bytea NOT NULL
);
ALTER TABLE pm.assistant_invoice_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON pm.assistant_invoice_requests FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON pm.assistant_invoice_requests TO service_role;

-- Prevent two different proposals for one incoming message even across
-- changes of project, API key or payload. A closed request stays closed.
CREATE UNIQUE INDEX IF NOT EXISTS assistant_invoice_one_proposal
  ON pm.agent_pending_writes (agent_id, lower(body->>'request_id'))
  WHERE method = 'POST' AND path LIKE '/api/v1/projects/%/invoice-drafts%';

-- NULL p_write checks before asking and reconciles retries. Only a matching,
-- running write approved by this person in the app may create the draft.
CREATE OR REPLACE FUNCTION pm.assistant_invoice_draft(
  p_agent uuid, p_person uuid, p_project uuid, p_body jsonb, p_write uuid
) RETURNS jsonb
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE
  request uuid := (p_body->>'request_id')::uuid;
  request_time timestamptz;
  fingerprint bytea := sha256(convert_to(jsonb_build_array(p_agent, p_person, p_project, p_body)::text, 'UTF8'));
  receipt pm.assistant_invoice_requests;
  invoice pm.project_invoices;
  expected_currency text;
  total numeric := (p_body->>'amount')::numeric;
  lines jsonb := p_body->'line_items';
  fixed_lines jsonb;
BEGIN
  -- Personal provider connections accept only DMs. The provider receiver
  -- leaves is_direct null. App chat always records its explicit direct flag.
  SELECT m.created_at INTO request_time
  FROM pm.chat_messages m
  JOIN pm.chat_connections c ON c.id = m.connection_id AND c.enabled AND c.kind = 'personal'
  JOIN pm.team_members a ON a.id = m.agent_id AND a.role = 'agent' AND a.status = 'active'
    AND a.agent_paused_at IS NULL AND a.delegate_of = m.member_id
  JOIN pm.team_members person ON person.id = m.member_id AND person.role NOT IN ('agent', 'guest') AND person.status = 'active'
  JOIN pm.projects p ON p.id = p_project AND NOT p.is_home AND p.deleted_at IS NULL
  WHERE m.id = request AND m.agent_id = p_agent AND m.member_id = p_person
    AND m.direction = 'inbound' AND m.is_request AND m.stop_requested_at IS NULL
    AND m.status IN ('pending','notified','handled','replied')
    AND (
      (c.provider = 'app' AND m.is_direct AND m.conversation_id = p_person::text AND m.external_user_id = p_person::text)
      OR (m.is_direct IS NOT FALSE AND c.provider IN ('telegram','discord','slack')
        AND (c.provider <> 'telegram' OR m.conversation_id = m.external_user_id)
        AND EXISTS (
          SELECT 1 FROM pm.member_identities i
          WHERE i.id = m.identity_id AND i.member_id = p_person AND i.verified_at <= m.created_at
            AND i.provider = c.provider AND i.external_id = m.external_user_id
            AND ((c.provider = 'slack' AND i.workspace_id = c.external_workspace_id)
              OR (c.provider <> 'slack' AND i.workspace_id IS NULL))
          FOR SHARE
        ))
    )
    AND NOT EXISTS (
      SELECT 1 FROM jsonb_array_elements(jsonb_build_array(m.app_context) || coalesce(m.app_context->'refs','[]')) ref
      WHERE (ref->>'kind' = 'project' AND ref->>'id' IS DISTINCT FROM p_project::text)
        OR (ref->>'kind' = 'task' AND NOT EXISTS (
          SELECT 1 FROM pm.tasks t WHERE t.id = (ref->>'id')::uuid AND t.project_id = p_project AND t.deleted_at IS NULL
        ))
        OR (ref->>'kind' = 'initiative' AND NOT EXISTS (
          SELECT 1 FROM pm.initiatives s WHERE s.id = (ref->>'id')::uuid AND s.project_id = p_project AND s.deleted_at IS NULL
        ))
    )
  FOR UPDATE OF m FOR SHARE OF c, a, person, p;
  IF NOT FOUND OR EXISTS (
    SELECT 1 FROM unnest(ARRAY['app','api']) AS channel
    WHERE NOT pm.member_has_permission(p_person, 'invoices.manage', channel)
      OR NOT (pm.member_has_permission(p_person, 'projects.read_all', channel)
        OR (pm.member_has_permission(p_person, 'projects.read', channel) AND EXISTS (
          SELECT 1 FROM pm.project_members WHERE member_id = p_person AND project_id = p_project FOR SHARE
        )))
  ) THEN RAISE EXCEPTION 'DRAFT_REQUEST_DENIED'; END IF;

  -- The same project lock as the billing and retainer jobs protects invoice numbering.
  PERFORM pg_advisory_xact_lock(hashtext('retainer-draft:' || p_project::text));
  SELECT * INTO receipt FROM pm.assistant_invoice_requests WHERE request_id = request;
  IF FOUND THEN
    IF receipt.request_hash <> fingerprint THEN RAISE EXCEPTION 'DRAFT_CONFLICT'; END IF;
  ELSE
    IF request_time < now() - interval '24 hours' OR request_time > now() THEN
      RAISE EXCEPTION 'DRAFT_REQUEST_DENIED';
    END IF;
    -- A cached 202 is valid only while the same approval is open. Running
    -- is the short window between the decision and the invoice transaction.
    IF p_write IS NULL AND EXISTS (
      SELECT 1 FROM pm.agent_pending_writes w LEFT JOIN pm.questions q ON q.id = w.question_id
      WHERE w.agent_id = p_agent AND lower(w.body->>'request_id') = request::text
        AND w.method = 'POST' AND w.path LIKE '/api/v1/projects/%/invoice-drafts%'
        AND (w.status NOT IN ('pending','running') OR w.body IS DISTINCT FROM p_body
          OR w.principal_id IS DISTINCT FROM p_person
          OR lower(rtrim(w.path,'/')) <> '/api/v1/projects/' || p_project::text || '/invoice-drafts'
          OR (w.status = 'pending' AND w.question_id IS NOT NULL
            AND (q.status IS DISTINCT FROM 'open' OR q.deleted_at IS NOT NULL OR q.expires_at <= now())))
    ) THEN RAISE EXCEPTION 'DRAFT_REQUEST_CLOSED'; END IF;
    SELECT currency INTO expected_currency FROM pm.project_billing_plans WHERE project_id = p_project FOR SHARE;
    expected_currency := coalesce(expected_currency, pm.workspace_currency());
    IF p_body->>'currency' IS DISTINCT FROM expected_currency THEN RAISE EXCEPTION 'DRAFT_CURRENCY'; END IF;
    IF total IS NULL OR total <= 0 OR total > 9999999999.99 OR total <> round(total, 2)
      OR jsonb_array_length(lines) NOT BETWEEN 1 AND 20
      OR EXISTS (SELECT 1 FROM jsonb_array_elements(lines) l WHERE (l->>'amount')::numeric <= 0
        OR (l->>'amount')::numeric IS DISTINCT FROM round((l->>'amount')::numeric, 2))
      OR total IS DISTINCT FROM (SELECT sum((l->>'amount')::numeric) FROM jsonb_array_elements(lines) l)
    THEN RAISE EXCEPTION 'DRAFT_AMOUNT'; END IF;

    -- A second message can ask for the very same bill. Compare against
    -- manual invoices too, ignoring generated line ids and positions.
    IF EXISTS (
      SELECT 1 FROM pm.project_invoices i WHERE i.project_id = p_project AND i.deleted_at IS NULL
        AND i.status <> 'cancelled' AND i.date = p_body->>'date' AND i.currency = expected_currency AND i.amount = total
        AND ((SELECT jsonb_agg(jsonb_build_array(l->>'description',l->'amount') ORDER BY l->>'description',l->'amount')
          FROM jsonb_array_elements(i.line_items) l) =
          (SELECT jsonb_agg(jsonb_build_array(l->>'description',l->'amount') ORDER BY l->>'description',l->'amount')
           FROM jsonb_array_elements(lines) l)
          OR (i.line_items = '[]' AND jsonb_array_length(lines) = 1 AND i.description = lines->0->>'description'))
    ) THEN RAISE EXCEPTION 'DRAFT_CONFLICT'; END IF;
    IF p_write IS NULL THEN RETURN NULL; END IF;

    PERFORM 1 FROM pm.agent_pending_writes w JOIN pm.questions q ON q.id = w.question_id
    WHERE w.id = p_write AND w.status = 'running' AND w.risk_class = 4 AND w.agent_id = p_agent
      AND w.principal_id = p_person AND w.delegation_token_id IS NULL AND w.method = 'POST'
      AND lower(rtrim(w.path,'/')) = '/api/v1/projects/' || p_project::text || '/invoice-drafts'
      AND w.body = p_body AND q.kind = 'approval' AND q.status = 'answered' AND q.deleted_at IS NULL
      AND q.asked_by = p_agent AND q.answered_by = p_person AND q.decided_via = 'app' AND q.answer_choice = 'approve'
      AND q.action->>'type' = 'agent.write' AND q.action#>>'{details,pending_write_id}' = w.id::text
    FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'DRAFT_REQUEST_DENIED'; END IF;

    SELECT jsonb_agg(jsonb_build_object(
      'id', gen_random_uuid(), 'position', pos - 1, 'item_type', 'fixed',
      'description', line->>'description', 'amount', (line->>'amount')::numeric,
      'recurrence_frequency', NULL, 'service_start_date', NULL, 'service_end_date', NULL
    ) ORDER BY pos) INTO fixed_lines FROM jsonb_array_elements(lines) WITH ORDINALITY AS item(line, pos);
    INSERT INTO pm.project_invoices (
      project_id, invoice_number, status, invoice_type, currency, amount, line_items, date, due_date, created_by
    ) VALUES (
      p_project, pm.next_project_invoice_number(p_project), 'draft', 'fixed', expected_currency, total,
      fixed_lines, p_body->>'date', p_body->>'due_date', p_agent
    ) RETURNING id INTO receipt.invoice_id;
    INSERT INTO pm.assistant_invoice_requests (request_id, invoice_id, request_hash)
    VALUES (request, receipt.invoice_id, fingerprint);
  END IF;

  -- Re-read after triggers and on every retry. A sent, edited or trashed
  -- invoice must never be reported as a saved copy of the approved draft.
  SELECT * INTO invoice FROM pm.project_invoices i
  WHERE i.id = receipt.invoice_id AND i.project_id = p_project AND i.created_by = p_agent
    AND i.deleted_at IS NULL AND i.status = 'draft' AND i.paid_date IS NULL
    AND i.invoice_type = 'fixed' AND i.currency = p_body->>'currency' AND i.amount = total
    AND i.date = p_body->>'date' AND i.due_date IS NOT DISTINCT FROM (p_body->>'due_date')
    AND (SELECT jsonb_agg(jsonb_build_object('description', l->>'description','amount',l->'amount') ORDER BY pos)
      FROM jsonb_array_elements(i.line_items) WITH ORDINALITY AS line(l,pos)
      WHERE l->>'item_type' = 'fixed') = lines AND jsonb_array_length(i.line_items) = jsonb_array_length(lines)
  FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'DRAFT_CONFLICT'; END IF;
  RETURN jsonb_build_object('id', invoice.id, 'status', invoice.status);
END;
$$;
REVOKE ALL ON FUNCTION pm.assistant_invoice_draft(uuid,uuid,uuid,jsonb,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION pm.assistant_invoice_draft(uuid,uuid,uuid,jsonb,uuid) TO service_role;

-- Only a key's installed implementation reports its supported actions. This
-- ceiling is separate from permissions and from the choices its person makes.
CREATE TABLE IF NOT EXISTS pm.assistant_key_support (
  api_key_id uuid PRIMARY KEY REFERENCES pm.api_keys(id) ON DELETE CASCADE,
  agent_id uuid NOT NULL REFERENCES pm.team_members(id) ON DELETE CASCADE,
  person_id uuid NOT NULL REFERENCES pm.team_members(id) ON DELETE CASCADE,
  actions text[] NOT NULL CHECK (cardinality(actions) <= 128),
  reported_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS assistant_key_support_agent ON pm.assistant_key_support (agent_id);
ALTER TABLE pm.assistant_key_support ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON pm.assistant_key_support FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON pm.assistant_key_support TO service_role;

-- Keep the original identity on deferred work even after a key is removed.
-- A missing original key must never transfer work to a replacement key.
ALTER TABLE pm.plans
  ADD COLUMN IF NOT EXISTS assistant_key_id uuid,
  ADD COLUMN IF NOT EXISTS assistant_person_id uuid;
ALTER TABLE pm.schedules
  ADD COLUMN IF NOT EXISTS assistant_key_id uuid,
  ADD COLUMN IF NOT EXISTS assistant_person_id uuid;
ALTER TABLE pm.task_template_run_drafts
  ADD COLUMN IF NOT EXISTS assistant_key_id uuid,
  ADD COLUMN IF NOT EXISTS assistant_person_id uuid;

-- A personal assistant can also present a delegation token. Keep its
-- standing relationship distinct from a company agent acting for a person.
ALTER TABLE pm.agent_pending_writes
  ADD COLUMN IF NOT EXISTS origin_personal boolean;

-- Keep the original signal intact for older apps and company agents. Return
-- counts per candidate thread to the service so the same whole-thread check
-- used by the assistant's lists can also be applied before waking a job.
CREATE OR REPLACE FUNCTION pm.assistant_signal_threads(p_inbox_ids jsonb, p_drafts boolean)
RETURNS jsonb
LANGUAGE sql STABLE SET search_path = pg_catalog AS $$
  WITH inboxes AS (
    SELECT i.id, i.triage_mode FROM pm.inboxes i
    WHERE i.id IN (SELECT value::uuid FROM jsonb_array_elements_text(p_inbox_ids))
  ), unsummarized AS (
    SELECT DISTINCT t.message_id
    FROM pm.triage t JOIN pm.messages m ON m.id = t.message_id JOIN inboxes i ON i.id = m.inbox_id
    WHERE t.summarized_at IS NULL AND t.created_at > now() - interval '14 days'
  ), candidates AS (
    SELECT m.thread_id, 'new' AS kind, m.received_at
    FROM pm.messages m JOIN inboxes i ON i.id = m.inbox_id
    WHERE m.status = 'new' AND m.channel <> 'meeting' AND i.triage_mode <> 'plans'
    UNION ALL
    SELECT m.thread_id, 'news', NULL
    FROM unsummarized u JOIN pm.messages m ON m.id = u.message_id
    WHERE pm.triage_is_news((SELECT t.id FROM pm.triage t WHERE t.message_id = u.message_id
                             ORDER BY t.created_at DESC, t.id DESC LIMIT 1))
    UNION ALL
    SELECT m.thread_id, 'waiting', NULL
    FROM pm.messages m JOIN inboxes i ON i.id = m.inbox_id
    WHERE m.status = 'needs_human' AND
      (SELECT t.question_for_human FROM pm.triage t WHERE t.message_id = m.id
       ORDER BY t.created_at DESC, t.id DESC LIMIT 1) IS NOT NULL
    UNION ALL
    SELECT m.thread_id, 'draft', NULL
    FROM pm.reply_drafts d JOIN pm.messages m ON m.id = d.message_id JOIN inboxes i ON i.id = m.inbox_id
    WHERE p_drafts AND d.status = 'requested' AND d.thread_id = m.thread_id AND m.status <> 'receiving'
  )
  SELECT COALESCE(jsonb_agg(to_jsonb(counts)), '[]'::jsonb)
  FROM (
    SELECT thread_id, count(*) FILTER (WHERE kind = 'new') AS new_count,
      max(received_at) AS newest_received_at, count(*) FILTER (WHERE kind = 'news') AS unsummarized_count,
      count(*) FILTER (WHERE kind = 'waiting') AS waiting_count, count(*) FILTER (WHERE kind = 'draft') AS drafts_requested
    FROM candidates GROUP BY thread_id
  ) counts;
$$;
REVOKE ALL ON FUNCTION pm.assistant_signal_threads(jsonb, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION pm.assistant_signal_threads(jsonb, boolean) TO service_role;
