-- Chat bot health: a connected chat bot that stops receiving messages is
-- noticed and told once, instead of going quiet without a word.
--
-- 1. pm.chat_connection_health: what the last check of each connection found.
--    A problem is only told (told_at) once a second check finds it too.
-- 2. pm.chat_connection_people(): who talks to their assistant through a
--    personal bot, so its trouble reaches them and nobody else.
-- 3. pm.chat_health_kick(), every 15 minutes from pg_cron: asks the app to
--    check its chat bots (POST /api/internal/chat/health, with the app's
--    scheduler secret, as unanswered chat).
-- 4. pm.billing_forecast_internal(): what bills next lists a draft that is due
--    exactly on the last day shown. Only its loop's EXIT changes.
--
-- Additive, one function's body replaced, and safe to run twice. The previous
-- release's code never reads or writes the health table, and has no such
-- address: its answer is ignored.
SET LOCAL lock_timeout = '5s';

-- -- What the last check found --------------------------------------------
CREATE TABLE IF NOT EXISTS pm.chat_connection_health (
  connection_id uuid PRIMARY KEY REFERENCES pm.chat_connections(id) ON DELETE CASCADE,
  -- The app's own word for it (lib/agent-trouble.ts), never what a provider answered.
  problem text CHECK (problem ~ '^[a-z_]{1,40}$'),
  since timestamptz,
  told_at timestamptz,
  checked_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chat_connection_health_outage CHECK (
    (problem IS NULL) = (since IS NULL) AND (told_at IS NULL OR problem IS NOT NULL)
  )
);

COMMENT ON TABLE pm.chat_connection_health IS
  'The last check of each chat connection: the problem that stops it receiving messages (null when none), since when, and when people were told (null until a second check found it too). Server only.';

ALTER TABLE pm.chat_connection_health ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON pm.chat_connection_health FROM PUBLIC, anon, authenticated;
GRANT ALL ON pm.chat_connection_health TO service_role;

-- -- Who a personal bot serves ---------------------------------------------
-- Active people with a verified linked account who wrote to this bot, each
-- with the assistant that answers them (the one findPersonalAgent picks).
CREATE OR REPLACE FUNCTION pm.chat_connection_people(p_connection_id uuid)
RETURNS TABLE (member_id uuid, agent_id uuid)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pm
AS $$
  SELECT DISTINCT ON (person.id) person.id, agent.id
  FROM pm.chat_connections c
  JOIN pm.member_identities i ON i.provider = c.provider AND i.verified_at IS NOT NULL
    AND i.workspace_id IS NOT DISTINCT FROM CASE WHEN c.provider = 'slack' THEN c.external_workspace_id END
  JOIN pm.team_members person ON person.id = i.member_id
    AND person.role <> 'agent' AND coalesce(person.status, 'active') = 'active'
  JOIN pm.team_members agent ON agent.delegate_of = person.id AND agent.role = 'agent'
  WHERE c.id = p_connection_id AND c.kind = 'personal'
    AND i.external_id IN (
      SELECT m.external_user_id FROM pm.chat_messages m
      WHERE m.connection_id = c.id AND m.direction = 'inbound' AND m.external_user_id IS NOT NULL
    )
  ORDER BY person.id, (agent.assistant_template IS NOT DISTINCT FROM 'personal-assistant') DESC, agent.created_at, agent.id;
$$;

COMMENT ON FUNCTION pm.chat_connection_people(uuid) IS
  'The people who reach their assistant through a personal chat connection, each with that assistant. Service role only.';

REVOKE ALL ON FUNCTION pm.chat_connection_people(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION pm.chat_connection_people(uuid) TO service_role;

-- -- The check, every 15 minutes -------------------------------------------
-- Nothing while the AI agents module is off or no chat app is connected and
-- on. Returns the pg_net request id, or null.
CREATE OR REPLACE FUNCTION pm.chat_health_kick()
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pm
AS $$
DECLARE
  app_url text;
  secret text;
BEGIN
  IF NOT pm.module_enabled('agents')
     OR NOT EXISTS (SELECT 1 FROM pm.chat_connections c WHERE c.enabled AND c.provider <> 'app') THEN
    RETURN NULL;
  END IF;

  SELECT decrypted_secret INTO app_url FROM vault.decrypted_secrets WHERE name = 'pm_webhook_scheduler_url';
  SELECT decrypted_secret INTO secret FROM vault.decrypted_secrets WHERE name = 'pm_webhook_scheduler_secret';
  IF app_url IS NULL OR secret IS NULL THEN
    RAISE NOTICE 'webhook_scheduler_url or webhook_scheduler_secret is missing from Vault; chat bots are not checked until the app sets up its scheduler';
    RETURN NULL;
  END IF;

  RETURN net.http_post(
    url := rtrim(app_url, '/') || '/api/internal/chat/health',
    headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || secret),
    body := '{"source":"pg_cron"}'::jsonb,
    timeout_milliseconds := 60000
  );
