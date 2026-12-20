-- Match draft currency and state before totaling scheduled invoices.
-- Replacing these functions keeps their signatures and execution grants.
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
BEGIN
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
      SELECT rp.status, i.id, i.invoice_number, i.status, i.currency
      INTO period_status, inv_id, inv_number, inv_status, inv_currency
      FROM pm.project_retainer_periods rp
      LEFT JOIN pm.project_invoices i ON i.id = rp.invoice_id AND i.deleted_at IS NULL
      WHERE rp.retainer_id = r.id AND rp.period_start = p.period_start;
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
          'amount', p.amount,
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
  ELSIF plan.project_id IS NOT NULL AND plan.hours_trigger IN ('reaches_amount', 'fixed_blocks') AND plan.trigger_amount IS NOT NULL THEN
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

-- Serialize replacements and check the saved split for updated editors.
CREATE OR REPLACE FUNCTION pm.set_invoice_line_shares(p_invoice_id uuid, p_shares jsonb)
RETURNS SETOF pm.invoice_line_shares
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pm
AS $$
DECLARE
  invoice pm.project_invoices;
  share record;
  expected jsonb;
  saved_shares jsonb;
BEGIN
  SELECT * INTO invoice FROM pm.project_invoices WHERE id = p_invoice_id AND deleted_at IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'Invoice not found'; END IF;

  IF COALESCE(auth.role(), '') <> 'service_role'
    AND NOT (pm.has_permission('compensation.manage', 'app') AND pm.can_access_project(invoice.project_id)) THEN
    RAISE EXCEPTION 'Missing permission to manage compensation';
  END IF;
  -- Lock the parent even for an empty split. An invoice edit can also add
  -- inherited shares or remove obsolete ones while reconciling its lines.
  SELECT i.* INTO invoice FROM pm.project_invoices i
  WHERE i.id = p_invoice_id AND i.deleted_at IS NULL AND i.project_id = invoice.project_id
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'INVOICE_SPLIT_CHANGED'; END IF;

  -- Older clients pass a list. Updated editors send the snapshot they used
  -- to build the replacement. Compare after acquiring the lock, in a fresh
  -- statement, so a writer we waited for is visible under READ COMMITTED.
  IF jsonb_typeof(p_shares) = 'object' THEN
    expected := p_shares->'expected';
    p_shares := p_shares->'shares';
    SELECT COALESCE(jsonb_agg(s), '[]'::jsonb) INTO saved_shares FROM (
      SELECT line_item_id, member_id, percent FROM pm.invoice_line_shares
      WHERE invoice_id = p_invoice_id FOR UPDATE
    ) s;
    IF expected->>'project_id' IS DISTINCT FROM invoice.project_id::text
       OR expected->'line_items' IS DISTINCT FROM invoice.line_items
       OR jsonb_typeof(expected->'shares') IS DISTINCT FROM 'array'
       OR NOT (saved_shares @> (expected->'shares') AND saved_shares <@ (expected->'shares')) THEN
      RAISE EXCEPTION 'INVOICE_SPLIT_CHANGED';
    END IF;
  END IF;
  IF jsonb_typeof(p_shares) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'Splits must be a list';
  END IF;

  FOR share IN
    SELECT incoming.line_item_id, incoming.member_id, incoming.percent
    FROM jsonb_to_recordset(p_shares) AS incoming(line_item_id text, member_id uuid, percent numeric)
  LOOP
    PERFORM pm.assert_share_member(share.member_id);
    IF share.percent IS NULL OR share.percent <= 0 OR share.percent > 100 THEN
      RAISE EXCEPTION 'A split percent must be between 0 and 100';
    END IF;
    IF NOT EXISTS (
      SELECT 1
      FROM jsonb_array_elements(COALESCE(NULLIF(invoice.line_items, 'null'::jsonb), '[]'::jsonb)) line
      WHERE line.value->>'id' = share.line_item_id
        AND line.value->>'item_type' IN ('fixed', 'recurring')
    ) THEN
      RAISE EXCEPTION 'Only fixed and recurring lines can be split';
    END IF;
  END LOOP;

  IF EXISTS (
    SELECT 1
    FROM jsonb_to_recordset(p_shares) AS incoming(line_item_id text, member_id uuid, percent numeric)
    GROUP BY incoming.line_item_id
    HAVING SUM(incoming.percent) > 100 OR COUNT(*) <> COUNT(DISTINCT incoming.member_id)
  ) THEN
    RAISE EXCEPTION 'Splits on a line cannot total more than 100 percent or repeat a member';
  END IF;

  DELETE FROM pm.invoice_line_shares existing
  WHERE existing.invoice_id = p_invoice_id
    AND NOT EXISTS (
      SELECT 1
      FROM jsonb_to_recordset(p_shares) AS incoming(line_item_id text, member_id uuid, percent numeric)
      WHERE incoming.line_item_id = existing.line_item_id AND incoming.member_id = existing.member_id
    );

  INSERT INTO pm.invoice_line_shares (invoice_id, line_item_id, member_id, percent)
  SELECT p_invoice_id, incoming.line_item_id, incoming.member_id, incoming.percent
  FROM jsonb_to_recordset(p_shares) AS incoming(line_item_id text, member_id uuid, percent numeric)
  ON CONFLICT (invoice_id, line_item_id, member_id) DO UPDATE
  SET percent = EXCLUDED.percent
  WHERE pm.invoice_line_shares.percent IS DISTINCT FROM EXCLUDED.percent;

  RETURN QUERY
  SELECT * FROM pm.invoice_line_shares WHERE invoice_id = p_invoice_id;
END;
$$;
