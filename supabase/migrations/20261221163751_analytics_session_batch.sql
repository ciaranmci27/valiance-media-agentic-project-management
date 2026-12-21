-- The feed view needs a brief exclusive lock. No table rewrite, backfill
-- or index build. Abort the transaction on contention and retry later.
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '15s';

-- The legacy publisher could associate an early poll with the next dispatch.
-- Group visible events by agent and session ONCE, including records outside
-- the report bounds. Exactly three rows and three distinct roles make each
-- filtered max a single ID. A fourth event, even in another scope, vetoes it.
-- Read the full payloads only for those triples. The joins and the count
-- run with the caller's existing project, module and assistant permissions.
CREATE OR REPLACE FUNCTION pm.agent_report_duplicate_ids()
RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY INVOKER
SET search_path = pg_catalog, pm
AS $$
  WITH triples AS MATERIALIZED (
    SELECT a.agent_id, a.metadata->>'session_id' AS session_id,
           (max(a.id::text) FILTER (WHERE a.activity_type = 'turn.completed' AND a.metadata->>'trigger' = 'schedule'))::uuid AS poll,
           (max(a.id::text) FILTER (WHERE a.activity_type = 'turn.completed' AND a.metadata->>'trigger' = 'direct'))::uuid AS dispatched,
           (max(a.id::text) FILTER (WHERE a.activity_type = 'usage.recorded'))::uuid AS receipt
    FROM pm.agent_activities a
    WHERE a.activity_type IN ('turn.completed', 'turn.failed', 'turn.outcome', 'usage.recorded')
      AND starts_with(a.metadata->>'session_id', 'cron_')
    GROUP BY a.agent_id, a.metadata->>'session_id'
    HAVING count(*) = 3
  )
  SELECT p.id
  FROM triples g
  JOIN pm.agent_activities p ON p.id = g.poll
  JOIN pm.agent_activities t ON t.id = g.dispatched
  JOIN pm.agent_activities u ON u.id = g.receipt
  CROSS JOIN LATERAL (
    SELECT pm.agent_analytics_ts(t.metadata->>'started_at') AS s,
           pm.agent_analytics_ts(t.metadata->>'finished_at') AS e,
           pm.agent_analytics_ts(p.metadata->>'finished_at') AS finished,
           right(g.session_id, 15) AS stamp
  ) later
  WHERE p.project_id IS NOT DISTINCT FROM t.project_id AND p.project_id IS NOT DISTINCT FROM u.project_id
    AND p.principal_id IS NOT DISTINCT FROM t.principal_id AND p.principal_id IS NOT DISTINCT FROM u.principal_id
    AND g.session_id ~ '^cron_[0-9a-f]{12}_[0-9]{8}_[0-9]{6}$'
    AND p.metadata->>'origin' = 'scheduled' AND p.metadata->>'outcome' = 'work'
    AND p.metadata->>'tokens_scope' = 'turn' AND p.metadata->>'run_id' IS NULL
    AND p.metadata->>'instance_id' IS NULL AND p.metadata->>'source_turn_id' ~ '^cron:[0-9a-f]{32}$'
    AND isfinite(later.finished) AND later.stamp > to_char(later.finished AT TIME ZONE 'UTC', 'YYYYMMDD_HH24MISS')
    AND t.metadata->>'source_turn_id' ~ '^cron:[0-9a-f]{32}$'
    AND t.metadata->>'source_turn_id' <> p.metadata->>'source_turn_id'
    AND t.metadata->>'origin' = 'scheduled' AND t.metadata->>'outcome' = 'work' AND t.metadata->>'tokens_scope' = 'turn'
    AND t.metadata->>'instance_id' IS NULL AND t.metadata->>'run_id' IS NULL
    AND t.metadata->>'job_name' = p.metadata->>'job_name' AND t.metadata->>'model' = p.metadata->>'model'
    AND later.s > later.finished AND extract(epoch FROM later.s) - extract(epoch FROM later.finished) <= 120
    AND later.stamp BETWEEN to_char(later.s AT TIME ZONE 'UTC', 'YYYYMMDD_HH24MISS')
                    AND to_char(later.e AT TIME ZONE 'UTC', 'YYYYMMDD_HH24MISS')
    AND pm.agent_analytics_ts(u.metadata->>'recorded_at') BETWEEN later.s AND later.e
    AND (pm.agent_analytics_int(u.metadata->>'input_tokens') > 0 OR pm.agent_analytics_int(u.metadata->>'output_tokens') > 0)
    AND pm.agent_analytics_int(u.metadata->>'input_tokens') = pm.agent_analytics_int(t.metadata->'tokens'->>'input')
    AND pm.agent_analytics_int(u.metadata->>'output_tokens') = pm.agent_analytics_int(t.metadata->'tokens'->>'output');
