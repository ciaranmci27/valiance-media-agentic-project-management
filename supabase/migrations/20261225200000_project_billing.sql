-- One billing setup per project, invoices that keep their tax rate, and jobs that follow both.
--
-- A project is billed to a client or not (projects.bills_client). Turning on
-- hourly billing, setting a fixed price or adding a retainer turns it on by
-- itself when the write does not mention it, so older callers keep working.
-- The drafting jobs and the forecast follow it, an invoice keeps the tax rate
-- it was sent with, and a sent invoice turns overdue once its due date passed.
--
-- Safe to run twice. Older code keeps working with it.
SET LOCAL lock_timeout = '5s';

-- -- Columns ---------------------------------------------------------------

ALTER TABLE pm.projects ADD COLUMN IF NOT EXISTS fixed_price numeric(12,2) CHECK (fixed_price >= 0);
ALTER TABLE pm.project_invoices ADD COLUMN IF NOT EXISTS tax_rate numeric(5,2);
ALTER TABLE pm.project_time_entries ADD COLUMN IF NOT EXISTS long_timer_notified_at timestamptz;

-- Existing projects and invoices, once: no edits anyone made, so updated_at,
-- the activity log and webhooks stay as they are. The project side runs only
-- when the column is new, so a second run never overrides a later choice.
DO $do$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns
                 WHERE table_schema = 'pm' AND table_name = 'projects' AND column_name = 'bills_client') THEN
    ALTER TABLE pm.projects ADD COLUMN bills_client boolean NOT NULL DEFAULT false;
    ALTER TABLE pm.projects DISABLE TRIGGER set_projects_updated_at;
    ALTER TABLE pm.projects DISABLE TRIGGER log_project_activity;
    UPDATE pm.projects project SET bills_client = true
    WHERE NOT project.is_home AND (
      project.client_time_billing = 'hourly'
      OR EXISTS (SELECT 1 FROM pm.project_retainers retainer
                 WHERE retainer.project_id = project.id AND retainer.deleted_at IS NULL)
      OR EXISTS (SELECT 1 FROM pm.project_invoices invoice
                 WHERE invoice.project_id = project.id AND invoice.deleted_at IS NULL AND invoice.status <> 'cancelled')
    );
    ALTER TABLE pm.projects ENABLE TRIGGER set_projects_updated_at;
    ALTER TABLE pm.projects ENABLE TRIGGER log_project_activity;
  END IF;
END;
$do$;
-- No default: a new row that does not say is told apart from one that says
-- false, and pm.apply_project_billing fills it in.
ALTER TABLE pm.projects ALTER COLUMN bills_client DROP DEFAULT;

ALTER TABLE pm.project_invoices DISABLE TRIGGER set_project_invoices_updated_at;
UPDATE pm.project_invoices invoice
SET tax_rate = COALESCE((SELECT project.tax_rate FROM pm.projects project WHERE project.id = invoice.project_id), 0)
WHERE invoice.status <> 'draft' AND invoice.tax_rate IS NULL;
ALTER TABLE pm.project_invoices ENABLE TRIGGER set_project_invoices_updated_at;

COMMENT ON COLUMN pm.projects.bills_client IS
  'The project is billed to a client: new time is client work, and the jobs may draft its invoices. Off keeps every rate, plan and retainer.';
COMMENT ON COLUMN pm.projects.fixed_price IS 'The agreed price of the project, before tax. Null when it has none.';
COMMENT ON COLUMN pm.project_invoices.tax_rate IS
  'The tax percent the invoice was sent with. Null on a draft, which follows its project. Kept by pm.keep_invoice_tax_rate.';

-- -- Billed to a client or not ----------------------------------------------

-- Fires only when an update names bills_client, which is all a row trigger can
-- learn about what a write mentioned. pm.apply_project_billing reads it next.
CREATE OR REPLACE FUNCTION pm.note_bills_client_named()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  PERFORM set_config('pm.bills_client_named', 'on', true);
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION pm.note_bills_client_named() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION pm.apply_project_billing()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  named boolean;
BEGIN
  IF TG_OP = 'INSERT' THEN
    named := NEW.bills_client IS NOT NULL;
  ELSE
    named := COALESCE(current_setting('pm.bills_client_named', true), '') = 'on';
    PERFORM set_config('pm.bills_client_named', '', true);
  END IF;

  IF NEW.is_home THEN
    IF NEW.bills_client THEN
      RAISE EXCEPTION 'HOME_PROJECT: the home project is internal and is never billed to a client' USING ERRCODE = '55000';
    END IF;
    NEW.bills_client := false;
  ELSIF named THEN
    NULL;
  ELSIF TG_OP = 'INSERT' THEN
    NEW.bills_client := NEW.client_time_billing = 'hourly' OR NEW.fixed_price IS NOT NULL;
  ELSIF (NEW.client_time_billing = 'hourly' AND OLD.client_time_billing IS DISTINCT FROM 'hourly')
     OR (NEW.fixed_price IS NOT NULL AND NEW.fixed_price IS DISTINCT FROM OLD.fixed_price) THEN
    NEW.bills_client := true;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION pm.apply_project_billing() FROM PUBLIC, anon, authenticated;

-- Triggers run in name order: the note first, then this, then the guards.
DROP TRIGGER IF EXISTS a_bills_client_named ON pm.projects;
CREATE TRIGGER a_bills_client_named
  BEFORE UPDATE OF bills_client ON pm.projects
  FOR EACH ROW EXECUTE FUNCTION pm.note_bills_client_named();
DROP TRIGGER IF EXISTS apply_project_billing ON pm.projects;
CREATE TRIGGER apply_project_billing
  BEFORE INSERT OR UPDATE ON pm.projects
  FOR EACH ROW EXECUTE FUNCTION pm.apply_project_billing();

-- Adding a retainer bills the project. Whoever may add one (invoices.manage)
-- need not hold billing.manage, so the guard below lets this one change by.
CREATE OR REPLACE FUNCTION pm.retainer_bills_project()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  PERFORM set_config('pm.retainer_bills_project', 'on', true);
  UPDATE pm.projects SET bills_client = true
  WHERE id = NEW.project_id AND NOT bills_client AND NOT is_home;
  PERFORM set_config('pm.retainer_bills_project', '', true);
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION pm.retainer_bills_project() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS retainer_bills_project ON pm.project_retainers;
CREATE TRIGGER retainer_bills_project
  AFTER INSERT ON pm.project_retainers
  FOR EACH ROW EXECUTE FUNCTION pm.retainer_bills_project();

