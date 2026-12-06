-- AI server backups and the AI server down alert.
--
-- 1. Bucket pm-ai-server-backups: private, 50 MB a file, written only by the
--    server. The AI server uploads its encrypted backup to a signed upload
--    link at {backup_id}.pmrb and downloads it through a signed link. No
--    storage.objects policies on purpose: nobody reads or writes it with
--    their own session.
-- 2. pm.ai_server_backups: one row per backup the AI server uploads
--    (uploading, then ready once its object is checked). Backups belong to
--    the workspace, not to a key: replacing the AI server key keeps them.
--    Server only.
-- 3. pm.ai_server_heartbeats.backups_enabled: whether the runtime says its
--    backups are on (BACKUP_PASSPHRASE set); null when it does not say.
-- 4. pm.watchdog_marks gains kind ai_server_down: an AI server key whose
--    runtime stopped sending heartbeats (subject_id is the key's id).
-- 5. pm.ai_server_watch(), every 2 minutes from pg_cron pm-ai-server-watch:
--    an AI server key whose accepted runtime has not beaten for more than 10
--    minutes is down, and every active Owner and every person who manages
--    agents hears once per outage. Back (a beat in the last 3 minutes) tells
--    them once more, only if the outage was told. Pure SQL; nothing runs
--    while the AI agents module is off.
-- 6. pm.notification_category and the notice entity types know ai_server
--    (its notices are agent notices: agent_offline, agent_back).
--
-- Additive and safe to run twice. The previous release's code never reads
-- the bucket, the table, the column or the new mark, and its watchdog
-- touches only its own kinds of mark.

-- ---------------------------------------------------------------------------
-- 1. The bucket
-- ---------------------------------------------------------------------------
-- Server only: no storage.objects policies, on purpose.
INSERT INTO storage.buckets (id, name, public, file_size_limit)
VALUES ('pm-ai-server-backups', 'pm-ai-server-backups', false, 52428800)
ON CONFLICT (id) DO NOTHING;

-- ---------------------------------------------------------------------------
-- 2. The backups
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS pm.ai_server_backups (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  api_key_id uuid REFERENCES pm.api_keys(id) ON DELETE SET NULL,
  instance_id text,
  path text NOT NULL UNIQUE,
  size_bytes bigint NOT NULL CHECK (size_bytes BETWEEN 0 AND 52428800),
  format smallint NOT NULL DEFAULT 1,
  runtime_version text,
  status text NOT NULL DEFAULT 'uploading' CHECK (status IN ('uploading', 'ready')),
  created_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz
);

COMMENT ON TABLE pm.ai_server_backups IS
  'Encrypted backups of the AI server''s state, stored in the pm-ai-server-backups bucket. The app never holds the passphrase. Kept: the newest of each of the 7 latest days and 4 latest weeks. Server only.';
COMMENT ON COLUMN pm.ai_server_backups.id IS
  'The backup''s id, as the runtime names it (runtime restore <id>).';
COMMENT ON COLUMN pm.ai_server_backups.api_key_id IS
  'The AI server key that uploaded it; null once that key is deleted (the backup stays the workspace''s).';
COMMENT ON COLUMN pm.ai_server_backups.instance_id IS
  'The runtime that uploaded it (X-Runtime-Instance).';
COMMENT ON COLUMN pm.ai_server_backups.path IS
  'The object in the pm-ai-server-backups bucket: {id}.pmrb.';
COMMENT ON COLUMN pm.ai_server_backups.size_bytes IS
  'The encrypted file''s size, said when the upload starts and checked against the object when it completes. At most 50 MB.';
COMMENT ON COLUMN pm.ai_server_backups.format IS
  'The backup file format the runtime wrote (1: PMRB1).';
COMMENT ON COLUMN pm.ai_server_backups.runtime_version IS
  'The runtime version that made it.';
COMMENT ON COLUMN pm.ai_server_backups.status IS
  'uploading until its object is checked, then ready. An upload never completed is removed after 6 hours.';
COMMENT ON COLUMN pm.ai_server_backups.created_at IS
  'When the upload started.';
COMMENT ON COLUMN pm.ai_server_backups.completed_at IS
  'When it was checked and became ready.';

CREATE INDEX IF NOT EXISTS idx_ai_server_backups_ready
  ON pm.ai_server_backups (completed_at DESC) WHERE status = 'ready';

ALTER TABLE pm.ai_server_backups ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON pm.ai_server_backups FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON pm.ai_server_backups TO service_role;

-- ---------------------------------------------------------------------------
-- 3. Whether the runtime's backups are on
-- ---------------------------------------------------------------------------
ALTER TABLE pm.ai_server_heartbeats ADD COLUMN IF NOT EXISTS backups_enabled boolean;

COMMENT ON COLUMN pm.ai_server_heartbeats.backups_enabled IS
  'Whether the runtime said its backups are on (BACKUP_PASSPHRASE set) in its last heartbeat; null when it does not say.';

-- ---------------------------------------------------------------------------
-- 4. The mark for an AI server that stopped responding
-- ---------------------------------------------------------------------------
ALTER TABLE pm.watchdog_marks DROP CONSTRAINT IF EXISTS watchdog_marks_kind_check;
ALTER TABLE pm.watchdog_marks
  ADD CONSTRAINT watchdog_marks_kind_check CHECK (kind IN ('agent_offline', 'question_expired', 'webhook_failing', 'ai_server_down'));

COMMENT ON TABLE pm.watchdog_marks IS
  'What pm.run_watchdog and pm.ai_server_watch already did, so each change is made and told once: agents offline, expired questions told, failing webhook endpoints, AI server keys whose runtime stopped responding (ai_server_down, subject_id the key). Server only.';

-- Notices about the AI server name it by its key.
ALTER TABLE pm.team_member_notifications
  DROP CONSTRAINT IF EXISTS team_member_notifications_entity_type_check;
ALTER TABLE pm.team_member_notifications
  ADD CONSTRAINT team_member_notifications_entity_type_check
    CHECK (entity_type IN ('task', 'project', 'lead', 'comment', 'member', 'contact', 'suggestion', 'goal', 'question', 'invoice', 'reminder', 'webhook', 'schedule', 'ai_server'));

-- The category of a notice from what it is about: as before, plus an AI
-- server notice is agent_back when it says it is back, else agent_offline.
-- Mirrored by notificationCategoryOf in src/lib/notifications.ts.
CREATE OR REPLACE FUNCTION pm.notification_category(p_entity_type text, p_entity_id text, p_title text)
RETURNS text
LANGUAGE plpgsql
STABLE
SET search_path = pm
AS $$
DECLARE
  v_kind text;
BEGIN
  IF p_entity_type = 'question' AND p_entity_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    SELECT q.kind INTO v_kind FROM pm.questions q WHERE q.id = p_entity_id::uuid;
  END IF;
  RETURN CASE
    WHEN p_entity_type = 'question' AND p_title LIKE '%expired without %' THEN 'question_expired'
    WHEN p_entity_type = 'question' AND v_kind = 'approval' AND p_title LIKE 'Approval request from %' THEN 'approval_requested'
    WHEN p_entity_type = 'question' AND v_kind = 'question' AND p_title LIKE 'Question from %' THEN 'question_asked'
    WHEN p_entity_type = 'question' AND p_title LIKE 'Reply draft ready%' THEN 'reply_draft'
    WHEN p_entity_type = 'project' AND p_title LIKE '%findings are waiting on you' THEN 'findings_nudge'
    WHEN p_entity_type = 'project' AND p_title = 'Retainer draft failed' THEN 'retainer_failed'
    WHEN p_entity_type = 'project' AND p_title LIKE '% ready for review' THEN 'client_comm_review'
    WHEN p_entity_type = 'member' AND p_title LIKE '% stopped responding' THEN 'agent_offline'
    WHEN p_entity_type = 'member' AND p_title LIKE '% is back' THEN 'agent_back'
    WHEN p_entity_type = 'member' AND p_title LIKE '% spent its budget' THEN 'agent_budget'
    WHEN p_entity_type = 'member' AND p_title LIKE '%assistant is %' THEN 'assistant_alert'
    WHEN p_entity_type = 'ai_server' AND p_title LIKE '% is back' THEN 'agent_back'
    WHEN p_entity_type = 'ai_server' THEN 'agent_offline'
    WHEN p_entity_type = 'invoice' THEN 'invoice_drafts'
    WHEN p_entity_type = 'reminder' THEN 'reminder'
    WHEN p_entity_type = 'schedule' THEN 'schedule_paused'
    WHEN p_entity_type = 'webhook' THEN 'webhook_failing'
    WHEN p_entity_type IS NULL THEN 'general'
    ELSE p_entity_type
  END;
END;
$$;

REVOKE ALL ON FUNCTION pm.notification_category(text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION pm.notification_category(text, text, text) TO service_role;

-- ---------------------------------------------------------------------------
-- 5. The watch
-- ---------------------------------------------------------------------------
-- Down: more than 600 seconds since the accepted runtime's last beat (ten
-- missed beats, which rides out a restart or an image pull). Back: a beat
-- in the last 180 seconds (HEARTBEAT_STALE_SECONDS, the card's live check).
-- Watched: the AI server key heard from most recently, of those not revoked
-- and not paused that have sent a heartbeat (a key left behind when the
-- server moved to another is never down); any other key's mark is dropped
-- without a word. Told: every
-- active Owner (linked to AI > Setup) and every other active person who
-- manages agents (linked to AI). An outage first seen more than a day after
-- the last beat is marked without a notice.
CREATE OR REPLACE FUNCTION pm.ai_server_watch()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pm
AS $$
DECLARE
  r record;
  p record;
  v_tell boolean;
  v_told boolean;
  v_down integer := 0;
  v_back integer := 0;
  v_dropped integer := 0;
BEGIN
  -- One watch at a time; one that overlaps the last waits for the next.
  IF NOT pg_try_advisory_xact_lock(hashtext('pm.ai_server_watch')) THEN
    RETURN jsonb_build_object('skipped', true);
  END IF;
  -- While the AI agents module is off nothing runs on the AI server.
  IF NOT pm.module_enabled('agents') THEN
    RETURN jsonb_build_object('skipped', true, 'reason', 'agents_off');
  END IF;

  -- An outage people were told about ends when the server is answering again
  -- on another key (it moved to a new key): the told get "is back" once.
  FOR r IN
    SELECT w.subject_id AS id
    FROM pm.watchdog_marks w
    WHERE w.kind = 'ai_server_down' AND w.notified_at IS NOT NULL
      AND EXISTS (
        SELECT 1 FROM pm.api_keys k3 JOIN pm.ai_server_heartbeats h3 ON h3.api_key_id = k3.id
        WHERE k3.id <> w.subject_id AND k3.ai_server AND k3.revoked_at IS NULL AND k3.paused_at IS NULL
          AND h3.reported_at >= now() - interval '180 seconds'
      )
  LOOP
    FOR p IN
      SELECT m.id, m.role
      FROM pm.team_members m
      WHERE coalesce(m.status, 'active') = 'active'
        AND m.role IS DISTINCT FROM 'agent'
        AND (m.role = 'owner' OR pm.member_has_permission(m.id, 'agents.manage'))
    LOOP
      PERFORM pm.upsert_notification(p.id, 'Your AI server is back', 'It is answering again.',
        CASE WHEN p.role = 'owner' THEN '/ai?tab=setup#ai-server' ELSE '/ai' END,
        'ai_server', r.id::text, 'agent_back');
    END LOOP;
    UPDATE pm.team_member_notifications SET done_at = now()
    WHERE entity_type = 'ai_server' AND entity_id = r.id::text AND category = 'agent_offline'
      AND done_at IS NULL AND cleared_at IS NULL;
    DELETE FROM pm.watchdog_marks WHERE kind = 'ai_server_down' AND subject_id = r.id;
    v_back := v_back + 1;
  END LOOP;

  -- A key no longer watched (revoked, paused, no longer the AI server key,
  -- gone, or left behind by a key heard from since) has nothing to come
  -- back from: its mark goes without a word.
  DELETE FROM pm.watchdog_marks w
  WHERE w.kind = 'ai_server_down'
    AND NOT EXISTS (
      SELECT 1 FROM pm.api_keys k JOIN pm.ai_server_heartbeats h ON h.api_key_id = k.id
      WHERE k.id = w.subject_id AND k.ai_server AND k.revoked_at IS NULL AND k.paused_at IS NULL
        AND NOT EXISTS (
          SELECT 1 FROM pm.api_keys k2 JOIN pm.ai_server_heartbeats h2 ON h2.api_key_id = k2.id
          WHERE k2.id <> k.id AND k2.ai_server AND k2.revoked_at IS NULL AND k2.paused_at IS NULL
            AND h2.reported_at > h.reported_at
        )
    );
  GET DIAGNOSTICS v_dropped = ROW_COUNT;

  -- Newly down.
  FOR r IN
    SELECT k.id, h.reported_at
    FROM pm.api_keys k
    JOIN pm.ai_server_heartbeats h ON h.api_key_id = k.id
    WHERE k.ai_server AND k.revoked_at IS NULL AND k.paused_at IS NULL
      AND h.reported_at < now() - interval '600 seconds'
      AND NOT EXISTS (SELECT 1 FROM pm.watchdog_marks w WHERE w.kind = 'ai_server_down' AND w.subject_id = k.id)
      -- Only the key heard from most recently counts.
      AND NOT EXISTS (
        SELECT 1 FROM pm.api_keys k2 JOIN pm.ai_server_heartbeats h2 ON h2.api_key_id = k2.id
        WHERE k2.id <> k.id AND k2.ai_server AND k2.revoked_at IS NULL AND k2.paused_at IS NULL
          AND h2.reported_at > h.reported_at
      )
    ORDER BY h.reported_at
  LOOP
    -- Silent long before the watch first saw it: nobody needs news that old.
    v_tell := now() - r.reported_at <= interval '600 seconds' + interval '1 day';
    v_told := false;
    IF v_tell THEN
      FOR p IN
        SELECT m.id, m.role
        FROM pm.team_members m
        WHERE coalesce(m.status, 'active') = 'active'
          AND m.role IS DISTINCT FROM 'agent'
          AND (m.role = 'owner' OR pm.member_has_permission(m.id, 'agents.manage'))
      LOOP
        PERFORM pm.upsert_notification(p.id, 'Your AI server stopped responding',
          'No word from it for ' || pm.watchdog_ago(r.reported_at) || '. Assistants and agents on it are not answering; messages wait until it is back.',
          CASE WHEN p.role = 'owner' THEN '/ai?tab=setup#ai-server' ELSE '/ai' END,
          'ai_server', r.id::text, 'agent_offline');
        v_told := true;
      END LOOP;
    END IF;
    INSERT INTO pm.watchdog_marks (kind, subject_id, since, detail, notified_at)
    VALUES ('ai_server_down', r.id, r.reported_at, jsonb_build_object('reported_at', r.reported_at),
      CASE WHEN v_told THEN now() END);
    v_down := v_down + 1;
  END LOOP;

  -- Back.
  FOR r IN
    SELECT w.subject_id AS id, w.notified_at
    FROM pm.watchdog_marks w
    JOIN pm.ai_server_heartbeats h ON h.api_key_id = w.subject_id
    WHERE w.kind = 'ai_server_down'
      AND h.reported_at >= now() - interval '180 seconds'
  LOOP
    DELETE FROM pm.watchdog_marks WHERE kind = 'ai_server_down' AND subject_id = r.id;
    IF r.notified_at IS NOT NULL THEN
      FOR p IN
        SELECT m.id, m.role
        FROM pm.team_members m
        WHERE coalesce(m.status, 'active') = 'active'
          AND m.role IS DISTINCT FROM 'agent'
          AND (m.role = 'owner' OR pm.member_has_permission(m.id, 'agents.manage'))
      LOOP
        PERFORM pm.upsert_notification(p.id, 'Your AI server is back', 'It is answering again.',
          CASE WHEN p.role = 'owner' THEN '/ai?tab=setup#ai-server' ELSE '/ai' END,
          'ai_server', r.id::text, 'agent_back');
      END LOOP;
      -- The alarm is settled: one already read moves to done, so only "is back" stays.
      UPDATE pm.team_member_notifications SET done_at = now()
      WHERE entity_type = 'ai_server' AND entity_id = r.id::text AND category = 'agent_offline'
        AND done_at IS NULL AND cleared_at IS NULL;
    END IF;
    v_back := v_back + 1;
  END LOOP;

  RETURN jsonb_build_object('down', v_down, 'back', v_back, 'dropped', v_dropped);
END;
$$;

COMMENT ON FUNCTION pm.ai_server_watch() IS
  'Every 2 minutes (pg_cron pm-ai-server-watch): marks the AI server key heard from most recently down after 600 seconds without a heartbeat and tells Owners and people who manage agents once per outage; back after a beat in the last 180 seconds, told only if the outage was. Nothing while the AI agents module is off. Returns counts.';

REVOKE ALL ON FUNCTION pm.ai_server_watch() FROM PUBLIC, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 6. The schedule
-- ---------------------------------------------------------------------------
-- Supabase only: skipped where pg_cron is unavailable (PGlite). The watch is
-- pure SQL, so it needs no pg_net. Re-running cron.schedule updates the job
-- in place.
DO $do$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_available_extensions WHERE name = 'pg_cron') THEN
    CREATE EXTENSION IF NOT EXISTS pg_cron;
    PERFORM cron.schedule('pm-ai-server-watch', '*/2 * * * *', $job$SELECT pm.ai_server_watch();$job$);
  ELSE
    RAISE NOTICE 'pg_cron is unavailable here; run SELECT pm.ai_server_watch() every 2 minutes';
  END IF;
END;
$do$;
