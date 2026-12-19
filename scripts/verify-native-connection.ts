import assert from 'node:assert/strict';
import { createFullSchemaDatabase } from './full-schema-db';

async function check() {
  const db = await createFullSchemaDatabase();
  try {
    const { rows } = await db.query("INSERT INTO pm.api_keys(name,key_hash,key_prefix,scopes) VALUES ('Test','fixture','test','{tasks.read}') RETURNING permissions, scopes");
    assert.deepEqual(rows, [{ permissions: 'scoped', scopes: ['tasks.read'] }]);
    await assert.rejects(db.exec("INSERT INTO pm.team_members(name,email,role,runtime_takeover_key_id) VALUES ('Test','x@example.test','agent',gen_random_uuid())"), /takeover/);
    await db.exec("INSERT INTO pm.team_members(name,email,role) VALUES ('Helper','helper@example.test','agent')");
    const old = `INSERT INTO pm.api_keys(name, key_hash, key_prefix, permissions, team_member_id, scopes)
      SELECT 'Legacy','old','test','full',id,'{tasks.read}' FROM pm.team_members WHERE email='helper@example.test'`;
    await assert.rejects(db.exec(old), /agent_key_format/);
    await db.exec('ALTER TABLE pm.api_keys DISABLE TRIGGER guard_agent_key_format');
    await db.exec(old);
    await db.exec('ALTER TABLE pm.api_keys ENABLE TRIGGER guard_agent_key_format');
    await assert.rejects(db.exec(`SELECT pm.rotate_api_key_with_lineage(id,'test','new',team_member_id,null,0,null)
      FROM pm.api_keys WHERE key_hash = 'old'`), /agent_key_format/);
    assert.deepEqual((await db.query("SELECT permissions,expires_at FROM pm.api_keys WHERE key_hash IN ('old','new')")).rows,
      [{ permissions: 'full', expires_at: null }]);
  } finally {
    await db.close();
  }
}
void check();