$$;
REVOKE ALL ON FUNCTION pm.agent_report_duplicate_ids() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION pm.agent_report_duplicate_ids() TO authenticated, service_role;

-- Keep the existing single-event RPC for older callers.
CREATE OR REPLACE FUNCTION pm.agent_report_duplicate(p_id uuid, p_turn jsonb)
RETURNS boolean
LANGUAGE sql STABLE SECURITY INVOKER
SET search_path = pg_catalog, pm
AS $$
  SELECT EXISTS (
    SELECT FROM pm.agent_activities a
    WHERE a.id = p_id AND a.metadata = p_turn
      AND a.id IN (SELECT pm.agent_report_duplicate_ids())
  );
$$;

-- Common counters fit in 18 decimal digits. Avoid an exception block
-- (a subtransaction) for each field of each turn. Keep the original
-- numeric conversion for signed, decimal, malformed or oversized input.
CREATE OR REPLACE FUNCTION pm.agent_analytics_int(p_value text)
RETURNS bigint LANGUAGE plpgsql IMMUTABLE AS $$
BEGIN
  IF p_value IS NULL THEN RETURN 0; END IF;
  IF octet_length(p_value) BETWEEN 1 AND 18 AND translate(p_value, '0123456789', '') = '' THEN
    RETURN p_value::bigint;
  END IF;
  BEGIN
    RETURN greatest(coalesce(p_value::numeric, 0), 0)::bigint;
  EXCEPTION WHEN OTHERS THEN RETURN 0;
  END;
END;
$$;

-- The uncorrelated membership test can be hashed once. The CASE keeps
-- new installations and recent pages without legacy polls off this path.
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
  AND CASE WHEN a.metadata->>'trigger' = 'schedule' AND a.metadata->>'outcome' = 'work'
         AND a.metadata->>'instance_id' IS NULL AND starts_with(a.metadata->>'session_id', 'cron_')
         AND right(a.metadata->>'session_id', 15) >
             to_char(pm.agent_analytics_ts(a.metadata->>'finished_at') AT TIME ZONE 'UTC', 'YYYYMMDD_HH24MISS')
      THEN a.id NOT IN (SELECT pm.agent_report_duplicate_ids()) ELSE true END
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
      and CASE WHEN a.metadata->>'trigger' = 'schedule' AND a.metadata->>'outcome' = 'work'
               AND a.metadata->>'instance_id' IS NULL AND starts_with(a.metadata->>'session_id', 'cron_')
               AND right(a.metadata->>'session_id', 15) >
                   to_char(pm.agent_analytics_ts(a.metadata->>'finished_at') AT TIME ZONE 'UTC', 'YYYYMMDD_HH24MISS')
          THEN a.id NOT IN (SELECT pm.agent_report_duplicate_ids()) ELSE true END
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

