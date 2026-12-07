-- Chat topics: a person can start a new topic with an agent ("New topic" in
-- the app, /new in a personal DM on Telegram, Slack or Discord).
--
-- - chat_timelines.context_reset_at: where the topic starts, per person and
--   agent. Every path that gives the agent its chat history (the
--   conversation read, the message's thread so far) gives it only messages
--   from then on, plus anything still open from before (a request it has
--   not answered, one held or waiting on approval, a live claim, a question
--   it started that is not answered yet) and the messages a reply or quote
--   points at. A running summary written before it is not handed on.
-- - The divider is an ordinary line the app says in the conversation
--   (direction outbound, dedupe_key 'app:notice:topic:...'), so no new
--   column marks it; the copy posted to each personal chat is recorded with
--   dedupe_key 'topic:...'.
--
-- Additive and safe to run twice. The previous release's code never reads
-- the column and shows the divider as any other line the app says.

ALTER TABLE pm.chat_timelines
  ADD COLUMN IF NOT EXISTS context_reset_at timestamptz;

COMMENT ON COLUMN pm.chat_timelines.context_reset_at IS
  'Where the current topic starts (the person started a new one): the agent''s chat history starts here, plus what is still open from before. Null: never.';
