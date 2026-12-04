-- Agents running several copies of themselves at once, billed honestly.
--
-- Copies at once: team_members.agent_max_copies, for every agent, default 1.
-- A copy is a worker of the agent, named by its instance_id (the harness's
-- own id, already on runs, heartbeats and usage). The app counts the copies
-- holding live work (a running run, a live task claim or a running timer)
-- and refuses a new copy's run start, claim or timer past the limit (409
-- copies_limit_reached). pm.reserve_agent_copy makes that check and holds
-- the copy's place in one locked step, so two copies starting at once never
-- both get past it. Work that names no copy is the agent itself and never
-- adds a copy. Each existing agent starts at the most copies it has
-- actually run at once (its runs per worker, and its overlapping worked
-- time), never below 1, so nothing that works today is refused. That seed
-- runs only when the column is first added: a limit a person lowers later
-- stays as they set it.
--
-- Claims by copy: pm.task_claim_instances records which copy holds a task's
-- claim (the claim itself stays on pm.tasks). Server only.
--
-- Per-copy timers: project_time_entries.instance_id. One running timer per
-- member, project and copy (no copy: the member itself, as before), so two
-- copies on one project each keep their own entry.
--
-- Agent billing: pm.agent_billing_settings (may it bill, its own hourly rate,
-- every project or only those in pm.agent_billing_projects). An agent bills
-- only with a row saying may_bill: no row, it does not, so a new agent
-- starts with billing off. The database enforces it: a new entry of an
-- agent that may not bill there, or a change of an entry to client work, is
-- recorded as internal (time kept, never invoiced); its own rate, when set,
-- is the rate snapshot of a new entry or one moved to another member or
-- project, never rewritten by any other edit. Each existing agent that
-- billed client work in the last 180 days, or has a pay rate above zero,
-- keeps billing every project at the project's rate; every other agent
-- starts off. That seed runs only when the table is first made. Server only.
--
-- Work by task on invoices: project_invoices.show_task_lines. Invoices made
-- before this update have none (null) and look exactly as before; new ones
-- default to true. The project's invoice options can still turn it on or
-- off for every invoice.
--
-- Additive and safe to run twice. The previous release's code writes time
-- entries, runs, claims and invoices exactly as before.

-- ---------------------------------------------------------------------------
-- Copies at once
-- ---------------------------------------------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'pm' AND table_name = 'team_members' AND column_name = 'agent_max_copies'
  ) THEN
    ALTER TABLE pm.team_members
      ADD COLUMN agent_max_copies integer NOT NULL DEFAULT 1;

    -- The most copies each agent has run at once: its runs, merged per
    -- worker (a run naming no worker is its own; one not finished counts
    -- until two hours after its last update, as the live count does), and
    -- its overlapping time entries (a converted agent entry by the time it
    -- worked, its raw clock). Only ever raises the limit.
    WITH run_spans AS (
      SELECT r.agent_id, coalesce(r.instance_id, r.id::text) AS worker, r.started_at AS s,
        greatest(coalesce(r.finished_at, r.updated_at + interval '2 hours'), r.started_at) AS e
      FROM pm.agent_runs r
    ),
    run_marked AS (
      SELECT agent_id, worker, s, e,
        CASE WHEN s <= max(e) OVER (PARTITION BY agent_id, worker ORDER BY s, e ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING)
          THEN 0 ELSE 1 END AS starts_island
      FROM run_spans
    ),
    run_islands AS (
      SELECT agent_id, worker, s, e,
        sum(starts_island) OVER (PARTITION BY agent_id, worker ORDER BY s, e ROWS UNBOUNDED PRECEDING) AS island
      FROM run_marked
    ),
    run_workers AS (
      SELECT agent_id, min(s) AS s, max(e) AS e FROM run_islands GROUP BY agent_id, worker, island
    ),
    entry_clock AS (
      SELECT e.member_id AS agent_id,
        CASE WHEN e.billing_converted_at IS NOT NULL AND e.raw_time_snapshot ? 'start_time'
          THEN (e.raw_time_snapshot ->> 'start_time')::timestamptz ELSE e.start_time END AS s,
        CASE WHEN e.billing_converted_at IS NOT NULL AND e.raw_time_snapshot ? 'end_time'
          THEN (e.raw_time_snapshot ->> 'end_time')::timestamptz ELSE e.end_time END AS e
      FROM pm.project_time_entries e
      JOIN pm.team_members m ON m.id = e.member_id AND m.role = 'agent'
      WHERE e.end_time IS NOT NULL AND e.deleted_at IS NULL
    ),
    entry_spans AS (
      SELECT agent_id, s, e FROM entry_clock WHERE e IS NOT NULL AND e > s
    ),
    events AS (
      SELECT agent_id, 'run' AS source, s AS t, 1 AS d FROM run_workers
      UNION ALL SELECT agent_id, 'run', e, -1 FROM run_workers
      UNION ALL SELECT agent_id, 'entry', s, 1 FROM entry_spans
      UNION ALL SELECT agent_id, 'entry', e, -1 FROM entry_spans
    ),
    at_once AS (
      SELECT agent_id, sum(d) OVER (PARTITION BY agent_id, source ORDER BY t, d ROWS UNBOUNDED PRECEDING) AS copies
      FROM events
    ),
    peaks AS (
      SELECT agent_id, least(100, max(copies))::integer AS copies FROM at_once GROUP BY agent_id
    )
    UPDATE pm.team_members m
    SET agent_max_copies = p.copies
    FROM peaks p
    WHERE m.id = p.agent_id AND m.role = 'agent' AND p.copies > m.agent_max_copies;
  END IF;
