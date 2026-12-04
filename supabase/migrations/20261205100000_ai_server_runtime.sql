-- The AI server: one key, runtime-hosted company agents, and the runtime's status.
--
-- - api_keys.ai_server marks the AI server key (made by an Owner in AI >
--   Setup > AI server, lib/api/ai-server.ts). It carries agents.host and
--   assistants.provision together, which an ordinary key never may: withApi
--   lets it through only the routes those two open (the host feed and
--   leases, listing agents and collecting their keys, its heartbeat). It
--   never acts as a person.
-- - api_keys.host_all_runtime_agents: a host key that also serves every
--   active company agent set to run on the AI server, including ones hired
--   later, as host_all_assistants does for assistants.
-- - team_members.runtime_hosted: a company agent the AI server runs (the
--   hire's "Run it on the AI server"); runtime_key_scopes, the scopes its
--   key gets when the AI server collects it (null: its template's). Only a
--   company agent is runtime hosted, and a signed-in person other than an
--   Owner never changes either column.
-- - pm.ai_server_heartbeats: the last heartbeat each AI server key sent
--   (version, provider, whether the provider and the feed are ready, how
--   many agents and chat workers it runs, its errors), and the one runtime
--   instance accepted on the key (a second one is refused while it is
--   live). Server only.
-- - pm.ai_server_collects: one key collect per agent at a time.
-- - ai_setup_confirms: powers waiting on the Owner may name an agent with
--   no key yet (one hired to run on the AI server).
--
-- Additive and safe to run twice. Every flag is off by default, so every
-- key and agent works as before; the previous release's code ignores them.

ALTER TABLE pm.api_keys
  ADD COLUMN IF NOT EXISTS ai_server boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS host_all_runtime_agents boolean NOT NULL DEFAULT false;

COMMENT ON COLUMN pm.api_keys.ai_server IS
  'The AI server key: agents.host and assistants.provision on one Owner''s key, let through only the routes those open (lib/api/ai-server.ts). Never acts as a person.';
COMMENT ON COLUMN pm.api_keys.host_all_runtime_agents IS
  'A host key (scope agents.host, an Owner''s): true also serves every active company agent with team_members.runtime_hosted, including ones hired later.';

ALTER TABLE pm.team_members
  ADD COLUMN IF NOT EXISTS runtime_hosted boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS runtime_key_scopes text[];

COMMENT ON COLUMN pm.team_members.runtime_hosted IS
  'A company agent the AI server runs: the AI server key lists it and collects its key once.';
COMMENT ON COLUMN pm.team_members.runtime_key_scopes IS
  'The scopes the key the AI server collects for this agent carries (null: its template''s), narrowed to what the agent holds and the AI server key carries.';

CREATE INDEX IF NOT EXISTS idx_team_members_runtime_hosted ON pm.team_members (id) WHERE runtime_hosted;

-- Only a company agent runs on the AI server, and only an Owner (or the
-- server) changes whether it does or what its key carries.
CREATE OR REPLACE FUNCTION pm.team_members_runtime_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF NEW.runtime_hosted AND (NEW.role IS DISTINCT FROM 'agent' OR NEW.delegate_of IS NOT NULL) THEN
    RAISE EXCEPTION 'runtime_hosted_company_only: only a company agent runs on the AI server' USING ERRCODE = '23514';
  END IF;
  IF TG_OP = 'UPDATE'
    AND (NEW.runtime_hosted IS DISTINCT FROM OLD.runtime_hosted OR NEW.runtime_key_scopes IS DISTINCT FROM OLD.runtime_key_scopes)
    AND auth.uid() IS NOT NULL
    AND NOT coalesce(pm.current_team_member_role() = 'owner', false) THEN
    RAISE EXCEPTION 'Only an Owner changes where agent % runs', OLD.id USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION pm.team_members_runtime_guard() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS team_members_runtime_guard ON pm.team_members;
CREATE TRIGGER team_members_runtime_guard
  BEFORE INSERT OR UPDATE ON pm.team_members
  FOR EACH ROW EXECUTE FUNCTION pm.team_members_runtime_guard();

CREATE TABLE IF NOT EXISTS pm.ai_server_heartbeats (
  api_key_id uuid PRIMARY KEY REFERENCES pm.api_keys(id) ON DELETE CASCADE,
  version text,
  provider text,
  provider_ready boolean NOT NULL DEFAULT false,
  feed_connected boolean NOT NULL DEFAULT false,
  agents_hosted integer NOT NULL DEFAULT 0,
  chat_workers integer NOT NULL DEFAULT 0,
  errors jsonb NOT NULL DEFAULT '[]'::jsonb,
  reported_at timestamptz NOT NULL DEFAULT now(),
  -- One live runtime per key: the instance accepted, and since when.
  instance_id text,
  accepted_at timestamptz,
  -- Another instance refused while this one was live, for the card's warning.
  rival_instance_id text,
  rival_seen_at timestamptz
);

COMMENT ON TABLE pm.ai_server_heartbeats IS
  'The last heartbeat each AI server key sent (POST /api/v1/ai-server/heartbeat). Read by the AI server card. Server only.';

ALTER TABLE pm.ai_server_heartbeats ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON pm.ai_server_heartbeats FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON pm.ai_server_heartbeats TO service_role;

-- One collect per agent at a time: the AI server's key collect claims the
-- agent here first, so two at once never make two live keys
-- (lib/api/ai-server.ts; a claim older than two minutes is taken over).
CREATE TABLE IF NOT EXISTS pm.ai_server_collects (
  agent_id uuid PRIMARY KEY REFERENCES pm.team_members(id) ON DELETE CASCADE,
  started_at timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE pm.ai_server_collects IS
  'A key collect in progress for an agent (POST /api/v1/ai-server/agents/{id}/key). Server only.';

ALTER TABLE pm.ai_server_collects ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON pm.ai_server_collects FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON pm.ai_server_collects TO service_role;

-- An AI setup session hiring an agent to run on the AI server has no key
-- yet: powers that wait on the Owner are recorded against the agent, and
-- allowing them adds them to its runtime_key_scopes.
ALTER TABLE pm.ai_setup_confirms DROP CONSTRAINT IF EXISTS ai_setup_confirms_shape_check;
ALTER TABLE pm.ai_setup_confirms ADD CONSTRAINT ai_setup_confirms_shape_check CHECK (
  (kind = 'key_scopes' AND (api_key_id IS NOT NULL OR agent_id IS NOT NULL) AND cardinality(scopes) > 0)
  OR (kind = 'webhook' AND webhook_endpoint_id IS NOT NULL)
);