END;
$$;

REVOKE ALL ON FUNCTION pm.chat_health_kick() FROM PUBLIC, anon, authenticated, service_role;

-- Supabase only: skipped where pg_cron or pg_net is unavailable (PGlite).
-- Re-running cron.schedule updates the job in place.
DO $do$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_available_extensions WHERE name = 'pg_cron')
     AND EXISTS (SELECT 1 FROM pg_available_extensions WHERE name = 'pg_net') THEN
    CREATE EXTENSION IF NOT EXISTS pg_cron;
    CREATE EXTENSION IF NOT EXISTS pg_net;
    PERFORM cron.schedule('pm-chat-health', '4-59/15 * * * *', $job$SELECT pm.chat_health_kick();$job$);
  ELSE
    RAISE NOTICE 'pg_cron or pg_net is unavailable here; chat bots will not be checked';
  END IF;
END;
$do$;

-- -- What bills next ------------------------------------------------------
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
  today date := pm.workspace_today();
  mode text;
  rate numeric;
  balance numeric;
  carried numeric := 0;
  first_draft jsonb;
  clock numeric;
  reached boolean;
  allowed numeric;
  stop_on date;
  listed integer := 0;
  merged jsonb := '[]'::jsonb;
  open_period record;
  drafts boolean;
  drafts_hours boolean;
  restarts boolean;
  saved_plan pm.project_billing_plans;
  owed date;
