-- Autonomy levels: how much each agent asks before it changes things.
--
-- 1. pm.team_members.autonomy: ask_all ("Ask me first"), ask_risky ("Ask for
--    risky things", the default) or autonomous ("Fully autonomous"), with
--    who set it and when, when its "Trust more" hint was last dismissed, and
--    when it last read outside content (an email body, a chat from a
--    stranger). Only meaningful for agents. Every change goes through the
--    server; the existing Owner-only write policy covers the columns.
-- 2. pm.agent_pending_writes: an agent's write that waits on a person's
--    approval (a pm.questions approval with action agent.write). The app runs
--    it as the agent when someone approves. One pending row per agent and
--    request (method, path, body), so a retry gets the same approval.
-- 3. pm.agent_pending_writes_follow_question: a declined, expired or
--    cancelled approval closes its pending write.
-- 4. The permission agents.autonomy (module agents): choosing Fully
--    autonomous. Owners by role, Admins by default (given once, when the
--    autonomy column is first added, so a re-run never gives back what a
--    workspace took away), grantable to anyone. Live keys are not widened.
-- 5. At most one open request for full autonomy per agent and approver.
--
-- Additive and safe to run twice. The previous release's code ignores the
-- new columns and table and never raises an agent.write approval.

-- ---------------------------------------------------------------------------
-- 4. The permission (its module first; its default once, before the column exists)
-- ---------------------------------------------------------------------------
INSERT INTO pm.permission_modules (permission_key, module_id) VALUES
  ('agents.autonomy', 'agents')
ON CONFLICT (permission_key) DO UPDATE SET module_id = EXCLUDED.module_id;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'pm' AND table_name = 'team_members' AND column_name = 'autonomy'
  ) THEN
    INSERT INTO pm.role_permissions (role, permission_key, access_channel) VALUES
      ('admin', 'agents.autonomy', 'app'),
      ('admin', 'agents.autonomy', 'api')
    ON CONFLICT DO NOTHING;
  END IF;
END;
$$;

-- ---------------------------------------------------------------------------
-- 1. Each agent's level
-- ---------------------------------------------------------------------------
ALTER TABLE pm.team_members
  ADD COLUMN IF NOT EXISTS autonomy text NOT NULL DEFAULT 'ask_risky',
  ADD COLUMN IF NOT EXISTS autonomy_set_by uuid REFERENCES pm.team_members(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS autonomy_set_at timestamptz,
  ADD COLUMN IF NOT EXISTS autonomy_hint_dismissed_at timestamptz,
  ADD COLUMN IF NOT EXISTS outside_content_at timestamptz;

ALTER TABLE pm.team_members DROP CONSTRAINT IF EXISTS team_members_autonomy_check;
ALTER TABLE pm.team_members
  ADD CONSTRAINT team_members_autonomy_check CHECK (autonomy IN ('ask_all', 'ask_risky', 'autonomous'));

COMMENT ON COLUMN pm.team_members.autonomy IS
  'How much an agent asks before it changes things: ask_all (Ask me first: every change), ask_risky (Ask for risky things: outward, money, deleting, access; the default) or autonomous (Fully autonomous: still asks for money, deleting and access). Only meaningful for agents; set through the server.';
COMMENT ON COLUMN pm.team_members.autonomy_set_by IS
  'The person who last set the agent''s autonomy level (or approved a request for full autonomy).';
COMMENT ON COLUMN pm.team_members.autonomy_set_at IS
  'When the agent''s autonomy level was last set.';
COMMENT ON COLUMN pm.team_members.autonomy_hint_dismissed_at IS
  'When someone last dismissed the agent''s "Trust more" hint (Not now): it stays hidden for 30 days.';
COMMENT ON COLUMN pm.team_members.outside_content_at IS
  'When the agent last read outside content (an email body, a chat from a stranger). For 60 minutes after, a fully autonomous agent asks before outward changes.';

-- ---------------------------------------------------------------------------
-- 2. Writes waiting on an approval
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS pm.agent_pending_writes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  question_id uuid UNIQUE REFERENCES pm.questions(id) ON DELETE CASCADE,
  agent_id uuid NOT NULL REFERENCES pm.team_members(id) ON DELETE CASCADE,
  api_key_id uuid,
  principal_id uuid,
  delegation_token_id uuid,
  method text NOT NULL CHECK (method IN ('POST', 'PUT', 'PATCH', 'DELETE')),
  path text NOT NULL CHECK (length(path) <= 2000),
  query text NOT NULL DEFAULT '' CHECK (length(query) <= 4000),
  body jsonb,
  body_sha text NOT NULL,
  risk_class smallint NOT NULL CHECK (risk_class BETWEEN 1 AND 5),
  level text NOT NULL CHECK (level IN ('ask_all', 'ask_risky', 'autonomous')),
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'running', 'done', 'failed', 'declined', 'expired', 'cancelled')),
  result jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  decided_at timestamptz,
  performed_at timestamptz
);

CREATE UNIQUE INDEX IF NOT EXISTS agent_pending_writes_one_pending
  ON pm.agent_pending_writes (agent_id, method, path, body_sha)
  WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS agent_pending_writes_done
  ON pm.agent_pending_writes (agent_id, decided_at)
  WHERE status = 'done';
CREATE INDEX IF NOT EXISTS agent_pending_writes_declined
  ON pm.agent_pending_writes (agent_id, decided_at)
  WHERE status = 'declined';