END;
$$;

ALTER TABLE pm.team_members DROP CONSTRAINT IF EXISTS team_members_agent_max_copies_range;
ALTER TABLE pm.team_members
  ADD CONSTRAINT team_members_agent_max_copies_range CHECK (agent_max_copies BETWEEN 1 AND 100);

COMMENT ON COLUMN pm.team_members.agent_max_copies IS
  'Copies of this agent that may hold work at once (a running run, a task claim or a running timer, per instance_id). Set by whoever may manage the agent, people only.';

-- ---------------------------------------------------------------------------
-- Claims by copy
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS pm.task_claim_instances (
  task_id uuid PRIMARY KEY REFERENCES pm.tasks(id) ON DELETE CASCADE,
  agent_id uuid NOT NULL REFERENCES pm.team_members(id) ON DELETE CASCADE,
  instance_id text NOT NULL CHECK (instance_id ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}$'),
  claimed_at timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE pm.task_claim_instances IS
  'Which copy (instance_id) of the agent holding a task''s claim took it. Read only beside a live claim by the same agent; a stale row means nothing. Server only.';

CREATE INDEX IF NOT EXISTS idx_task_claim_instances_agent ON pm.task_claim_instances (agent_id);

ALTER TABLE pm.task_claim_instances ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON pm.task_claim_instances FROM PUBLIC, anon, authenticated;
GRANT ALL ON pm.task_claim_instances TO service_role;

-- ---------------------------------------------------------------------------
-- Per-copy timers
-- ---------------------------------------------------------------------------
ALTER TABLE pm.project_time_entries
  ADD COLUMN IF NOT EXISTS instance_id text;

ALTER TABLE pm.project_time_entries DROP CONSTRAINT IF EXISTS project_time_entries_instance_id_shape;
ALTER TABLE pm.project_time_entries
  ADD CONSTRAINT project_time_entries_instance_id_shape
  CHECK (instance_id IS NULL OR instance_id ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}$');

COMMENT ON COLUMN pm.project_time_entries.instance_id IS
  'The copy of the agent (its instance_id) whose timer this is. Null: the member itself, one running timer per project as before. Agents only.';

-- One running timer per member, project and copy.
CREATE UNIQUE INDEX IF NOT EXISTS idx_project_time_entries_running_copy
  ON pm.project_time_entries (project_id, member_id, coalesce(instance_id, ''))
  WHERE end_time IS NULL AND deleted_at IS NULL;
DROP INDEX IF EXISTS pm.idx_project_time_entries_running;

-- ---------------------------------------------------------------------------
-- Live copies, counted and reserved
-- ---------------------------------------------------------------------------
-- A copy's place, held for a minute by pm.reserve_agent_copy between the
-- check and the run, claim or timer it lets start. Server only.
CREATE TABLE IF NOT EXISTS pm.agent_copy_reservations (
  agent_id uuid NOT NULL REFERENCES pm.team_members(id) ON DELETE CASCADE,
  instance_id text NOT NULL CHECK (instance_id ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}$'),
  reserved_until timestamptz NOT NULL,
  PRIMARY KEY (agent_id, instance_id)
);

COMMENT ON TABLE pm.agent_copy_reservations IS
  'A copy (instance_id) of an agent let past its copies at once, held for a minute while its run, claim or timer is written, so a second copy starting at the same moment counts it. Server only.';

ALTER TABLE pm.agent_copy_reservations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON pm.agent_copy_reservations FROM PUBLIC, anon, authenticated;
GRANT ALL ON pm.agent_copy_reservations TO service_role;

-- The copies of an agent holding live work now: running runs (updated in the
-- last two hours), live claims, running timers (not paused) and copies just
-- let in, per instance_id (null: work naming no copy). live_copies counts
-- the named copies, or 1 when only unnamed work is live. Server only.
CREATE OR REPLACE FUNCTION pm.agent_copies_state(p_agent_id uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pm
AS $$
  WITH runs AS (
    SELECT coalesce(r.instance_id, '') AS k, count(*) AS n
    FROM pm.agent_runs r
    WHERE r.agent_id = p_agent_id AND r.status = 'running' AND r.updated_at > now() - interval '2 hours'
    GROUP BY 1
  ),
  claims AS (
    SELECT coalesce(c.instance_id, '') AS k, count(*) AS n
    FROM pm.tasks t
    LEFT JOIN pm.task_claim_instances c ON c.task_id = t.id AND c.agent_id = t.claimed_by
    WHERE t.claimed_by = p_agent_id AND t.claim_expires_at > now() AND t.deleted_at IS NULL
    GROUP BY 1
  ),
  timers AS (
    SELECT coalesce(e.instance_id, '') AS k, count(*) AS n
    FROM pm.project_time_entries e
    WHERE e.member_id = p_agent_id AND e.end_time IS NULL AND e.deleted_at IS NULL
      AND (e.segments -> -1 ->> 'end') IS NULL
    GROUP BY 1
  ),
  reserved AS (
    SELECT v.instance_id AS k
    FROM pm.agent_copy_reservations v
    WHERE v.agent_id = p_agent_id AND v.reserved_until > now()
  ),
  copy_keys AS (
    SELECT k FROM runs UNION SELECT k FROM claims UNION SELECT k FROM timers UNION SELECT k FROM reserved
  ),
  work AS (
    SELECT ck.k, coalesce(r.n, 0) AS runs, coalesce(c.n, 0) AS claims, coalesce(t.n, 0) AS timers
    FROM copy_keys ck
    LEFT JOIN runs r ON r.k = ck.k
    LEFT JOIN claims c ON c.k = ck.k
    LEFT JOIN timers t ON t.k = ck.k
  )
  SELECT jsonb_build_object(
    'max_copies', (SELECT m.agent_max_copies FROM pm.team_members m WHERE m.id = p_agent_id),
    'live_copies', (SELECT CASE WHEN count(*) FILTER (WHERE k <> '') > 0 THEN count(*) FILTER (WHERE k <> '')
      WHEN count(*) > 0 THEN 1 ELSE 0 END FROM work),
    'copies', coalesce((SELECT jsonb_agg(jsonb_build_object('instance_id', nullif(k, ''), 'running_runs', runs, 'live_claims', claims, 'running_timers', timers) ORDER BY k)
      FROM work), '[]'::jsonb)
  );
$$;

REVOKE ALL ON FUNCTION pm.agent_copies_state(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION pm.agent_copies_state(uuid) TO service_role;

-- Lets a copy start work, or not, in one step under a lock on the agent:
-- a copy already working, or a new one within the limit, is let in and its
-- place held for a minute (pm.agent_copy_reservations) so the run, claim
-- or timer that follows is counted by any copy checking meanwhile. Answers
-- agent_copies_state plus allowed. Server only.
CREATE OR REPLACE FUNCTION pm.reserve_agent_copy(p_agent_id uuid, p_instance_id text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pm
AS $$
DECLARE
  v_state jsonb;
  v_named integer;
  v_known boolean;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('pm.agent_copies:' || p_agent_id::text, 0));
  DELETE FROM pm.agent_copy_reservations WHERE agent_id = p_agent_id AND reserved_until <= now();
  v_state := pm.agent_copies_state(p_agent_id);
  SELECT count(*) FILTER (WHERE c ->> 'instance_id' IS NOT NULL),
    coalesce(bool_or(c ->> 'instance_id' = p_instance_id), false)
  INTO v_named, v_known
  FROM jsonb_array_elements(v_state -> 'copies') AS c;
  IF NOT v_known AND v_named + 1 > coalesce((v_state ->> 'max_copies')::integer, 1) THEN
    RETURN v_state || jsonb_build_object('allowed', false);
  END IF;
  INSERT INTO pm.agent_copy_reservations (agent_id, instance_id, reserved_until)
  VALUES (p_agent_id, p_instance_id, clock_timestamp() + interval '1 minute')
  ON CONFLICT (agent_id, instance_id) DO UPDATE SET reserved_until = EXCLUDED.reserved_until;
  RETURN pm.agent_copies_state(p_agent_id) || jsonb_build_object('allowed', true);
END;
$$;

REVOKE ALL ON FUNCTION pm.reserve_agent_copy(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION pm.reserve_agent_copy(uuid, text) TO service_role;

-- ---------------------------------------------------------------------------
-- Agent billing
-- ---------------------------------------------------------------------------
-- Made once, with its seed: a second run never turns billing back on for
-- an agent a person turned off, or that has had no row since.
DO $$
BEGIN
  IF to_regclass('pm.agent_billing_settings') IS NULL THEN
    CREATE TABLE pm.agent_billing_settings (
      agent_id uuid PRIMARY KEY REFERENCES pm.team_members(id) ON DELETE CASCADE,
      may_bill boolean NOT NULL DEFAULT true,
      hourly_rate numeric(10,2) CHECK (hourly_rate IS NULL OR hourly_rate >= 0),
      all_projects boolean NOT NULL DEFAULT true,
      updated_at timestamptz NOT NULL DEFAULT now(),
      updated_by uuid REFERENCES pm.team_members(id) ON DELETE SET NULL
    );

    -- Who keeps billing. Run this SELECT read-only first to see the list.
    -- An agent keeps billing every project, at each project's rate, when it
    -- has any live client-work (not internal) time entry started in the last
    -- 180 days, whatever its rate (retainer and fixed-price work count), or
    -- a pay rate above zero. Every other agent gets no row: billing off.
    WITH agents_that_keep_billing AS (
      SELECT m.id AS agent_id
      FROM pm.team_members m
      WHERE m.role = 'agent'
        AND (
          EXISTS (
            SELECT 1 FROM pm.project_time_entries e
            WHERE e.member_id = m.id
              AND e.deleted_at IS NULL
              AND e.work_type <> 'internal'
              AND e.start_time >= now() - interval '180 days'
          )
          OR EXISTS (
            SELECT 1 FROM pm.team_member_hourly_rates r
            WHERE r.member_id = m.id AND r.hourly_rate > 0
          )
        )
    )
    INSERT INTO pm.agent_billing_settings (agent_id, may_bill, all_projects)
    SELECT agent_id, true, true FROM agents_that_keep_billing
    ON CONFLICT (agent_id) DO NOTHING;
  END IF;
END;
$$;

COMMENT ON TABLE pm.agent_billing_settings IS
  'How an agent''s time is billed: may_bill, its own hourly_rate (null: the project''s rate) and all_projects (false: only pm.agent_billing_projects). No row: it does not bill (its time is internal). Server only.';

CREATE TABLE IF NOT EXISTS pm.agent_billing_projects (
  agent_id uuid NOT NULL REFERENCES pm.team_members(id) ON DELETE CASCADE,
  project_id uuid NOT NULL REFERENCES pm.projects(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (agent_id, project_id)
);

COMMENT ON TABLE pm.agent_billing_projects IS
  'The projects an agent bills when its settings say all_projects false. Server only.';

ALTER TABLE pm.agent_billing_settings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON pm.agent_billing_settings FROM PUBLIC, anon, authenticated;
GRANT ALL ON pm.agent_billing_settings TO service_role;
ALTER TABLE pm.agent_billing_projects ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON pm.agent_billing_projects FROM PUBLIC, anon, authenticated;
GRANT ALL ON pm.agent_billing_projects TO service_role;

-- An agent's time is client work only where it may bill: a new entry, or an
-- entry changed to client work, of an agent that may not bill there (no
-- settings row, may_bill off, or a project it does not bill) is internal.
-- Its own rate is the rate snapshot of a new entry, or of one moved to
-- another member or project; any other edit (its times, its kind) keeps the
-- stored rate.
CREATE OR REPLACE FUNCTION pm.apply_agent_billing_settings()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pm
AS $$
DECLARE
  v_settings pm.agent_billing_settings%ROWTYPE;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pm.team_members m WHERE m.id = NEW.member_id AND m.role = 'agent') THEN
    RETURN NEW;
  END IF;
  SELECT s.* INTO v_settings FROM pm.agent_billing_settings s WHERE s.agent_id = NEW.member_id;
  IF NEW.work_type = 'client'
    AND (TG_OP = 'INSERT' OR OLD.work_type IS DISTINCT FROM 'client' OR NEW.member_id IS DISTINCT FROM OLD.member_id OR NEW.project_id IS DISTINCT FROM OLD.project_id)
    AND (
      v_settings.agent_id IS NULL
      OR NOT v_settings.may_bill
      OR (NOT v_settings.all_projects AND NOT EXISTS (
        SELECT 1 FROM pm.agent_billing_projects p WHERE p.agent_id = NEW.member_id AND p.project_id = NEW.project_id))
    ) THEN
    NEW.work_type := 'internal';
  END IF;
  IF v_settings.agent_id IS NULL THEN
    RETURN NEW;
  END IF;
  IF v_settings.hourly_rate IS NOT NULL AND (
    TG_OP = 'INSERT'
    OR NEW.member_id IS DISTINCT FROM OLD.member_id
    OR NEW.project_id IS DISTINCT FROM OLD.project_id
  ) THEN
    NEW.hourly_rate := v_settings.hourly_rate;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION pm.apply_agent_billing_settings() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION pm.apply_agent_billing_settings() TO service_role;

DROP TRIGGER IF EXISTS apply_agent_billing_settings ON pm.project_time_entries;
CREATE TRIGGER apply_agent_billing_settings
  BEFORE INSERT OR UPDATE OF member_id, project_id, work_type ON pm.project_time_entries
  FOR EACH ROW EXECUTE FUNCTION pm.apply_agent_billing_settings();

-- ---------------------------------------------------------------------------
-- Work by task on invoices
-- ---------------------------------------------------------------------------
-- Added without a default, so every invoice made before this update is
-- null (off, as before); the default then turns it on for new ones only.
ALTER TABLE pm.project_invoices
  ADD COLUMN IF NOT EXISTS show_task_lines boolean;
ALTER TABLE pm.project_invoices
  ALTER COLUMN show_task_lines SET DEFAULT true;

COMMENT ON COLUMN pm.project_invoices.show_task_lines IS
  'Whether the invoice shows its hourly work one line per task ("Work by task") unless the project''s invoice options say otherwise. Null on invoices made before it existed: off, so they look as they did.';
