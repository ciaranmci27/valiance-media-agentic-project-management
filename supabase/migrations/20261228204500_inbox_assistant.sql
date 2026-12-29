-- The Inbox's one plan per conversation: a plan changed by talking to the
-- agent (and changed back), a reply marked as sent, a contact as something to
-- approve, mail that asks for something risky, and what the agent asked
-- before making a habit of a person's repeated choice.
--
-- Additive and safe to run twice. The previous release's code keeps working:
-- it reads and writes plans, suggestions and handled mail as before.
SET LOCAL lock_timeout = '5s';

-- -- A contact to approve --------------------------------------------------
ALTER TABLE pm.plan_items DROP CONSTRAINT IF EXISTS plan_items_type_check;
ALTER TABLE pm.plan_items ADD CONSTRAINT plan_items_type_check CHECK (type IN (
  'create_task', 'update_task', 'comment', 'attach_file',
  'add_reminder', 'update_reminder', 'complete_reminder',
  'link_task', 'file_project', 'reply_owed', 'revert_item', 'mute_conversation',
  'add_context', 'propose_mapping', 'create_lead', 'create_contact', 'log_interaction', 'ask'
)) NOT VALID;
ALTER TABLE pm.plan_items VALIDATE CONSTRAINT plan_items_type_check;

-- -- Mail that asks for something risky ------------------------------------
ALTER TABLE pm.plans ADD COLUMN IF NOT EXISTS risky_ask boolean NOT NULL DEFAULT false;
COMMENT ON COLUMN pm.plans.risky_ask IS
  'The agent read it as asking for money to move, new bank details, a password, a code or gift cards. With an impostor sign on the sender, the Inbox warns.';

-- -- A reply somebody sent themselves --------------------------------------
ALTER TABLE pm.messages ADD COLUMN IF NOT EXISTS replied_at timestamptz;
ALTER TABLE pm.messages ADD COLUMN IF NOT EXISTS replied_by uuid REFERENCES pm.team_members(id) ON DELETE SET NULL;
COMMENT ON COLUMN pm.messages.replied_at IS
  'A person said they answered it from their own mail. It stops waiting for a reply; anything else on it still waits.';