ALTER TABLE pm.agent_pending_writes ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS agent_pending_writes_select ON pm.agent_pending_writes;
CREATE POLICY agent_pending_writes_select ON pm.agent_pending_writes FOR SELECT TO authenticated
  USING (
    pm.has_permission('team.manage')
    OR EXISTS (SELECT 1 FROM pm.agent_owners o WHERE o.agent_id = agent_pending_writes.agent_id AND o.member_id = pm.current_team_member_id())
    OR EXISTS (SELECT 1 FROM pm.team_members t WHERE t.id = agent_pending_writes.agent_id AND t.delegate_of = pm.current_team_member_id())
  );

DROP POLICY IF EXISTS agent_pending_writes_module_on ON pm.agent_pending_writes;
CREATE POLICY agent_pending_writes_module_on ON pm.agent_pending_writes AS RESTRICTIVE FOR ALL TO authenticated
  USING ((select pm.module_enabled('agents')));

REVOKE ALL ON pm.agent_pending_writes FROM PUBLIC, anon, authenticated;
GRANT SELECT ON pm.agent_pending_writes TO authenticated;
GRANT ALL ON pm.agent_pending_writes TO service_role;

COMMENT ON TABLE pm.agent_pending_writes IS
  'An agent''s write that waits on a person''s approval (its autonomy level asks for it): the request as the agent sent it, the approval (question_id, action agent.write) and what happened. The app runs it as the agent on approve. Written by the server only.';
COMMENT ON COLUMN pm.agent_pending_writes.question_id IS 'The approval (pm.questions, kind approval, action agent.write).';
COMMENT ON COLUMN pm.agent_pending_writes.agent_id IS 'The agent that made the write.';
COMMENT ON COLUMN pm.agent_pending_writes.api_key_id IS 'The key it came with; the write runs again with that key, which must still be live.';
COMMENT ON COLUMN pm.agent_pending_writes.principal_id IS 'The person the agent acted for (X-Act-For, or a personal agent''s person), used again when it runs.';
COMMENT ON COLUMN pm.agent_pending_writes.delegation_token_id IS 'The X-Act-For delegation token it came with: when it runs, a revoked or expired token makes it fail (the person''s permission for the agent has ended).';
COMMENT ON COLUMN pm.agent_pending_writes.method IS 'The HTTP method.';
COMMENT ON COLUMN pm.agent_pending_writes.path IS 'The v1 path as called (/api/v1/...).';
COMMENT ON COLUMN pm.agent_pending_writes.query IS 'The query string as called (with its ?), or empty.';
COMMENT ON COLUMN pm.agent_pending_writes.body IS 'The JSON body as sent (at most 256 KB).';
COMMENT ON COLUMN pm.agent_pending_writes.body_sha IS 'SHA-256 of the body with its keys sorted: a retry of the same write finds the same row.';
COMMENT ON COLUMN pm.agent_pending_writes.risk_class IS '2 internal, 3 outward, 4 money, 5 deleting, access and keys (lib/api/write-risk.ts).';
COMMENT ON COLUMN pm.agent_pending_writes.level IS 'The agent''s autonomy level when it asked.';
COMMENT ON COLUMN pm.agent_pending_writes.status IS 'pending (waiting), running (approved, running now), done, failed (approved but refused when run), declined, expired or cancelled.';
COMMENT ON COLUMN pm.agent_pending_writes.result IS 'What running it answered: { status, data } or { status, error }.';
COMMENT ON COLUMN pm.agent_pending_writes.decided_at IS 'When the approval was decided (approved or declined).';
COMMENT ON COLUMN pm.agent_pending_writes.performed_at IS 'When it ran.';

-- ---------------------------------------------------------------------------
-- 3. A closed approval closes its pending write
-- ---------------------------------------------------------------------------
-- Declined (answered reject), expired (by the app, the watchdog or a suspended
-- approver) or cancelled (the agent withdrew it). An approve is handled by the
-- server, which runs the write.
CREATE OR REPLACE FUNCTION pm.agent_pending_writes_follow_question()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pm
AS $$
BEGIN
  IF to_regclass('pm.agent_pending_writes') IS NULL THEN
    RETURN NULL;
  END IF;
  IF NEW.status = 'answered' AND NEW.answer_choice = 'reject' THEN
    UPDATE pm.agent_pending_writes SET status = 'declined', decided_at = now()
    WHERE question_id = NEW.id AND status = 'pending';
  ELSIF NEW.status = 'expired' THEN
    UPDATE pm.agent_pending_writes SET status = 'expired'
    WHERE question_id = NEW.id AND status = 'pending';
  ELSIF NEW.status = 'cancelled' THEN
    UPDATE pm.agent_pending_writes SET status = 'cancelled'
    WHERE question_id = NEW.id AND status = 'pending';
  END IF;
  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION pm.agent_pending_writes_follow_question() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS agent_pending_writes_follow_question ON pm.questions;
CREATE TRIGGER agent_pending_writes_follow_question
  AFTER UPDATE OF status ON pm.questions
  FOR EACH ROW
  WHEN (OLD.status IS DISTINCT FROM NEW.status AND NEW.status IN ('answered', 'expired', 'cancelled')
    AND (NEW.performs ->> 'type') = 'agent.write')
  EXECUTE FUNCTION pm.agent_pending_writes_follow_question();

COMMENT ON FUNCTION pm.agent_pending_writes_follow_question() IS
  'Closes an agent''s pending write when its approval is declined, expires or is cancelled.';

-- ---------------------------------------------------------------------------
-- 5. One open request for full autonomy per agent and approver
-- ---------------------------------------------------------------------------
CREATE UNIQUE INDEX IF NOT EXISTS questions_one_open_autonomy_ask
  ON pm.questions (((performs -> 'details') ->> 'agent_id'), asked_to)
  WHERE status = 'open' AND deleted_at IS NULL AND (performs ->> 'type') = 'agent.autonomy';
