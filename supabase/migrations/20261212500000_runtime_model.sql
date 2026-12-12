-- The AI server follows the newest model on its own, and says which one it
-- runs.
--
-- - pm.ai_server_heartbeats.model: the model the runtime runs now, from its
--   last heartbeat; null when it does not say (an older runtime).
-- - pm.ai_server_heartbeats.model_hold: the newer model it is holding back
--   from and why ({ model, reason: price, smoke, catalog or unavailable,
--   detail }); null when nothing is held.
-- - pm.team_members.runtime_model: one agent's model on the AI server, set
--   by a workspace Owner (null: it follows the AI server's model). A model
--   id: letters, digits and . _ : / -, at most 100 characters.
--
-- Additive and safe to run twice. The previous release's code never reads
-- or writes the new columns.

ALTER TABLE pm.ai_server_heartbeats
  ADD COLUMN IF NOT EXISTS model text,
  ADD COLUMN IF NOT EXISTS model_hold jsonb;

COMMENT ON COLUMN pm.ai_server_heartbeats.model IS
  'The model the runtime said it runs in its last heartbeat; null when it does not say.';
COMMENT ON COLUMN pm.ai_server_heartbeats.model_hold IS
  'The newer model the runtime holds back from and why ({ model, reason, detail }), from its last heartbeat; null when nothing is held.';

ALTER TABLE pm.team_members ADD COLUMN IF NOT EXISTS runtime_model text;

ALTER TABLE pm.team_members DROP CONSTRAINT IF EXISTS team_members_runtime_model_check;
ALTER TABLE pm.team_members
  ADD CONSTRAINT team_members_runtime_model_check
    CHECK (runtime_model IS NULL OR runtime_model ~ '^[A-Za-z0-9][A-Za-z0-9._:/-]{0,99}$');

COMMENT ON COLUMN pm.team_members.runtime_model IS
  'This agent''s model on the AI server, set by a workspace Owner; null: it follows the AI server''s model.';