CREATE OR REPLACE FUNCTION pm.protect_project_billing_fields()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pm
AS $$
BEGIN
  IF auth.role() = 'service_role' OR pm.has_permission('billing.manage', 'app') THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW.hourly_rate IS NOT NULL OR NEW.budget_type IS NOT NULL OR NEW.budget_value IS NOT NULL
      OR NEW.billing_address IS NOT NULL OR NEW.billing_email IS NOT NULL OR NEW.tax_rate IS NOT NULL
      OR NEW.client_time_billing IS DISTINCT FROM 'included'
      OR NEW.bills_client OR NEW.fixed_price IS NOT NULL THEN
      RAISE EXCEPTION 'Billing permission required';
    END IF;
  ELSIF NEW.hourly_rate IS DISTINCT FROM OLD.hourly_rate
    OR NEW.budget_type IS DISTINCT FROM OLD.budget_type
    OR NEW.budget_value IS DISTINCT FROM OLD.budget_value
    OR NEW.billing_address IS DISTINCT FROM OLD.billing_address
    OR NEW.billing_email IS DISTINCT FROM OLD.billing_email
    OR NEW.tax_rate IS DISTINCT FROM OLD.tax_rate
    OR NEW.invoice_pdf_options IS DISTINCT FROM OLD.invoice_pdf_options
    OR NEW.client_time_billing IS DISTINCT FROM OLD.client_time_billing
    OR NEW.fixed_price IS DISTINCT FROM OLD.fixed_price
    OR (NEW.bills_client IS DISTINCT FROM OLD.bills_client
      AND COALESCE(current_setting('pm.retainer_bills_project', true), '') <> 'on') THEN
    RAISE EXCEPTION 'Billing permission required';
  END IF;

  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION pm.audit_trash_change(
  p_table text, p_id uuid, p_restore boolean, p_before jsonb, p_after jsonb
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pm
AS $$
DECLARE
  hidden text[] := ARRAY['encrypted_data', 'iv', 'hourly_rate', 'compensation_rate', 'billing_multiplier',
    'budget_type', 'budget_value', 'billing_address', 'billing_email', 'tax_rate', 'invoice_pdf_options',
    'bills_client', 'fixed_price'];
BEGIN
  INSERT INTO pm.api_audit_log (
    method, endpoint, entity_type, entity_id, team_member_id, before_snapshot, after_snapshot, status_code, via
  ) VALUES (
    CASE WHEN p_restore THEN 'POST' ELSE 'DELETE' END,
    '/app/trash/' || p_table || '/' || p_id::text || CASE WHEN p_restore THEN '/restore' ELSE '' END,
    pm.trash_entity_type(p_table), p_id, pm.current_team_member_id(),
    -- Not the credential secrets, client rates or pay rates: audit readers
    -- are not necessarily allowed to see those.
    p_before - hidden, p_after - hidden, 200, 'app'
  );
END;
$$;

-- What new time on a project is when the caller does not say: client work when
-- the project is billed to a client, else internal (src/lib/project-billing.ts).
CREATE OR REPLACE FUNCTION pm.default_work_type(p_project_id uuid)
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT COALESCE((
    SELECT CASE WHEN project.bills_client AND NOT project.is_home THEN 'client' ELSE 'internal' END
    FROM pm.projects project WHERE project.id = p_project_id
  ), 'internal')
$$;
REVOKE ALL ON FUNCTION pm.default_work_type(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION pm.default_work_type(uuid) TO service_role;

-- The jobs may draft invoices for the project: billed to a client, active, and
-- neither archived nor in Trash.
CREATE OR REPLACE FUNCTION pm.project_drafts_invoices(p_project_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1 FROM pm.projects project
    WHERE project.id = p_project_id AND project.bills_client AND NOT project.is_home
      AND project.status = 'active' AND project.archived_at IS NULL AND project.deleted_at IS NULL
  )
$$;
REVOKE ALL ON FUNCTION pm.project_drafts_invoices(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION pm.project_drafts_invoices(uuid) TO service_role;

-- -- An invoice keeps its tax rate ------------------------------------------

CREATE OR REPLACE FUNCTION pm.keep_invoice_tax_rate()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF NEW.status = 'draft' THEN
    NEW.tax_rate := NULL;
  ELSE
    -- OLD is null on an insert.
    NEW.tax_rate := COALESCE(OLD.tax_rate,
      (SELECT project.tax_rate FROM pm.projects project WHERE project.id = NEW.project_id), 0);
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION pm.keep_invoice_tax_rate() FROM PUBLIC, anon, authenticated;
-- First by name: the payment triggers total the invoice with it.
DROP TRIGGER IF EXISTS a_keep_invoice_tax_rate ON pm.project_invoices;
CREATE TRIGGER a_keep_invoice_tax_rate
  BEFORE INSERT OR UPDATE ON pm.project_invoices
  FOR EACH ROW EXECUTE FUNCTION pm.keep_invoice_tax_rate();

-- What the client owes for an invoice, as the PDF totals it: the amount, plus
-- tax at the invoice's own rate (a draft: its project's) on every line except
-- reimbursements. A line-less (legacy) invoice is one line of its invoice_type.

CREATE OR REPLACE FUNCTION pm.invoice_total(p_invoice pm.project_invoices)
RETURNS numeric
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pm
AS $$
  SELECT p_invoice.amount + COALESCE(ROUND(
    CASE
      WHEN jsonb_typeof(p_invoice.line_items) IS DISTINCT FROM 'array' OR jsonb_array_length(p_invoice.line_items) = 0
        THEN p_invoice.amount
      ELSE (
        SELECT COALESCE(sum(COALESCE(NULLIF(line->>'amount', '')::numeric, 0)), 0)
        FROM jsonb_array_elements(p_invoice.line_items) line
        WHERE COALESCE(line->>'item_type', '') <> 'reimbursement'
      )
    END * COALESCE(p_invoice.tax_rate, project.tax_rate) / 100, 2), 0)
  FROM (SELECT 1) one
  LEFT JOIN pm.projects project ON project.id = p_invoice.project_id
$$;

-- -- Overdue -----------------------------------------------------------------

-- A sent invoice with something left to pay turns overdue the day after its
-- due date, by the workspace's calendar. A plain status change, so it is
-- announced as when a person makes it.
CREATE OR REPLACE FUNCTION pm.mark_overdue_invoices(p_as_of date DEFAULT NULL)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pm
AS $$
DECLARE
  as_of date := COALESCE(p_as_of, pm.workspace_today());
  invoice pm.project_invoices;
  marked integer := 0;
BEGIN
  FOR invoice IN
    SELECT i.* FROM pm.project_invoices i
    WHERE i.status = 'sent' AND i.deleted_at IS NULL
      AND pm.invoice_text_date(i.due_date) < as_of
      AND pm.project_is_live(i.project_id)
    FOR UPDATE OF i SKIP LOCKED
  LOOP
    CONTINUE WHEN pm.invoice_total(invoice) <= COALESCE((
      SELECT sum(payment.amount) FROM pm.invoice_payments payment
      WHERE payment.invoice_id = invoice.id AND payment.deleted_at IS NULL), 0);
    BEGIN
      UPDATE pm.project_invoices SET status = 'overdue' WHERE id = invoice.id;
      marked := marked + 1;
    EXCEPTION WHEN OTHERS THEN
      -- One invoice never holds up the others.
      RAISE WARNING 'Invoice % could not be marked overdue: %', invoice.id, SQLERRM;
    END;
  END LOOP;
  RETURN marked;
END;
$$;
REVOKE ALL ON FUNCTION pm.mark_overdue_invoices(date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION pm.mark_overdue_invoices(date) TO service_role;

-- An overdue invoice given a due date that has not passed is sent again.
CREATE OR REPLACE FUNCTION pm.reopen_overdue_invoice()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pm
AS $$
BEGIN
  IF OLD.status = 'overdue' AND NEW.status = 'overdue' AND NEW.due_date IS DISTINCT FROM OLD.due_date
     AND COALESCE(pm.invoice_text_date(NEW.due_date) >= pm.workspace_today(), true) THEN
    NEW.status := 'sent';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION pm.reopen_overdue_invoice() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS a_reopen_overdue_invoice ON pm.project_invoices;
CREATE TRIGGER a_reopen_overdue_invoice
  BEFORE UPDATE OF due_date ON pm.project_invoices
  FOR EACH ROW EXECUTE FUNCTION pm.reopen_overdue_invoice();

-- -- Hours are billed once ---------------------------------------------------

-- A paid invoice used to be credited in dollars to the oldest hours, even when
-- it names the sessions it billed. Earlier hours approved later soaked up that
-- credit, so they were never billed, and the sessions already paid for were
-- offered again. Now a paid invoice holds its own sessions like any other live
-- one, and only hourly amounts no session backs are credited to the oldest
-- hours nobody holds. src/lib/invoice-utils.ts walks the same way.

CREATE OR REPLACE FUNCTION pm.invoice_billed_hourly_pool(p_project_id uuid, p_exclude_invoice_id uuid DEFAULT NULL)
RETURNS numeric
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pm
AS $$
  SELECT COALESCE((
    SELECT sum(CASE
      WHEN jsonb_array_length(COALESCE(invoice.line_items, '[]'::jsonb)) = 0 THEN
        CASE WHEN invoice.invoice_type = 'hourly'
              AND NOT EXISTS (SELECT 1 FROM pm.invoice_time_entry_allocations a WHERE a.invoice_id = invoice.id)
             THEN invoice.amount ELSE 0 END
      ELSE (
        SELECT COALESCE(sum(COALESCE(NULLIF(line->>'amount', '')::numeric, 0)), 0)
        FROM jsonb_array_elements(invoice.line_items) line
        WHERE line->>'item_type' = 'hourly'
          AND NOT EXISTS (
            SELECT 1 FROM pm.invoice_time_entry_allocations a
            WHERE a.invoice_id = invoice.id AND a.line_item_id = line->>'id'
          )
      )
    END)
    FROM pm.project_invoices invoice
    WHERE invoice.project_id = p_project_id
      AND invoice.status IN ('draft', 'sent', 'overdue', 'paid')
      AND invoice.deleted_at IS NULL
      AND invoice.id IS DISTINCT FROM p_exclude_invoice_id
  ), 0)
$$;

CREATE OR REPLACE FUNCTION pm.invoice_unbilled_slices(p_project_id uuid, p_exclude_invoice_id uuid DEFAULT NULL)
RETURNS TABLE (
  time_entry_id uuid,
  start_time timestamptz,
  end_time timestamptz,
  rate numeric,
  start_offset_hours numeric,
  hours numeric
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pm
AS $$
DECLARE
  money_eps CONSTANT numeric := 0.005000001;
  hours_eps numeric;
  held nummultirange;
  pool numeric := pm.invoice_billed_hourly_pool(p_project_id, p_exclude_invoice_id);
  entry record;
  worked numeric;
  cost numeric;
  piece numrange;
  piece_start numeric;
BEGIN
  FOR entry IN
    SELECT e.id, e.start_time, e.end_time, e.hourly_rate, e.segments
    FROM pm.project_time_entries e
    WHERE e.project_id = p_project_id
      AND e.end_time IS NOT NULL
      AND e.work_type <> 'internal'
      AND e.approval_status = 'approved'
      AND e.deleted_at IS NULL
    ORDER BY e.start_time, e.id
  LOOP
    IF entry.hourly_rate IS NULL OR entry.hourly_rate <= 0 THEN CONTINUE; END IF;
    worked := pm.time_entry_worked_hours(entry.segments, entry.start_time, entry.end_time);
    cost := worked * entry.hourly_rate;
    IF cost <= money_eps THEN CONTINUE; END IF;

    -- An invoice line holds one allocation per session, so a session split
    -- by a held piece in its middle offers its first free piece now and the
    -- rest to the next invoice (the browser walk does the same).
    SELECT range_agg(numrange(a.start_offset_hours, a.start_offset_hours + a.allocated_hours, '[)')) INTO held
    FROM pm.invoice_time_entry_allocations a
    JOIN pm.project_invoices i ON i.id = a.invoice_id
    WHERE a.time_entry_id = entry.id
      AND i.status IN ('draft', 'sent', 'overdue', 'paid')
      AND i.deleted_at IS NULL
      AND i.id IS DISTINCT FROM p_exclude_invoice_id;
    -- Allocations are stored rounded: under 0.001 h left of a held session is billed.
    hours_eps := CASE WHEN held IS NULL THEN 0.000050001 ELSE 0.000999999 END;
    FOR piece IN
      SELECT p FROM unnest(nummultirange(numrange(0, worked, '[)')) - COALESCE(held, '{}'::nummultirange)) p ORDER BY lower(p)
    LOOP
      CONTINUE WHEN upper(piece) - lower(piece) <= hours_eps;
      piece_start := lower(piece);
      IF pool > money_eps THEN
        cost := (upper(piece) - piece_start) * entry.hourly_rate;
        IF pool + money_eps >= cost THEN
          pool := CASE WHEN pool - cost > money_eps THEN pool - cost ELSE 0 END;
          CONTINUE;
        END IF;
        piece_start := piece_start + pool / entry.hourly_rate;
        pool := 0;
      END IF;
      IF upper(piece) - piece_start > hours_eps THEN
        time_entry_id := entry.id;
        start_time := entry.start_time;
        end_time := entry.end_time;
        rate := entry.hourly_rate;
        start_offset_hours := piece_start;
        hours := upper(piece) - piece_start;
        RETURN NEXT;
        EXIT;
      END IF;
    END LOOP;
  END LOOP;
END;
$$;

-- -- What a notice may be about -----------------------------------------------

-- Adds a running timer (time_entry) and a project's drafting (billing_plan),
-- each with its own id, so neither overwrites another unread notice.
ALTER TABLE pm.team_member_notifications
  DROP CONSTRAINT IF EXISTS team_member_notifications_entity_type_check;
ALTER TABLE pm.team_member_notifications
  ADD CONSTRAINT team_member_notifications_entity_type_check
    CHECK (entity_type IN ('task', 'project', 'lead', 'comment', 'member', 'contact', 'suggestion', 'goal', 'question', 'invoice', 'reminder', 'webhook', 'schedule', 'ai_server', 'time_entry', 'billing_plan'));

-- -- A failed draft run rings once -------------------------------------------

-- Records a failed run and rings whoever manages invoices, once per failure:
-- the hourly job repeats the same error silently until it changes, a run gets
-- through, or a day passes without it.
CREATE OR REPLACE FUNCTION pm.record_billing_failure(
  p_project_id uuid, p_run_key text, p_run_date date, p_detail text,
  p_entity_type text, p_title text, p_message text
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pm
AS $$
DECLARE
  kind text := split_part(p_run_key, ':', 1);
  last_run pm.project_billing_runs;
  recipient uuid;
BEGIN
  SELECT * INTO last_run FROM pm.project_billing_runs run
  WHERE run.project_id = p_project_id
    AND (run.run_key LIKE 'retainer-failed:%') = (kind = 'retainer-failed')
  ORDER BY run.created_at DESC, run.run_date DESC LIMIT 1;

  INSERT INTO pm.project_billing_runs (project_id, run_key, run_date, outcome, detail)
  VALUES (p_project_id, p_run_key, p_run_date, 'failed', left(p_detail, 500))
  ON CONFLICT (project_id, run_key) DO UPDATE SET detail = EXCLUDED.detail, created_at = now();

  IF last_run.outcome = 'failed' AND last_run.detail = left(p_detail, 500)
     AND last_run.created_at > now() - interval '1 day' THEN
    RETURN;
  END IF;
  FOR recipient IN
    SELECT id FROM pm.team_members WHERE status = 'active' AND pm.member_has_permission(id, 'invoices.manage')
  LOOP
    PERFORM pm.upsert_notification(recipient, p_title, p_message,
      '/projects/' || p_project_id::text || '?tab=billing',
      p_entity_type, p_project_id::text, 'retainer_failed', p_project_id, NULL::uuid);
  END LOOP;
END;
$$;
REVOKE ALL ON FUNCTION pm.record_billing_failure(uuid, text, date, text, text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION pm.record_billing_failure(uuid, text, date, text, text, text, text) TO service_role;

-- The job: every active plan of a project billed by the hour, each project
-- isolated (one failure is recorded, rings once, and the others still run).
-- Returns the number of drafts made or topped up.

CREATE OR REPLACE FUNCTION pm.generate_billing_drafts(p_as_of date DEFAULT NULL)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pm
AS $$
DECLARE
  as_of date := COALESCE(p_as_of, pm.workspace_today());
  plan pm.project_billing_plans;
  total integer := 0;
BEGIN
  FOR plan IN
    SELECT p.* FROM pm.project_billing_plans p
    JOIN pm.projects project ON project.id = p.project_id
    WHERE p.hours_trigger <> 'manual' AND NOT p.paused
      AND project.client_time_billing = 'hourly' AND pm.project_drafts_invoices(p.project_id)
  LOOP
    BEGIN
      total := total + pm.run_project_billing(plan, as_of);
      PERFORM pm.set_notifications_cleared('billing_plan', plan.project_id::text, true);
    EXCEPTION WHEN OTHERS THEN
      PERFORM pm.record_billing_failure(
        plan.project_id, 'failed:' || to_char(as_of, 'YYYY-MM-DD'), as_of, SQLERRM,
        'billing_plan', 'Invoice draft failed',
        'The hours invoice for ' || COALESCE((SELECT name FROM pm.projects WHERE id = plan.project_id), 'a project')
          || ' could not be drafted: ' || left(SQLERRM, 200) || '. Add it from Billing once fixed.');
    END;
  END LOOP;
  RETURN total;
END;
$$;

-- An hours plan that starts again (the project billed, hourly or active again)
-- starts from today, as switching a plan on does: it drafts on its next date,
-- never at once for one that passed.
CREATE OR REPLACE FUNCTION pm.restart_billing_plan()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pm
AS $$
BEGIN
  IF NEW.client_time_billing = 'hourly' AND pm.project_drafts_invoices(NEW.id)
     AND NOT (OLD.client_time_billing = 'hourly' AND OLD.bills_client AND OLD.status = 'active'
       AND OLD.archived_at IS NULL AND OLD.deleted_at IS NULL) THEN
    UPDATE pm.project_billing_plans SET starts_on = pm.workspace_today()
    WHERE project_id = NEW.id AND hours_trigger <> 'manual'
      AND (starts_on IS NULL OR starts_on < pm.workspace_today())
      AND (ends_on IS NULL OR ends_on >= pm.workspace_today());
  END IF;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION pm.restart_billing_plan() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS restart_billing_plan ON pm.projects;
CREATE TRIGGER restart_billing_plan
  AFTER UPDATE ON pm.projects
  FOR EACH ROW EXECUTE FUNCTION pm.restart_billing_plan();

-- -- Retainers ---------------------------------------------------------------

-- A retainer's periods that no live invoice covers yet. A line anywhere in a
-- month stands for that month, whatever the retainer's start date became
-- since, and a line running past its month's end leaves only the days after
-- it, prorated. period_key is the period as pm.retainer_periods names it;
-- skipped says it was let go (paused, or its line was removed).
CREATE OR REPLACE FUNCTION pm.retainer_open_periods(p_retainer_id uuid, p_from date, p_to date)
RETURNS TABLE (
  period_key date,
  period_start date,
  period_end date,
  bill_date date,
  amount numeric,
  full_amount numeric,
  prorated boolean,
  skipped boolean
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pm
AS $$
  WITH open AS (
    SELECT period.*,
           date_trunc('month', period.period_start::timestamp)::date AS month_start,
           GREATEST(period.period_start, COALESCE(covered.through + 1, period.period_start)) AS free_from
    FROM pm.retainer_periods(p_retainer_id, p_from, p_to) period
    LEFT JOIN LATERAL (
      SELECT max(handled.period_end) AS through, max(handled.period_start) AS last_start
      FROM pm.project_retainer_periods handled
      WHERE handled.retainer_id = p_retainer_id
        AND handled.status = 'invoiced' AND handled.invoice_id IS NOT NULL
        AND handled.period_start < (date_trunc('month', period.period_start::timestamp) + interval '1 month')::date
    ) covered ON true
    WHERE covered.last_start IS NULL
       OR (covered.last_start < date_trunc('month', period.period_start::timestamp)::date AND covered.through < period.period_end)
  )
  SELECT
    open.period_start,
    open.free_from,
    open.period_end,
    CASE WHEN open.bill_date > open.period_end THEN open.bill_date ELSE open.free_from END,
    CASE WHEN open.free_from = open.period_start THEN open.amount ELSE ROUND(
      open.full_amount * (open.period_end - open.free_from + 1)
        / ((open.month_start + interval '1 month')::date - open.month_start), 2) END,
    open.full_amount,
    open.prorated OR open.free_from <> open.period_start,
    EXISTS (
      SELECT 1 FROM pm.project_retainer_periods handled
      WHERE handled.retainer_id = p_retainer_id AND handled.period_start IN (open.period_start, open.free_from)
    )
  FROM open
  ORDER BY open.period_start
$$;
REVOKE ALL ON FUNCTION pm.retainer_open_periods(uuid, date, date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION pm.retainer_open_periods(uuid, date, date) TO service_role;

-- What was done with a period: the invoice its month is on, else its own row.
CREATE OR REPLACE FUNCTION pm.retainer_period_record(p_retainer_id uuid, p_period_start date)
RETURNS SETOF pm.project_retainer_periods
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pm
AS $$
  SELECT handled.* FROM pm.project_retainer_periods handled
  WHERE handled.retainer_id = p_retainer_id
    AND (handled.period_start = p_period_start
      OR (handled.status = 'invoiced' AND handled.invoice_id IS NOT NULL
        AND date_trunc('month', handled.period_start::timestamp) = date_trunc('month', p_period_start::timestamp)))
  ORDER BY (handled.invoice_id IS NOT NULL) DESC, (handled.period_start = p_period_start) DESC
  LIMIT 1
$$;
REVOKE ALL ON FUNCTION pm.retainer_period_record(uuid, date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION pm.retainer_period_record(uuid, date) TO service_role;

-- Periods that should be on an invoice by p_as_of and have no period row yet.
-- Whether the project is billed at all is the caller's question: restoring one
-- from Trash marks its missed months skipped either way.

CREATE OR REPLACE FUNCTION pm.retainer_due_periods_internal(p_project_id uuid, p_as_of date)
RETURNS TABLE (
  retainer_id uuid,
  project_id uuid,
  retainer_name text,
  retainer_status text,
  billing_timing text,
  period_start date,
  period_end date,
  bill_date date,
  amount numeric,
  full_amount numeric,
  prorated boolean,
  description text
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pm
AS $$
  SELECT
    retainer.id,
    retainer.project_id,
    retainer.name,
    retainer.status,
    retainer.billing_timing,
    period.period_start,
    period.period_end,
    period.bill_date,
    period.amount,
    period.full_amount,
    period.prorated,
    retainer.name || CASE WHEN period.prorated THEN ' (Prorated)' ELSE '' END
  FROM pm.project_retainers retainer
  CROSS JOIN LATERAL pm.retainer_open_periods(
    retainer.id,
    retainer.start_date,
    (p_as_of + retainer.lead_days + 31)
  ) period
  WHERE (p_project_id IS NULL OR retainer.project_id = p_project_id)
    AND retainer.deleted_at IS NULL
    AND EXISTS (SELECT 1 FROM pm.projects project
        WHERE project.id = retainer.project_id AND project.deleted_at IS NULL)
    AND period.bill_date - retainer.lead_days <= p_as_of
    AND NOT period.skipped
  ORDER BY retainer.created_at, period.period_start
$$;

-- What the invoice form offers as ready lines: periods that are due, plus
-- skipped ones so a line removed by mistake can be put back. On a project the
-- jobs do not draft for (completed, or not billed), nothing is due: its
-- periods are offered as skipped, for a person to add.

CREATE OR REPLACE FUNCTION pm.retainer_due_periods(p_project_id uuid)
RETURNS TABLE (
  retainer_id uuid,
  retainer_name text,
  billing_timing text,
  period_start date,
  period_end date,
  bill_date date,
  amount numeric,
  full_amount numeric,
  prorated boolean,
  description text,
  skipped boolean
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pm
AS $$
BEGIN
  IF COALESCE(auth.role(), '') <> 'service_role'
    AND NOT (pm.has_permission('invoices.manage', 'app') AND pm.can_access_project(p_project_id)) THEN
    RAISE EXCEPTION 'Missing permission to manage invoices';
  END IF;

  RETURN QUERY
  SELECT due.retainer_id, due.retainer_name, due.billing_timing, due.period_start, due.period_end,
         due.bill_date, due.amount, due.full_amount, due.prorated, due.description,
         NOT pm.project_drafts_invoices(p_project_id)
  FROM pm.retainer_due_periods_internal(p_project_id, pm.workspace_today()) due
  WHERE due.retainer_status = 'active'
  UNION ALL
  SELECT retainer.id, retainer.name, retainer.billing_timing, period.period_start, period.period_end,
         period.bill_date, period.amount, period.full_amount, period.prorated,
         retainer.name || CASE WHEN period.prorated THEN ' (Prorated)' ELSE '' END, true
  FROM pm.project_retainer_periods handled
  JOIN pm.project_retainers retainer ON retainer.id = handled.retainer_id
  CROSS JOIN LATERAL pm.retainer_open_periods(retainer.id, handled.period_start, handled.period_start) period
  WHERE retainer.project_id = p_project_id
    AND retainer.deleted_at IS NULL
    AND handled.status = 'skipped'
    AND handled.period_start IN (period.period_key, period.period_start)
  ORDER BY 4, 2;
END;
$$;

-- The scheduled job. One draft per project and currency, holding every due
-- retainer line in that currency (an invoice is in one currency). A paused
-- retainer's due periods are recorded as skipped, and so are those of a project
-- that is completed, archived or not billed: resuming never back-bills. Generate
-- now can still bring one back.

CREATE OR REPLACE FUNCTION pm.generate_retainer_drafts(p_as_of date DEFAULT NULL)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pm
AS $$
DECLARE
  as_of date := COALESCE(p_as_of, pm.workspace_today());
  target record;
  lines jsonb;
  invoice_date date;
  created integer := 0;
  draft pm.project_invoices;
BEGIN
  INSERT INTO pm.project_retainer_periods (retainer_id, period_start, period_end, status)
  SELECT due.retainer_id, due.period_start, due.period_end, 'skipped'
  FROM pm.retainer_due_periods_internal(NULL, as_of) due
  WHERE due.retainer_status = 'paused' OR NOT pm.project_drafts_invoices(due.project_id)
  ON CONFLICT (retainer_id, period_start) DO NOTHING;

  FOR target IN
    SELECT DISTINCT due.project_id, r.currency
    FROM pm.retainer_due_periods_internal(NULL, as_of) due
    JOIN pm.project_retainers r ON r.id = due.retainer_id
    WHERE due.retainer_status = 'active' AND pm.project_drafts_invoices(due.project_id)
  LOOP
    BEGIN
      SELECT
        jsonb_agg(
          pm.retainer_line_json(
            due.retainer_id, (due.line_position - 1)::integer, due.amount, due.description,
            due.period_start, due.period_end
          ) ORDER BY due.line_position
        ),
        GREATEST(MAX(due.bill_date), as_of)
      INTO lines, invoice_date
      FROM (
        SELECT inner_due.*, row_number() OVER (ORDER BY inner_due.period_start, inner_due.retainer_name) AS line_position
        FROM pm.retainer_due_periods_internal(target.project_id, as_of) inner_due
        JOIN pm.project_retainers r ON r.id = inner_due.retainer_id
        WHERE inner_due.retainer_status = 'active' AND r.currency = target.currency
      ) due;

      draft := pm.create_retainer_draft_internal(target.project_id, lines, invoice_date, true);
      IF draft.id IS NOT NULL THEN
        created := created + 1;
      END IF;
    EXCEPTION WHEN OTHERS THEN
      PERFORM pm.record_billing_failure(
        target.project_id, 'retainer-failed:' || to_char(as_of, 'YYYY-MM-DD'), as_of, 'Retainer draft: ' || SQLERRM,
        'project', 'Retainer draft failed',
        'The retainer invoice for ' || COALESCE((SELECT name FROM pm.projects WHERE id = target.project_id), 'a project')
          || ' could not be drafted: ' || left(SQLERRM, 200) || '. Generate it from Billing once fixed.');
    END;
  END LOOP;

  RETURN created;
END;
$$;

-- Generate now: one period, regardless of lead time or a Skipped mark, and
-- only the days no live invoice covers.

CREATE OR REPLACE FUNCTION pm.generate_retainer_period(p_retainer_id uuid, p_period_start date)
RETURNS pm.project_invoices
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pm
AS $$
DECLARE
  retainer pm.project_retainers;
  period record;
BEGIN
  SELECT * INTO retainer FROM pm.project_retainers
  WHERE id = p_retainer_id AND deleted_at IS NULL AND pm.project_is_live(project_id);
  IF NOT FOUND THEN RAISE EXCEPTION 'Retainer not found'; END IF;

  IF COALESCE(auth.role(), '') <> 'service_role'
    AND NOT (pm.has_permission('invoices.manage', 'app') AND pm.can_access_project(retainer.project_id)) THEN
    RAISE EXCEPTION 'Missing permission to manage invoices';
  END IF;

  SELECT * INTO period
  FROM pm.retainer_open_periods(p_retainer_id, p_period_start, p_period_start) candidate
  WHERE p_period_start IN (candidate.period_key, candidate.period_start);
  IF NOT FOUND THEN
    IF EXISTS (SELECT 1 FROM pm.retainer_periods(p_retainer_id, p_period_start, p_period_start) candidate
               WHERE candidate.period_start = p_period_start) THEN
      RAISE EXCEPTION 'That period is already on an invoice';
    END IF;
    RAISE EXCEPTION 'That is not a billing period of this retainer';
  END IF;

  DELETE FROM pm.project_retainer_periods
  WHERE retainer_id = p_retainer_id AND period_start IN (period.period_key, period.period_start);

  RETURN pm.create_retainer_draft_internal(
    retainer.project_id,
    jsonb_build_array(pm.retainer_line_json(
      retainer.id, 0, period.amount,
      retainer.name || CASE WHEN period.prorated THEN ' (Prorated)' ELSE '' END,
      period.period_start, period.period_end
    )),
    GREATEST(period.bill_date, pm.workspace_today()),
    false
  );
END;
$$;

CREATE OR REPLACE FUNCTION pm.reconcile_invoice_retainer_lines()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pm
AS $$
DECLARE
  lines jsonb := COALESCE(NULLIF(NEW.line_items, 'null'::jsonb), '[]'::jsonb);
  line jsonb;
  retainer pm.project_retainers;
  handled pm.project_retainer_periods;
  service_start date;
  service_end date;
  period_key date;
  newly_linked boolean;
BEGIN
  -- Moved to Trash: what deleting it used to do. Its retainer periods are
  -- let go (skipped) and its split earnings retired. Restoring runs the
  -- rest of this function, which links them again, after checking its
  -- hours did not go on another invoice in the meantime.
  IF NEW.deleted_at IS NOT NULL THEN
    IF TG_OP = 'UPDATE' AND OLD.deleted_at IS NULL THEN
      UPDATE pm.project_retainer_periods
      SET status = 'skipped', invoice_id = NULL, line_item_id = NULL
      WHERE invoice_id = NEW.id;
      PERFORM pm.sync_invoice_share_earnings(NEW.id);
    END IF;
    RETURN NULL;
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.deleted_at IS NOT NULL THEN
    PERFORM pm.validate_invoice_time_allocations(NEW.id);
  END IF;

  -- Let go of periods whose line is gone or now serves another month, or whose
  -- invoice was cancelled.
  UPDATE pm.project_retainer_periods period
  SET status = 'skipped', invoice_id = NULL, line_item_id = NULL
  WHERE period.invoice_id = NEW.id
    AND (
      NEW.status = 'cancelled'
      OR NOT EXISTS (
        SELECT 1 FROM jsonb_array_elements(lines) current_line
        WHERE current_line.value->>'id' = period.line_item_id
          AND current_line.value->>'retainer_id' = period.retainer_id::text
          AND left(COALESCE(current_line.value->>'service_start_date', ''), 7) IN ('', to_char(period.period_start, 'YYYY-MM'))
      )
    );

  DELETE FROM pm.invoice_line_shares share
  WHERE share.invoice_id = NEW.id
    AND NOT EXISTS (
      SELECT 1 FROM jsonb_array_elements(lines) current_line
      WHERE current_line.value->>'id' = share.line_item_id
        AND current_line.value->>'item_type' IN ('fixed', 'recurring')
    );

  IF NEW.status <> 'cancelled' THEN
    FOR line IN SELECT value FROM jsonb_array_elements(lines)
    LOOP
      CONTINUE WHEN NULLIF(line->>'retainer_id', '') IS NULL;

      SELECT * INTO retainer FROM pm.project_retainers
      WHERE id::text = line->>'retainer_id' AND deleted_at IS NULL;
      -- A retainer in Trash leaves a dangling id on old lines; that is fine.
      CONTINUE WHEN NOT FOUND;
      IF retainer.project_id <> NEW.project_id THEN
        RAISE EXCEPTION 'An invoice line points to a retainer on another project';
      END IF;
      IF COALESCE(line->>'service_start_date', '') !~ '^\d{4}-\d{2}-\d{2}$' THEN
        RAISE EXCEPTION 'A retainer line needs a service start date';
      END IF;

      service_start := (line->>'service_start_date')::date;
      service_end := CASE
        WHEN COALESCE(line->>'service_end_date', '') ~ '^\d{4}-\d{2}-\d{2}$' THEN (line->>'service_end_date')::date
        ELSE (date_trunc('month', service_start::timestamp) + interval '1 month' - interval '1 day')::date
      END;
      -- Any line in a month stands for that month's period. A line already
      -- linked keeps its period when the retainer's start date moves.
      SELECT period.period_start INTO period_key
      FROM pm.project_retainer_periods period
      WHERE period.retainer_id = retainer.id AND period.invoice_id = NEW.id AND period.line_item_id = line->>'id'
        AND date_trunc('month', period.period_start::timestamp) = date_trunc('month', service_start::timestamp)
      ORDER BY period.period_start LIMIT 1;
      IF NOT FOUND THEN
        period_key := GREATEST(date_trunc('month', service_start::timestamp)::date, retainer.start_date);
        IF EXISTS (
          SELECT 1 FROM pm.project_retainer_periods period
          WHERE period.retainer_id = retainer.id AND period.status = 'invoiced'
            AND period.invoice_id IS NOT NULL AND period.invoice_id <> NEW.id
            AND date_trunc('month', period.period_start::timestamp) = date_trunc('month', service_start::timestamp)
        ) THEN
          RAISE EXCEPTION 'That retainer period is already on another invoice';
        END IF;
      END IF;

      SELECT * INTO handled
      FROM pm.project_retainer_periods
      WHERE retainer_id = retainer.id AND period_start = period_key
      FOR UPDATE;

      IF FOUND AND handled.status = 'invoiced' AND handled.invoice_id IS NOT NULL AND handled.invoice_id <> NEW.id THEN
        RAISE EXCEPTION 'That retainer period is already on another invoice';
      END IF;

      newly_linked := NOT FOUND
        OR handled.invoice_id IS DISTINCT FROM NEW.id
        OR handled.line_item_id IS DISTINCT FROM (line->>'id');

      INSERT INTO pm.project_retainer_periods (
        retainer_id, period_start, period_end, status, invoice_id, line_item_id
      ) VALUES (
        retainer.id, period_key, GREATEST(service_end, period_key), 'invoiced', NEW.id, line->>'id'
      )
      ON CONFLICT (retainer_id, period_start) DO UPDATE
      SET status = 'invoiced', invoice_id = EXCLUDED.invoice_id,
          line_item_id = EXCLUDED.line_item_id, period_end = EXCLUDED.period_end;

      -- A line inherits the retainer's split once, when it is first linked.
      -- After that the line's own rows are the truth, so removing them sticks.
      IF newly_linked AND NOT EXISTS (
        SELECT 1 FROM pm.invoice_line_shares
        WHERE invoice_id = NEW.id AND line_item_id = line->>'id'
      ) THEN
        INSERT INTO pm.invoice_line_shares (invoice_id, line_item_id, member_id, percent)
        SELECT NEW.id, line->>'id', share.member_id, share.percent
        FROM pm.project_retainer_shares share
        WHERE share.retainer_id = retainer.id
          AND share.effective_from <= period_key
          AND (share.effective_to IS NULL OR share.effective_to >= period_key)
        ON CONFLICT (invoice_id, line_item_id, member_id) DO NOTHING;
      END IF;
    END LOOP;
  END IF;

  PERFORM pm.sync_invoice_share_earnings(NEW.id);
  RETURN NULL;
END;
$$;

-- The current period each billed retainer is earning, not yet on an invoice.
CREATE OR REPLACE FUNCTION pm.retainer_accruing_lines()
RETURNS TABLE (
  project_id uuid,
  retainer_id uuid,
  period_start date,
  period_end date,
  amount numeric,
  share_percent numeric
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pm
AS $$
  WITH clock AS (
    SELECT pm.workspace_today() AS today,
           COALESCE(auth.role(), '') = 'service_role' AS is_service
  )
  SELECT
    retainer.project_id,
    retainer.id,
    period.period_start,
    period.period_end,
    period.amount,
    CASE WHEN clock.is_service OR pm.has_permission('compensation.manage', 'app') THEN COALESCE((
      SELECT SUM(share.percent)
      FROM pm.project_retainer_shares share
      WHERE share.retainer_id = retainer.id
        AND share.effective_from <= period.period_start
        AND (share.effective_to IS NULL OR share.effective_to >= period.period_start)
    ), 0) ELSE 0 END
  FROM clock
  CROSS JOIN pm.project_retainers retainer
  CROSS JOIN LATERAL pm.retainer_open_periods(retainer.id, clock.today, clock.today) period
  WHERE retainer.status = 'active'
    AND retainer.deleted_at IS NULL
    AND pm.project_drafts_invoices(retainer.project_id)
    AND clock.today BETWEEN period.period_start AND period.period_end
    AND (clock.is_service OR (pm.has_permission('invoices.read', 'app') AND pm.can_access_project(retainer.project_id)))
    AND NOT period.skipped
$$;

-- Work earned and not yet invoiced follows the same rules: hours of a project
-- billed by the hour, and retainer periods the job will draft or has drafted.

CREATE OR REPLACE FUNCTION pm.billing_earned_work(p_from date, p_to date)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pm
AS $$
DECLARE
  zone text := pm.workspace_timezone();
  today date := pm.workspace_today();
  result jsonb;
BEGIN
  IF COALESCE(auth.role(), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Not allowed to read earned work' USING ERRCODE = '42501';
  END IF;
  IF p_from IS NULL OR p_to IS NULL OR p_to < p_from THEN
    RAISE EXCEPTION 'EARNED_WORK_RANGE: from and to are required, and from must not be after to';
  END IF;
  IF p_to - p_from > 1830 THEN
    RAISE EXCEPTION 'EARNED_WORK_RANGE: at most five years at a time';
  END IF;

  WITH sessions AS (
    SELECT entry.project_id,
           (entry.start_time AT TIME ZONE zone)::date AS day,
           pm.time_entry_worked_hours(entry.segments, entry.start_time, entry.end_time) AS hours,
           entry.hourly_rate AS rate
    FROM pm.project_time_entries entry
    JOIN pm.projects project ON project.id = entry.project_id
    WHERE project.client_time_billing = 'hourly'
      AND project.bills_client
      AND project.deleted_at IS NULL
      AND entry.deleted_at IS NULL
      AND entry.end_time IS NOT NULL
      AND entry.work_type <> 'internal'
      AND entry.approval_status = 'approved'
      AND entry.hourly_rate > 0
      AND (entry.start_time AT TIME ZONE zone)::date BETWEEN p_from AND p_to
  ),
  time_rows AS (
    SELECT jsonb_build_object(
      'project_id', project_id,
      'kind', 'time',
      'earned_from', day,
      'earned_to', day,
      'hours', ROUND(sum(hours), 4),
      'amount', ROUND(sum(hours * rate), 2)
    ) AS row, project_id, day AS sort_day
    FROM sessions
    GROUP BY project_id, day
    HAVING ROUND(sum(hours * rate), 2) > 0
  ),
  scheduled_rows AS (
    SELECT jsonb_build_object(
      'project_id', retainer.project_id,
      'kind', 'scheduled',
      'earned_from', period.period_start,
      'earned_to', period.period_end,
      'amount', period.amount,
      'retainer_id', retainer.id,
      'retainer_name', retainer.name,
      'billing_timing', retainer.billing_timing,
      'draft_invoice_id', invoice.id
    ) AS row, retainer.project_id, period.period_start AS sort_day
    FROM pm.project_retainers retainer
    CROSS JOIN LATERAL (
      SELECT o.period_start, o.period_end, o.amount, NULL::uuid AS invoice_id
      FROM pm.retainer_open_periods(retainer.id, p_from, LEAST(p_to, today)) o
      WHERE NOT o.skipped AND pm.project_drafts_invoices(retainer.project_id)
      UNION ALL
      SELECT p.period_start, p.period_end, p.amount, handled.invoice_id
      FROM pm.retainer_periods(retainer.id, p_from, LEAST(p_to, today)) p
      CROSS JOIN LATERAL pm.retainer_period_record(retainer.id, p.period_start) handled
      WHERE handled.status = 'invoiced'
    ) period
    LEFT JOIN pm.project_invoices invoice ON invoice.id = period.invoice_id
    WHERE retainer.status = 'active'
      AND retainer.deleted_at IS NULL
      AND pm.project_is_live(retainer.project_id)
      AND period.period_start <= today
      AND period.period_end >= p_from
      AND period.amount > 0
      AND (period.invoice_id IS NULL OR invoice.status = 'draft')
  )
  SELECT COALESCE(jsonb_agg(row ORDER BY project_id, sort_day, row->>'kind'), '[]'::jsonb)
  INTO result
  FROM (SELECT * FROM time_rows UNION ALL SELECT * FROM scheduled_rows) earned;

  RETURN result;
END;
$$;

-- -- Forecast ----------------------------------------------------------------

-- What the jobs will draft, by the jobs' own rules: nothing upcoming on a
-- project that is completed, archived or not billed, and no hours unless it is
-- billed by the hour. p_plan, the settings being edited, may also carry
-- bills_client and client_time_billing, so a preview follows both before Save.

CREATE OR REPLACE FUNCTION pm.billing_forecast_internal(p_project_id uuid, p_from date, p_until date, p_plan jsonb DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pm
AS $$
DECLARE
  plan pm.project_billing_plans;
  items jsonb := '[]'::jsonb;
  r record;
  p record;
  handled record;
  inv_id uuid;
  inv_number text;
  inv_status text;
  inv_currency text;
  inv_amount numeric;
  period_status text;
  d date;
  prev date;
  pace numeric;
  so_far jsonb;
  first_hours boolean := true;
  est numeric;
  next_block date;
  remaining numeric;
  merged jsonb := '[]'::jsonb;
  open_period record;
  drafts boolean;
  drafts_hours boolean;
BEGIN
  SELECT NOT pr.is_home AND pr.status = 'active' AND pr.archived_at IS NULL AND pr.deleted_at IS NULL
           AND COALESCE((p_plan->>'bills_client')::boolean, pr.bills_client),
         COALESCE(p_plan->>'client_time_billing', pr.client_time_billing) = 'hourly'
  INTO drafts, drafts_hours
  FROM pm.projects pr WHERE pr.id = p_project_id;
  drafts := COALESCE(drafts, false);
  drafts_hours := drafts AND COALESCE(drafts_hours, false);

  -- The saved plan, or the one being edited (live preview before Save).
  SELECT * INTO plan FROM pm.project_billing_plans WHERE project_id = p_project_id;
  IF p_plan IS NOT NULL THEN
    plan := jsonb_populate_record(COALESCE(plan, ROW(p_project_id, 0, 'manual', '{1}', 2, NULL, NULL, 'none', NULL, 0, true, false, NULL, NULL, NULL, now(), now(), pm.workspace_currency())::pm.project_billing_plans), p_plan);
    IF plan.hours_trigger <> 'manual' AND plan.starts_on IS NULL THEN plan.starts_on := pm.workspace_today(); END IF;
  END IF;

  -- Retainers: each period whose bill date falls in the window.
  FOR r IN SELECT * FROM pm.project_retainers WHERE project_id = p_project_id AND deleted_at IS NULL ORDER BY start_date LOOP
    FOR p IN SELECT * FROM pm.retainer_periods(r.id, p_from - 62, p_until) LOOP
      CONTINUE WHEN p.bill_date < p_from OR p.bill_date > p_until;
      -- An invoiced period shows what its line says, not today's settings.
      SELECT rp.status, i.id, i.invoice_number, i.status, i.currency,
             (SELECT (li->>'amount')::numeric FROM jsonb_array_elements(i.line_items) li WHERE li->>'id' = rp.line_item_id LIMIT 1)
      INTO period_status, inv_id, inv_number, inv_status, inv_currency, inv_amount
      FROM pm.retainer_period_record(r.id, p.period_start) rp
      LEFT JOIN pm.project_invoices i ON i.id = rp.invoice_id AND i.deleted_at IS NULL;
      IF inv_id IS NULL AND period_status IS NULL THEN
        CONTINUE WHEN NOT drafts;
        SELECT * INTO open_period FROM pm.retainer_open_periods(r.id, p.period_start, p.period_start) o WHERE o.period_key = p.period_start;
        CONTINUE WHEN NOT FOUND;
        p.bill_date := open_period.bill_date;
        p.amount := open_period.amount;
        p.prorated := open_period.prorated;
        IF open_period.skipped THEN period_status := 'skipped'; END IF;
      END IF;
      items := items || jsonb_build_object(
        'date', p.bill_date,
        'source', 'retainer',
        'currency', COALESCE(inv_currency, r.currency),
        'status', CASE
          WHEN inv_id IS NOT NULL THEN inv_status
          WHEN period_status = 'skipped' THEN 'skipped'
          WHEN r.status = 'paused' THEN 'paused'
          ELSE 'upcoming' END,
        'invoice_id', inv_id,
        'invoice_number', inv_number,
        'line', jsonb_build_object(
          'kind', 'retainer',
          'label', r.name || CASE WHEN p.prorated THEN ' (prorated)' ELSE '' END,
          'amount', COALESCE(inv_amount, p.amount),
          'estimated', false,
          'note', CASE WHEN r.end_date IS NOT NULL AND p.period_end = r.end_date THEN 'Last invoice: the retainer ends ' || to_char(r.end_date, 'Mon FMDD, YYYY') END
        )
      );
    END LOOP;
  END LOOP;

  -- Hours: the pace of approved client work over the last 90 days, per day.
  SELECT COALESCE(sum(pm.time_entry_worked_hours(e.segments, e.start_time, e.end_time) * e.hourly_rate), 0) / 90
  INTO pace
  FROM pm.project_time_entries e
  WHERE e.project_id = p_project_id AND e.end_time IS NOT NULL AND e.work_type <> 'internal'
    AND e.approval_status = 'approved' AND e.deleted_at IS NULL AND e.start_time >= now() - interval '90 days';
  so_far := pm.invoice_hours_draft_internal(p_project_id, 'all');

  IF plan.project_id IS NOT NULL AND plan.hours_trigger IN ('days_of_month', 'every_weeks') THEN
    prev := pm.workspace_today();
    FOR d IN SELECT * FROM pm.billing_plan_dates(plan, p_from, p_until) LOOP
      -- A drafted invoice since moved to Trash reads as if it was deleted.
      SELECT r2.*, i.id AS live_invoice_id, i.status AS live_status, i.invoice_number AS live_number,
             i.currency AS live_currency INTO handled
      FROM pm.project_billing_runs r2
      LEFT JOIN pm.project_invoices i ON i.id = r2.invoice_id AND i.deleted_at IS NULL
      WHERE r2.project_id = p_project_id AND r2.run_key = 'day:' || to_char(d, 'YYYY-MM-DD');
      IF FOUND THEN
        items := items || jsonb_build_object('date', d, 'source', 'hours',
          'currency', COALESCE(handled.live_currency, plan.currency),
          'status', CASE WHEN handled.live_invoice_id IS NOT NULL THEN handled.live_status ELSE handled.outcome END,
          'invoice_id', handled.live_invoice_id,
          'invoice_number', handled.live_number,
          'line', jsonb_build_object('kind', 'hours', 'label', 'Hours', 'amount', handled.amount, 'estimated', false,
            'note', CASE WHEN handled.pending_hours > 0 THEN round(handled.pending_hours, 2) || ' h awaiting approval left out' END));
        CONTINUE;
      END IF;
      CONTINUE WHEN NOT drafts_hours;
      IF first_hours THEN
        est := COALESCE((so_far->>'amount')::numeric, 0);
        items := items || jsonb_build_object('date', d, 'source', 'hours', 'currency', plan.currency,
          'status', CASE WHEN plan.paused THEN 'paused' ELSE 'upcoming' END,
          'line', jsonb_build_object('kind', 'hours', 'label', 'Hours so far', 'amount', est, 'estimated', true,
            'note', round(COALESCE((so_far->>'hours')::numeric, 0), 2) || ' h unbilled now; more may be added before ' || to_char(d, 'Mon FMDD')));
        first_hours := false;
      ELSE
        est := round(pace * (d - prev), 2);
        items := items || jsonb_build_object('date', d, 'source', 'hours', 'currency', plan.currency,
          'status', CASE WHEN plan.paused THEN 'paused' ELSE 'upcoming' END,
          'line', jsonb_build_object('kind', 'hours', 'label', 'Hours (est.)', 'amount', est, 'estimated', true,
            'note', 'At the last 90 days'' pace'));
      END IF;
      IF plan.cap_mode = 'amount' AND plan.cap_value IS NOT NULL THEN
        items := jsonb_set(items, ARRAY[(jsonb_array_length(items) - 1)::text, 'line', 'amount'],
          to_jsonb(LEAST(est, plan.cap_value)));
      END IF;
      prev := d;
    END LOOP;
  ELSIF drafts_hours AND plan.project_id IS NOT NULL AND plan.hours_trigger IN ('reaches_amount', 'fixed_blocks') AND plan.trigger_amount IS NOT NULL THEN
    remaining := plan.trigger_amount - COALESCE((so_far->>'amount')::numeric, 0);
    IF pace > 0 THEN
      next_block := pm.workspace_today() + GREATEST(0, ceil(remaining / pace))::integer;
      WHILE next_block <= p_until LOOP
        IF next_block >= p_from THEN
          items := items || jsonb_build_object('date', next_block, 'source', 'hours', 'currency', plan.currency,
            'status', CASE WHEN plan.paused THEN 'paused' ELSE 'upcoming' END,
            'line', jsonb_build_object('kind', 'hours',
              'label', CASE WHEN plan.hours_trigger = 'fixed_blocks' THEN 'Block of hours (est. date)' ELSE 'Hours (est. date)' END,
              'amount', plan.trigger_amount, 'estimated', true,
              'note', 'When unbilled hours reach ' || pm.format_money(plan.trigger_amount, plan.currency) || ', at the last 90 days'' pace'));
        END IF;
        next_block := next_block + GREATEST(1, ceil(plan.trigger_amount / pace))::integer;
      END LOOP;
    END IF;
  END IF;

  -- Only scheduled hours can ride on a retainer. Keep paused and skipped
  -- periods separate, and let actual invoice ids outrank today's plan settings.
  WITH entries AS (
    SELECT item->>'date' AS bill_date, item->>'currency' AS currency,
           item->>'status' AS status, item->>'source' AS source,
           item->>'invoice_id' AS invoice_id, item->>'invoice_number' AS invoice_number,
           item->'line' AS line, ord
    FROM jsonb_array_elements(items) WITH ORDINALITY AS entry(item, ord)
  ), invoices AS (
    SELECT bill_date, currency, status, invoice_id, invoice_number,
           string_agg(DISTINCT source, ',' ORDER BY source DESC) AS sources,
           jsonb_agg(line ORDER BY ord) AS lines,
           COALESCE(sum((line->>'amount')::numeric) FILTER (WHERE NOT (line->>'estimated')::boolean), 0) AS exact,
           COALESCE(sum((line->>'amount')::numeric) FILTER (WHERE (line->>'estimated')::boolean), 0) AS estimated
    FROM entries
    GROUP BY bill_date, currency, status, invoice_id, invoice_number,
      CASE WHEN invoice_id IS NULL AND NOT (status = 'upcoming' AND plan.combine_with_retainer
             AND plan.hours_trigger IN ('days_of_month', 'every_weeks')) THEN source END
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'date', bill_date, 'currency', currency, 'sources', sources, 'status', status,
    'invoice_id', invoice_id, 'invoice_number', invoice_number, 'lines', lines,
    'exact', exact, 'estimated', estimated
  ) ORDER BY bill_date, currency, sources, status, invoice_id), '[]'::jsonb)
  INTO merged FROM invoices;
  RETURN merged;
END;
$$;

-- -- A timer left running -----------------------------------------------------

-- One bell to a member whose timer has run 8 hours without a pause, once per
-- timer. Agents stop their own.
CREATE OR REPLACE FUNCTION pm.notify_long_timers(p_now timestamptz DEFAULT now())
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pm
AS $$
DECLARE
  timer record;
  sent integer := 0;
BEGIN
  FOR timer IN
    SELECT entry.id, entry.member_id, entry.project_id, project.name AS project_name
    FROM pm.project_time_entries entry
    JOIN pm.team_members member ON member.id = entry.member_id
    JOIN pm.projects project ON project.id = entry.project_id
    WHERE entry.end_time IS NULL
      AND entry.deleted_at IS NULL AND project.deleted_at IS NULL
      AND entry.long_timer_notified_at IS NULL
      AND member.status = 'active' AND member.role <> 'agent'
      -- The last segment is open while the timer runs, and closed on a pause.
      AND COALESCE(entry.segments->-1->>'end', '') = ''
      AND COALESCE((entry.segments->-1->>'start')::timestamptz, entry.start_time) <= p_now - interval '8 hours'
    FOR UPDATE OF entry SKIP LOCKED
  LOOP
    PERFORM pm.upsert_notification(
      timer.member_id,
      'Timer still running',
      'Your timer on ' || timer.project_name || ' has been running for 8 hours.',
      '/projects/' || timer.project_id::text || '?tab=time',
      'time_entry', timer.id::text, 'time_entries', timer.project_id, NULL::uuid);
    UPDATE pm.project_time_entries SET long_timer_notified_at = p_now WHERE id = timer.id;
    sent := sent + 1;
  END LOOP;
  RETURN sent;
END;
$$;
REVOKE ALL ON FUNCTION pm.notify_long_timers(timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION pm.notify_long_timers(timestamptz) TO service_role;

-- Supabase only: skipped where pg_cron is unavailable. Re-running cron.schedule
-- updates the job in place.
DO $do$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_available_extensions WHERE name = 'pg_cron') THEN
    RAISE NOTICE 'pg_cron is not available; overdue invoices and long timers will not be watched here';
    RETURN;
  END IF;
  CREATE EXTENSION IF NOT EXISTS pg_cron;
  PERFORM cron.schedule('pm-overdue-invoices', '12 * * * *', $job$SELECT pm.mark_overdue_invoices() WHERE pm.module_enabled('billing');$job$);
  PERFORM cron.schedule('pm-long-timers', '*/5 * * * *', $job$SELECT pm.notify_long_timers() WHERE pm.module_enabled('time');$job$);
END;
$do$;
