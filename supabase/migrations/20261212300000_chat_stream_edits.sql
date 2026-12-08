-- Streamed replies in Telegram, Slack and Discord: an agent's answer shows
-- as it is written, by editing one message in place, and the reply edits
-- that message to the final text.
--
-- - pm.team_members.agent_stream_replies: whether the agent's chat app
--   replies stream (default true, on for every agent). Set by anyone who
--   may manage the agent. Read only for agents.
-- - pm.chat_messages.stream_draft: on a request, the message the app sent
--   with the answer's first text while it streams ({ message_id,
--   conversation_id, thread_id, via: bot or webhook }), so every server
--   edits the same one and the reply finishes it. Never a token. Written
--   once per answer, only while it is null.
-- - pm.chat_stream_state answers both, with what a cold server needs to
--   edit the draft in one read: where the reply goes, the connection's
--   sealed credentials and the agent's name and avatar.
--
-- Additive and safe to run twice. The previous release's code never reads
-- or writes the new columns, and reads chat_stream_state's earlier fields
-- exactly as before.

ALTER TABLE pm.team_members ADD COLUMN IF NOT EXISTS agent_stream_replies boolean NOT NULL DEFAULT true;

COMMENT ON COLUMN pm.team_members.agent_stream_replies IS
  'Whether this agent''s replies in Telegram, Slack and Discord stream (one message edited as it writes). Default true. Set by whoever may manage the agent.';

ALTER TABLE pm.chat_messages ADD COLUMN IF NOT EXISTS stream_draft jsonb;

ALTER TABLE pm.chat_messages DROP CONSTRAINT IF EXISTS chat_messages_stream_draft_check;
ALTER TABLE pm.chat_messages
  ADD CONSTRAINT chat_messages_stream_draft_check CHECK (
    stream_draft IS NULL OR (
      jsonb_typeof(stream_draft) = 'object'
      AND coalesce(jsonb_typeof(stream_draft -> 'message_id'), '') = 'string'
      AND coalesce(stream_draft ->> 'via', 'bot') IN ('bot', 'webhook')
      AND octet_length(stream_draft::text) <= 1000
    )
  );

COMMENT ON COLUMN pm.chat_messages.stream_draft IS
  'On a request answered in a chat app: the message the app sent with the first text while the answer streams ({ message_id, conversation_id, thread_id, via, reply_to }); the reply edits it to the final text. Never a token. Null when the answer did not stream.';

-- ---------------------------------------------------------------------------
-- What a progress post checks, in one read
-- ---------------------------------------------------------------------------
-- The request routed to this agent (null when it is not), its lease, its
-- connection, the agent's autonomy level, and whether a pass for the person
-- was minted since the lease began (a company agent answering a person).
-- For a chat app's streamed answer: where the reply goes, the connection's
-- sealed credentials, the agent's name, avatar and stream setting, and the
-- draft being edited. Service role only.
CREATE OR REPLACE FUNCTION pm.chat_stream_state(p_message uuid, p_agent uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SET search_path = pm
AS $$
  SELECT jsonb_build_object(
    'status', m.status,
    'member_id', m.member_id,
    'is_request', m.is_request,
    'claim_instance', m.claim_instance,
    'claimed_at', m.claimed_at,
    'claim_expires_at', m.claim_expires_at,
    'chat_conversation_id', m.chat_conversation_id,
    'stop_requested_at', m.stop_requested_at,
    'provider', c.provider,
    'kind', c.kind,
    'enabled', c.enabled,
    'autonomy', a.autonomy,
    'personal_agent', a.delegate_of IS NOT NULL,
    'pass', m.member_id IS NOT NULL AND m.claimed_at IS NOT NULL AND EXISTS (
      SELECT 1 FROM pm.delegation_tokens d
      WHERE d.agent_id = p_agent AND d.principal_id = m.member_id AND d.revoked_at IS NULL
        AND d.created_at >= m.claimed_at - interval '1 minute'),
    'connection_id', c.id,
    'credentials', c.credentials,
    'conversation_id', m.conversation_id,
    'thread_id', m.thread_id,
    'external_message_id', m.external_message_id,
    'external_user_id', m.external_user_id,
    'is_direct', m.is_direct,
    'agent_name', a.name,
    'agent_avatar', a.avatar,
    'stream_replies', a.agent_stream_replies,
    'stream_draft', m.stream_draft)
  FROM pm.chat_messages m
  JOIN pm.chat_connections c ON c.id = m.connection_id
  JOIN pm.team_members a ON a.id = p_agent
  WHERE m.id = p_message AND m.direction = 'inbound' AND m.agent_id = p_agent;
$$;

REVOKE ALL ON FUNCTION pm.chat_stream_state(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION pm.chat_stream_state(uuid, uuid) TO service_role;
