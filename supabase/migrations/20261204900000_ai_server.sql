-- AI server: one key can run every assistant.
--
-- A host key (scope agents.host, an Owner's) serves the agents in
-- host_agent_ids. With host_all_assistants on it also serves every active
-- personal agent (a team member with role agent and delegate_of set),
-- including ones made after it was turned on, so the AI server that runs
-- the company agents runs everyone's assistants too, with no re-bind when a
-- new assistant is made. The server reads the flag (lib/api/host-keys.ts)
-- wherever it reads host_agent_ids: the host event feed, task and chat
-- leases, and agent_not_bound.
--
-- Additive and safe to run twice. Off by default, so every key serves what
-- it served before; the previous release's code ignores the column.

ALTER TABLE pm.api_keys
  ADD COLUMN IF NOT EXISTS host_all_assistants boolean NOT NULL DEFAULT false;

COMMENT ON COLUMN pm.api_keys.host_all_assistants IS
  'A host key (scope agents.host, an Owner''s): true also serves every active personal agent (assistant), including ones made later, besides host_agent_ids.';
