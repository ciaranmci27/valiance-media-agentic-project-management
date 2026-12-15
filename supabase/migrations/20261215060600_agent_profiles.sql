-- The service reads private preferences on behalf of their editor. Rebinding
-- an assistant already clears this row in pm.sync_delegate_owner.
ALTER TABLE pm.assistant_preferences ADD COLUMN IF NOT EXISTS writing_style jsonb;

-- Check the identity and preferences under the same locks used by a handoff.
-- Compare only profile columns. An inbox switch or setup step may change while
-- the editor is open and must survive a save in either order.
CREATE OR REPLACE FUNCTION pm.save_agent_profile(
  p_agent uuid, p_actor uuid, p_channel text, p_delegate uuid,
  p_before jsonb, p_identity jsonb, p_style jsonb
) RETURNS text
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pm
AS $$
DECLARE
  a pm.team_members%ROWTYPE;
  prefs pm.assistant_preferences%ROWTYPE;
  actor_role text;
  manager boolean;
BEGIN
  SELECT * INTO a FROM pm.team_members WHERE id = p_agent AND role = 'agent' FOR UPDATE;
  IF NOT FOUND OR a.delegate_of IS DISTINCT FROM p_delegate THEN RETURN 'stale'; END IF;
  SELECT role INTO actor_role FROM pm.team_members WHERE id = p_actor AND status = 'active';
  IF actor_role IS NULL OR actor_role IN ('agent', 'guest') THEN RETURN 'denied'; END IF;
  manager := pm.member_has_permission(p_actor, 'team.manage', p_channel);
  IF p_actor IS DISTINCT FROM a.delegate_of AND NOT manager AND actor_role <> 'owner'
    AND NOT EXISTS (SELECT 1 FROM pm.agent_owners WHERE agent_id = a.id AND member_id = p_actor)
    AND NOT EXISTS (
      SELECT 1 FROM pm.agent_owner_groups og JOIN pm.groups g ON g.id = og.group_id AND g.deleted_at IS NULL
      JOIN pm.group_members gm ON gm.group_id = g.id WHERE og.agent_id = a.id AND gm.member_id = p_actor
    ) THEN RETURN 'denied'; END IF;
  IF (p_style IS NOT NULL AND a.delegate_of IS NOT NULL AND p_actor <> a.delegate_of)
    OR (p_identity ? 'timezone' AND (a.delegate_of IS NOT NULL OR NOT manager)) THEN RETURN 'denied'; END IF;
  IF jsonb_build_object('name', a.name, 'avatar', a.avatar, 'title', a.title, 'description', a.description,
    'agent_role', a.agent_role, 'timezone', a.timezone) IS DISTINCT FROM (p_before->'member') THEN RETURN 'stale'; END IF;

  IF p_style IS NOT NULL THEN
    SELECT * INTO prefs FROM pm.assistant_preferences WHERE agent_id = p_agent FOR UPDATE;
    IF jsonb_build_object('tone', prefs.tone, 'personality', prefs.personality,
      'avatar_tone', prefs.avatar_tone, 'writing_style', prefs.writing_style)
        IS DISTINCT FROM (p_before->'preferences') THEN RETURN 'stale'; END IF;
    INSERT INTO pm.assistant_preferences (agent_id, writing_style, tone, personality, avatar_tone, updated_by)
      VALUES (a.id, p_style->'writing_style', p_style->>'tone', p_style->>'personality', (p_style->>'avatar_tone')::smallint, p_actor)
    ON CONFLICT (agent_id) DO UPDATE SET writing_style = excluded.writing_style, tone = excluded.tone,
      personality = excluded.personality, avatar_tone = excluded.avatar_tone, updated_by = excluded.updated_by;
  END IF;
  UPDATE pm.team_members SET name = p_identity->>'name', title = p_identity->>'title',
    avatar = p_identity->>'avatar', timezone = coalesce(p_identity->>'timezone', a.timezone),
    agent_role = CASE WHEN a.delegate_of IS NULL THEN p_identity->>'agent_role' ELSE a.agent_role END,
    description = CASE WHEN a.delegate_of IS NULL THEN p_identity->>'description' ELSE a.description END
    WHERE id = a.id;
  RETURN 'ok';
