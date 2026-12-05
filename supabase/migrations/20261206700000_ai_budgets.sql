-- AI budgets: a monthly amount of AI spend per role, per person (with their
-- assistants) and per agent, with a warning at 80% and a notice at 100%.
--
-- 1. pm.ai_budgets: a monthly amount in US dollars for everyone with a role
--    (scope role: each person's own pool, never one shared pool) or for one
--    person with their assistants (scope family). An agent's own budget is
--    its existing pm.agent_limits.budget_usd (scope member). Written by the
--    server only; read by whoever manages AI budgets.
-- 2. pm.ai_budget_periods: this month's standing of each budget subject (an
--    agent for its own budget, a person for theirs): the amount that applies,
--    what was added this month (extended_usd), what was used (about: tokens
--    priced in code), and when it passed 80% (warned_at) and 100%
--    (reached_at), so each notice goes once. Written by the server only.
-- 3. pm.agent_spend_by_model: spend per agent and model in a window, from
--    pm.agent_spend_facts: the costs reported and the tokens of facts with no
--    cost, which the server prices. Server only.
-- 4. pm.agent_limit_state and pm.agent_write_gate (same signatures and
--    answers): an agent's dollar cap this month is its budget_usd plus what
--    was added to it this month. Nothing is added until extending ships, so
--    both answer exactly as before.
-- 5. The permission agents.budgets (module agents): Owners by role, Admins by
--    default (given once, when pm.ai_budgets is first made, so a re-run never
--    gives back what a workspace took away), grantable to anyone. Live keys
--    are not widened.
--
-- Additive and safe to run twice. The previous release's code ignores the new
-- tables, function and permission, and reads the same limits as before.

-- ---------------------------------------------------------------------------
-- 5. The permission (its module first; its default once, before the table exists)
-- ---------------------------------------------------------------------------
INSERT INTO pm.permission_modules (permission_key, module_id) VALUES
  ('agents.budgets', 'agents')
ON CONFLICT (permission_key) DO UPDATE SET module_id = EXCLUDED.module_id;

DO $$
BEGIN
  IF to_regclass('pm.ai_budgets') IS NULL THEN
    INSERT INTO pm.role_permissions (role, permission_key, access_channel) VALUES
      ('admin', 'agents.budgets', 'app'),
      ('admin', 'agents.budgets', 'api')
    ON CONFLICT DO NOTHING;
  END IF;
END;
$$;

-- ---------------------------------------------------------------------------
-- 1. Budgets per role and per person
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS pm.ai_budgets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  scope text NOT NULL,
  role text,
  member_id uuid REFERENCES pm.team_members(id) ON DELETE CASCADE,
  monthly_usd numeric(12,2) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES pm.team_members(id) ON DELETE SET NULL,
  CONSTRAINT ai_budgets_scope_check CHECK (scope IN ('role', 'family')),
  CONSTRAINT ai_budgets_role_check CHECK (role IS NULL OR role IN ('owner', 'admin', 'member', 'guest')),
  CONSTRAINT ai_budgets_amount_check CHECK (monthly_usd > 0),
  CONSTRAINT ai_budgets_target_check CHECK (
    (scope = 'role' AND role IS NOT NULL AND member_id IS NULL)
    OR (scope = 'family' AND member_id IS NOT NULL AND role IS NULL)
  )
);
CREATE UNIQUE INDEX IF NOT EXISTS ai_budgets_role_key ON pm.ai_budgets (role) WHERE scope = 'role';
CREATE UNIQUE INDEX IF NOT EXISTS ai_budgets_member_key ON pm.ai_budgets (member_id) WHERE scope = 'family';

COMMENT ON TABLE pm.ai_budgets IS
  'Monthly AI budgets: per role (each person with that role, with their assistants, on their own) or per person (scope family: the person with their assistants). An agent''s own budget is pm.agent_limits.budget_usd. The lowest that applies counts. Written by the server only.';
