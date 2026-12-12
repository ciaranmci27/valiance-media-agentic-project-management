import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createFullSchemaDatabase } from './full-schema-db';

export async function verifyRuntimeWake() {
  const db = await createFullSchemaDatabase();
  try {
    const lease = async (instance = 'mine') => (await db.query<{ result: { topic: string; pending: string[] } | null }>(
      "SELECT pm.runtime_wake_lease($1, $2) AS result", [key, instance])).rows[0].result;
    const id = async (sql: string, values: string[] = []) => (await db.query<{ id: string }>(sql + ' RETURNING id', values)).rows[0].id;
    const owner = await id("INSERT INTO pm.team_members (name,email,role) VALUES ('Olivia','olivia@example.com','owner')");
    const bot = await id("INSERT INTO pm.team_members (name,email,role,runtime_hosted) VALUES ('Bot','bot@example.com','agent',true)");
    const other = await id("INSERT INTO pm.team_members (name,email,role) VALUES ('Other','other@example.com','agent')");
    const key = await id("INSERT INTO pm.api_keys (name,key_prefix,key_hash,team_member_id,scopes,permissions,ai_server,host_all_runtime_agents) VALUES ('Server','pk_live','test',$1,ARRAY['agents.host'],'scoped',true,true)", [owner]);
    await db.query("INSERT INTO pm.ai_server_heartbeats (api_key_id,instance_id,reported_at) VALUES ($1,'mine',now())", [key]);
    assert.equal(await lease(), null, 'no Realtime on a bare database');
    await db.exec(`
      CREATE SCHEMA IF NOT EXISTS realtime;
      CREATE TABLE realtime.messages (topic text, extension text, payload jsonb, event text, private boolean);
      CREATE FUNCTION realtime.topic() RETURNS text LANGUAGE sql AS $$ SELECT current_setting('realtime.topic',true) $$;
      CREATE FUNCTION realtime.send(jsonb,text,text,boolean) RETURNS void LANGUAGE sql AS $$
        INSERT INTO realtime.messages VALUES ($3,'broadcast',$1,$2,$4) $$;`);
    const sql = readFileSync(join(__dirname, '../supabase/migrations/20261212700000_runtime_wake.sql'), 'utf8');
    await db.exec(sql);
    await db.exec(sql);
    assert.equal(await lease('rival'), null);
    const first = await lease();
    assert.match(first!.topic, /^pm:wake:[a-f0-9]{64}$/);
    assert.equal((await lease())!.topic, first!.topic);
    const connection = await id("INSERT INTO pm.chat_connections (provider,external_workspace_id,display_name,credentials) VALUES ('slack','T1','Slack','pm1:x')");
    const chat = (agent: string) => id("INSERT INTO pm.chat_messages (connection_id,direction,status,conversation_id,agent_id,member_id,text) VALUES ($1,'inbound','pending','D1',$2,$3,'private')", [connection,agent,owner]);
    await chat(other);
    assert.deepEqual((await lease())!.pending, []);
    await chat(bot);
    assert.deepEqual((await lease())!.pending, [bot]);
    assert.deepEqual((await db.query('SELECT * FROM realtime.messages')).rows, [
      { topic: first!.topic, extension: 'broadcast', payload: {}, event: 'wake', private: true },
    ]);
    await db.query("UPDATE pm.chat_messages SET status='unanswered',handled_at=now() WHERE agent_id=$1", [bot]);
    assert.deepEqual((await lease())!.pending, [bot], 'a recent unanswered request must be retried');
    await db.query("UPDATE pm.chat_messages SET created_at=now()-interval '25 hours' WHERE agent_id=$1", [bot]);
    assert.deepEqual((await lease())!.pending, []);
    await db.exec("UPDATE pm.runtime_wakes SET expires_at=now()-interval '1 second'");
    await chat(bot);
    assert.notEqual((await lease())!.topic, first!.topic);
    await db.query('UPDATE pm.api_keys SET revoked_at=now() WHERE id=$1', [key]);
    await chat(bot);
    assert.equal(await lease(), null);
    assert.equal((await db.query('SELECT * FROM realtime.messages')).rows.length, 1);
  } finally {
    await db.close();
  }
}
