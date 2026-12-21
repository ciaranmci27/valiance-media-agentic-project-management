-- ALTER POLICY briefly locks activities and runs exclusively. On a lock
-- timeout the transaction rolls back. Retry once the blocker has cleared.
SET LOCAL lock_timeout = '5s';

-- Both functions are STABLE and depend on the viewer alone. Evaluate them
-- once per scan while keeping each row's agent and all restrictive policies.
ALTER POLICY agent_activities_access ON pm.agent_activities
  USING ((SELECT pm.has_permission('agents.manage')) OR agent_id = (SELECT pm.current_team_member_id()));

ALTER POLICY agent_runs_select ON pm.agent_runs
  USING ((SELECT pm.has_permission('agents.manage')) OR agent_id = (SELECT pm.current_team_member_id()));

-- An older scheduler looked up the next session within two minutes. A
-- short poll could therefore claim the following dispatch's work as well.
-- Require the legacy identifiers, one later turn and its one matching
-- usage receipt. The match must hold even across a report boundary.
-- A reused session alone is never evidence of duplicate work.
CREATE OR REPLACE FUNCTION pm.agent_report_duplicate(p_id uuid, p_turn jsonb)
RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY INVOKER
SET search_path = pg_catalog, pm
AS $$
DECLARE
  stamp text;
  finished timestamptz;
  original pm.agent_activities%ROWTYPE;
BEGIN
  -- The fields are already in the scan. Only a legacy poll that ended
  -- before its UTC session stamp needs another table read.
  IF NOT coalesce(
    p_turn->>'trigger' = 'schedule' AND p_turn->>'origin' = 'scheduled'
    AND p_turn->>'outcome' = 'work' AND p_turn->>'tokens_scope' = 'turn'
    AND p_turn->>'run_id' IS NULL AND p_turn->>'instance_id' IS NULL
    AND p_turn->>'source_turn_id' ~ '^cron:[0-9a-f]{32}$'
    AND p_turn->>'session_id' ~ '^cron_[0-9a-f]{12}_[0-9]{8}_[0-9]{6}$', false
  ) THEN RETURN false; END IF;

  stamp := right(p_turn->>'session_id', 15);
  finished := pm.agent_analytics_ts(p_turn->>'finished_at');
  IF finished IS NULL OR NOT isfinite(finished)
     OR stamp <= to_char(finished AT TIME ZONE 'UTC', 'YYYYMMDD_HH24MISS')
  THEN RETURN false; END IF;

  SELECT * INTO original FROM pm.agent_activities
    WHERE id = p_id AND activity_type = 'turn.completed' AND metadata = p_turn;
  IF NOT FOUND THEN RETURN false; END IF;

  RETURN EXISTS (
    WITH same_session AS MATERIALIZED (
      SELECT a.id, a.activity_type AS kind, a.metadata AS m,
             a.project_id IS NOT DISTINCT FROM original.project_id
             AND a.principal_id IS NOT DISTINCT FROM original.principal_id AS same_scope
      FROM pm.agent_activities a
      WHERE a.agent_id = original.agent_id
        AND a.activity_type IN ('turn.completed', 'turn.failed', 'turn.outcome', 'usage.recorded')
        AND a.metadata->>'session_id' = p_turn->>'session_id'
      -- Any fourth event makes the attribution ambiguous, even if it
      -- belongs to a different project or principal.
      LIMIT 4
    )
    SELECT FROM same_session t CROSS JOIN same_session u
    CROSS JOIN LATERAL (
      SELECT pm.agent_analytics_ts(t.m->>'started_at') AS s,
             pm.agent_analytics_ts(t.m->>'finished_at') AS e
    ) later
    WHERE (SELECT count(*) FROM same_session) = 3
      AND t.same_scope AND u.same_scope
      AND t.kind = 'turn.completed' AND t.id <> p_id AND u.kind = 'usage.recorded'
      AND t.m->>'source_turn_id' ~ '^cron:[0-9a-f]{32}$'
      AND t.m->>'source_turn_id' <> p_turn->>'source_turn_id'
      AND t.m->>'origin' = 'scheduled' AND t.m->>'trigger' = 'direct'
      AND t.m->>'outcome' = 'work' AND t.m->>'tokens_scope' = 'turn'
      AND t.m->>'instance_id' IS NULL AND t.m->>'run_id' IS NULL
      AND t.m->>'job_name' = p_turn->>'job_name' AND t.m->>'model' = p_turn->>'model'
      AND later.s > finished AND extract(epoch FROM later.s) - extract(epoch FROM finished) <= 120
      AND stamp BETWEEN to_char(later.s AT TIME ZONE 'UTC', 'YYYYMMDD_HH24MISS')
                    AND to_char(later.e AT TIME ZONE 'UTC', 'YYYYMMDD_HH24MISS')
      AND pm.agent_analytics_ts(u.m->>'recorded_at') BETWEEN later.s AND later.e
      AND (pm.agent_analytics_int(u.m->>'input_tokens') > 0 OR pm.agent_analytics_int(u.m->>'output_tokens') > 0)
      AND pm.agent_analytics_int(u.m->>'input_tokens') = pm.agent_analytics_int(t.m->'tokens'->>'input')
      AND pm.agent_analytics_int(u.m->>'output_tokens') = pm.agent_analytics_int(t.m->'tokens'->>'output')
  );