COMMENT ON COLUMN pm.ai_budgets.scope IS 'role: everyone with role, each on their own; family: member_id with their assistants.';
COMMENT ON COLUMN pm.ai_budgets.role IS 'The role (owner, admin, member or guest) for scope role; null otherwise.';
COMMENT ON COLUMN pm.ai_budgets.member_id IS 'The person for scope family; null otherwise.';
COMMENT ON COLUMN pm.ai_budgets.monthly_usd IS 'US dollars a UTC calendar month, about: spend is priced from tokens where no cost was reported.';
COMMENT ON COLUMN pm.ai_budgets.created_at IS 'When the budget was first set.';
COMMENT ON COLUMN pm.ai_budgets.updated_at IS 'When the amount last changed.';
COMMENT ON COLUMN pm.ai_budgets.updated_by IS 'Who last set it; named as who was told when it runs out, while they still manage budgets.';

ALTER TABLE pm.ai_budgets ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS ai_budgets_select ON pm.ai_budgets;
CREATE POLICY ai_budgets_select ON pm.ai_budgets FOR SELECT TO authenticated
  USING (pm.has_permission('agents.budgets'));

REVOKE ALL ON pm.ai_budgets FROM PUBLIC, anon, authenticated;
GRANT SELECT ON pm.ai_budgets TO authenticated;
GRANT ALL ON pm.ai_budgets TO service_role;

