-- In-app chat: people talk to their assistant and the company agents they
-- may reach from inside the app, as one more chat channel beside Slack,
-- Telegram and Discord.
--
-- 1. The app is a chat provider ('app'). The server makes one connection per
--    kind on first use (personal: a person's own assistant; company: the
--    company agents they may reach), so every message is an ordinary
--    pm.chat_messages row: the agent hears it as chat.message (event feed and
--    webhook), claims it, shows it is working and replies through the same
--    routes as for any other provider. An app connection holds no secret, so
--    its credentials are empty; any other provider's stay sealed.
-- 2. chat_messages.app_context: what a message sent from the app is about
--    (a task or a project the person could open), so the agent knows.
-- 3. pm.chat_timelines: one row per person and agent, the person's view of
--    that conversation across every channel: when the last message landed,
--    what they have read, and while the agent shows it is typing.
--    Each change is a ping for live sync (Realtime, each person only their
--    own rows); it carries no text: the screens read messages through the
--    server, which keeps chat text server only.
-- 4. pm.app_chat_settings: a person's own choice to also get answers in their
--    linked chat app while they are away from the app, and which conversation
--    they last had on screen and when (a heartbeat, kept out of live sync).
--
-- Additive and safe to run twice. The previous release's code never makes
-- an app connection, and every chat path it has skips a provider without an
-- adapter.

-- ---------------------------------------------------------------------------
-- 1. The app as a chat provider
-- ---------------------------------------------------------------------------
ALTER TABLE pm.chat_connections DROP CONSTRAINT IF EXISTS chat_connections_provider_check;
ALTER TABLE pm.chat_connections
  ADD CONSTRAINT chat_connections_provider_check CHECK (provider IN ('slack', 'telegram', 'discord', 'teams', 'custom', 'app'));
ALTER TABLE pm.chat_connections DROP CONSTRAINT IF EXISTS chat_connections_credentials_sealed;
ALTER TABLE pm.chat_connections
  ADD CONSTRAINT chat_connections_credentials_sealed CHECK (credentials LIKE 'pm1:%' OR (provider = 'app' AND credentials = ''));

-- One app connection per kind.
CREATE UNIQUE INDEX IF NOT EXISTS chat_connections_app_kind
  ON pm.chat_connections (kind) WHERE provider = 'app';

-- ---------------------------------------------------------------------------
-- 2. What a message from the app is about
-- ---------------------------------------------------------------------------
ALTER TABLE pm.chat_messages ADD COLUMN IF NOT EXISTS app_context jsonb;
ALTER TABLE pm.chat_messages DROP CONSTRAINT IF EXISTS chat_messages_app_context_check;
ALTER TABLE pm.chat_messages
  ADD CONSTRAINT chat_messages_app_context_check CHECK (
    app_context IS NULL OR (jsonb_typeof(app_context) = 'object' AND length(app_context::text) <= 2000)
  );

COMMENT ON COLUMN pm.chat_messages.app_context IS
  'A message sent from the app: the task or project it is about ({ kind, id, name }), checked against what the person may open. Null otherwise.';

-- A person's timeline with one agent, newest first.
CREATE INDEX IF NOT EXISTS idx_chat_messages_member_agent
  ON pm.chat_messages (member_id, agent_id, created_at DESC) WHERE member_id IS NOT NULL AND agent_id IS NOT NULL;

-- ---------------------------------------------------------------------------
-- 3. A person's conversation with an agent, across channels
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS pm.chat_timelines (
  member_id uuid NOT NULL REFERENCES pm.team_members(id) ON DELETE CASCADE,
  agent_id uuid NOT NULL REFERENCES pm.team_members(id) ON DELETE CASCADE,
  last_message_at timestamptz,
  -- Everything the agent said before this is read.
  read_at timestamptz,
  -- The agent shows it is working until then (its typing call).
  typing_until timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (member_id, agent_id)
);

COMMENT ON TABLE pm.chat_timelines IS
  'One row per person and agent: the person''s conversation with that agent across chat channels (last message, read mark, typing). A ping for live sync: no text. Each person reads only their own rows.';

CREATE INDEX IF NOT EXISTS idx_chat_timelines_agent ON pm.chat_timelines (agent_id);

ALTER TABLE pm.chat_timelines ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS chat_timelines_select_own ON pm.chat_timelines;
CREATE POLICY chat_timelines_select_own ON pm.chat_timelines FOR SELECT TO authenticated
  USING (member_id = (select pm.current_team_member_id()));