END;
$$;
REVOKE ALL ON FUNCTION pm.agent_report_duplicate(uuid, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION pm.agent_report_duplicate(uuid, jsonb) TO authenticated, service_role;

-- Include measured quiet work from both scheduler generations. Polls with
-- no turn usage and turns attached to a run still stay out.
CREATE OR REPLACE VIEW pm.agent_run_feed
WITH (security_invoker = true) AS
SELECT
  r.id,
  'run'::text AS source,
  r.agent_id,
  r.task_id,
  r.project_id,
  CASE
    WHEN r.status = 'running' AND r.updated_at < now() - interval '2 hours' THEN 'timed_out'
    WHEN r.status = 'waiting' AND r.updated_at < now() - interval '7 days' AND NOT pm.agent_run_has_open_question(r.id) THEN 'timed_out'
    ELSE r.status
  END AS status,
  NULL::text AS outcome,
  r.title,
  r.summary,
  r.model,
  r.trigger,
  r.started_at,
  r.finished_at,
  CASE WHEN r.finished_at IS NOT NULL THEN (extract(epoch FROM r.finished_at - r.started_at) * 1000)::bigint END AS duration_ms,
  r.tokens_in,
  r.tokens_out,
  r.cost_usd,
  r.external_id,
  r.external_url,
  r.started_at AS sort_at,
  r.updated_at
FROM pm.agent_runs r
UNION ALL
SELECT
  a.id,
  'turn'::text AS source,
  a.agent_id,
  coalesce(
    CASE WHEN a.reference_type = 'task' THEN a.reference_id END,
    CASE WHEN a.metadata->>'task_id' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      THEN (a.metadata->>'task_id')::uuid END
  ) AS task_id,
  a.project_id,
  'succeeded'::text AS status,
  CASE WHEN measured.silent THEN 'silent' ELSE a.metadata->>'outcome' END AS outcome,
  a.title,
  NULL::text AS summary,
  a.metadata->>'model' AS model,
  CASE WHEN a.metadata->>'origin' = 'directed' THEN 'chat' ELSE 'scheduled' END AS trigger,
  coalesce(pm.agent_analytics_ts(a.metadata->>'started_at'), a.created_at) AS started_at,
  coalesce(pm.agent_analytics_ts(a.metadata->>'finished_at'), a.created_at) AS finished_at,
  pm.agent_analytics_int(a.metadata->>'duration_ms') AS duration_ms,
  CASE WHEN a.metadata->>'tokens_scope' = 'turn' AND a.metadata->'tokens' ? 'input'
    THEN pm.agent_analytics_int(a.metadata->'tokens'->>'input') END AS tokens_in,
  CASE WHEN a.metadata->>'tokens_scope' = 'turn' AND a.metadata->'tokens' ? 'output'
    THEN pm.agent_analytics_int(a.metadata->'tokens'->>'output') END AS tokens_out,
  NULL::numeric AS cost_usd,
  a.metadata->>'source_turn_id' AS external_id,
  NULL::text AS external_url,
  a.created_at AS sort_at,
  a.created_at AS updated_at
FROM pm.agent_activities a
CROSS JOIN LATERAL (
  SELECT a.metadata->>'origin' = 'scheduled' AND a.metadata->>'outcome' = 'idle'
    -- Older publishers identified the scheduled session without a worker ID.
    AND (nullif(btrim(a.metadata->>'instance_id'), '') IS NOT NULL
      OR nullif(btrim(a.metadata->>'session_id'), '') IS NOT NULL)
    AND a.metadata->>'source_turn_id' LIKE 'cron:%'
    AND a.metadata->>'tokens_scope' = 'turn'
    AND pm.agent_analytics_int(a.metadata->>'duration_ms') > 0
    AND (pm.agent_analytics_int(a.metadata->'tokens'->>'input') > 0
      OR pm.agent_analytics_int(a.metadata->'tokens'->>'output') > 0) AS silent
) measured
WHERE a.activity_type = 'turn.completed'
  AND a.agent_id IS NOT NULL
  AND a.metadata->>'run_id' IS NULL
  AND NOT pm.agent_report_duplicate(a.id, a.metadata)
  AND (measured.silent OR NOT (a.metadata->>'origin' = 'scheduled' AND coalesce(a.metadata->>'outcome', '') IN ('idle', 'skipped', 'waiting')));

-- The time accounting detail reads this compact window independently.
CREATE OR REPLACE FUNCTION pm.agent_analytics_window_v2(p_from timestamptz, p_to timestamptz, p_late_to timestamptz)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = pm
AS $$
  with turns as (
    select a.id, a.agent_id, a.created_at, a.metadata as m
    from agent_activities a
    where a.activity_type = 'turn.completed'
      and not pm.agent_report_duplicate(a.id, a.metadata)
      and a.created_at >= p_from and a.created_at <= p_late_to
  ),
  usage_rows as (
    select a.agent_id, a.project_id, a.metadata as m, a.labels,
           coalesce(agent_analytics_ts(a.metadata->>'recorded_at'), a.created_at) as at
    from agent_activities a
    where a.activity_type = 'usage.recorded'
      and a.created_at >= p_from and a.created_at <= p_late_to
  ),
  directed_sessions as (
    select distinct agent_id, m->>'session_id' as session_id
    from turns
    where m->>'origin' = 'directed' and m->>'session_id' is not null
  )
  select jsonb_build_object(
    'version', 2,
    'turns', coalesce((
      select jsonb_agg(jsonb_build_array(
        t.id, t.agent_id, t.created_at, t.m->>'source_turn_id', t.m->>'origin',
        agent_analytics_int(t.m->>'duration_ms'), t.m->>'started_at', t.m->>'outcome',
        t.m->>'outcome_source', t.m->>'job_name', t.m->>'trigger',
        case when t.m->>'origin' = 'directed' then t.m->>'session_id' end,
        t.m->>'model', t.m->>'tokens_scope',
        case when t.m ? 'tokens' then
          agent_analytics_int(t.m->'tokens'->>'input') + agent_analytics_int(t.m->'tokens'->>'output')
          + agent_analytics_int(t.m->'tokens'->>'cache_read') + agent_analytics_int(t.m->'tokens'->>'cache_write')
        end,
        t.m->>'run_id',
        case when t.m->>'tokens_scope' = 'turn' and t.m->'tokens' ? 'input' then agent_analytics_int(t.m->'tokens'->>'input') end,
        case when t.m->>'tokens_scope' = 'turn' and t.m->'tokens' ? 'output' then agent_analytics_int(t.m->'tokens'->>'output') end
      ))
      from turns t
    ), '[]'::jsonb),
    'usage_hours', coalesce((
      select jsonb_agg(jsonb_build_array(h.agent_id, h.project_id, h.hour, h.input, h.output, h.cached, h.cost, h.deltas,
        h.model, h.provider, h.priced, to_jsonb(h.labels)))
      from (
        select agent_id, project_id, date_trunc('hour', at) as hour,
               m->>'model' as model, m->>'provider' as provider,
               agent_analytics_num(m->>'cost_usd') > 0 as priced, labels,
               sum(agent_analytics_int(m->>'input_tokens')) as input,
               sum(agent_analytics_int(m->>'output_tokens')) as output,
               sum(agent_analytics_int(m->>'cached_tokens')) as cached,
               sum(agent_analytics_num(m->>'cost_usd')) as cost,
               count(*) as deltas
        from usage_rows
        where at >= p_from and at <= p_to
        group by agent_id, project_id, date_trunc('hour', at), m->>'model', m->>'provider',
                 agent_analytics_num(m->>'cost_usd') > 0, labels
      ) h
    ), '[]'::jsonb),
    'session_usage', coalesce((
      select jsonb_agg(jsonb_build_array(u.agent_id, u.m->>'session_id', u.at,
        agent_analytics_int(u.m->>'input_tokens') + agent_analytics_int(u.m->>'output_tokens')
        + agent_analytics_int(u.m->>'cached_tokens')))
      from usage_rows u
      join directed_sessions d on d.agent_id = u.agent_id and d.session_id = u.m->>'session_id'
    ), '[]'::jsonb),
    'events', coalesce((
      select jsonb_agg(jsonb_build_array(e.id, e.agent_id, e.project_id, e.activity_type, e.reference_id, e.created_at, e.metadata,
        to_jsonb(e.labels)))
      from agent_activities e
      where e.activity_type not in ('turn.completed', 'usage.recorded')
        and e.created_at >= p_from
        and (e.created_at <= p_to or (
          e.created_at <= p_late_to
          and e.activity_type in ('turn.outcome', 'turn.failed', 'agent.restarted', 'attention.message',
                                  'dispatch.wake', 'billing.gap', 'eval.result')
        ))
    ), '[]'::jsonb)
  );
$$;
