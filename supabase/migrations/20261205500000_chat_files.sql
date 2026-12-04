-- Files in in-app chat: a person attaches photos and documents to a message
-- they write to an agent from the app.
--
-- 1. Bucket pm-chat-files: private, 20 MB a file, written only by the
--    server. The browser uploads to a signed upload link at
--    {member_id}/incoming/{upload_id}; on send the server reads the bytes,
--    checks size and type from the bytes themselves, and stores them at
--    {member_id}/{upload_id}. The message's attachments then name it with
--    ref 'app:{member_id}/{upload_id}'. No storage.objects policies on
--    purpose: nobody reads or writes it with their own session.
-- 2. pm.chat_file_deletions: the queue of objects to delete (path, and the
--    moment it is due). A trigger on pm.chat_messages queues the app's files
--    a message no longer holds: chat retention forgetting a message's files
--    (pm.apply_chat_attachment_retention), a message deleted, or its person
--    deleted (member_id set to null drops the files from the row too). An
--    upload link queues its incoming path a day ahead, so an upload never
--    sent is removed. The app's daily retention cron drains the queue
--    through the storage API (pm.take_chat_file_deletions).
--
-- Additive and safe to run twice. The previous release's code never reads
-- the bucket or the queue, and its messages carry no 'app:' refs.

-- ---------------------------------------------------------------------------
-- 1. The bucket
-- ---------------------------------------------------------------------------
INSERT INTO storage.buckets (id, name, public, file_size_limit)
VALUES ('pm-chat-files', 'pm-chat-files', false, 20971520)
ON CONFLICT (id) DO NOTHING;

-- ---------------------------------------------------------------------------
-- 2. The deletion queue
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS pm.chat_file_deletions (
  path text PRIMARY KEY,
  queued_at timestamptz NOT NULL DEFAULT now()
);
-- An upload link whose bytes were sent (or refused): kept until the link runs out, no longer an open upload.
ALTER TABLE pm.chat_file_deletions ADD COLUMN IF NOT EXISTS claimed_at timestamptz;

COMMENT ON TABLE pm.chat_file_deletions IS
  'Objects in the pm-chat-files bucket to delete once queued_at has passed: files a chat message no longer holds, and upload links (claimed_at set once sent; until then each counts as an open upload). Drained daily by the app (pm.take_chat_file_deletions). Server only.';

CREATE INDEX IF NOT EXISTS idx_chat_file_deletions_due ON pm.chat_file_deletions (queued_at);

ALTER TABLE pm.chat_file_deletions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE pm.chat_file_deletions FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE pm.chat_file_deletions TO service_role;

-- The app's file paths among a message's attachments (refs 'app:<path>').
CREATE OR REPLACE FUNCTION pm.chat_app_file_paths(p_attachments jsonb)
RETURNS text[]
LANGUAGE sql
IMMUTABLE
SET search_path = pm
AS $$
  SELECT coalesce(array_agg(substr(item->>'ref', 5)), '{}')
  FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p_attachments) = 'array' THEN p_attachments ELSE '[]'::jsonb END) AS item
  WHERE item->>'ref' LIKE 'app:%';
$$;

REVOKE ALL ON FUNCTION pm.chat_app_file_paths(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION pm.chat_app_file_paths(jsonb) TO service_role;

-- Queues the app's files a message lets go of. A person deleted (member_id
-- set to null) takes their files with them: the row keeps the rest.
CREATE OR REPLACE FUNCTION pm.queue_chat_file_deletions()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pm
AS $$
DECLARE
  v_old text[] := pm.chat_app_file_paths(OLD.attachments);
  v_new text[] := '{}';
BEGIN
  IF cardinality(v_old) = 0 THEN
    RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF NEW.member_id IS NULL AND OLD.member_id IS NOT NULL AND NEW.attachments IS NOT NULL THEN
      SELECT nullif(coalesce(jsonb_agg(item), '[]'::jsonb), '[]'::jsonb) INTO NEW.attachments
      FROM jsonb_array_elements(NEW.attachments) AS item
      WHERE coalesce(item->>'ref', '') NOT LIKE 'app:%';
    END IF;
    v_new := pm.chat_app_file_paths(NEW.attachments);
  END IF;
  INSERT INTO pm.chat_file_deletions (path, queued_at)
  SELECT p, now() FROM unnest(v_old) AS p WHERE NOT (p = ANY (v_new))
  ON CONFLICT (path) DO UPDATE SET queued_at = least(pm.chat_file_deletions.queued_at, EXCLUDED.queued_at);
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END;
$$;

REVOKE ALL ON FUNCTION pm.queue_chat_file_deletions() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS chat_messages_queue_file_deletions ON pm.chat_messages;
CREATE TRIGGER chat_messages_queue_file_deletions
  BEFORE UPDATE OF attachments, member_id OR DELETE ON pm.chat_messages
  FOR EACH ROW EXECUTE FUNCTION pm.queue_chat_file_deletions();

-- The next paths to delete from storage, oldest first. A path a message
-- still holds (a file claimed for a message that was then sent) leaves the
-- queue instead of being returned. The caller removes the objects, then the
-- rows (DELETE ... WHERE path = ANY(...)).
CREATE OR REPLACE FUNCTION pm.take_chat_file_deletions(p_limit integer DEFAULT 500)
RETURNS SETOF text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pm
AS $$
BEGIN
  DELETE FROM pm.chat_file_deletions d
  WHERE d.queued_at <= now()
    AND d.path ~ '^[0-9a-f-]{36}/[0-9a-f-]{36}$'
    AND EXISTS (
      SELECT 1 FROM pm.chat_messages m
      WHERE m.member_id = split_part(d.path, '/', 1)::uuid
        AND m.attachments @> jsonb_build_array(jsonb_build_object('ref', 'app:' || d.path))
    );
  RETURN QUERY
    SELECT d.path FROM pm.chat_file_deletions d
    WHERE d.queued_at <= now()
    ORDER BY d.queued_at, d.path
    LIMIT greatest(1, least(coalesce(p_limit, 500), 1000));
END;
$$;

REVOKE ALL ON FUNCTION pm.take_chat_file_deletions(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION pm.take_chat_file_deletions(integer) TO service_role;
