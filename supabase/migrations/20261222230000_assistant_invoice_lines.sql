-- A personal assistant's invoice requests: a type on every line, corrections
-- to a draft it made, withdrawing its own request, and a photo album as one request.
SET LOCAL lock_timeout = '5s';

-- When the assistant took its own request back. A request the person declined,
-- cancelled or let expire still closes that message for good.
ALTER TABLE pm.agent_pending_writes ADD COLUMN IF NOT EXISTS withdrawn_at timestamptz;
COMMENT ON COLUMN pm.agent_pending_writes.withdrawn_at IS
  'When the assistant that made it withdrew it before a decision. Its private request may then carry a corrected proposal.';

-- One open proposal per incoming message. A withdrawn one no longer counts.
CREATE UNIQUE INDEX IF NOT EXISTS assistant_invoice_one_live_proposal
  ON pm.agent_pending_writes (agent_id, lower(body->>'request_id'))
  WHERE method = 'POST' AND path LIKE '/api/v1/projects/%/invoice-drafts%' AND withdrawn_at IS NULL;
DROP INDEX IF EXISTS pm.assistant_invoice_one_proposal;

-- One private request makes at most one correction, however often it is retried.
CREATE TABLE IF NOT EXISTS pm.assistant_invoice_edits (
  request_id uuid PRIMARY KEY,
  invoice_id uuid NOT NULL,
  request_hash bytea NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE pm.assistant_invoice_edits IS
  'Approved corrections a personal assistant made to its own unsent invoice drafts, one per private request. Server only.';
ALTER TABLE pm.assistant_invoice_edits ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON pm.assistant_invoice_edits FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON pm.assistant_invoice_edits TO service_role;

-- The private message behind an invoice request, locked, and when it was
-- sent. Raises DRAFT_REQUEST_DENIED unless it is this person's own request to
-- their own assistant about this project and they manage its invoices.
CREATE OR REPLACE FUNCTION pm.assistant_invoice_source(p_agent uuid, p_person uuid, p_project uuid, p_request uuid)
RETURNS timestamptz
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE
  request_time timestamptz;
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
  WHERE m.id = p_request AND m.agent_id = p_agent AND m.member_id = p_person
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
  RETURN request_time;
END;
$$;
REVOKE ALL ON FUNCTION pm.assistant_invoice_source(uuid,uuid,uuid,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION pm.assistant_invoice_source(uuid,uuid,uuid,uuid) TO service_role;

-- Whether this message already carries another proposal, or one that ended. A
-- cached 202 is valid only while the same approval is open. Running is the
-- short window between the decision and the invoice transaction. One the
-- assistant withdrew itself leaves the message free for a corrected proposal.
CREATE OR REPLACE FUNCTION pm.assistant_invoice_closed(p_agent uuid, p_person uuid, p_request uuid, p_path text, p_body jsonb)
RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog AS $$
  SELECT EXISTS (
    SELECT 1 FROM pm.agent_pending_writes w LEFT JOIN pm.questions q ON q.id = w.question_id
    WHERE w.agent_id = p_agent AND lower(w.body->>'request_id') = p_request::text AND w.withdrawn_at IS NULL
      AND w.method = 'POST' AND w.path LIKE '/api/v1/projects/%/invoice-drafts%'
      AND (w.status NOT IN ('pending','running') OR w.body IS DISTINCT FROM p_body
        OR w.principal_id IS DISTINCT FROM p_person OR lower(rtrim(w.path,'/')) <> p_path
        OR (w.status = 'pending' AND w.question_id IS NOT NULL
          AND (q.status IS DISTINCT FROM 'open' OR q.deleted_at IS NOT NULL OR q.expires_at <= now())))
  );
$$;
REVOKE ALL ON FUNCTION pm.assistant_invoice_closed(uuid,uuid,uuid,text,jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION pm.assistant_invoice_closed(uuid,uuid,uuid,text,jsonb) TO service_role;

-- Raises DRAFT_REQUEST_DENIED unless this running write is exactly what the
-- person approved in the app. Locks the write until the invoice commits.
CREATE OR REPLACE FUNCTION pm.assistant_invoice_approved(p_agent uuid, p_person uuid, p_write uuid, p_path text, p_body jsonb)
RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  PERFORM 1 FROM pm.agent_pending_writes w JOIN pm.questions q ON q.id = w.question_id
  WHERE w.id = p_write AND w.status = 'running' AND w.risk_class = 4 AND w.agent_id = p_agent
    AND w.principal_id = p_person AND w.delegation_token_id IS NULL AND w.method = 'POST'
    AND lower(rtrim(w.path,'/')) = p_path
    AND w.body = p_body AND q.kind = 'approval' AND q.status = 'answered' AND q.deleted_at IS NULL
    AND q.asked_by = p_agent AND q.answered_by = p_person AND q.decided_via = 'app' AND q.answer_choice = 'approve'
    AND q.action->>'type' = 'agent.write' AND q.action#>>'{details,pending_write_id}' = w.id::text
  FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'DRAFT_REQUEST_DENIED'; END IF;
END;
$$;
REVOKE ALL ON FUNCTION pm.assistant_invoice_approved(uuid,uuid,uuid,text,jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION pm.assistant_invoice_approved(uuid,uuid,uuid,text,jsonb) TO service_role;

-- The requested lines with a type on each. A request made before lines had a
-- type meant fixed price. Raises DRAFT_AMOUNT when the lines are not 1 to 20
-- fixed price or reimbursement lines that add up to the total.
CREATE OR REPLACE FUNCTION pm.assistant_invoice_lines(p_body jsonb)
RETURNS jsonb
LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog AS $$
DECLARE
  total numeric := (p_body->>'amount')::numeric;
  lines jsonb;
BEGIN
  SELECT jsonb_agg(jsonb_build_object('description', l->>'description', 'amount', l->'amount',
    'item_type', coalesce(l->>'item_type', 'fixed')) ORDER BY pos)
  INTO lines FROM jsonb_array_elements(p_body->'line_items') WITH ORDINALITY AS item(l, pos);
  IF lines IS NULL OR total IS NULL OR total <= 0 OR total > 9999999999.99 OR total <> round(total, 2)
    OR jsonb_array_length(lines) > 20
    OR EXISTS (SELECT 1 FROM jsonb_array_elements(lines) l WHERE (l->>'amount')::numeric <= 0
      OR (l->>'amount')::numeric IS DISTINCT FROM round((l->>'amount')::numeric, 2)
      OR l->>'item_type' NOT IN ('fixed', 'reimbursement'))
    OR total IS DISTINCT FROM (SELECT sum((l->>'amount')::numeric) FROM jsonb_array_elements(lines) l)
  THEN RAISE EXCEPTION 'DRAFT_AMOUNT'; END IF;
  RETURN lines;
END;
$$;
REVOKE ALL ON FUNCTION pm.assistant_invoice_lines(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION pm.assistant_invoice_lines(jsonb) TO service_role;

-- Raises DRAFT_CONFLICT, naming the invoice in DETAIL, when another live
-- invoice already bills these lines on this date. A different line type is
-- still the same bill: correct that draft, never add a second one.
CREATE OR REPLACE FUNCTION pm.assistant_invoice_unique(p_project uuid, p_invoice uuid, p_body jsonb, p_lines jsonb)
RETURNS void
LANGUAGE plpgsql STABLE SET search_path = pg_catalog AS $$
DECLARE
  twin text;
BEGIN
  SELECT i.invoice_number INTO twin FROM pm.project_invoices i
  WHERE i.project_id = p_project AND i.id IS DISTINCT FROM p_invoice AND i.deleted_at IS NULL
    AND i.status <> 'cancelled' AND i.date = p_body->>'date' AND i.currency = p_body->>'currency'
    AND i.amount = (p_body->>'amount')::numeric
    AND ((SELECT jsonb_agg(jsonb_build_array(l->>'description',l->'amount') ORDER BY l->>'description',l->'amount')
      FROM jsonb_array_elements(i.line_items) l) =
      (SELECT jsonb_agg(jsonb_build_array(l->>'description',l->'amount') ORDER BY l->>'description',l->'amount')
       FROM jsonb_array_elements(p_lines) l)
      OR (i.line_items = '[]' AND jsonb_array_length(p_lines) = 1 AND i.description = p_lines->0->>'description'))
  ORDER BY i.created_at LIMIT 1;
  IF FOUND THEN RAISE EXCEPTION 'DRAFT_CONFLICT' USING DETAIL = 'duplicate:' || twin; END IF;
END;
$$;
REVOKE ALL ON FUNCTION pm.assistant_invoice_unique(uuid,uuid,jsonb,jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION pm.assistant_invoice_unique(uuid,uuid,jsonb,jsonb) TO service_role;

-- The saved draft, only while it is exactly what was approved. Re-read after
-- triggers and on every retry. A sent, edited or trashed invoice must never be
-- reported as a saved copy of the approved draft.
CREATE OR REPLACE FUNCTION pm.assistant_invoice_saved(p_agent uuid, p_project uuid, p_invoice uuid, p_body jsonb)
RETURNS jsonb
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE
  lines jsonb := pm.assistant_invoice_lines(p_body);
BEGIN
  PERFORM 1 FROM pm.project_invoices i
  WHERE i.id = p_invoice AND i.project_id = p_project AND i.created_by = p_agent
    AND i.deleted_at IS NULL AND i.status = 'draft' AND i.paid_date IS NULL
    AND i.invoice_type = 'fixed' AND i.currency = p_body->>'currency' AND i.amount = (p_body->>'amount')::numeric
    AND i.date = p_body->>'date' AND i.due_date IS NOT DISTINCT FROM (p_body->>'due_date')
    AND (SELECT jsonb_agg(jsonb_build_object('description', l->>'description', 'amount', l->'amount', 'item_type', l->>'item_type') ORDER BY pos)
      FROM jsonb_array_elements(i.line_items) WITH ORDINALITY AS line(l, pos)) = lines
  FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'DRAFT_CONFLICT'; END IF;
  RETURN jsonb_build_object('id', p_invoice, 'status', 'draft');
END;
$$;
REVOKE ALL ON FUNCTION pm.assistant_invoice_saved(uuid,uuid,uuid,jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION pm.assistant_invoice_saved(uuid,uuid,uuid,jsonb) TO service_role;

-- NULL p_write checks before asking and reconciles retries. Only a matching,
-- running write approved by this person in the app may create the draft.
CREATE OR REPLACE FUNCTION pm.assistant_invoice_draft(
  p_agent uuid, p_person uuid, p_project uuid, p_body jsonb, p_write uuid
) RETURNS jsonb
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE
  request uuid := (p_body->>'request_id')::uuid;
  request_time timestamptz := pm.assistant_invoice_source(p_agent, p_person, p_project, request);
  -- Over the body as sent, so a request already waiting keeps its fingerprint.
  fingerprint bytea := sha256(convert_to(jsonb_build_array(p_agent, p_person, p_project, p_body)::text, 'UTF8'));
  target text := '/api/v1/projects/' || p_project::text || '/invoice-drafts';
  receipt pm.assistant_invoice_requests;
  expected_currency text;
  lines jsonb;
  saved_lines jsonb;
BEGIN
  -- The same project lock as the billing and retainer jobs protects invoice numbering.
  PERFORM pg_advisory_xact_lock(hashtext('retainer-draft:' || p_project::text));
  SELECT * INTO receipt FROM pm.assistant_invoice_requests WHERE request_id = request;
  IF FOUND THEN
    IF receipt.request_hash <> fingerprint THEN RAISE EXCEPTION 'DRAFT_CONFLICT'; END IF;
  ELSE
    IF request_time < now() - interval '24 hours' OR request_time > now() THEN
      RAISE EXCEPTION 'DRAFT_REQUEST_DENIED';
    END IF;
    IF p_write IS NULL AND pm.assistant_invoice_closed(p_agent, p_person, request, target, p_body)
    THEN RAISE EXCEPTION 'DRAFT_REQUEST_CLOSED'; END IF;
    SELECT currency INTO expected_currency FROM pm.project_billing_plans WHERE project_id = p_project FOR SHARE;
    expected_currency := coalesce(expected_currency, pm.workspace_currency());
    IF p_body->>'currency' IS DISTINCT FROM expected_currency THEN RAISE EXCEPTION 'DRAFT_CURRENCY'; END IF;
    lines := pm.assistant_invoice_lines(p_body);
    PERFORM pm.assistant_invoice_unique(p_project, NULL, p_body, lines);
    IF p_write IS NULL THEN RETURN NULL; END IF;
    PERFORM pm.assistant_invoice_approved(p_agent, p_person, p_write, target, p_body);

    SELECT jsonb_agg(jsonb_build_object(
      'id', gen_random_uuid(), 'position', pos - 1, 'item_type', line->>'item_type',
      'description', line->>'description', 'amount', (line->>'amount')::numeric,
      'recurrence_frequency', NULL, 'service_start_date', NULL, 'service_end_date', NULL
    ) ORDER BY pos) INTO saved_lines FROM jsonb_array_elements(lines) WITH ORDINALITY AS item(line, pos);
    -- invoice_type names the main kind of work. Reimbursements never count
    -- towards it, as in the app (dominantInvoiceType).
    INSERT INTO pm.project_invoices (
      project_id, invoice_number, status, invoice_type, currency, amount, line_items, date, due_date, created_by
    ) VALUES (
      p_project, pm.next_project_invoice_number(p_project), 'draft', 'fixed', expected_currency, (p_body->>'amount')::numeric,
      saved_lines, p_body->>'date', p_body->>'due_date', p_agent
    ) RETURNING id INTO receipt.invoice_id;
    INSERT INTO pm.assistant_invoice_requests (request_id, invoice_id, request_hash)
    VALUES (request, receipt.invoice_id, fingerprint);
  END IF;
  RETURN pm.assistant_invoice_saved(p_agent, p_project, receipt.invoice_id, p_body);
END;
$$;
REVOKE ALL ON FUNCTION pm.assistant_invoice_draft(uuid,uuid,uuid,jsonb,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION pm.assistant_invoice_draft(uuid,uuid,uuid,jsonb,uuid) TO service_role;

-- Corrects a draft this assistant made, as assistant_invoice_draft makes one:
-- NULL p_write checks and reconciles, an approved running write saves. The
-- body is the whole corrected draft plus version, the updated_at it was read
-- with. Only an unsent draft from this assistant's own approved request, with
-- nothing on it these fields cannot carry, and only as it was when read.
CREATE OR REPLACE FUNCTION pm.assistant_invoice_edit(
  p_agent uuid, p_person uuid, p_project uuid, p_invoice uuid, p_body jsonb, p_write uuid
) RETURNS jsonb
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE
  request uuid := (p_body->>'request_id')::uuid;
  request_time timestamptz := pm.assistant_invoice_source(p_agent, p_person, p_project, request);
  fingerprint bytea := sha256(convert_to(jsonb_build_array(p_agent, p_person, p_project, p_invoice, p_body)::text, 'UTF8'));
  target text := '/api/v1/projects/' || p_project::text || '/invoice-drafts/' || p_invoice::text;
  receipt pm.assistant_invoice_edits;
  invoice pm.project_invoices;
  lines jsonb;
  saved_lines jsonb;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('retainer-draft:' || p_project::text));
  SELECT * INTO receipt FROM pm.assistant_invoice_edits WHERE request_id = request;
  IF FOUND THEN
    IF receipt.request_hash <> fingerprint THEN RAISE EXCEPTION 'DRAFT_CONFLICT'; END IF;
    RETURN pm.assistant_invoice_saved(p_agent, p_project, p_invoice, p_body);
  END IF;
  -- A message that already made an invoice cannot also change one.
  IF EXISTS (SELECT 1 FROM pm.assistant_invoice_requests WHERE request_id = request) THEN RAISE EXCEPTION 'DRAFT_REQUEST_CLOSED'; END IF;
  IF request_time < now() - interval '24 hours' OR request_time > now() THEN
    RAISE EXCEPTION 'DRAFT_REQUEST_DENIED';
  END IF;
  IF p_write IS NULL AND pm.assistant_invoice_closed(p_agent, p_person, request, target, p_body)
  THEN RAISE EXCEPTION 'DRAFT_REQUEST_CLOSED'; END IF;

  SELECT * INTO invoice FROM pm.project_invoices i
  WHERE i.id = p_invoice AND i.project_id = p_project AND i.created_by = p_agent AND i.deleted_at IS NULL
    AND EXISTS (SELECT 1 FROM pm.assistant_invoice_requests r WHERE r.invoice_id = i.id)
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'DRAFT_NOT_OWN'; END IF;
  IF invoice.status <> 'draft' OR invoice.paid_date IS NOT NULL
    OR EXISTS (SELECT 1 FROM pm.invoice_payments p WHERE p.invoice_id = p_invoice AND p.deleted_at IS NULL)
  THEN RAISE EXCEPTION 'DRAFT_NOT_EDITABLE'; END IF;
  -- To the millisecond, the most a JavaScript client keeps.
  IF date_trunc('milliseconds', invoice.updated_at) IS DISTINCT FROM date_trunc('milliseconds', (p_body->>'version')::timestamptz)
  THEN RAISE EXCEPTION 'DRAFT_STALE'; END IF;
  -- A person may have added hours, a retainer or a discount since. Saving
  -- these lines over it would lose them.
  IF invoice.invoice_type <> 'fixed'
    OR EXISTS (SELECT 1 FROM pm.invoice_time_entry_allocations a WHERE a.invoice_id = p_invoice)
    OR EXISTS (SELECT 1 FROM jsonb_array_elements(invoice.line_items) l
      WHERE coalesce(l->>'item_type', '') NOT IN ('fixed', 'reimbursement') OR coalesce((l->>'amount')::numeric, 0) <= 0
        OR l->>'retainer_id' IS NOT NULL OR l->>'recurrence_frequency' IS NOT NULL
        OR l->>'service_start_date' IS NOT NULL OR l->>'service_end_date' IS NOT NULL)
  THEN RAISE EXCEPTION 'DRAFT_UNSUPPORTED'; END IF;
  IF p_body->>'currency' IS DISTINCT FROM invoice.currency THEN RAISE EXCEPTION 'DRAFT_CURRENCY'; END IF;
  lines := pm.assistant_invoice_lines(p_body);
  IF invoice.date = p_body->>'date' AND invoice.due_date IS NOT DISTINCT FROM (p_body->>'due_date')
    AND lines = (SELECT jsonb_agg(jsonb_build_object('description', l->>'description', 'amount', l->'amount', 'item_type', l->>'item_type') ORDER BY pos)
      FROM jsonb_array_elements(invoice.line_items) WITH ORDINALITY AS line(l, pos))
  THEN RAISE EXCEPTION 'DRAFT_UNCHANGED'; END IF;
  PERFORM pm.assistant_invoice_unique(p_project, p_invoice, p_body, lines);
  IF p_write IS NULL THEN RETURN NULL; END IF;
  PERFORM pm.assistant_invoice_approved(p_agent, p_person, p_write, target, p_body);

  SELECT jsonb_agg(jsonb_build_object(
    'id', coalesce(invoice.line_items->(pos::int - 1)->>'id', gen_random_uuid()::text), 'position', pos - 1, 'item_type', line->>'item_type',
    'description', line->>'description', 'amount', (line->>'amount')::numeric,
    'recurrence_frequency', NULL, 'service_start_date', NULL, 'service_end_date', NULL
  ) ORDER BY pos) INTO saved_lines FROM jsonb_array_elements(lines) WITH ORDINALITY AS item(line, pos);
  UPDATE pm.project_invoices SET amount = (p_body->>'amount')::numeric, line_items = saved_lines,
    date = p_body->>'date', due_date = p_body->>'due_date'
  WHERE id = p_invoice;
  INSERT INTO pm.assistant_invoice_edits (request_id, invoice_id, request_hash) VALUES (request, p_invoice, fingerprint);
  RETURN pm.assistant_invoice_saved(p_agent, p_project, p_invoice, p_body);
END;
$$;
REVOKE ALL ON FUNCTION pm.assistant_invoice_edit(uuid,uuid,uuid,uuid,jsonb,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION pm.assistant_invoice_edit(uuid,uuid,uuid,uuid,jsonb,uuid) TO service_role;

-- A personal assistant takes back its own request before it is decided. The
-- approval closes with the held write in one transaction, so nothing is left
-- to approve. Answers withdrawn (also on a retry), or closed when it was
-- decided first or its result already exists. NULL when it is not this key's.
CREATE OR REPLACE FUNCTION pm.withdraw_assistant_write(p_agent uuid, p_person uuid, p_key uuid, p_question uuid, p_write uuid)
RETURNS text
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE
  question pm.questions;
  held pm.agent_pending_writes;
BEGIN
  -- The approval first, as a decision takes it, so the two never cross.
  SELECT * INTO question FROM pm.questions q
  WHERE q.id = p_question AND q.kind = 'approval' AND q.asked_by = p_agent AND q.asked_to = p_person
    AND q.deleted_at IS NULL AND q.action->>'type' = 'agent.write' AND q.action#>>'{details,pending_write_id}' = p_write::text
  FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT * INTO held FROM pm.agent_pending_writes w
  WHERE w.id = p_write AND w.question_id = p_question AND w.agent_id = p_agent AND w.api_key_id = p_key
    AND w.principal_id = p_person AND w.origin_personal AND w.delegation_token_id IS NULL;
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF held.withdrawn_at IS NOT NULL THEN RETURN 'withdrawn'; END IF;
  -- Decided: the held write may be running, so it is never locked here.
  IF question.status <> 'open' OR question.expires_at <= now() THEN RETURN 'closed'; END IF;
  SELECT * INTO held FROM pm.agent_pending_writes w WHERE w.id = p_write FOR UPDATE;
  IF held.status <> 'pending' OR held.shared_photo_id IS NOT NULL
    OR EXISTS (SELECT 1 FROM pm.assistant_invoice_requests r WHERE r.request_id::text = lower(held.body->>'request_id'))
    OR EXISTS (SELECT 1 FROM pm.assistant_invoice_edits e WHERE e.request_id::text = lower(held.body->>'request_id'))
  THEN RETURN 'closed'; END IF;
  -- agent_pending_writes_follow_question closes the held write.
  UPDATE pm.questions SET status = 'cancelled', cancelled_by = p_agent, cancelled_at = now() WHERE id = p_question;
  UPDATE pm.agent_pending_writes SET status = 'cancelled', withdrawn_at = now() WHERE id = p_write;
  -- The stored 202 names an approval that is gone. A corrected proposal from
  -- the same message uses the same key.
  DELETE FROM pm.api_idempotency_keys k
  WHERE k.api_key_id = p_key AND k.path = held.path
    AND (k.idempotency_key = held.body->>'request_id' OR strpos(k.response_body, p_write::text) > 0);
  RETURN 'withdrawn';
END;
$$;
REVOKE ALL ON FUNCTION pm.withdraw_assistant_write(uuid,uuid,uuid,uuid,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION pm.withdraw_assistant_write(uuid,uuid,uuid,uuid,uuid) TO service_role;

-- A chat app sends an album as one message per photo. They are gathered on one
-- held message until no more arrive.
ALTER TABLE pm.chat_messages ADD COLUMN IF NOT EXISTS album_until timestamptz;
COMMENT ON COLUMN pm.chat_messages.album_until IS
  'An album still arriving: held for its agent until then, later with each photo. Null on any other message.';

-- Adds one part of an album to its message while it is still held. Answers
-- added, duplicate (a retried part) or late (it already went to its agent).
CREATE OR REPLACE FUNCTION pm.add_chat_album_part(
  p_connection uuid, p_album text, p_part text, p_text text, p_attachments jsonb, p_until timestamptz
) RETURNS jsonb
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE
  message pm.chat_messages;
BEGIN
  SELECT * INTO message FROM pm.chat_messages m
  WHERE m.connection_id = p_connection AND m.dedupe_key = p_album AND m.direction = 'inbound' FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(coalesce(message.attachments, '[]')) a WHERE a->>'part' = p_part) THEN
    RETURN jsonb_build_object('id', message.id, 'state', 'duplicate');
  END IF;
  IF message.status <> 'unrouted' OR message.handled_at IS NOT NULL
    OR jsonb_array_length(coalesce(message.attachments, '[]') || p_attachments) > 20
  THEN RETURN jsonb_build_object('id', message.id, 'state', 'late'); END IF;
  -- In the order they were sent, whichever arrives first.
  UPDATE pm.chat_messages SET
    attachments = (SELECT jsonb_agg(a ORDER BY (a->>'part')::bigint, pos)
      FROM jsonb_array_elements(coalesce(message.attachments, '[]') || p_attachments) WITH ORDINALITY AS item(a, pos)),
    text = left(concat_ws(E'\n', nullif(message.text, ''), nullif(p_text, '')), 40000),
    album_until = greatest(message.album_until, p_until)
  WHERE id = message.id;
  RETURN jsonb_build_object('id', message.id, 'state', 'added');
END;
$$;
REVOKE ALL ON FUNCTION pm.add_chat_album_part(uuid,text,text,text,jsonb,timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION pm.add_chat_album_part(uuid,text,text,text,jsonb,timestamptz) TO service_role;