BEGIN
  -- A reader's own day may be one ahead of the workspace's: today still counts.
  IF p_from = today + 1 THEN p_from := today; END IF;
  SELECT NOT pr.is_home AND pr.status = 'active' AND pr.archived_at IS NULL AND pr.deleted_at IS NULL
           AND COALESCE((p_plan->>'bills_client')::boolean, pr.bills_client),
         COALESCE(p_plan->>'client_time_billing', pr.client_time_billing) = 'hourly',
         NOT (pr.bills_client AND pr.client_time_billing = 'hourly')
  INTO drafts, drafts_hours, restarts
  FROM pm.projects pr WHERE pr.id = p_project_id;
  drafts := COALESCE(drafts, false);
  drafts_hours := drafts AND COALESCE(drafts_hours, false);

  -- The saved plan, or the one being edited (live preview before Save).
  SELECT * INTO plan FROM pm.project_billing_plans WHERE project_id = p_project_id;
  IF p_plan IS NOT NULL THEN
    saved_plan := plan;
    plan := jsonb_populate_record(COALESCE(plan, ROW(p_project_id, 0, 'manual', '{1}', 2, NULL, NULL, 'none', NULL, 0, true, false, NULL, NULL, NULL, now(), now(), pm.workspace_currency())::pm.project_billing_plans), p_plan);
    plan.every_weeks := GREATEST(1, COALESCE(plan.every_weeks, 1));
    plan.days_of_month := COALESCE(plan.days_of_month, '{}');
    -- As saving does: another trigger, or hours billed again, starts today.
    IF plan.hours_trigger <> 'manual' AND (plan.starts_on IS NULL
      OR (plan.starts_on IS NOT DISTINCT FROM saved_plan.starts_on AND plan.hours_trigger IS DISTINCT FROM saved_plan.hours_trigger)
      OR (plan.starts_on < today AND drafts_hours AND restarts)) THEN
      plan.starts_on := today;
    END IF;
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

  -- Months that came due before the window and are on no invoice: the next run
  -- drafts them together, dated today.
  IF drafts AND p_from <= today THEN
    FOR p IN
      SELECT due.*, rt.currency, max(due.bill_date) OVER (PARTITION BY rt.currency) AS last_due
      FROM pm.retainer_due_periods_internal(p_project_id, today) due
      JOIN pm.project_retainers rt ON rt.id = due.retainer_id
      WHERE due.retainer_status = 'active'
      ORDER BY due.period_start, due.retainer_name
    LOOP
      CONTINUE WHEN p.bill_date >= p_from;
      items := items || jsonb_build_object('date', GREATEST(p.last_due, today), 'source', 'retainer', 'currency', p.currency, 'status', 'upcoming',
        'line', jsonb_build_object('kind', 'retainer', 'label', p.retainer_name || CASE WHEN p.prorated THEN ' (prorated)' ELSE '' END, 'amount', p.amount, 'estimated', false,
          'note', 'Due ' || to_char(p.bill_date, 'Mon FMDD, YYYY') || ', drafted within the hour'));
    END LOOP;
  END IF;

  -- Hours: the pace of approved client work over the last 90 days, per day.
  SELECT COALESCE(sum(pm.time_entry_worked_hours(e.segments, e.start_time, e.end_time) * e.hourly_rate), 0) / 90,
         sum(pm.time_entry_worked_hours(e.segments, e.start_time, e.end_time) * e.hourly_rate)
           / NULLIF(sum(pm.time_entry_worked_hours(e.segments, e.start_time, e.end_time)) FILTER (WHERE e.hourly_rate > 0), 0)
  INTO pace, rate
  FROM pm.project_time_entries e
  WHERE e.project_id = p_project_id AND e.end_time IS NOT NULL AND e.work_type <> 'internal'
    AND e.approval_status = 'approved' AND e.deleted_at IS NULL AND e.start_time >= now() - interval '90 days';
  so_far := pm.invoice_hours_draft_internal(p_project_id, 'all');
  -- What is unbilled, carried from date to date as the job would leave it. An
  -- hours limit is priced at what the unbilled hours cost on average.
  balance := COALESCE((so_far->>'amount')::numeric, 0);
  rate := COALESCE(balance / NULLIF((so_far->>'hours')::numeric, 0), rate);
  mode := CASE WHEN plan.cap_value IS NULL THEN 'all' ELSE COALESCE(plan.cap_mode, 'all') END;
  IF mode NOT IN ('amount', 'hours') THEN mode := 'all'; END IF;

  IF plan.project_id IS NOT NULL AND plan.hours_trigger IN ('days_of_month', 'every_weeks') THEN
    prev := today;
    -- The last date that passed without a run (hours were paused then) is
    -- drafted first, for the hours before it.
    IF drafts_hours AND NOT plan.paused AND p_from <= today THEN owed := pm.billing_plan_last_date(plan, today); END IF;
    IF owed >= p_from THEN owed := NULL; END IF;
    FOR d IN SELECT owed WHERE owed IS NOT NULL
      UNION ALL SELECT * FROM pm.billing_plan_dates(plan, p_from, p_until)
    LOOP
      -- A drafted invoice since moved to Trash reads as if it was deleted.
      SELECT r2.*, i.id AS live_invoice_id, i.status AS live_status, i.invoice_number AS live_number,
             i.currency AS live_currency INTO handled
      FROM pm.project_billing_runs r2
      LEFT JOIN pm.project_invoices i ON i.id = r2.invoice_id AND i.deleted_at IS NULL
      WHERE r2.project_id = p_project_id AND r2.run_key = 'day:' || to_char(d, 'YYYY-MM-DD');
      IF FOUND THEN
        CONTINUE WHEN d = owed;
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
      balance := balance + pace * GREATEST(0, d - prev);
      allowed := CASE mode WHEN 'amount' THEN LEAST(balance, plan.cap_value)
                           WHEN 'hours' THEN LEAST(balance, COALESCE(plan.cap_value * rate, balance)) ELSE balance END;
      IF first_hours THEN
        -- What the job would draft from the hours there are now.
        first_draft := pm.invoice_hours_draft_internal(p_project_id, mode, CASE WHEN mode <> 'all' THEN plan.cap_value END, NULL,
          d::timestamp AT TIME ZONE pm.workspace_timezone());
        est := COALESCE((first_draft->>'amount')::numeric, 0);
        -- On the day itself nothing more is added, and what was logged today waits.
        IF d <= today THEN allowed := est; END IF;
        CONTINUE WHEN d <= today AND est <= 0;
      ELSE
        est := round(allowed, 2);
      END IF;
      -- Too small even with what this pace adds by then: the hours wait.
      IF GREATEST(est, allowed) < plan.min_amount THEN
        items := items || jsonb_build_object('date', d, 'source', 'hours', 'currency', plan.currency,
          'status', CASE WHEN plan.paused THEN 'paused' ELSE 'below_minimum' END,
          'line', jsonb_build_object('kind', 'hours', 'label', CASE WHEN d <= today THEN 'Hours' ELSE 'Hours (est.)' END,
            'amount', CASE WHEN d <= today THEN est ELSE round(balance, 2) END, 'estimated', true,
            'note', 'Under the ' || pm.format_money(plan.min_amount, plan.currency) || ' minimum; the hours wait for the next draft'));
        carried := balance;
      ELSE
        items := items || jsonb_build_object('date', d, 'source', 'hours', 'currency', plan.currency,
          'status', CASE WHEN plan.paused THEN 'paused' ELSE 'upcoming' END,
          'line', jsonb_build_object('kind', 'hours', 'label', CASE WHEN d <= today THEN 'Hours' WHEN first_hours THEN 'Hours so far' ELSE 'Hours (est.)' END,
            'amount', est, 'estimated', true,
            'note', CASE WHEN d <= today
              THEN round((first_draft->>'hours')::numeric, 2) || ' h from before ' || to_char(d, 'Mon FMDD') || CASE WHEN plan.paused THEN '' ELSE ', drafted within the hour' END
              WHEN first_hours
              THEN round(COALESCE((so_far->>'hours')::numeric, 0), 2) || ' h unbilled now; more may be added before ' || to_char(d, 'Mon FMDD')
              WHEN carried > 0.005 THEN 'With ' || pm.format_money(round(carried, 2), plan.currency) || ' left from the draft before, at the last 90 days'' pace'
              ELSE 'At the last 90 days'' pace' END));
        -- What is added by then goes on it too, up to the limit, which leaves the rest.
        balance := GREATEST(0, balance - GREATEST(est, allowed));
        carried := balance;
      END IF;
      first_hours := false;
      prev := GREATEST(d, today);
    END LOOP;
  ELSIF drafts_hours AND plan.project_id IS NOT NULL AND plan.hours_trigger IN ('reaches_amount', 'fixed_blocks') AND plan.trigger_amount IS NOT NULL THEN
    -- The job looks every hour: while enough is unbilled it drafts again the
    -- same day, then waits for the rest at this pace. Never past the last day.
    clock := GREATEST(0, COALESCE(plan.starts_on, today) - today);
    balance := balance + pace * clock;
    stop_on := LEAST(p_until, COALESCE(plan.ends_on, p_until));
    LOOP
      reached := balance + 0.005 >= plan.trigger_amount;
      IF NOT reached THEN
        EXIT WHEN pace <= 0;
        clock := clock + (plan.trigger_amount - balance) / pace;
        balance := plan.trigger_amount;
      END IF;
      -- Rounded like the day itself: a pace with no exact decimals must not push the last day out.
      EXIT WHEN round(clock, 6) > stop_on - today OR listed >= 400;
      d := today + ceil(round(clock, 6))::integer;
      allowed := CASE mode WHEN 'amount' THEN LEAST(balance, plan.cap_value)
                           WHEN 'hours' THEN LEAST(balance, COALESCE(plan.cap_value * rate, balance)) ELSE balance END;
      est := round(CASE
        WHEN plan.hours_trigger = 'fixed_blocks' THEN plan.trigger_amount
        WHEN mode = 'hours' AND listed = 0 AND clock = 0
          THEN (pm.invoice_hours_draft_internal(p_project_id, 'hours', plan.cap_value)->>'amount')::numeric
        ELSE allowed END, 2);
      EXIT WHEN COALESCE(est, 0) <= 0;
      IF d >= p_from THEN
        items := items || jsonb_build_object('date', d, 'source', 'hours', 'currency', plan.currency,
          'status', CASE WHEN plan.paused THEN 'paused' ELSE 'upcoming' END,
          'line', jsonb_build_object('kind', 'hours',
            'label', CASE WHEN plan.hours_trigger = 'fixed_blocks' THEN 'Block of hours' ELSE 'Hours' END || CASE WHEN reached THEN '' ELSE ' (est. date)' END,
            'amount', est, 'estimated', true,
            'note', CASE WHEN reached THEN 'Unbilled hours have reached ' || pm.format_money(plan.trigger_amount, plan.currency)
              ELSE 'When unbilled hours reach ' || pm.format_money(plan.trigger_amount, plan.currency) || ', at the last 90 days'' pace' END));
      END IF;
      balance := GREATEST(0, balance - est);
      listed := listed + 1;
    END LOOP;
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
    SELECT bill_date, currency, status, invoice_id, invoice_number, min(ord) AS first_ord,
           string_agg(DISTINCT source, ',' ORDER BY source DESC) AS sources,
           jsonb_agg(line ORDER BY ord) AS lines,
           COALESCE(sum((line->>'amount')::numeric) FILTER (WHERE NOT (line->>'estimated')::boolean), 0) AS exact,
           COALESCE(sum((line->>'amount')::numeric) FILTER (WHERE (line->>'estimated')::boolean), 0) AS estimated
    FROM entries
    GROUP BY bill_date, currency, status, invoice_id, invoice_number,
      CASE WHEN invoice_id IS NULL AND NOT (status = 'upcoming' AND plan.combine_with_retainer
             AND plan.hours_trigger IN ('days_of_month', 'every_weeks')) THEN source END,
      -- Hours billed by amount make an invoice each time, also twice in a day.
      CASE WHEN invoice_id IS NULL AND source = 'hours' AND plan.hours_trigger IN ('reaches_amount', 'fixed_blocks') THEN ord END
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'date', bill_date, 'currency', currency, 'sources', sources, 'status', status,
    'invoice_id', invoice_id, 'invoice_number', invoice_number, 'lines', lines,
    'exact', exact, 'estimated', estimated
  ) ORDER BY bill_date, currency, sources, status, invoice_id, first_ord), '[]'::jsonb)
  INTO merged FROM invoices;
  RETURN merged;
END;
$$;
