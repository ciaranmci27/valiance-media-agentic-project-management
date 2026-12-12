-- Ephemeral, content-free hints. A hint can only prompt an authenticated
-- /events read. Neither an agent id nor a message id crosses Realtime.
CREATE TABLE IF NOT EXISTS pm.runtime_wakes (
  api_key_id uuid PRIMARY KEY REFERENCES pm.api_keys(id) ON DELETE CASCADE,
  instance_id text NOT NULL,
  topic text NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL
);
ALTER TABLE pm.runtime_wakes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON pm.runtime_wakes FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON pm.runtime_wakes TO service_role;

-- The runtime has no user session. Its short-lived, random topic is a
-- receive-only capability. It never shares the browser chat namespace.
DO $$
BEGIN
  IF to_regclass('realtime.messages') IS NOT NULL AND to_regprocedure('realtime.topic()') IS NOT NULL
      AND to_regprocedure('realtime.send(jsonb,text,text,boolean)') IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'realtime' AND tablename = 'messages' AND policyname = 'pm: runtime wake') THEN
    EXECUTE $policy$CREATE POLICY "pm: runtime wake" ON realtime.messages FOR SELECT TO anon USING (
      extension = 'broadcast' AND topic = (SELECT realtime.topic())
      AND topic ~ '^pm:wake:[0-9a-f]{64}$'
    )$policy$;
  END IF;
EXCEPTION WHEN insufficient_privilege OR undefined_column THEN
  RAISE NOTICE 'Runtime wake unavailable. Keep long polling.';
END $$;

CREATE OR REPLACE FUNCTION pm.runtime_wake_lease(p_key uuid, p_instance text)
RETURNS jsonb LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  v_lease pm.runtime_wakes%ROWTYPE;
  v_key pm.api_keys%ROWTYPE;
  v_pending uuid[];
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_policies WHERE schemaname='realtime' AND tablename='messages' AND policyname='pm: runtime wake')
     OR to_regprocedure('realtime.send(jsonb,text,text,boolean)') IS NULL THEN RETURN NULL; END IF;
  SELECT k.* INTO v_key FROM pm.api_keys k JOIN pm.ai_server_heartbeats h ON h.api_key_id=k.id
    JOIN pm.team_members u ON u.id=k.team_member_id
    WHERE k.id=p_key AND k.ai_server AND k.revoked_at IS NULL AND k.disabled_at IS NULL AND k.paused_at IS NULL
      AND (k.expires_at IS NULL OR k.expires_at > now()) AND u.status='active' AND u.role='owner'
      AND h.instance_id=p_instance AND h.reported_at>now()-interval '3 minutes';
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT * INTO v_lease FROM pm.runtime_wakes WHERE api_key_id=p_key;
  IF NOT FOUND OR v_lease.instance_id <> p_instance OR v_lease.expires_at < now()+interval '90 seconds' THEN
    INSERT INTO pm.runtime_wakes (api_key_id,instance_id,topic,expires_at)
      VALUES (p_key,p_instance,'pm:wake:' || replace(gen_random_uuid()::text || gen_random_uuid()::text,'-',''),now()+interval '15 minutes')
      ON CONFLICT (api_key_id) DO UPDATE SET instance_id=excluded.instance_id,topic=excluded.topic,expires_at=excluded.expires_at
      RETURNING * INTO v_lease;
  END IF;
  -- One recovery check across all agents, including chat held while paused.
  SELECT array_agg(DISTINCT m.agent_id) INTO v_pending
    FROM pm.chat_messages m JOIN pm.team_members t ON t.id=m.agent_id
    WHERE m.direction='inbound' AND (m.status IN ('pending','notified')
        OR (m.status='unrouted' AND m.handled_at IS NULL)
        OR (m.status='unanswered' AND m.created_at > now()-interval '1 day'))
      AND t.status='active' AND t.role='agent' AND (
        t.id=ANY(v_key.host_agent_ids) OR (v_key.host_all_assistants AND t.delegate_of IS NOT NULL)
        OR (v_key.host_all_runtime_agents AND t.runtime_hosted AND t.delegate_of IS NULL));
  RETURN jsonb_build_object('topic',v_lease.topic,'pending',coalesce(v_pending,ARRAY[]::uuid[]));
END $$;
REVOKE ALL ON FUNCTION pm.runtime_wake_lease(uuid,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION pm.runtime_wake_lease(uuid,text) TO service_role;

CREATE OR REPLACE FUNCTION pm.runtime_wake_notify()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_topic text;
BEGIN
  FOR v_topic IN
    SELECT w.topic FROM pm.runtime_wakes w
      JOIN pm.api_keys k ON k.id=w.api_key_id
      JOIN pm.ai_server_heartbeats h ON h.api_key_id=w.api_key_id AND h.instance_id=w.instance_id
      JOIN pm.team_members u ON u.id=k.team_member_id
      JOIN pm.team_members t ON t.id=NEW.member_id
    WHERE w.expires_at>now() AND h.reported_at>now()-interval '3 minutes'
      AND k.ai_server AND k.revoked_at IS NULL AND k.disabled_at IS NULL AND k.paused_at IS NULL
      AND (k.expires_at IS NULL OR k.expires_at>now()) AND u.status='active' AND u.role='owner'
      AND t.status='active' AND t.role='agent' AND (
        t.id=ANY(k.host_agent_ids) OR (k.host_all_assistants AND t.delegate_of IS NOT NULL)
        OR (k.host_all_runtime_agents AND t.runtime_hosted AND t.delegate_of IS NULL))
  LOOP
    PERFORM realtime.send('{}'::jsonb,'wake',v_topic,true);
  END LOOP;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  -- Delivery must survive an unavailable Realtime service.
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION pm.runtime_wake_notify() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION pm.runtime_wake_notify() TO service_role;
CREATE OR REPLACE TRIGGER runtime_wake_notify AFTER INSERT ON pm.event_feed
  FOR EACH ROW WHEN (NEW.event_type IN ('chat.message','chat.stop','question.answered','question.cancelled','task.assigned'))
  EXECUTE FUNCTION pm.runtime_wake_notify();
