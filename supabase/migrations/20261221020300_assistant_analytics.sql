-- A report has one roster, including historical agents. Directory clients may
-- see redacted team rows, so determine ownership here before aggregation.
CREATE OR REPLACE FUNCTION pm.agent_report_roster()
RETURNS TABLE(agent_id uuid, personal boolean, owner_name text)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pm
AS $$
  SELECT a.id, a.delegate_of IS NOT NULL, principal.name::text
  FROM pm.team_members me
  JOIN pm.team_members a ON a.role = 'agent'
    AND (a.delegate_of IS NULL OR a.delegate_of = me.id OR me.role = 'owner')
  LEFT JOIN pm.team_members principal ON principal.id = a.delegate_of
  WHERE me.id = pm.current_team_member_id() AND me.status = 'active'
    AND me.role NOT IN ('guest', 'agent')
    AND pm.module_enabled('agents') AND pm.has_permission('agents.manage');
$$;
REVOKE ALL ON FUNCTION pm.agent_report_roster() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION pm.agent_report_roster() TO authenticated, service_role;

-- Keep module, project, trash and permission policies in force. The same
-- boundary must hold on raw reads, Runs, the event window and spend facts.
DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_policies WHERE schemaname='pm' AND tablename='agent_activities' AND policyname='agent_report_visibility') THEN
    CREATE POLICY agent_report_visibility ON pm.agent_activities AS RESTRICTIVE FOR SELECT TO authenticated
      USING (agent_id IS NULL OR agent_id = (SELECT pm.current_team_member_id())
        OR agent_id IN (SELECT r.agent_id FROM pm.agent_report_roster() r));
  END IF;
  IF NOT EXISTS (SELECT FROM pg_policies WHERE schemaname='pm' AND tablename='agent_runs' AND policyname='agent_report_visibility') THEN
    CREATE POLICY agent_report_visibility ON pm.agent_runs AS RESTRICTIVE FOR SELECT TO authenticated
      USING (agent_id = (SELECT pm.current_team_member_id())
        OR agent_id IN (SELECT r.agent_id FROM pm.agent_report_roster() r));
  END IF;
END $$;

-- Shared runtimes mark a completed scheduled turn idle when it sends
-- nothing. Require both measured model usage and work time. A quiet check
-- is neutral: it proves neither a change nor a successful business outcome.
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
    AND nullif(btrim(a.metadata->>'instance_id'), '') IS NOT NULL
    AND a.metadata->>'source_turn_id' LIKE 'cron:%'
    AND a.metadata->>'tokens_scope' = 'turn'
    AND pm.agent_analytics_int(a.metadata->>'duration_ms') > 0
    AND (pm.agent_analytics_int(a.metadata->'tokens'->>'input') > 0
      OR pm.agent_analytics_int(a.metadata->'tokens'->>'output') > 0) AS silent
) measured
WHERE a.activity_type = 'turn.completed'
  AND a.agent_id IS NOT NULL
  AND a.metadata->>'run_id' IS NULL
  AND (measured.silent OR NOT (a.metadata->>'origin' = 'scheduled' AND coalesce(a.metadata->>'outcome', '') IN ('idle', 'skipped', 'waiting')));

-- The chat tables remain service-only. Return daily counts and only the
-- extra work beyond that agent's recorded runs. No content, message ids,
-- conversation ids, individual timings or steps leave this function.
CREATE INDEX IF NOT EXISTS idx_chat_messages_report_time
  ON pm.chat_messages (created_at, agent_id)
  WHERE direction = 'outbound' AND status = 'sent' AND reply_to_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_chat_messages_report_reply
  ON pm.chat_messages (reply_to_id, created_at, id)
  WHERE direction = 'outbound' AND status = 'sent' AND reply_to_id IS NOT NULL;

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
    WHERE f.agent_id IN (SELECT agent_id FROM placed WHERE s IS NOT NULL)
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

-- Extend the existing response in place. Keep chat time out of the Runs
-- count, project totals, token ledger and billing.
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
    select f.id, f.source, f.agent_id, f.project_id, f.status, f.outcome, f.title, f.model, r.provider,
           f.started_at, f.finished_at, f.duration_ms, f.tokens_in, f.tokens_out, f.cost_usd
    from agent_run_feed f
    left join agent_runs r on f.source = 'run' and r.id = f.id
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

-- The question aggregate bypasses RLS and must also respect ownership.
CREATE OR REPLACE FUNCTION pm.agent_question_stats(p_start date, p_end date, p_tz text)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, pm
AS $$
  with me as (
    select pm.current_team_member_id() as id,
           coalesce(pm.current_team_member_role() = 'owner' or pm.has_permission('agents.manage'), false) as oversees
  ),
  counted as (
    select q.asked_by, q.project_id, q.kind, q.created_at, q.answered_at,
           (q.created_at at time zone p_tz)::date as day
    from pm.questions q, me
    where me.id is not null
      and (select pm.module_enabled('agents'))
      and q.deleted_at is null
      and not exists (
        select 1 from pm.team_members a
        where a.id = q.asked_by and a.role = 'agent' and a.delegate_of is not null
          and a.id <> me.id and a.delegate_of <> me.id
          and pm.current_team_member_role() is distinct from 'owner'
      )
      and q.created_at >= (p_start::timestamp - interval '1 day') at time zone 'UTC'
      and q.created_at <= (p_end::timestamp + interval '2 days' - interval '1 millisecond') at time zone 'UTC'
      and (q.task_id is null or pm.task_is_live(q.task_id))
      and (q.project_id is null or pm.project_is_live(q.project_id))
      and (
        (q.project_id is not null and pm.can_access_project(q.project_id))
        or (q.project_id is null and me.oversees)
        or q.asked_by = me.id
        or q.asked_to = me.id
        or (q.asked_to_group is not null and exists (
          select 1 from pm.group_members gm where gm.group_id = q.asked_to_group and gm.member_id = me.id))
      )
  ),
  placed as (
    select c.*,
      case when c.answered_at is not null and c.answered_at >= c.created_at
        then (floor(extract(epoch from c.answered_at) * 1000) - floor(extract(epoch from c.created_at) * 1000))::bigint end as answer_ms
    from counted c
    where c.day >= p_start and c.day <= p_end
  ),
  grouped as (
    select asked_by, project_id, day,
           count(*) filter (where kind is distinct from 'approval') as questions,
           count(*) filter (where kind = 'approval') as approvals,
           coalesce(array_agg(answer_ms order by answer_ms) filter (where answer_ms is not null), '{}') as answers,
           round(percentile_cont(0.5) within group (order by answer_ms))::bigint as median_answer_ms
    from placed
    group by asked_by, project_id, day
  )
  select jsonb_build_object(
    'scope', case when (select oversees from me) then 'all' else 'projects' end,
    'groups', coalesce((
      select jsonb_agg(jsonb_build_array(g.asked_by, g.project_id, to_char(g.day, 'YYYY-MM-DD'), g.questions, g.approvals,
        to_jsonb(g.answers), g.median_answer_ms))
      from grouped g
    ), '[]'::jsonb)
  );
$$;

REVOKE ALL ON FUNCTION pm.agent_question_stats(date, date, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION pm.agent_question_stats(date, date, text) TO authenticated, service_role;