END;
$$;

REVOKE ALL ON FUNCTION pm.save_agent_profile(uuid,uuid,text,uuid,jsonb,jsonb,jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION pm.save_agent_profile(uuid,uuid,text,uuid,jsonb,jsonb,jsonb) TO service_role;

-- Private, short-lived samples. No chat, event feed or audit copies. Only the
-- current AI server that made this agent's live key can take its request.
CREATE TABLE IF NOT EXISTS pm.profile_previews (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  member_id uuid NOT NULL REFERENCES pm.team_members(id) ON DELETE CASCADE,
  request_key_id uuid REFERENCES pm.api_keys(id) ON DELETE CASCADE,
  agent_id uuid NOT NULL REFERENCES pm.team_members(id) ON DELETE CASCADE,
  server_key_id uuid NOT NULL REFERENCES pm.api_keys(id) ON DELETE CASCADE,
  instance_id text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  deadline timestamptz NOT NULL DEFAULT now() + interval '80 seconds',
  claimed_at timestamptz,
  completed_at timestamptz,
  prompt jsonb,
  answer text CHECK (length(answer) <= 4000)
);
ALTER TABLE pm.profile_previews ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON pm.profile_previews FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON pm.profile_previews TO service_role;
CREATE INDEX IF NOT EXISTS profile_previews_member ON pm.profile_previews(member_id, created_at);
CREATE INDEX IF NOT EXISTS profile_previews_agent ON pm.profile_previews(agent_id) WHERE completed_at IS NULL;
CREATE INDEX IF NOT EXISTS profile_previews_server ON pm.profile_previews(server_key_id, instance_id, created_at) WHERE prompt IS NOT NULL;
CREATE INDEX IF NOT EXISTS profile_previews_created ON pm.profile_previews(created_at);

-- Match the AI server roster. Never fall back to a former maker while
-- keys overlap, or send a queued sample to a replacement server.
CREATE OR REPLACE FUNCTION pm.profile_preview_host(p_agent uuid)
RETURNS jsonb LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT jsonb_build_object(
    'key', k.id, 'instance', h.instance_id,
    'live', h.instance_id IS NOT NULL AND h.instance_id <> ''
      AND h.reported_at > now() - interval '3 minutes'
      AND (h.accepted_at IS NULL OR h.reported_at >= h.accepted_at),
    'supported', h.version ~ '^([1-9][0-9]*[.][0-9]+|0[.]([2-9]|[1-9][0-9]+))[.][0-9]+$',
    'ready', h.provider_ready,
    'paused', t.agent_paused_at IS NOT NULL OR t.delegate_paused_at IS NOT NULL
      OR EXISTS (SELECT 1 FROM pm.business_settings b WHERE b.agents_paused_at IS NOT NULL
        OR b.api_enabled IS FALSE OR (t.delegate_of IS NOT NULL AND b.assistants_enabled IS NOT TRUE))
  )
  FROM pm.team_members t
  JOIN LATERAL (
    SELECT child.created_by_key_id, child.disabled_at, child.paused_at
    FROM pm.api_keys child
    WHERE child.team_member_id=t.id AND child.revoked_at IS NULL
      AND (child.expires_at IS NULL OR child.expires_at > now())
      AND NOT EXISTS (SELECT 1 FROM pm.api_keys s WHERE s.rotated_from=child.id)
    ORDER BY child.created_at DESC, child.id DESC LIMIT 1
  ) a ON a.paused_at IS NULL AND a.disabled_at IS NULL
  JOIN pm.api_keys k ON k.id=a.created_by_key_id
  JOIN pm.team_members u ON u.id=k.team_member_id
  JOIN pm.ai_server_heartbeats h ON h.api_key_id=k.id
  WHERE t.id=p_agent AND t.role='agent' AND t.status='active' AND t.retired_at IS NULL
    AND u.status='active' AND u.role='owner' AND k.ai_server AND 'agents.host'=ANY(k.scopes)
    AND k.revoked_at IS NULL AND k.disabled_at IS NULL AND k.paused_at IS NULL
    AND (k.expires_at IS NULL OR k.expires_at > now())
    AND NOT EXISTS (SELECT 1 FROM pm.api_keys s WHERE s.rotated_from=k.id)
    AND ((t.delegate_of IS NOT NULL AND (k.host_all_assistants OR t.id=ANY(k.host_agent_ids)))
      OR (t.delegate_of IS NULL AND t.runtime_hosted AND k.host_all_runtime_agents))
$$;

CREATE OR REPLACE FUNCTION pm.expire_profile_previews()
RETURNS void LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  UPDATE pm.profile_previews SET prompt=NULL WHERE prompt IS NOT NULL AND deadline<=now();
  DELETE FROM pm.profile_previews WHERE created_at<=now()-interval '3 minutes';
END;
$$;

CREATE OR REPLACE FUNCTION pm.queue_profile_preview(p_agent uuid, p_member uuid, p_key uuid, p_prompt jsonb)
RETURNS jsonb LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  v_host jsonb;
  v_id uuid;
  v_topic text;
BEGIN
  PERFORM pm.expire_profile_previews();
  -- Both limits survive concurrent requests through different sessions or keys.
  PERFORM pg_advisory_xact_lock(1121, hashtext(p_member::text));
  PERFORM pg_advisory_xact_lock(1122, hashtext(p_agent::text));
  IF (SELECT count(*) FROM pm.profile_previews WHERE member_id=p_member AND created_at>now()-interval '1 minute') >= 5 THEN
    RETURN '{"error":"rate"}'::jsonb;
  END IF;
  IF EXISTS (SELECT 1 FROM pm.profile_previews WHERE (member_id=p_member OR agent_id=p_agent)
      AND completed_at IS NULL AND deadline>now()) THEN RETURN '{"error":"busy"}'::jsonb; END IF;
  v_host := pm.profile_preview_host(p_agent);
  IF NOT coalesce(v_host @> '{"live":true,"supported":true,"ready":true,"paused":false}', false) THEN
    RETURN '{"error":"unavailable"}'::jsonb;
  END IF;
  INSERT INTO pm.profile_previews (member_id, request_key_id, agent_id, server_key_id, instance_id, prompt)
    VALUES (p_member, p_key, p_agent, (v_host->>'key')::uuid, v_host->>'instance', p_prompt) RETURNING id INTO v_id;
  SELECT topic INTO v_topic FROM pm.runtime_wakes WHERE api_key_id=(v_host->>'key')::uuid
    AND instance_id=v_host->>'instance' AND expires_at>now();
  IF v_topic IS NOT NULL THEN
    BEGIN
      PERFORM realtime.send('{}'::jsonb,'wake',v_topic,true);
    EXCEPTION WHEN OTHERS THEN
      -- With no Realtime, the feed or roster still picks it up.
      NULL;
    END;
  END IF;
  RETURN jsonb_build_object('id',v_id);
END;
$$;

CREATE OR REPLACE FUNCTION pm.pending_profile_previews(p_key uuid, p_instance text)
RETURNS TABLE(id uuid, agent_id uuid) LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  -- Also clean up on installations without pg_cron.
  PERFORM pm.expire_profile_previews();
  RETURN QUERY SELECT j.id, j.agent_id FROM pm.profile_previews j
    WHERE j.server_key_id=p_key AND j.instance_id=p_instance AND j.prompt IS NOT NULL AND j.deadline>now()
      AND pm.profile_preview_host(j.agent_id) @> jsonb_build_object('key',p_key,'instance',p_instance,
        'live',true,'supported',true,'ready',true,'paused',false)
    ORDER BY j.created_at, j.id LIMIT 20;
END;
$$;

CREATE OR REPLACE FUNCTION pm.claim_profile_preview(p_id uuid, p_key uuid, p_instance text)
RETURNS jsonb LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  v_job pm.profile_previews;
BEGIN
  SELECT * INTO v_job FROM pm.profile_previews WHERE id=p_id AND server_key_id=p_key
    AND instance_id=p_instance AND prompt IS NOT NULL AND deadline>now() FOR UPDATE;
  IF NOT FOUND OR NOT coalesce(pm.profile_preview_host(v_job.agent_id) @> jsonb_build_object(
      'key',p_key,'instance',p_instance,'live',true,'supported',true,'ready',true,'paused',false), false) THEN
    RETURN NULL;
  END IF;
  UPDATE pm.profile_previews SET prompt=NULL, claimed_at=now(), deadline=now()+interval '55 seconds' WHERE id=p_id;
  RETURN v_job.prompt || jsonb_build_object('agent_id',v_job.agent_id);
END;
$$;

CREATE OR REPLACE FUNCTION pm.complete_profile_preview(p_id uuid, p_key uuid, p_instance text, p_answer text, p_usage jsonb)
RETURNS jsonb LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  v_job pm.profile_previews;
BEGIN
  SELECT * INTO v_job FROM pm.profile_previews WHERE id=p_id AND server_key_id=p_key AND instance_id=p_instance
    AND claimed_at IS NOT NULL AND created_at>now()-interval '3 minutes' FOR UPDATE;
  IF NOT FOUND OR NOT coalesce(pm.profile_preview_host(v_job.agent_id) @> jsonb_build_object(
      'key',p_key,'instance',p_instance,'live',true), false) THEN RETURN NULL; END IF;
  IF v_job.completed_at IS NOT NULL THEN RETURN '{"completed":true}'::jsonb; END IF;
  -- A timeout drops the answer. Still account for usage already incurred.
  UPDATE pm.profile_previews SET completed_at=now(), answer=CASE WHEN deadline>now() THEN p_answer END WHERE id=p_id;
  IF p_usage IS NOT NULL THEN
    INSERT INTO pm.agent_activities (agent_id,activity_type,title,metadata)
    VALUES (v_job.agent_id,'usage.recorded','Profile preview',jsonb_build_object(
      'source_usage_id','profile-preview:'||p_id::text,'model',p_usage->>'model','provider',p_usage->>'provider',
      'input_tokens',p_usage->'input_tokens','output_tokens',p_usage->'output_tokens','cached_tokens',p_usage->'cached_tokens',
      'cost_usd',0,'cost_status','unknown','recorded_at',now()));
    RETURN jsonb_build_object('metered',v_job.agent_id);
  END IF;
  RETURN '{"completed":true}'::jsonb;
END;
$$;

REVOKE ALL ON FUNCTION pm.profile_preview_host(uuid), pm.expire_profile_previews(),
  pm.queue_profile_preview(uuid,uuid,uuid,jsonb), pm.pending_profile_previews(uuid,text),
  pm.claim_profile_preview(uuid,uuid,text), pm.complete_profile_preview(uuid,uuid,text,text,jsonb)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION pm.profile_preview_host(uuid), pm.expire_profile_previews(),
  pm.queue_profile_preview(uuid,uuid,uuid,jsonb), pm.pending_profile_previews(uuid,text),
  pm.claim_profile_preview(uuid,uuid,text), pm.complete_profile_preview(uuid,uuid,text,text,jsonb)
  TO service_role;

DO $do$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_available_extensions WHERE name='pg_cron') THEN
    CREATE EXTENSION IF NOT EXISTS pg_cron;
    PERFORM cron.schedule('pm-expire-profile-previews', '* * * * *', $job$SELECT pm.expire_profile_previews();$job$);
  END IF;
END;
$do$;