CREATE OR REPLACE FUNCTION pm.agent_report_chats(p_start date, p_end date, p_tz text, p_now timestamptz)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pm
AS $$
  WITH replies AS (
    SELECT o.agent_id, o.id, o.worked_ms,
           o.created_at - coalesce(o.worked_ms, 0) * interval '1 millisecond' AS started,
           floor(extract(epoch FROM o.created_at) * 1000)::bigint AS e
    FROM pm.agent_report_roster() r
    JOIN pm.team_members a ON a.id = r.agent_id
    JOIN pm.chat_messages o ON o.agent_id = r.agent_id AND o.reply_to_id IS NOT NULL
    JOIN pm.chat_connections c ON c.id = o.connection_id
    JOIN pm.chat_messages i ON i.id = o.reply_to_id AND i.agent_id = o.agent_id
      AND i.member_id = o.member_id AND i.connection_id = o.connection_id AND i.conversation_id = o.conversation_id
    WHERE i.direction = 'inbound' AND i.is_request AND i.status = 'replied' AND i.is_direct IS NOT FALSE
      AND o.direction = 'outbound' AND o.status = 'sent' AND o.is_direct IS NOT FALSE AND NOT o.initiated
      AND (a.delegate_of IS NULL OR a.delegate_of = i.member_id)
      -- External personal connections are direct-only. A legacy unknown
      -- flag on an app or company connection cannot establish a DM.
      AND ((i.is_direct AND o.is_direct) OR (c.kind = 'personal' AND c.provider IN ('telegram','discord','slack')))
      AND o.created_at >= p_start::timestamp AT TIME ZONE p_tz
      -- worked_ms is bounded at seven days. Bucket by start, never by time
      -- waiting for a worker. An untimed answer can prove a reply only.
      AND o.created_at < ((p_end + 1)::timestamp AT TIME ZONE p_tz) + interval '168 hours'
      AND NOT EXISTS (
        SELECT FROM pm.chat_messages earlier
        WHERE earlier.reply_to_id = i.id AND earlier.direction = 'outbound' AND earlier.status = 'sent'
          AND earlier.agent_id = i.agent_id AND earlier.member_id = i.member_id
          AND earlier.connection_id = i.connection_id AND earlier.conversation_id = i.conversation_id
          AND earlier.is_direct IS NOT FALSE AND NOT earlier.initiated
          AND (earlier.is_direct OR (c.kind = 'personal' AND c.provider IN ('telegram','discord','slack')))
          AND (earlier.created_at, earlier.id) < (o.created_at, o.id)
      )
  ),
  placed AS (
    SELECT agent_id, id, (started AT TIME ZONE p_tz)::date AS day, e - nullif(worked_ms, 0) AS s, e
    FROM replies WHERE (started AT TIME ZONE p_tz)::date BETWEEN p_start AND p_end
  ),
  unique_spans AS (
    SELECT *, max(e) FILTER (WHERE s IS NOT NULL) OVER (
      PARTITION BY agent_id ORDER BY s, e, id ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING
    ) AS covered
    FROM placed
  ),
  -- Use the same start-day window, span and live-parent checks as Run
  -- stats. Existing runs keep their project/model attribution on overlap.
  spans AS (
    SELECT f.agent_id, floor(extract(epoch FROM f.started_at) * 1000)::bigint AS s,
           coalesce(f.duration_ms,
             floor(extract(epoch FROM coalesce(f.finished_at, CASE WHEN f.status='running' THEN p_now END)) * 1000)::bigint
               - floor(extract(epoch FROM f.started_at) * 1000)::bigint) AS ms
    FROM pm.agent_run_feed f
    -- Restrict the feed before computing durations. Only agents with
    -- timed replies can have chat time overlapping a run.
    WHERE f.agent_id = ANY (ARRAY(SELECT DISTINCT agent_id FROM placed WHERE s IS NOT NULL))
      AND f.sort_at >= (p_start::timestamp - interval '1 day') AT TIME ZONE 'UTC'
      AND f.sort_at <= (p_end::timestamp + interval '2 days' - interval '1 millisecond') AT TIME ZONE 'UTC'
      AND (f.started_at AT TIME ZONE p_tz)::date BETWEEN p_start AND p_end
      AND (f.project_id IS NULL OR pm.project_is_live(f.project_id))
      AND (f.source = 'turn' OR f.task_id IS NULL OR pm.task_is_live(f.task_id))
  ),
  -- Build each agent's occupied time once. A nested loop would otherwise
  -- be free to recompute every run range for each individual reply.
  runs AS MATERIALIZED (
    SELECT agent_id, range_agg(int8range(s, s + ms, '[)')) AS occupied
    FROM spans WHERE ms > 0 GROUP BY agent_id
  ),
  reply_days AS (
    SELECT agent_id, day, count(*) AS replies, count(s) AS timed,
           range_agg(int8range(least(e, greatest(s, covered)), e, '[)'))
             FILTER (WHERE s IS NOT NULL) AS occupied
    FROM unique_spans
    GROUP BY agent_id, day
  ),
  daily AS (
    SELECT d.agent_id, d.day, d.replies, d.timed,
           CASE WHEN d.timed > 0 THEN coalesce((
             SELECT sum(upper(part) - lower(part))
             FROM unnest(d.occupied - coalesce(r.occupied, '{}'::int8multirange)) part
           ), 0) END AS extra_ms
    FROM reply_days d LEFT JOIN runs r ON r.agent_id = d.agent_id
  )
  SELECT coalesce(jsonb_agg(jsonb_build_array(agent_id, to_char(day,'YYYY-MM-DD'), replies, timed, extra_ms)), '[]'::jsonb)
  FROM daily;
