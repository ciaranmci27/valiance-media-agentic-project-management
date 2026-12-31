-- Keys that are replaced safely, and alerts when an agent stops getting work done.
--
-- 1. pm.api_key_secrets: a key's other secrets. A replacement waits here until
--    it is first used, so the secret in use now keeps working however long that
--    takes; then the old one is kept until nothing uses it. The key itself (its
--    id, name, access, pause and lineage) never changes hands.
-- 2. pm.api_keys_guard(): a key's secret may change only to the replacement
--    already waiting for that key.
-- 3. An agent turned away with a key that ended tells its people once
--    (watchdog mark key_refused), and so does a job that failed outside the AI
--    server (run_failed).
-- 4. An agent may check in as rarely as every 31 days. A long interval no
--    longer waits two whole beats before it reads as offline.
--
-- Additive and safe to run twice. The previous release looks keys up by
-- api_keys.key_hash alone: it knows no waiting secret, and a key whose
-- replacement was used already carries the new one there.
SET LOCAL lock_timeout = '5s';

-- ---------------------------------------------------------------------------
-- 1. A key's other secrets (server only)
-- ---------------------------------------------------------------------------
-- waiting: the replacement, not used yet. At most one per key; expires_at is
--   what the key's own expiry becomes once it is used.
-- old: a secret that was replaced. It works until nothing used it for 8 days,
--   at most 30 days after it was replaced, never past its own expiry or the
--   key's. ended_at is set when someone stops it sooner. Kept afterwards, so a
--   host still using it is recognised.
CREATE TABLE IF NOT EXISTS pm.api_key_secrets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  key_id uuid NOT NULL REFERENCES pm.api_keys(id) ON DELETE CASCADE,
  state text NOT NULL,
  secret_hash text NOT NULL,
  secret_prefix text NOT NULL,
  expires_at timestamptz,
  created_by uuid REFERENCES pm.team_members(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  replaced_at timestamptz,
  last_used_at timestamptz,
  ended_at timestamptz,
  CONSTRAINT api_key_secrets_state_check CHECK (state IN ('waiting', 'old')),
  CONSTRAINT api_key_secrets_old_when_replaced CHECK ((state = 'old') = (replaced_at IS NOT NULL))
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_api_key_secrets_hash ON pm.api_key_secrets (secret_hash);
CREATE UNIQUE INDEX IF NOT EXISTS idx_api_key_secrets_waiting ON pm.api_key_secrets (key_id) WHERE state = 'waiting';
CREATE INDEX IF NOT EXISTS idx_api_key_secrets_key ON pm.api_key_secrets (key_id);

COMMENT ON TABLE pm.api_key_secrets IS
  'A key''s other secrets: the replacement waiting to be used, and replaced ones that still work until nothing uses them. Hashes only. Server only.';

ALTER TABLE pm.api_key_secrets ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON pm.api_key_secrets FROM PUBLIC, anon, authenticated;
GRANT ALL ON pm.api_key_secrets TO service_role;

-- When a replaced secret stops working: never after the key itself, whether
-- that ends on its own date or with a rotation's overlap.
CREATE OR REPLACE FUNCTION pm.api_key_secret_ends_at(p_secret pm.api_key_secrets)
RETURNS timestamptz
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT least(
    p_secret.ended_at,
    p_secret.expires_at,
    p_secret.replaced_at + interval '30 days',
    greatest(p_secret.replaced_at, p_secret.last_used_at) + interval '8 days',
    (SELECT k.expires_at FROM pm.api_keys k WHERE k.id = p_secret.key_id)
  )
$$;

REVOKE ALL ON FUNCTION pm.api_key_secret_ends_at(pm.api_key_secrets) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION pm.api_key_secret_ends_at(pm.api_key_secrets) TO service_role;

-- A revoke is final, and a key never moves to another member. Its secret
-- changes only to the replacement waiting for it (pm.api_key_secrets).
CREATE OR REPLACE FUNCTION pm.api_keys_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF OLD.revoked_at IS NOT NULL AND NEW.revoked_at IS DISTINCT FROM OLD.revoked_at THEN
    RAISE EXCEPTION 'API key % is revoked; a revoke cannot be changed', OLD.id
      USING ERRCODE = '42501';
  END IF;
  IF NEW.created_at IS DISTINCT FROM OLD.created_at
    OR ((NEW.key_hash IS DISTINCT FROM OLD.key_hash OR NEW.key_prefix IS DISTINCT FROM OLD.key_prefix)
      AND (OLD.revoked_at IS NOT NULL OR NOT EXISTS (
        SELECT 1 FROM pm.api_key_secrets s
        WHERE s.key_id = OLD.id AND s.state = 'waiting' AND s.secret_hash = NEW.key_hash AND s.secret_prefix = NEW.key_prefix
      ))) THEN
    RAISE EXCEPTION 'API key % secret and creation time cannot change', OLD.id
      USING ERRCODE = '42501';
  END IF;
  IF (NEW.team_member_id IS DISTINCT FROM OLD.team_member_id AND NEW.team_member_id IS NOT NULL)
    OR (NEW.created_by IS DISTINCT FROM OLD.created_by AND NEW.created_by IS NOT NULL) THEN
    RAISE EXCEPTION 'API key % cannot move to another member', OLD.id
      USING ERRCODE = '42501';
  END IF;
  IF NEW.created_by_key_id IS DISTINCT FROM OLD.created_by_key_id
    OR NEW.rotated_from IS DISTINCT FROM OLD.rotated_from THEN
    RAISE EXCEPTION 'API key % lineage cannot change', OLD.id
      USING ERRCODE = '42501';
  END IF;
  IF (OLD.permissions = 'connection' OR NEW.permissions = 'connection')
    AND (NEW.permissions IS DISTINCT FROM OLD.permissions OR NEW.scopes IS DISTINCT FROM OLD.scopes) THEN
    RAISE EXCEPTION 'API key % belongs to a connected app: its access cannot change', OLD.id
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION pm.api_keys_guard() FROM PUBLIC, anon, authenticated;

-- Puts the waiting secret in the key's place; the one it held becomes old.
-- The caller holds the key's row lock.
CREATE OR REPLACE FUNCTION pm.promote_api_key_secret(p_key_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_key pm.api_keys;
  v_next pm.api_key_secrets;
BEGIN
  SELECT * INTO v_key FROM pm.api_keys WHERE id = p_key_id FOR UPDATE;
  SELECT * INTO v_next FROM pm.api_key_secrets WHERE key_id = p_key_id AND state = 'waiting' FOR UPDATE;
  IF v_key.id IS NULL OR v_next.id IS NULL THEN
    RETURN;
  END IF;
  UPDATE pm.api_keys SET key_hash = v_next.secret_hash, key_prefix = v_next.secret_prefix,
    -- A key that was also rotated keeps the end its overlap gave it.
    expires_at = CASE WHEN EXISTS (SELECT 1 FROM pm.api_keys s WHERE s.rotated_from = p_key_id) THEN v_key.expires_at ELSE v_next.expires_at END
  WHERE id = p_key_id;
  DELETE FROM pm.api_key_secrets WHERE id = v_next.id;
  INSERT INTO pm.api_key_secrets (key_id, state, secret_hash, secret_prefix, expires_at, created_by, created_at, replaced_at, last_used_at)
  VALUES (p_key_id, 'old', v_key.key_hash, v_key.key_prefix, v_key.expires_at, v_key.created_by, v_key.created_at, now(), v_key.last_used_at);
END;
$$;

REVOKE ALL ON FUNCTION pm.promote_api_key_secret(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- Settles a replacement. keep new: every earlier secret stops at once, and
-- the waiting one takes the key's place. keep old: the waiting one is dropped.
-- Answers whether anything changed.
CREATE OR REPLACE FUNCTION pm.finish_api_key_replace(p_key_id uuid, p_keep text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_count integer;
BEGIN
  IF p_keep NOT IN ('new', 'old') OR p_keep IS NULL THEN
    RAISE EXCEPTION 'Keep the new secret or the old one' USING ERRCODE = '22023';
  END IF;
  PERFORM 1 FROM pm.api_keys WHERE id = p_key_id FOR UPDATE;
  IF p_keep = 'old' THEN
    DELETE FROM pm.api_key_secrets WHERE key_id = p_key_id AND state = 'waiting';
    RETURN FOUND;
  END IF;
  PERFORM pm.promote_api_key_secret(p_key_id);
  UPDATE pm.api_key_secrets s SET ended_at = now()
  WHERE s.key_id = p_key_id AND s.state = 'old' AND pm.api_key_secret_ends_at(s) > now();
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count > 0;
END;
$$;

REVOKE ALL ON FUNCTION pm.finish_api_key_replace(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION pm.finish_api_key_replace(uuid, text) TO service_role;

-- Makes a replacement. The secret in use keeps working until this one is
-- first used; p_stop_old_now stops every earlier one at once (it leaked).
-- Making another replaces one still waiting.
CREATE OR REPLACE FUNCTION pm.start_api_key_replace(
  p_key_id uuid, p_secret_prefix text, p_secret_hash text, p_created_by uuid, p_expires_at timestamptz, p_stop_old_now boolean DEFAULT false
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_key pm.api_keys;
BEGIN
  SELECT * INTO v_key FROM pm.api_keys WHERE id = p_key_id FOR UPDATE;
  IF v_key.id IS NULL THEN
    RAISE EXCEPTION 'API key % does not exist', p_key_id USING ERRCODE = 'P0002';
  END IF;
  IF v_key.permissions = 'connection' OR v_key.ai_server THEN
    RAISE EXCEPTION 'API key % cannot be replaced here', p_key_id USING ERRCODE = '55000';
  END IF;
  -- Its place is not taken while paused: the new secret would be refused too.
  IF v_key.paused_at IS NOT NULL THEN
    RAISE EXCEPTION 'API key % is paused', p_key_id USING ERRCODE = '55000', HINT = 'key_paused';
  END IF;
  IF v_key.revoked_at IS NOT NULL OR v_key.disabled_at IS NOT NULL OR (v_key.expires_at IS NOT NULL AND v_key.expires_at <= now())
    OR EXISTS (SELECT 1 FROM pm.api_keys s WHERE s.rotated_from = p_key_id) THEN
    RAISE EXCEPTION 'API key % cannot be replaced: it ended or was already rotated', p_key_id USING ERRCODE = '55000';
  END IF;
  DELETE FROM pm.api_key_secrets WHERE key_id = p_key_id AND state = 'waiting';
  INSERT INTO pm.api_key_secrets (key_id, state, secret_hash, secret_prefix, expires_at, created_by)
  VALUES (p_key_id, 'waiting', p_secret_hash, p_secret_prefix, p_expires_at, p_created_by);
  IF p_stop_old_now THEN
    PERFORM pm.finish_api_key_replace(p_key_id, 'new');
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION pm.start_api_key_replace(uuid, text, text, uuid, timestamptz, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION pm.start_api_key_replace(uuid, text, text, uuid, timestamptz, boolean) TO service_role;

-- A request whose secret is no live key's own: whose key it is and when that
-- secret ends (null: it does not). A waiting secret takes the key's place
-- here, on its first use. Nothing for a secret nobody knows or a revoked key.
CREATE OR REPLACE FUNCTION pm.resolve_api_key_secret(p_secret_hash text)
RETURNS TABLE (key_id uuid, ends_at timestamptz)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_id uuid;
  v_key pm.api_keys;
  v_secret pm.api_key_secrets;
BEGIN
  SELECT * INTO v_secret FROM pm.api_key_secrets s WHERE s.secret_hash = p_secret_hash;
  v_id := v_secret.key_id;
  IF v_id IS NULL THEN
    -- Another request may have put it in place since the caller looked.
    RETURN QUERY SELECT k.id, k.expires_at FROM pm.api_keys k WHERE k.key_hash = p_secret_hash AND k.revoked_at IS NULL;
    RETURN;
  END IF;
  -- A replaced secret stays one, so it needs no lock. Its use is noted at most once a minute.
  IF v_secret.state = 'old' THEN
    SELECT * INTO v_key FROM pm.api_keys k WHERE k.id = v_id;
    IF v_key.id IS NULL OR v_key.revoked_at IS NOT NULL THEN
      RETURN;
    END IF;
    IF pm.api_key_secret_ends_at(v_secret) > now() AND v_key.paused_at IS NULL AND v_key.disabled_at IS NULL
      AND (v_secret.last_used_at IS NULL OR v_secret.last_used_at < now() - interval '1 minute') THEN
      UPDATE pm.api_key_secrets s SET last_used_at = now() WHERE s.id = v_secret.id;
      v_secret.last_used_at := now();
    END IF;
    RETURN QUERY SELECT v_key.id, pm.api_key_secret_ends_at(v_secret);
    RETURN;
  END IF;
  -- The key first, then its secrets: every writer locks in this order.
  SELECT * INTO v_key FROM pm.api_keys k WHERE k.id = v_id FOR UPDATE;
  IF v_key.id IS NULL OR v_key.revoked_at IS NOT NULL THEN
    RETURN;
  END IF;
  -- Another request put it in place while this one waited for the lock.
  IF v_key.key_hash = p_secret_hash THEN
    RETURN QUERY SELECT v_key.id, v_key.expires_at;
    RETURN;
  END IF;
  SELECT * INTO v_secret FROM pm.api_key_secrets s WHERE s.secret_hash = p_secret_hash AND s.key_id = v_id FOR UPDATE;
  -- Gone, or no longer waiting: it was cancelled or replaced meanwhile.
  IF v_secret.id IS NULL OR v_secret.state <> 'waiting' THEN
    RETURN;
  END IF;
  -- Refused for another reason (paused, switched off, run out): it keeps waiting.
  IF v_key.paused_at IS NULL AND v_key.disabled_at IS NULL AND (v_secret.expires_at IS NULL OR v_secret.expires_at > now()) THEN
    PERFORM pm.promote_api_key_secret(v_id);
    SELECT * INTO v_key FROM pm.api_keys k WHERE k.id = v_id;
    RETURN QUERY SELECT v_key.id, v_key.expires_at;
  ELSE
    RETURN QUERY SELECT v_key.id, v_secret.expires_at;
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION pm.resolve_api_key_secret(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION pm.resolve_api_key_secret(text) TO service_role;

-- What people see of keys being replaced: the one waiting, and the newest
-- replaced one that still works. Never a hash.
CREATE OR REPLACE FUNCTION pm.api_key_replacements(p_key_ids uuid[])
RETURNS TABLE (key_id uuid, waiting_prefix text, waiting_since timestamptz, old_prefix text, old_last_used_at timestamptz, old_ends_at timestamptz)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT k.id, w.secret_prefix, w.created_at, o.secret_prefix, o.last_used_at, o.ends_at
  FROM pm.api_keys k
  LEFT JOIN pm.api_key_secrets w ON w.key_id = k.id AND w.state = 'waiting'
  LEFT JOIN LATERAL (
    SELECT s.secret_prefix, s.last_used_at, pm.api_key_secret_ends_at(s) AS ends_at
    FROM pm.api_key_secrets s
    WHERE s.key_id = k.id AND s.state = 'old' AND pm.api_key_secret_ends_at(s) > now()
    ORDER BY s.replaced_at DESC
    LIMIT 1
  ) o ON true
  WHERE k.id = ANY (p_key_ids) AND k.revoked_at IS NULL AND (w.id IS NOT NULL OR o.ends_at IS NOT NULL)
$$;

REVOKE ALL ON FUNCTION pm.api_key_replacements(uuid[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION pm.api_key_replacements(uuid[]) TO service_role;

-- ---------------------------------------------------------------------------
-- 2. An agent turned away with a key that ended
-- ---------------------------------------------------------------------------
ALTER TABLE pm.watchdog_marks DROP CONSTRAINT IF EXISTS watchdog_marks_kind_check;
ALTER TABLE pm.watchdog_marks
  ADD CONSTRAINT watchdog_marks_kind_check CHECK (kind IN ('agent_offline', 'question_expired', 'webhook_failing', 'ai_server_down', 'key_refused', 'run_failed'));

COMMENT ON TABLE pm.watchdog_marks IS
  'What the checks already did, so each change is made and told once: agents offline, expired questions told, failing webhook endpoints, AI server keys whose runtime stopped responding (ai_server_down, subject_id the key), agents turned away with a key that ended (key_refused) and agents whose jobs fail (run_failed). Server only.';

-- A request came with a secret that no longer works. When it is an agent's
-- and nothing else of that agent's got in for 8 days, its people hear once
-- and the mark stays until a key of its works again. Answers whether it told.
CREATE OR REPLACE FUNCTION pm.note_refused_api_key(p_secret_hash text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pm
AS $$
DECLARE
  v_key pm.api_keys;
  v_agent pm.team_members;
  v_prefix text;
  v_reason text;
  v_counted timestamptz;
  v_people uuid[];
  v_person uuid;
  v_message text;
BEGIN
  SELECT * INTO v_key FROM pm.api_keys WHERE key_hash = p_secret_hash;
  IF v_key.id IS NOT NULL THEN
    v_prefix := v_key.key_prefix;
    v_reason := CASE
      WHEN v_key.revoked_at IS NOT NULL THEN 'revoked'
      WHEN v_key.expires_at <= now() THEN 'expired'
    END;
    -- Its new secret exists already: that is what has to be put in place.
    IF v_reason IS NOT NULL AND (EXISTS (SELECT 1 FROM pm.api_keys s WHERE s.rotated_from = v_key.id AND s.revoked_at IS NULL)
      OR (v_key.revoked_at IS NULL AND EXISTS (SELECT 1 FROM pm.api_key_secrets s WHERE s.key_id = v_key.id AND s.state = 'waiting' AND (s.expires_at IS NULL OR s.expires_at > now())))) THEN
      v_reason := 'replaced';
    END IF;
  ELSE
    SELECT k.* INTO v_key FROM pm.api_key_secrets s JOIN pm.api_keys k ON k.id = s.key_id WHERE s.secret_hash = p_secret_hash;
    SELECT s.secret_prefix, CASE
        WHEN v_key.revoked_at IS NOT NULL THEN 'revoked'
        WHEN s.state = 'waiting' AND s.expires_at <= now() THEN 'expired'
        WHEN s.state = 'old' AND pm.api_key_secret_ends_at(s) <= now() THEN 'replaced'
      END
    INTO v_prefix, v_reason FROM pm.api_key_secrets s WHERE s.secret_hash = p_secret_hash;
  END IF;
  IF v_key.id IS NULL OR v_reason IS NULL OR NOT pm.module_enabled('agents') THEN
    RETURN false;
  END IF;
  SELECT * INTO v_agent FROM pm.team_members m
  WHERE m.id = v_key.team_member_id AND m.role = 'agent' AND coalesce(m.status, 'active') = 'active'
    AND m.retired_at IS NULL AND m.agent_paused_at IS NULL AND m.delegate_paused_at IS NULL;
  IF v_agent.id IS NULL OR EXISTS (SELECT 1 FROM pm.business_settings b WHERE b.agents_paused_at IS NOT NULL OR b.api_enabled IS FALSE) THEN
    RETURN false;
  END IF;
  -- The agent gets in another way: an old copy somewhere is nobody's news. A
  -- use from before an old secret was stopped was that secret's own.
  SELECT max(k.last_used_at) INTO v_counted
  FROM pm.api_keys k
  WHERE k.team_member_id = v_agent.id AND k.revoked_at IS NULL AND k.disabled_at IS NULL
    AND (k.expires_at IS NULL OR k.expires_at > now())
    AND k.last_used_at > now() - interval '8 days'
    AND NOT EXISTS (
      SELECT 1 FROM pm.api_key_secrets s
      WHERE s.key_id = k.id AND s.state = 'old' AND s.ended_at >= k.last_used_at - interval '10 seconds'
    );
  IF v_counted IS NOT NULL THEN
    DELETE FROM pm.watchdog_marks WHERE kind = 'key_refused' AND subject_id = v_agent.id;
    RETURN false;
  END IF;
  -- It worked again since the last time this was told: this is a new problem.
  DELETE FROM pm.watchdog_marks w
  WHERE w.kind = 'key_refused' AND w.subject_id = v_agent.id
    AND w.since < (SELECT max(k.last_used_at) FROM pm.api_keys k WHERE k.team_member_id = v_agent.id);
  INSERT INTO pm.watchdog_marks (kind, subject_id, detail, notified_at)
  VALUES ('key_refused', v_agent.id, jsonb_build_object('key_id', v_key.id, 'prefix', v_prefix, 'reason', v_reason), now())
  ON CONFLICT (kind, subject_id) DO NOTHING;
  IF NOT FOUND THEN
    UPDATE pm.watchdog_marks SET updated_at = now(), detail = jsonb_build_object('key_id', v_key.id, 'prefix', v_prefix, 'reason', v_reason)
    WHERE kind = 'key_refused' AND subject_id = v_agent.id AND updated_at < now() - interval '1 minute';
    RETURN false;
  END IF;
  v_message := CASE v_reason
    WHEN 'expired' THEN 'Its key expired. Make a new one and put it where ' || v_agent.name || ' runs.'
    WHEN 'revoked' THEN 'Its key was revoked. Make a new one and put it where ' || v_agent.name || ' runs.'
    ELSE 'It still uses its old key. Put the new one where ' || v_agent.name || ' runs.'
  END;
  v_people := pm.agent_people_to_tell(v_agent.id);
  FOREACH v_person IN ARRAY v_people LOOP
    PERFORM pm.upsert_notification(v_person, v_agent.name || ' can''t connect', v_message, '/agent/' || v_agent.id, 'member', v_agent.id::text, 'agent_offline');
  END LOOP;
  RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION pm.note_refused_api_key(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION pm.note_refused_api_key(text) TO service_role;

-- ---------------------------------------------------------------------------
-- 3. Jobs that fail outside the AI server
-- ---------------------------------------------------------------------------
-- An agent that keeps its own schedule reports each job as a run. Its people
-- hear once when a job fails or stops without finishing: the first time when
-- the job before it was over 6 hours earlier (the next try is far off), else
-- the third in a row. One that works settles it. The AI server's own agents
-- are told about from their turns (lib/api/agent-trouble.ts).
CREATE OR REPLACE FUNCTION pm.tell_of_failed_runs()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pm
AS $$
DECLARE
  r record;
  v_streak integer;
  v_first timestamptz;
  v_since timestamptz;
  v_before timestamptz;
  v_person uuid;
  v_what text;
  v_told integer := 0;
BEGIN
  IF NOT pm.module_enabled('agents') OR NOT pg_try_advisory_xact_lock(hashtext('pm.tell_of_failed_runs')) THEN
    RETURN 0;
  END IF;

  -- Worked again, or gone.
  DELETE FROM pm.watchdog_marks w
  WHERE w.kind = 'run_failed'
    AND (NOT EXISTS (SELECT 1 FROM pm.team_members a WHERE a.id = w.subject_id AND a.role = 'agent' AND a.retired_at IS NULL AND NOT a.runtime_hosted)
      OR EXISTS (SELECT 1 FROM pm.agent_runs x WHERE x.agent_id = w.subject_id AND x.status = 'succeeded' AND x.finished_at > w.since));

  FOR r IN
    SELECT DISTINCT ON (x.agent_id) x.agent_id, x.status, x.title, x.summary, x.started_at, x.finished_at, a.name
    FROM pm.agent_runs x
    JOIN pm.team_members a ON a.id = x.agent_id
    WHERE x.finished_at > now() - interval '1 day' AND x.status IN ('succeeded', 'failed', 'timed_out')
      AND a.role = 'agent' AND a.delegate_of IS NULL AND NOT a.runtime_hosted
      AND coalesce(a.status, 'active') = 'active' AND a.retired_at IS NULL AND a.agent_paused_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM pm.watchdog_marks w WHERE w.kind = 'run_failed' AND w.subject_id = a.id)
    ORDER BY x.agent_id, x.finished_at DESC, x.started_at DESC
  LOOP
    CONTINUE WHEN r.status = 'succeeded';
    -- Every failure since it last worked, and the job right before the first.
    SELECT max(x.finished_at) INTO v_before FROM pm.agent_runs x WHERE x.agent_id = r.agent_id AND x.status = 'succeeded';
    SELECT count(*), min(x.started_at), min(x.finished_at) INTO v_streak, v_first, v_since FROM pm.agent_runs x
    WHERE x.agent_id = r.agent_id AND x.status IN ('failed', 'timed_out') AND x.finished_at > coalesce(v_before, '-infinity'::timestamptz);
    CONTINUE WHEN v_streak < 3 AND v_before IS NOT NULL AND v_first < v_before + interval '6 hours';

    INSERT INTO pm.watchdog_marks (kind, subject_id, since, failures, detail, notified_at)
    VALUES ('run_failed', r.agent_id, v_since, v_streak, jsonb_build_object('title', r.title, 'summary', left(r.summary, 200), 'status', r.status), now());
    v_what := coalesce(nullif(btrim(r.title), ''), 'Its job');
    FOREACH v_person IN ARRAY pm.agent_people_to_tell(r.agent_id) LOOP
      PERFORM pm.upsert_notification(v_person,
        r.name || CASE WHEN v_streak = 1 THEN '''s last job failed' ELSE '''s last ' || v_streak || ' jobs failed' END,
        left(CASE
          WHEN r.status = 'timed_out' THEN v_what || ' stopped without finishing.'
          WHEN nullif(btrim(r.summary), '') IS NOT NULL THEN v_what || ': ' || r.summary
          ELSE v_what || ' gave no reason.'
        END, 500),
        '/agent/' || r.agent_id, 'member', r.agent_id::text);
    END LOOP;
    v_told := v_told + 1;
  END LOOP;
  RETURN v_told;
END;
$$;

REVOKE ALL ON FUNCTION pm.tell_of_failed_runs() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION pm.tell_of_failed_runs() TO service_role;

-- Supabase only: skipped where pg_cron is unavailable (PGlite). Re-running
-- cron.schedule updates the job in place.
DO $do$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_available_extensions WHERE name = 'pg_cron') THEN
    CREATE EXTENSION IF NOT EXISTS pg_cron;
    PERFORM cron.schedule('pm-agent-failed-runs', '2-59/5 * * * *', $job$SELECT pm.tell_of_failed_runs();$job$);
  ELSE
    RAISE NOTICE 'pg_cron is unavailable here; run SELECT pm.tell_of_failed_runs() every 5 minutes';
  END IF;
END;
$do$;

-- ---------------------------------------------------------------------------
-- 4. Agents that check in rarely
-- ---------------------------------------------------------------------------
ALTER TABLE pm.agent_health DROP CONSTRAINT IF EXISTS agent_health_expected_interval_range;
ALTER TABLE pm.agent_health
  ADD CONSTRAINT agent_health_expected_interval_range CHECK (expected_interval_seconds BETWEEN 30 AND 2678400);
ALTER TABLE pm.agent_instances DROP CONSTRAINT IF EXISTS agent_instances_shape;
ALTER TABLE pm.agent_instances
  ADD CONSTRAINT agent_instances_shape CHECK (
    instance_id ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}$'
    AND (status_note IS NULL OR length(status_note) <= 280)
    AND expected_interval_seconds BETWEEN 30 AND 2678400
  );
COMMENT ON COLUMN pm.agent_health.expected_interval_seconds IS
  'How often this agent promises a beat (30 seconds to 31 days). Readers call the row stale by pm.heartbeat_stale_after_seconds.';

-- Seconds without a report before an agent reads as offline: two missed beats
-- plus a minute, but never more than 6 hours past the beat it missed
-- (heartbeatStaleAfterSeconds).
CREATE OR REPLACE FUNCTION pm.heartbeat_stale_after_seconds(p_interval_seconds integer)
RETURNS integer
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  SELECT CASE WHEN p_interval_seconds > 0 THEN p_interval_seconds + least(p_interval_seconds, 21600) ELSE 120 END + 60
$$;

REVOKE ALL ON FUNCTION pm.heartbeat_stale_after_seconds(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION pm.heartbeat_stale_after_seconds(integer) TO service_role;
