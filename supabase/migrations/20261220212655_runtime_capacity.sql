-- One aggregate sample per key. Bind it to its heartbeat so a move or an
-- older app writing a new heartbeat cannot make old numbers look current.
ALTER TABLE pm.ai_server_heartbeats ADD COLUMN IF NOT EXISTS capacity jsonb;
COMMENT ON COLUMN pm.ai_server_heartbeats.capacity IS
  'Runtime capacity sample with reported_at and instance_id. Null when omitted. Owner status only.';
