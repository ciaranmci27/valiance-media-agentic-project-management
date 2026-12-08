-- An AI server key that takes over a company agent's hand-made key (the
-- runtime's rotate when the agent moves onto the AI server) becomes that
-- successor's lineage: revoking the AI server key, or moving the agent off,
-- then revokes it too. pm.rotate_api_key_with_lineage is the rotation with
-- the successor's created_by_key_id given (NULL: the old key's, as before),
-- set only at insert, so the lineage guard on updates is untouched.
-- pm.rotate_api_key keeps its six arguments and grants and calls it.

CREATE OR REPLACE FUNCTION pm.rotate_api_key_with_lineage(
  p_key_id uuid, p_key_prefix text, p_key_hash text, p_created_by uuid, p_expires_at timestamptz, p_overlap_seconds integer,
  p_created_by_key_id uuid
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_old pm.api_keys;
  v_new uuid;
BEGIN
  IF p_overlap_seconds IS NULL OR p_overlap_seconds < 0 OR p_overlap_seconds > 7 * 86400 THEN
    RAISE EXCEPTION 'The overlap is 0 to 7 days' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO v_old FROM pm.api_keys WHERE id = p_key_id FOR UPDATE;
  IF v_old.id IS NULL THEN
    RAISE EXCEPTION 'API key % does not exist', p_key_id USING ERRCODE = 'P0002';
  END IF;
  IF v_old.permissions = 'connection' THEN
    RAISE EXCEPTION 'API key % belongs to a connected app and cannot be rotated', p_key_id USING ERRCODE = '55000';
  END IF;
  IF v_old.revoked_at IS NOT NULL OR (v_old.expires_at IS NOT NULL AND v_old.expires_at <= now())
    OR EXISTS (SELECT 1 FROM pm.api_keys s WHERE s.rotated_from = p_key_id) THEN
    RAISE EXCEPTION 'API key % cannot be rotated: it is revoked, expired or already replaced', p_key_id USING ERRCODE = '55000';
  END IF;
  -- A paused key is not rotated: a working successor would undo the pause.
  IF v_old.paused_at IS NOT NULL THEN
    RAISE EXCEPTION 'API key % is paused: resume it before rotating it', p_key_id
      USING ERRCODE = '55000', HINT = 'key_paused';
  END IF;
  INSERT INTO pm.api_keys (name, key_prefix, key_hash, created_by, team_member_id, permissions, scopes, created_by_key_id, rotated_from, expires_at)
  VALUES (v_old.name, p_key_prefix, p_key_hash, p_created_by, v_old.team_member_id, v_old.permissions, v_old.scopes,
    coalesce(p_created_by_key_id, v_old.created_by_key_id), v_old.id, p_expires_at)
  RETURNING id INTO v_new;
  UPDATE pm.api_keys SET expires_at = least(coalesce(expires_at, 'infinity'::timestamptz), now() + make_interval(secs => p_overlap_seconds))
  WHERE id = p_key_id;
  RETURN v_new;
END;
$$;

REVOKE ALL ON FUNCTION pm.rotate_api_key_with_lineage(uuid, text, text, uuid, timestamptz, integer, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION pm.rotate_api_key_with_lineage(uuid, text, text, uuid, timestamptz, integer, uuid) TO service_role;

-- The six-argument rotation keeps its signature and grants, and runs the one above with the old key's lineage.
CREATE OR REPLACE FUNCTION pm.rotate_api_key(
  p_key_id uuid, p_key_prefix text, p_key_hash text, p_created_by uuid, p_expires_at timestamptz, p_overlap_seconds integer
)
RETURNS uuid
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT pm.rotate_api_key_with_lineage(p_key_id, p_key_prefix, p_key_hash, p_created_by, p_expires_at, p_overlap_seconds, NULL);
$$;

REVOKE ALL ON FUNCTION pm.rotate_api_key(uuid, text, text, uuid, timestamptz, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION pm.rotate_api_key(uuid, text, text, uuid, timestamptz, integer) TO service_role;