-- ---------------------------------------------------------------------------
-- 2. This month's standing of each budget
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS pm.ai_budget_periods (
  subject_id uuid NOT NULL REFERENCES pm.team_members(id) ON DELETE CASCADE,
  period_start timestamptz NOT NULL,
  period_end timestamptz NOT NULL,
  base_usd numeric(12,2) NOT NULL,
  extended_usd numeric(12,2) NOT NULL DEFAULT 0,
  used_usd numeric(14,4) NOT NULL DEFAULT 0,
  binding text NOT NULL,
  warned_at timestamptz,
  reached_at timestamptz,
  told_member_id uuid REFERENCES pm.team_members(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (subject_id, period_start),
  CONSTRAINT ai_budget_periods_extended_check CHECK (extended_usd >= 0),
  CONSTRAINT ai_budget_periods_binding_check CHECK (binding IN ('member', 'family', 'role'))
);
CREATE INDEX IF NOT EXISTS idx_ai_budget_periods_reached ON pm.ai_budget_periods (period_start) WHERE reached_at IS NOT NULL;

COMMENT ON TABLE pm.ai_budget_periods IS
  'Each budget''s standing in a UTC calendar month: an agent for its own budget, a person (with their assistants) for a person or role budget. Written by the server only.';
COMMENT ON COLUMN pm.ai_budget_periods.subject_id IS 'The agent (binding member) or the person (binding family or role).';
COMMENT ON COLUMN pm.ai_budget_periods.period_start IS 'The first moment of the month, UTC (as pm.agent_limit_state counts it).';
COMMENT ON COLUMN pm.ai_budget_periods.period_end IS 'The first moment of the next month, UTC.';
COMMENT ON COLUMN pm.ai_budget_periods.base_usd IS 'The monthly amount that applies (the lowest of those that do).';
COMMENT ON COLUMN pm.ai_budget_periods.extended_usd IS 'What was added for this month only; the limit is base_usd plus this.';
COMMENT ON COLUMN pm.ai_budget_periods.used_usd IS 'Used this month at the last check, about: reported costs plus tokens priced in code.';
COMMENT ON COLUMN pm.ai_budget_periods.binding IS 'Which budget applies: member (the agent''s own), family (the person''s) or role.';
COMMENT ON COLUMN pm.ai_budget_periods.warned_at IS 'When 80% was passed and told, once a month.';
COMMENT ON COLUMN pm.ai_budget_periods.reached_at IS 'When 100% was reached and told; cleared when the limit is above what was used again.';
COMMENT ON COLUMN pm.ai_budget_periods.told_member_id IS 'Who the people affected are told was told: whoever set the budget while they still manage budgets, else the earliest active Owner.';
COMMENT ON COLUMN pm.ai_budget_periods.updated_at IS 'The last check.';

-- Whether an agent is the signed-in person's own assistant. A member reads
-- only their own team_members row, so the policy below asks this instead.
CREATE OR REPLACE FUNCTION pm.is_own_assistant(p_agent_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pm
AS $$
  SELECT EXISTS (
    SELECT 1 FROM pm.team_members agent
    WHERE agent.id = p_agent_id AND agent.role = 'agent'
      AND agent.delegate_of IS NOT NULL AND agent.delegate_of = pm.current_team_member_id()
  ) AND pm.module_enabled('agents')
$$;

COMMENT ON FUNCTION pm.is_own_assistant(uuid) IS
  'Whether the agent is the signed-in person''s own assistant (delegate_of). For row policies: a person reads their assistants'' AI budget standing.';

REVOKE ALL ON FUNCTION pm.is_own_assistant(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION pm.is_own_assistant(uuid) TO authenticated, service_role;

ALTER TABLE pm.ai_budget_periods ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS ai_budget_periods_select ON pm.ai_budget_periods;
CREATE POLICY ai_budget_periods_select ON pm.ai_budget_periods FOR SELECT TO authenticated
  USING (
    pm.has_permission('agents.budgets')
    OR subject_id = pm.current_team_member_id()
    OR pm.is_own_assistant(subject_id)
  );

REVOKE ALL ON pm.ai_budget_periods FROM PUBLIC, anon, authenticated;
GRANT SELECT ON pm.ai_budget_periods TO authenticated;
GRANT ALL ON pm.ai_budget_periods TO service_role;

-- ---------------------------------------------------------------------------
-- 3. Spend per agent and model
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION pm.agent_spend_by_model(p_from timestamptz, p_to timestamptz, p_agent_ids uuid[] DEFAULT NULL)
RETURNS TABLE (
  agent_id uuid,
  model text,
  known_usd numeric,
  tin bigint,
  tout bigint,
  tcached bigint
)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = pm
AS $$
  select f.agent_id,
         lower(f.model),
         coalesce(sum(f.cost_usd), 0),
         coalesce(sum(f.tokens_in) filter (where f.cost_usd is null), 0)::bigint,
         coalesce(sum(f.tokens_out) filter (where f.cost_usd is null), 0)::bigint,
         coalesce(sum(f.tokens_cached) filter (where f.cost_usd is null), 0)::bigint
  from agent_spend_facts(p_from, p_to, p_agent_ids) f
  group by f.agent_id, lower(f.model)
$$;

COMMENT ON FUNCTION pm.agent_spend_by_model(timestamptz, timestamptz, uuid[]) IS
  'Spend per agent and model (lowercased) in a window, from pm.agent_spend_facts: known_usd sums the costs reported; tin, tout and tcached sum the tokens of facts with no cost, for the server to price. Server only.';

REVOKE ALL ON FUNCTION pm.agent_spend_by_model(timestamptz, timestamptz, uuid[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION pm.agent_spend_by_model(timestamptz, timestamptz, uuid[]) TO service_role;

-- ---------------------------------------------------------------------------
-- 4. An agent's dollar cap this month includes what was added to it
-- ---------------------------------------------------------------------------
-- An agent's limits with what counts against them now (as
-- 20261127002500_agent_limits_security.sql): budget_usd is the agent's own
-- budget plus what was added to it this month (pm.ai_budget_periods), on a
-- monthly budget.
CREATE OR REPLACE FUNCTION pm.agent_limit_state(p_agent_id uuid, p_with_usage boolean DEFAULT false)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pm
AS $$
DECLARE
  v_limits pm.agent_limits%ROWTYPE;
  v_period text;
  v_from timestamptz;
  v_to timestamptz;
  v_spent_usd numeric := 0;
  v_spent_tokens bigint := 0;
  v_running integer := 0;
  v_claims integer := 0;
  v_extended numeric := 0;
BEGIN
  SELECT * INTO v_limits FROM pm.agent_limits WHERE agent_id = p_agent_id;
  v_period := coalesce(v_limits.budget_period, 'month');
  v_from := date_trunc(v_period, now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC';
  v_to := (date_trunc(v_period, now() AT TIME ZONE 'UTC') + ('1 ' || v_period)::interval) AT TIME ZONE 'UTC';
  IF v_limits.budget_usd IS NOT NULL AND v_period = 'month' THEN
    SELECT coalesce(p.extended_usd, 0) INTO v_extended
    FROM pm.ai_budget_periods p
    WHERE p.subject_id = p_agent_id AND p.period_start = v_from AND p.binding = 'member';
    v_extended := coalesce(v_extended, 0);
  END IF;
  IF p_with_usage OR v_limits.budget_usd IS NOT NULL OR v_limits.budget_tokens IS NOT NULL THEN
  SELECT coalesce(sum(s.spent_usd), 0), coalesce(sum(s.spent_tokens), 0)
    INTO v_spent_usd, v_spent_tokens
  FROM pm.agent_spend(v_from, v_to, ARRAY[p_agent_id]) s;
  END IF;
  IF p_with_usage OR v_limits.max_concurrent_runs IS NOT NULL THEN
  SELECT count(*) INTO v_running FROM pm.agent_runs r
  WHERE r.agent_id = p_agent_id AND r.status = 'running' AND r.updated_at > now() - interval '2 hours';
  SELECT count(*) INTO v_claims FROM pm.tasks t
  WHERE t.claimed_by = p_agent_id AND t.claim_expires_at > now() AND t.deleted_at IS NULL;
  END IF;
  RETURN jsonb_build_object(
    'limits', CASE WHEN v_limits.agent_id IS NULL THEN NULL ELSE jsonb_build_object(
      'max_concurrent_runs', v_limits.max_concurrent_runs,
      'rate_per_minute', v_limits.rate_per_minute,
      'budget_usd', v_limits.budget_usd + v_extended,
      'budget_tokens', v_limits.budget_tokens,
      'budget_period', v_limits.budget_period,
      'budget_alerted_period', v_limits.budget_alerted_period,
      'max_run_spend_cents', v_limits.max_run_spend_cents,
      'write_rate_per_minute', v_limits.write_rate_per_minute,
      'send_rate_per_minute', v_limits.send_rate_per_minute) END,
    'period_start', v_from,
    'spent_usd', round(v_spent_usd, 4),
    'spent_tokens', v_spent_tokens,
    'running_runs', v_running,
    'live_claims', v_claims);
END;
$$;

COMMENT ON FUNCTION pm.agent_limit_state(uuid, boolean) IS
  'An agent''s limits and what counts against them now. budget_usd is its own budget plus what was added to it this month (pm.ai_budget_periods), on a monthly budget. Server only.';

REVOKE ALL ON FUNCTION pm.agent_limit_state(uuid, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION pm.agent_limit_state(uuid, boolean) TO service_role;

-- One gate per write from an agent (as 20261127002500_agent_limits_security.sql),
-- with the dollar cap counting what was added to a monthly budget this month.
CREATE OR REPLACE FUNCTION pm.agent_write_gate(p_agent_id uuid, p_send boolean DEFAULT false, p_window_seconds integer DEFAULT 60)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pm
AS $$
DECLARE
  v_limits pm.agent_limits%ROWTYPE;
  v_now timestamptz := clock_timestamp();
  v_period text;
  v_from timestamptz;
  v_to timestamptz;
  v_spent_usd numeric := 0;
  v_spent_tokens bigint := 0;
  v_cap_usd numeric;
  v_extended numeric := 0;
  v_run_id uuid;
  v_run_spent numeric;
  v_window pm.agent_write_windows%ROWTYPE;
  v_bucket text;
  v_limit integer;
BEGIN
  IF auth.role() <> 'service_role' THEN RAISE EXCEPTION 'Service role required'; END IF;
  IF p_window_seconds <= 0 THEN RAISE EXCEPTION 'Invalid window'; END IF;
  SELECT * INTO v_limits FROM pm.agent_limits WHERE agent_id = p_agent_id;
  IF v_limits.agent_id IS NULL THEN RETURN jsonb_build_object('refused', null); END IF;

  IF v_limits.budget_usd IS NOT NULL OR v_limits.budget_tokens IS NOT NULL THEN
    v_period := coalesce(v_limits.budget_period, 'month');
    v_from := date_trunc(v_period, now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC';
    v_to := (date_trunc(v_period, now() AT TIME ZONE 'UTC') + ('1 ' || v_period)::interval) AT TIME ZONE 'UTC';
    IF v_limits.budget_usd IS NOT NULL AND v_period = 'month' THEN
      SELECT coalesce(p.extended_usd, 0) INTO v_extended
      FROM pm.ai_budget_periods p
      WHERE p.subject_id = p_agent_id AND p.period_start = v_from AND p.binding = 'member';
      v_extended := coalesce(v_extended, 0);
    END IF;
    v_cap_usd := v_limits.budget_usd + v_extended;
    SELECT coalesce(sum(s.spent_usd), 0), coalesce(sum(s.spent_tokens), 0)
      INTO v_spent_usd, v_spent_tokens
    FROM pm.agent_spend(v_from, v_to, ARRAY[p_agent_id]) s;
    IF (v_cap_usd IS NOT NULL AND v_spent_usd >= v_cap_usd)
       OR (v_limits.budget_tokens IS NOT NULL AND v_spent_tokens >= v_limits.budget_tokens) THEN
      RETURN jsonb_build_object(
        'refused', 'budget_exceeded',
        'budget_usd', v_cap_usd,
        'budget_tokens', v_limits.budget_tokens,
        'budget_period', v_period,
        'period_start', v_from,
        'spent_usd', round(v_spent_usd, 4),
        'spent_tokens', v_spent_tokens);
    END IF;
  END IF;

  IF v_limits.max_run_spend_cents IS NOT NULL THEN
    SELECT r.id, greatest(coalesce(r.cost_usd, 0), coalesce(u.cost, 0))
      INTO v_run_id, v_run_spent
    FROM pm.agent_runs r
    LEFT JOIN LATERAL (
      SELECT sum(agent_analytics_num(a.metadata->>'cost_usd')) FILTER (WHERE agent_analytics_num(a.metadata->>'cost_usd') > 0) AS cost
      FROM pm.agent_activities a
      WHERE a.activity_type = 'usage.recorded' AND a.agent_id = r.agent_id AND a.metadata->>'run_id' = r.id::text
    ) u ON true
    WHERE r.agent_id = p_agent_id AND r.status IN ('running', 'waiting')
      AND greatest(coalesce(r.cost_usd, 0), coalesce(u.cost, 0)) * 100 > v_limits.max_run_spend_cents
    ORDER BY r.started_at
    LIMIT 1;
    IF v_run_id IS NOT NULL THEN
      RETURN jsonb_build_object(
        'refused', 'run_spend_exceeded',
        'run_id', v_run_id,
        'spent_usd', round(v_run_spent, 4),
        'max_run_spend_cents', v_limits.max_run_spend_cents);
    END IF;
  END IF;

  FOREACH v_bucket IN ARRAY ARRAY['write', 'send'] LOOP
    v_limit := CASE v_bucket WHEN 'write' THEN v_limits.write_rate_per_minute ELSE v_limits.send_rate_per_minute END;
    CONTINUE WHEN v_limit IS NULL OR (v_bucket = 'send' AND NOT coalesce(p_send, false));
    INSERT INTO pm.agent_write_windows (agent_id, bucket, window_start, request_count)
    VALUES (p_agent_id, v_bucket, v_now, 1)
    ON CONFLICT (agent_id, bucket) DO UPDATE
    SET window_start = CASE WHEN agent_write_windows.window_start + make_interval(secs => p_window_seconds) <= v_now THEN v_now ELSE agent_write_windows.window_start END,
        request_count = CASE WHEN agent_write_windows.window_start + make_interval(secs => p_window_seconds) <= v_now THEN 1 ELSE agent_write_windows.request_count + 1 END
    RETURNING * INTO v_window;
    IF v_window.request_count > v_limit THEN
      RETURN jsonb_build_object(
        'refused', v_bucket || '_rate_limited',
        'limit', v_limit,
        'reset_at', v_window.window_start + make_interval(secs => p_window_seconds));
    END IF;
  END LOOP;
  RETURN jsonb_build_object('refused', null);
END;
$$;

COMMENT ON FUNCTION pm.agent_write_gate(uuid, boolean, integer) IS
  'One gate per write from an agent: budget_exceeded (its budget, plus what was added to a monthly one this month, is spent), run_spend_exceeded, or write or send rate limited. Server only.';

REVOKE ALL ON FUNCTION pm.agent_write_gate(uuid, boolean, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION pm.agent_write_gate(uuid, boolean, integer) TO service_role;