-- -- Changing a plan by talking to the agent -------------------------------
-- One row per change an agent made to a conversation's waiting plan because a
-- person asked: what it added, changed (with the values before) and took off,
-- so the chat can say so and take it back. Suggestions only: nothing here
-- approves anything.
CREATE TABLE IF NOT EXISTS pm.plan_changes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id uuid NOT NULL REFERENCES pm.conversations(id) ON DELETE CASCADE,
  plan_id uuid REFERENCES pm.plans(id) ON DELETE SET NULL,
  -- The agent that made the change, and the person who asked for it.
  member_id uuid REFERENCES pm.team_members(id) ON DELETE SET NULL,
  asked_by uuid REFERENCES pm.team_members(id) ON DELETE SET NULL,
  -- The chat message that asked, when it came from the chat in the app.
  chat_message_id uuid REFERENCES pm.chat_messages(id) ON DELETE SET NULL,
  added uuid[] NOT NULL DEFAULT '{}',
  -- [{ "id", "before": { payload, project_id }, "after": { payload, project_id } }]
  changed jsonb NOT NULL DEFAULT '[]'::jsonb CONSTRAINT plan_changes_changed_check CHECK (jsonb_typeof(changed) = 'array'),
  removed uuid[] NOT NULL DEFAULT '{}',
  -- Asked for, and already in the plan: pointed at, never added twice.
  already uuid[] NOT NULL DEFAULT '{}',
  summary_before text CONSTRAINT plan_changes_summary_check CHECK (summary_before IS NULL OR length(summary_before) <= 4000),
  idempotency_key text CONSTRAINT plan_changes_key_check CHECK (idempotency_key IS NULL OR length(idempotency_key) BETWEEN 1 AND 200),
  request_hash text,
  undone_at timestamptz,
  undone_by uuid REFERENCES pm.team_members(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT plan_changes_key_has_hash CHECK (idempotency_key IS NULL OR request_hash IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS idx_plan_changes_conversation ON pm.plan_changes (conversation_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_plan_changes_chat_message ON pm.plan_changes (chat_message_id) WHERE chat_message_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS plan_changes_idempotency_key ON pm.plan_changes (conversation_id, idempotency_key) WHERE idempotency_key IS NOT NULL;
COMMENT ON TABLE pm.plan_changes IS 'What an agent changed on a conversation''s waiting plan because a person asked, with what is needed to take it back.';
ALTER TABLE pm.plan_changes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON pm.plan_changes FROM PUBLIC, anon, authenticated;
GRANT ALL ON pm.plan_changes TO service_role;

-- -- A habit, asked about once ---------------------------------------------
-- The choices themselves are read from plan_items. This keeps only what was
-- asked and answered, so nobody is asked twice.
CREATE TABLE IF NOT EXISTS pm.inbox_habits (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL REFERENCES pm.projects(id) ON DELETE CASCADE,
  -- The person whose choices it is, and who is asked.
  member_id uuid NOT NULL REFERENCES pm.team_members(id) ON DELETE CASCADE,
  kind text NOT NULL CONSTRAINT inbox_habits_kind_check CHECK (kind IN ('assignee', 'leave_out')),
  -- assignee: the member's id. leave_out: the kind of suggestion.
  value text NOT NULL CONSTRAINT inbox_habits_value_check CHECK (length(value) BETWEEN 1 AND 100),
  conversation_id uuid REFERENCES pm.conversations(id) ON DELETE SET NULL,
  -- The three suggestions it was seen on.
  evidence uuid[] NOT NULL DEFAULT '{}',
  answer text CONSTRAINT inbox_habits_answer_check CHECK (answer IN ('yes', 'no')),
  answered_at timestamptz,
  -- The project note a yes wrote, which every agent on the project reads.
  context_id uuid REFERENCES pm.project_context(id) ON DELETE SET NULL,
  asked_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT inbox_habits_once UNIQUE (project_id, member_id, kind, value)
);
CREATE INDEX IF NOT EXISTS idx_inbox_habits_member ON pm.inbox_habits (member_id, asked_at DESC);
COMMENT ON TABLE pm.inbox_habits IS 'Repeated choices on suggestions the agent asked about, and the answer. No means never asked again.';
ALTER TABLE pm.inbox_habits ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON pm.inbox_habits FROM PUBLIC, anon, authenticated;
GRANT ALL ON pm.inbox_habits TO service_role;

-- -- A meeting's words, searchable -----------------------------------------
-- An email's text is searched from its row; a meeting's transcript and notes
-- are a stored file, so their words are kept for search beside it. Filled as
-- a meeting arrives, and for older ones by the nightly retention run.
ALTER TABLE pm.attachments ADD COLUMN IF NOT EXISTS search_text tsvector;
COMMENT ON COLUMN pm.attachments.search_text IS
  'What Inbox search reads in a meeting''s transcript or notes (simple config, first 300,000 characters). Null for every other file.';
CREATE INDEX IF NOT EXISTS idx_attachments_search ON pm.attachments USING gin (search_text) WHERE search_text IS NOT NULL;

CREATE OR REPLACE FUNCTION pm.attachment_searchable(p_attachment_id uuid, p_text text)
RETURNS void
LANGUAGE plpgsql
SET search_path = pm
AS $$
BEGIN
  BEGIN
    UPDATE pm.attachments SET search_text = to_tsvector('simple'::regconfig, left(coalesce(p_text, ''), 300000)) WHERE id = p_attachment_id;
  EXCEPTION WHEN program_limit_exceeded THEN
    -- Too many different words for one row: its opening is searched, as an email's is.
    UPDATE pm.attachments SET search_text = to_tsvector('simple'::regconfig, left(p_text, 100000)) WHERE id = p_attachment_id;
  END;
END;
$$;
COMMENT ON FUNCTION pm.attachment_searchable(uuid, text) IS
  'Keeps a meeting file''s words for Inbox search. Service role only.';
REVOKE ALL ON FUNCTION pm.attachment_searchable(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION pm.attachment_searchable(uuid, text) TO service_role;

CREATE OR REPLACE FUNCTION pm.inbox_body_search(p_inbox_ids uuid[], p_query text)
RETURNS uuid[]
LANGUAGE sql
STABLE
SET search_path = pm
AS $$
  SELECT coalesce(array_agg(DISTINCT found.thread_id), '{}'::uuid[])
  FROM (
    SELECT m.thread_id
    FROM pm.messages m
    WHERE m.inbox_id = ANY(p_inbox_ids)
      AND m.search_text @@ to_tsquery('simple'::regconfig, p_query)
    UNION ALL
    SELECT m.thread_id
    FROM pm.attachments a
    JOIN pm.messages m ON m.id = a.message_id
    WHERE a.search_text @@ to_tsquery('simple'::regconfig, p_query)
      AND m.inbox_id = ANY(p_inbox_ids)
  ) found;
$$;
COMMENT ON FUNCTION pm.inbox_body_search(uuid[], text) IS
  'The threads in these inboxes with an email whose text, or a meeting whose transcript or notes, matches the tsquery. Inbox search; service role only.';
REVOKE ALL ON FUNCTION pm.inbox_body_search(uuid[], text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION pm.inbox_body_search(uuid[], text) TO service_role;

-- -- The agent told at once -----------------------------------------------
-- "Make a plan" and "Draft" reach a hosted agent the way a chat message does,
-- instead of at its next check of the queue.
CREATE OR REPLACE TRIGGER runtime_wake_notify AFTER INSERT ON pm.event_feed
  FOR EACH ROW WHEN (NEW.event_type IN ('chat.message','chat.stop','question.answered','question.cancelled','task.assigned','inbox.requested'))
  EXECUTE FUNCTION pm.runtime_wake_notify();