$$;
REVOKE ALL ON FUNCTION pm.agent_report_chats(date, date, text, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION pm.agent_report_chats(date, date, text, timestamptz) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION pm.agent_spend_facts(p_from timestamptz, p_to timestamptz, p_agent_ids uuid[] DEFAULT NULL)
RETURNS TABLE (
  source text,
  source_id text,
  agent_id uuid,
  project_id uuid,
  model text,
  provider text,
  labels text[],
  at timestamptz,
  tokens_in bigint,
  tokens_out bigint,
  tokens_cached bigint,
  cost_usd numeric,
  principal_id uuid
)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = pm
AS $$
  with usage_in as (
    select a.id, a.agent_id, a.project_id, a.labels, a.metadata as m, a.principal_id,
           coalesce(agent_analytics_ts(a.metadata->>'recorded_at'), a.created_at) as at
    from agent_activities a
    where a.activity_type = 'usage.recorded'
      and a.agent_id is not null
      and a.created_at >= p_from - interval '1 day'
      and (p_agent_ids is null or a.agent_id = any (p_agent_ids))
      and coalesce(agent_analytics_ts(a.metadata->>'recorded_at'), a.created_at) >= p_from
      and coalesce(agent_analytics_ts(a.metadata->>'recorded_at'), a.created_at) < p_to
  ),
  ledger as (
    select distinct u.agent_id from usage_in u
  ),
  runs as (
    select r.id, r.agent_id, r.project_id, r.model, r.provider, r.started_at, r.tokens_in, r.tokens_out, r.cost_usd, r.principal_id
    from agent_runs r
    where r.started_at >= p_from and r.started_at < p_to
      and (p_agent_ids is null or r.agent_id = any (p_agent_ids))
  ),
  run_usage as (
    select r.id,
           sum(agent_analytics_int(a.metadata->>'input_tokens')) as tin,
           sum(agent_analytics_int(a.metadata->>'output_tokens')) as tout,
           sum(agent_analytics_int(a.metadata->>'cached_tokens')) as tcached,
           sum(agent_analytics_num(a.metadata->>'cost_usd')) filter (where agent_analytics_num(a.metadata->>'cost_usd') > 0) as cost
    from runs r
    join agent_activities a on a.metadata->>'run_id' = r.id::text and a.agent_id = r.agent_id
    -- Only receipts with an attached run can join (idx_agent_activities_usage_run).
    where a.activity_type = 'usage.recorded' and a.metadata->>'run_id' is not null
    group by r.id
  ),
  run_turns as (
    select r.id,
           sum(agent_analytics_int(a.metadata->'tokens'->>'input')) filter (where a.metadata->'tokens' ? 'input') as tin,
           sum(agent_analytics_int(a.metadata->'tokens'->>'output')) filter (where a.metadata->'tokens' ? 'output') as tout
    from runs r
    join agent_activities a on a.metadata->>'run_id' = r.id::text and a.agent_id = r.agent_id
    where a.activity_type = 'turn.completed'
      and a.metadata->>'tokens_scope' = 'turn'
      and coalesce(r.tokens_in, 0) + coalesce(r.tokens_out, 0) = 0
    group by r.id
  )
  select 'run'::text, r.id::text, r.agent_id, r.project_id, r.model, r.provider, '{}'::text[], r.started_at,
    (case when u.id is not null then greatest(coalesce(r.tokens_in, 0), coalesce(u.tin, 0))
          when coalesce(r.tokens_in, 0) + coalesce(r.tokens_out, 0) > 0 then coalesce(r.tokens_in, 0)
          when l.agent_id is null then coalesce(t.tin, 0)
          else 0 end)::bigint,
    (case when u.id is not null then greatest(coalesce(r.tokens_out, 0), coalesce(u.tout, 0))
          when coalesce(r.tokens_in, 0) + coalesce(r.tokens_out, 0) > 0 then coalesce(r.tokens_out, 0)
          when l.agent_id is null then coalesce(t.tout, 0)
          else 0 end)::bigint,
    (case when coalesce(r.tokens_in, 0) + coalesce(r.tokens_out, 0) > 0 then 0
          when u.id is not null then coalesce(u.tcached, 0)
          else 0 end)::bigint,
    nullif(greatest(coalesce(r.cost_usd, 0), coalesce(u.cost, 0)), 0),
    r.principal_id
  from runs r
  left join run_usage u on u.id = r.id
  left join run_turns t on t.id = r.id
  left join ledger l on l.agent_id = r.agent_id
  union all
  select 'usage'::text, u.id::text, u.agent_id, u.project_id, u.m->>'model', u.m->>'provider', coalesce(u.labels, '{}'::text[]), u.at,
    agent_analytics_int(u.m->>'input_tokens')::bigint,
    agent_analytics_int(u.m->>'output_tokens')::bigint,
    agent_analytics_int(u.m->>'cached_tokens')::bigint,
    case when agent_analytics_num(u.m->>'cost_usd') > 0 then agent_analytics_num(u.m->>'cost_usd') end,
    u.principal_id
  from usage_in u
  where u.m->>'run_id' is null
  union all
  select 'turn'::text, a.id::text, a.agent_id, a.project_id, a.metadata->>'model', null::text, '{}'::text[],
    coalesce(agent_analytics_ts(a.metadata->>'started_at'), a.created_at),
    (case when a.metadata->'tokens' ? 'input' then agent_analytics_int(a.metadata->'tokens'->>'input') else 0 end)::bigint,
    (case when a.metadata->'tokens' ? 'output' then agent_analytics_int(a.metadata->'tokens'->>'output') else 0 end)::bigint,
    0::bigint,
    null::numeric,
    a.principal_id
  from agent_activities a
  where a.activity_type = 'turn.completed'
    and a.agent_id is not null
    and a.metadata->>'tokens_scope' = 'turn'
    and (a.metadata->'tokens' ? 'input' or a.metadata->'tokens' ? 'output')
    and a.metadata->>'run_id' is null
    and a.created_at >= p_from - interval '1 day'
    and (p_agent_ids is null or a.agent_id = any (p_agent_ids))
    -- An agent with a ledger never uses fallback turn tokens. Skip timestamp
    -- parsing for that agent without changing the ledger's date boundaries.
    and case when a.agent_id in (select l.agent_id from ledger l) then false
             else coalesce(agent_analytics_ts(a.metadata->>'started_at'), a.created_at) >= p_from
              and coalesce(agent_analytics_ts(a.metadata->>'started_at'), a.created_at) < p_to end
$$;
REVOKE ALL ON FUNCTION pm.agent_spend_facts(timestamptz, timestamptz, uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION pm.agent_spend_facts(timestamptz, timestamptz, uuid[]) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION pm.agent_run_stats(
  p_start date,
  p_end date,
  p_tz text,
  p_project_ids uuid[] DEFAULT NULL,
  p_now timestamptz DEFAULT now()
)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = pm
AS $$
  with feed as (
    select f.id, f.source, f.agent_id, f.project_id, f.status, f.outcome, f.title, f.model,
           -- Avoid joining each standalone turn to the stored runs.
           case when f.source = 'run' then (select r.provider from agent_runs r where r.id = f.id) end as provider,
           f.started_at, f.finished_at, f.duration_ms, f.tokens_in, f.tokens_out, f.cost_usd
    from agent_run_feed f
    where f.sort_at >= (p_start::timestamp - interval '1 day') at time zone 'UTC'
      and f.sort_at <= (p_end::timestamp + interval '2 days' - interval '1 millisecond') at time zone 'UTC'
  ),
  attached as (
    select a.metadata->>'run_id' as run_id,
           sum(agent_analytics_int(a.metadata->'tokens'->>'input')) filter (where a.metadata->'tokens' ? 'input') as tokens_in,
           sum(agent_analytics_int(a.metadata->'tokens'->>'output')) filter (where a.metadata->'tokens' ? 'output') as tokens_out
    from agent_activities a
    where a.activity_type = 'turn.completed'
      and a.metadata->>'run_id' in (select id::text from feed where source = 'run' and tokens_in is null and tokens_out is null)
      and a.metadata->>'tokens_scope' = 'turn'
    group by a.metadata->>'run_id'
  ),
  runs as (
    select f.*,
      (f.started_at at time zone p_tz)::date as day,
      case
        when f.status in ('running', 'waiting') then f.status
        when f.source = 'run' then case f.status when 'succeeded' then 'success' when 'failed' then 'failure'
          when 'timed_out' then 'failure' else 'neutral' end
        when lower(coalesce(f.outcome, '')) = 'blocked' then 'neutral'
        when lower(coalesce(f.outcome, '')) in ('failed', 'error') then 'failure'
        when lower(coalesce(f.outcome, '')) in ('idle', 'skipped', 'waiting', 'no_work', 'nothing', 'nothing_to_do') then 'neutral'
        when coalesce(f.outcome, '') = '' or lower(f.outcome) in ('work', 'worked', 'ok', 'done', 'shipped', 'succeeded') then 'success'
        else 'neutral'
      end as verdict,
      case when f.source = 'run' and f.tokens_in is null and f.tokens_out is null then t.tokens_in else f.tokens_in end as tin,
      case when f.source = 'run' and f.tokens_in is null and f.tokens_out is null then t.tokens_out else f.tokens_out end as tout,
      case
        when f.duration_ms is not null then greatest(f.duration_ms, 0)
        when f.finished_at is not null then greatest(floor(extract(epoch from f.finished_at) * 1000) - floor(extract(epoch from f.started_at) * 1000), 0)::bigint
        when f.status = 'running' then greatest(floor(extract(epoch from p_now) * 1000) - floor(extract(epoch from f.started_at) * 1000), 0)::bigint
      end as span_ms
    from feed f
    left join attached t on t.run_id = f.id::text
  ),
  placed as (
    select * from runs where day >= p_start and day <= p_end
  ),
  spans as (
    select p.id, p.agent_id, p.project_id, p.model, p.provider, p.day,
           floor(extract(epoch from p.started_at) * 1000)::bigint as s,
           floor(extract(epoch from p.started_at) * 1000)::bigint + p.span_ms as e
    from placed p
    where p.span_ms > 0
      and (p_project_ids is null or p.project_id = any (p_project_ids))
  ),
  clipped as (
    select sp.*,
      max(sp.e) over (partition by sp.agent_id order by sp.s, sp.e, sp.id rows between unbounded preceding and 1 preceding) as covered
    from spans sp
  ),
  busy as (
    select agent_id, project_id, model, provider, day,
           sum(greatest(0, e - greatest(s, coalesce(covered, s)))) as busy_ms
    from clipped
    group by agent_id, project_id, model, provider, day
  ),
  counts as (
    select agent_id, project_id, model, provider, day,
      count(*) as runs,
      count(*) filter (where outcome = 'silent') as silent,
      count(*) filter (where verdict = 'success') as succeeded,
      count(*) filter (where verdict = 'failure') as failed,
      count(*) filter (where verdict in ('running', 'waiting')) as running,
      coalesce(sum(tin), 0) as tokens_in,
      coalesce(sum(tout), 0) as tokens_out,
      coalesce(sum(cost_usd) filter (where cost_usd > 0), 0) as cost_usd,
      coalesce(sum(coalesce(tin, 0) + coalesce(tout, 0)) filter (where not (coalesce(cost_usd, 0) > 0)), 0) as unpriced_tokens,
      count(*) filter (where source = 'run' and tin is null and tout is null) as runs_no_tokens
    from placed
    group by agent_id, project_id, model, provider, day
  ),
  grouped as (
    select coalesce(c.agent_id, b.agent_id) as agent_id, coalesce(c.project_id, b.project_id) as project_id,
           coalesce(c.model, b.model) as model, coalesce(c.provider, b.provider) as provider, coalesce(c.day, b.day) as day,
           coalesce(c.runs, 0) as runs, coalesce(c.succeeded, 0) as succeeded, coalesce(c.failed, 0) as failed,
           coalesce(b.busy_ms, 0) as busy_ms, coalesce(c.tokens_in, 0) as tokens_in, coalesce(c.tokens_out, 0) as tokens_out,
           coalesce(c.cost_usd, 0) as cost_usd, coalesce(c.unpriced_tokens, 0) as unpriced_tokens,
           coalesce(c.runs_no_tokens, 0) as runs_no_tokens,
           coalesce(c.running, 0) as running, coalesce(c.silent, 0) as silent
    from counts c
    full join busy b on b.agent_id = c.agent_id and b.project_id is not distinct from c.project_id
      and b.model is not distinct from c.model and b.provider is not distinct from c.provider and b.day = c.day
  ),
  spend as (
    select f.agent_id, f.project_id, f.model, f.provider, (f.at at time zone p_tz)::date as day, f.labels, f.principal_id,
           sum(f.tokens_in) as tokens_in, sum(f.tokens_out) as tokens_out, sum(f.tokens_cached) as tokens_cached,
           coalesce(sum(f.cost_usd), 0) as cost_usd,
           coalesce(sum(f.tokens_in + f.tokens_out + f.tokens_cached) filter (where f.cost_usd is null), 0) as unpriced_tokens
    from agent_spend_facts(p_start::timestamp at time zone p_tz, (p_end + 1)::timestamp at time zone p_tz, null) f
    group by f.agent_id, f.project_id, f.model, f.provider, (f.at at time zone p_tz)::date, f.labels, f.principal_id
  )
  select jsonb_build_object(
    'roster', coalesce((select jsonb_agg(jsonb_build_array(r.agent_id, r.personal, r.owner_name))
      from pm.agent_report_roster() r), '[]'::jsonb),
    'chats', case when p_project_ids is null then pm.agent_report_chats(p_start, p_end, p_tz, p_now) else '[]'::jsonb end,
    'groups', coalesce((
      select jsonb_agg(jsonb_build_array(g.agent_id, g.project_id, g.model, g.provider, to_char(g.day, 'YYYY-MM-DD'),
        g.runs, g.succeeded, g.failed, g.busy_ms, g.tokens_in, g.tokens_out, g.cost_usd, g.unpriced_tokens, g.runs_no_tokens, g.running, g.silent))
      from grouped g
    ), '[]'::jsonb),
    'failures', coalesce((
      select jsonb_agg(jsonb_build_array(r.agent_id, r.project_id, r.model, r.provider, r.started_at, r.title, r.status)
        order by r.started_at)
      from runs r
      where r.verdict = 'failure'
    ), '[]'::jsonb),
    'spend', coalesce((
      select jsonb_agg(jsonb_build_array(sp.agent_id, sp.project_id, sp.model, sp.provider, to_char(sp.day, 'YYYY-MM-DD'),
        to_jsonb(sp.labels), sp.tokens_in, sp.tokens_out, sp.tokens_cached, sp.cost_usd, sp.unpriced_tokens, sp.principal_id))
      from spend sp
    ), '[]'::jsonb)
  );
$$;
REVOKE ALL ON FUNCTION pm.agent_run_stats(date, date, text, uuid[], timestamptz) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION pm.agent_run_stats(date, date, text, uuid[], timestamptz) TO authenticated, service_role;