REVOKE ALL ON pm.chat_timelines FROM PUBLIC, anon, authenticated;
GRANT SELECT ON pm.chat_timelines TO authenticated;
GRANT ALL ON pm.chat_timelines TO service_role;

-- Every message between a person and an agent (asked, answered, started by
-- the agent; any provider) and every change to one (status, its lease)
-- touches their timeline, so the person's open screens refresh.
CREATE OR REPLACE FUNCTION pm.touch_chat_timeline()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pm
AS $$
BEGIN
  IF NEW.member_id IS NULL OR NEW.agent_id IS NULL OR NOT coalesce(NEW.is_request, true) THEN
    RETURN NULL;
  END IF;
  INSERT INTO pm.chat_timelines AS t (member_id, agent_id, last_message_at, updated_at)
  VALUES (NEW.member_id, NEW.agent_id, NEW.created_at, now())
  ON CONFLICT (member_id, agent_id) DO UPDATE
  SET last_message_at = greatest(t.last_message_at, EXCLUDED.last_message_at),
      updated_at = now();
  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION pm.touch_chat_timeline() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS touch_chat_timeline ON pm.chat_messages;
CREATE TRIGGER touch_chat_timeline
  AFTER INSERT OR UPDATE OF status, claim_instance, claimed_at, claim_expires_at ON pm.chat_messages
  FOR EACH ROW EXECUTE FUNCTION pm.touch_chat_timeline();

-- A lease on a whole app conversation shows the person the agent is working.
CREATE OR REPLACE FUNCTION pm.touch_chat_timeline_lease()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pm
AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pm.chat_connections c WHERE c.id = NEW.connection_id AND c.provider = 'app') THEN
    RETURN NULL;
  END IF;
  UPDATE pm.chat_timelines t SET updated_at = now()
  FROM (
    SELECT DISTINCT m.member_id, m.agent_id FROM pm.chat_messages m
    WHERE m.chat_conversation_id = NEW.id AND m.direction = 'inbound' AND m.member_id IS NOT NULL AND m.agent_id IS NOT NULL
    LIMIT 5
  ) s
  WHERE t.member_id = s.member_id AND t.agent_id = s.agent_id;
  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION pm.touch_chat_timeline_lease() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS touch_chat_timeline_lease ON pm.chat_conversations;
CREATE TRIGGER touch_chat_timeline_lease
  AFTER UPDATE OF holder_agent_id, holder_instance, claimed_at, claim_expires_at ON pm.chat_conversations
  FOR EACH ROW EXECUTE FUNCTION pm.touch_chat_timeline_lease();

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime')
     AND NOT EXISTS (SELECT 1 FROM pg_publication_tables
                     WHERE pubname = 'supabase_realtime' AND schemaname = 'pm' AND tablename = 'chat_timelines') THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE pm.chat_timelines;
  END IF;
END $$;

-- Which of these agents a member may use (pm.member_may_use_agent, each
-- one), in one call: the chat list checks every company agent at once.
CREATE OR REPLACE FUNCTION pm.agents_member_may_use(p_member uuid, p_agents uuid[])
RETURNS uuid[]
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pm
AS $$
  SELECT coalesce(array_agg(a.id), '{}'::uuid[])
  FROM unnest(coalesce(p_agents, '{}'::uuid[])) AS a(id)
  WHERE pm.member_may_use_agent(a.id, p_member)
$$;

REVOKE ALL ON FUNCTION pm.agents_member_may_use(uuid, uuid[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION pm.agents_member_may_use(uuid, uuid[]) TO service_role;

-- ---------------------------------------------------------------------------
-- 4. A person's in-app chat choices
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS pm.app_chat_settings (
  member_id uuid PRIMARY KEY REFERENCES pm.team_members(id) ON DELETE CASCADE,
  -- An answer to a message sent from the app also goes to the person's linked chat while they are away from the app.
  away_forward boolean NOT NULL DEFAULT false,
  -- The conversation (its agent) the person last had on screen in the app, and when.
  seen_agent_id uuid REFERENCES pm.team_members(id) ON DELETE SET NULL,
  seen_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE pm.app_chat_settings IS
  'A person''s own in-app chat choices: away_forward sends an answer to an in-app message to their linked chat too, when they have not had that conversation on screen (seen_agent_id, seen_at) for a minute. Server only.';

ALTER TABLE pm.app_chat_settings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON pm.app_chat_settings FROM PUBLIC, anon, authenticated;
GRANT ALL ON pm.app_chat_settings TO service_role;
