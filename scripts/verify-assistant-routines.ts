import assert from 'node:assert/strict';
import { nextRoutineAt, readRoutines, routineSettingSchema, type RoutineSetting } from '../src/lib/assistant-routines';
import { saveRoutine, scheduleDraft } from '../src/components/ai/assistant/routine-schedule';
import { WorkspaceApiError } from '../src/lib/agent-workspace';

const sunday = { id: 'open-asks', time: '02:30', weekdays: [0], timezone: 'America/New_York', enabled: true } as const;
const setting = { ...sunday, weekdays: [0] } satisfies RoutineSetting;
assert.equal(nextRoutineAt(setting, new Date('2026-03-08T05:00Z')), '2026-03-08T07:00:00.000Z');
assert.equal(nextRoutineAt({ ...setting, time: '01:30' }, new Date('2026-11-01T05:45Z')), '2026-11-08T06:30:00.000Z');
assert.equal(nextRoutineAt({ ...setting, enabled: false }), null);
assert.equal(nextRoutineAt({ id: 'triage', enabled: true }, new Date('2026-01-01T09:59Z')), '2026-01-01T10:00:00.000Z');
assert.deepEqual(readRoutines([{ ...setting, enabled: false }, setting]), [{ ...setting, enabled: false }]);
const localPause = { id: 'open-asks', enabled: false } as const;
assert.deepEqual(readRoutines([localPause]), [localPause]);
assert.ok(!routineSettingSchema.safeParse({ ...localPause, enabled: true }).success);
for (const bad of [{ time: '24:15' }, { id: 'triage' }, { timezone: '+03:00' }, { timezone: 'No/Where' }, { prompt: 'text' }, { weekdays: [] }, { weekdays: [1,1] }]) {
  assert.ok(!routineSettingSchema.safeParse({ ...sunday, ...bad }).success);
}


// The schedule window opens ready to save, and a saved schedule opens as it is.
const fresh = scheduleDraft(null, 'America/Phoenix');
assert.deepEqual(fresh, { time: '08:00', timezone: 'America/Phoenix', weekdays: [1, 2, 3, 4, 5] });
assert.ok(routineSettingSchema.safeParse({ id: 'email-summary', enabled: true, ...fresh }).success);
assert.deepEqual(scheduleDraft(localPause, 'UTC').weekdays, [1, 2, 3, 4, 5]);
assert.deepEqual(scheduleDraft(setting, 'UTC'), { time: '02:30', timezone: 'America/New_York', weekdays: [0] });

async function verify() {
  const { createFullSchemaDatabase } = await import('./full-schema-db');
  const { startFakePostgrest } = await import('./fake-postgrest');
  const { types } = await import('@electric-sql/pglite');
  const { createHash, randomUUID } = await import('node:crypto');
  const { NextRequest } = await import('next/server');
  const db = await createFullSchemaDatabase();
  db.parsers[types.TIMESTAMPTZ] = value => value;
  const server = await startFakePostgrest(db, { strictColumns: true });
  try {
    Object.assign(process.env, { NEXT_PUBLIC_SUPABASE_URL: server.url, SUPABASE_SERVICE_ROLE_KEY: 'fake-service-key', NEXT_PUBLIC_SUPABASE_ANON_KEY: 'fake-anon-key' });
    const { getServiceClient } = await import('../src/lib/api/supabase-service');
    const { resolveMemberAccess } = await import('../src/lib/api/access');
    const { assistantRoutines, saveAssistantRoutine, routineAllowed } = await import('../src/lib/api/assistant-routines');
    const { PUT } = await import('../src/app/api/v1/agents/me/assistant-routines/[id]/outcome/route');
    const draftOnly = { runtime: 'custom' as const, actions: ['inbox.drafts'], supported_routines: ['triage'], canSignal: true };
    assert.ok(routineAllowed('triage', draftOnly, null));
    assert.ok(!routineAllowed('triage', { ...draftOnly, runtime: 'stock' }, ['triage']));
    assert.ok(routineAllowed('triage', { ...draftOnly, runtime: 'stock', local_routines: [] }, ['triage']));
    assert.ok(!routineAllowed('triage', { ...draftOnly, runtime: 'stock', actions: ['inbox.read'] }, ['triage']));
    assert.ok(!routineAllowed('triage', { ...draftOnly, canSignal: false }, null));
    const asks = { runtime: 'custom' as const, actions: ['tasks.read', 'comments.read'], supported_routines: ['open-asks'], canSignal: false };
    assert.ok(routineAllowed('open-asks', asks, null));
    assert.ok(!routineAllowed('open-asks', { ...asks, runtime: 'stock' }, ['open-asks']));
    assert.ok(routineAllowed('open-asks', { ...asks, runtime: 'stock', actions: [...asks.actions,'questions.read'] }, ['open-asks']));
    const service = getServiceClient();
    const query = async (sql: string, values: unknown[] = []) => {
      await db.exec('RESET ROLE');
      return (await db.query(sql, values)).rows;
    };
    const me = randomUUID(), agent = randomUUID(), other = randomUUID();
    await query('UPDATE pm.workspace_modules SET enabled = true');
    await query("INSERT INTO pm.business_settings (business_name) SELECT 'Test' WHERE NOT EXISTS (SELECT 1 FROM pm.business_settings)");
    await query('UPDATE pm.business_settings SET assistants_enabled = true');
    await query(`INSERT INTO pm.team_members(id, name, email, role) VALUES
      ($1,'Pat','pat@example.com','member'), ($2,'Kai','kai@example.com','member')`, [me,other]);
    await query("INSERT INTO pm.team_members(id,name,email,role,delegate_of) VALUES ($1,'Helper','helper@example.com','agent',$2)", [agent,me]);
    const key = async (parent: string | null = null) => {
      const id = randomUUID(), secret = 'pk_live_' + randomUUID().replaceAll('-', '');
      await query(`INSERT INTO pm.api_keys(id,name,key_prefix,key_hash,team_member_id,scopes,permissions,created_by_key_id)
        VALUES ($1,'Test','pk_live',$2,$3,'{tasks.read}','scoped',$4)`, [id,createHash('sha256').update(secret).digest('hex'),agent,parent]);
      return { id, secret };
    };
    const first = await key(), second = await key();
    const report = (keyId: string, actions: string[], runtime = 'custom') => query(`INSERT INTO pm.assistant_key_support(api_key_id,agent_id,person_id,actions,routines,runtime)
      VALUES ($1,$2,$3,$4,'{open-asks,invoice-drafts}',$5) ON CONFLICT (api_key_id) DO UPDATE SET actions = EXCLUDED.actions, runtime = EXCLUDED.runtime, reported_at = now()`, [keyId,agent,me,actions,runtime]);
    const access = (await resolveMemberAccess(service, me))!;
    const view = () => assistantRoutines(service, me, access);
    const change = (setting: RoutineSetting, version: string | null) => saveAssistantRoutine(service, me, access, { setting, version, agent_id: agent });
    assert.deepEqual((await view()).routines, []);
    await assert.rejects(assistantRoutines(service, other, access), { statusCode: 403 });
    await report(first.id, ['tasks.read']);
    await report(second.id, ['comments.read']);
    const start = await view();
    assert.equal(start.manual, true, 'a custom runtime may already have local schedules');
    assert.ok(!start.routines.some(row => row.available), 'two incomplete keys cannot combine their actions');
    await assert.rejects(change(setting, start.version), { statusCode: 403 });
    await report(first.id, asks.actions);
    const localPaused = await change(localPause, start.version);
    assert.deepEqual(localPaused.routines[0].setting, localPause);
    const resume = (version: string | null) => saveAssistantRoutine(service, me, access, {
      agent_id: agent, version, setting: { id: 'open-asks', use_local: true },
    });
    const resumed = await resume(localPaused.version);
    assert.equal(resumed.routines[0].setting, null);
    assert.equal(resumed.routines[0].next_at, null);
    const enabled = await change(setting, resumed.version);
    await assert.rejects(resume(enabled.version), { statusCode: 403 });
    assert.ok(enabled.routines.find(row => row.id === 'open-asks')?.next_at);
    assert.ok(!enabled.routines.find(row => row.id === 'invoice-drafts')?.setting, 'no invented defaults');
    await assert.rejects(change(setting, start.version), { statusCode: 409 });
    // The schedule window opened on the old version: the same typed schedule saves on the second press.
    let reads = 0;
    const api = async (_url: string, init?: { body?: unknown }) => {
      if (!init) { reads++; return view(); }
      const { setting: typed, version } = init.body as { setting: RoutineSetting; version: string | null };
      return change(typed, version).catch((error) => { throw new WorkspaceApiError(error.message, error.statusCode, error.code, error.details); });
    };
    const typed = { ...setting, time: '11:45' };
    const conflicted = await saveRoutine(api as never, agent, typed, start.version);
    assert.ok(conflicted.conflict && reads === 1, 'a conflict loads the current routines');
    assert.equal(conflicted.view.version, enabled.version);
    const settled = await saveRoutine(api as never, agent, typed, conflicted.view.version);
    assert.ok(!settled.conflict);
    assert.equal((settled.view.routines.find(row => row.id === 'open-asks')?.setting as { time: string }).time, '11:45');
    const refused = async () => { throw new WorkspaceApiError('Unavailable', 403); };
    await assert.rejects(saveRoutine(refused, agent, typed, settled.view.version), { status: 403 }, 'only a conflict is recovered');
    await change(setting, settled.view.version);
    const send = async (secret: string, outcome: object) => {
      const res = await PUT(new NextRequest('http://localhost/api/v1/agents/me/assistant-routines/open-asks/outcome', {
        method: 'PUT', headers: { 'x-api-key': secret, 'content-type': 'application/json' }, body: JSON.stringify(outcome),
      }), { params: Promise.resolve({ id: 'open-asks' }) });
      return { status: res.status, ...await res.json() };
    };
    const now = Date.now();
    const result = { status: 'success', started_at: new Date(now - 1000).toISOString(), finished_at: new Date(now).toISOString() };
    assert.equal((await send(first.secret, { ...result, prompt: 'private' })).status, 422);
    assert.equal((await send(second.secret, result)).status, 403);
    const accepted = await send(first.secret, result);
    assert.equal(accepted.status, 200, JSON.stringify(accepted));
    assert.deepEqual(accepted.data, { id: 'open-asks', ...result });
    await send(first.secret, { ...result, status: 'failed', started_at: new Date(now - 3000).toISOString() });
    await query("UPDATE pm.assistant_key_support SET reported_at = now() - interval '49 hours'");
    assert.equal((await send(first.secret, result)).status, 403);
    const stale = await view();
    assert.equal(stale.routines[0].outcome?.status, 'success');
    assert.ok(!stale.routines[0].available && !stale.routines[0].next_at);
    const paused = await change({ ...setting, time: '10:00', enabled: false }, stale.version);
    assert.deepEqual(paused.routines[0].setting, { ...setting, enabled: false });
    await assert.rejects(change(setting, paused.version), { statusCode: 403 });
    await report(second.id, asks.actions);
    await query('UPDATE pm.api_keys SET revoked_at=now() WHERE id=$1', [first.id]);
    const rotated = await view();
    assert.ok(rotated.routines[0].available && rotated.routines[0].outcome?.status === 'success' && !rotated.routines[0].next_at);
    const retained = await change(localPause, rotated.version);
    assert.deepEqual(retained.routines[0].setting, { ...setting, enabled: false }, 'pausing never erases a saved schedule');
    await assert.rejects(resume(retained.version), { statusCode: 403 });
    const limited = await assistantRoutines(service, me, { ...access, modules: ['agents'] });
    assert.ok(!limited.routines.some(row => row.id === 'invoice-drafts'));
    // Managed key lineage cannot tell us which routines the installation runs.
    const host = randomUUID();
    await query(`INSERT INTO pm.api_keys(id,name,key_prefix,key_hash,team_member_id,scopes,permissions,ai_server)
      VALUES ($1,'Server','pk_live',$2,$3,'{agents.host}','scoped',true)`, [host, randomUUID(), other]);
    await query('UPDATE pm.api_keys SET revoked_at=now() WHERE id=$1', [second.id]);
    const managed = await key(host);
    await query("UPDATE pm.team_members SET agent_profile='lean-assistant' WHERE id=$1", [agent]);
    await query("UPDATE pm.assistant_preferences SET routines='[]' WHERE agent_id=$1", [agent]);
    await report(managed.id, asks.actions);
    const custom = await view();
    assert.equal(custom.manual, true, 'a managed key can be used by a custom runtime with local schedules');
    assert.ok(custom.routines[0].available && custom.routines[0].local && !custom.routines[0].setting);
    assert.equal((await send(managed.secret, result)).status, 200);
    const stopped = await change(localPause, custom.version);
    assert.equal((await send(managed.secret, result)).status, 403);
    await resume(stopped.version);
    const { GET: status } = await import('../src/app/api/v1/agents/me/status/route');
    const { PUT: register } = await import('../src/app/api/v1/agents/me/assistant-support/route');
    const { listAiServerAgents } = await import('../src/lib/api/ai-server');
    const context = { params: Promise.resolve({}) };
    const previous = async (secret: string) => {
      const res = await status(new NextRequest('http://localhost/api/v1/agents/me/status', {
        headers: { 'x-api-key': secret },
      }), context);
      const json = await res.json();
      assert.equal(res.status, 200, JSON.stringify(json));
      return json.data.assistant_access;
    };
    const update = (body: object, secret: string) => register(new NextRequest('http://localhost/api/v1/agents/me/assistant-support', {
      method: 'PUT', headers: { 'x-api-key': secret, 'content-type': 'application/json' },
      body: JSON.stringify({ version: 1, actions: ['tasks.read'], ...body }),
    }), context);
    const peer = await key(host);
    await report(peer.id, asks.actions, 'stock');
    assert.equal((await send(peer.secret, result)).status, 403, 'a stock report cannot borrow custom defaults');
    await report(peer.id, [...asks.actions, 'questions.read'], 'stock');
    assert.equal((await send(peer.secret, result)).status, 403, 'stock requires an explicit schedule even in overlap');
    assert.equal((await send(managed.secret, result)).status, 200, 'the custom key keeps its own local defaults');
    await query("UPDATE pm.assistant_key_support SET routines='{invoice-drafts}' WHERE api_key_id=$1", [managed.id]);
    const mixed = await view();
    assert.ok(mixed.manual && mixed.routines.find(row => row.id === 'invoice-drafts')?.local);
    assert.equal(mixed.routines.find(row => row.id === 'open-asks')?.local, false, 'a stock-only routine never uses another routine’s local schedule');
    await assert.rejects(change(localPause, mixed.version), { statusCode: 403 });
    await query("UPDATE pm.assistant_key_support SET routines='{open-asks,invoice-drafts}' WHERE api_key_id=$1", [managed.id]);
    await query('UPDATE pm.api_keys SET revoked_at=now() WHERE id=$1', [peer.id]);
    await report(managed.id, [...asks.actions, 'questions.read'], 'stock');
    const stock = await view();
    assert.ok(!stock.manual && stock.routines[0].available && !stock.routines[0].setting && !stock.routines[0].next_at);
    assert.equal((await send(managed.secret, result)).status, 403);
    await assert.rejects(change(localPause, stock.version), { statusCode: 403 });
    const stockReport = { runtime: 'stock', actions: [...asks.actions, 'questions.read'], routines: ['open-asks'] };
    assert.deepEqual((await previous(managed.secret)).local_routines, []);
    assert.equal((await update({ ...stockReport, local_routines: ['triage'] }, managed.secret)).status, 422);
    const registered = await update({ ...stockReport, local_routines: ['open-asks'] }, managed.secret);
    assert.equal(registered.status, 200);
    assert.deepEqual((await registered.json()).data.local_routines, ['open-asks']);
    assert.deepEqual((await previous(managed.secret)).local_routines, ['open-asks']);
    assert.ok((await view()).routines[0].local);
    assert.equal((await send(managed.secret, result)).status, 200);
    const stockPaused = await change(localPause, stock.version);
    assert.equal((await send(managed.secret, result)).status, 403);
    const restored = await resume(stockPaused.version);
    assert.equal((await send(managed.secret, result)).status, 200);
    assert.equal((await update({ ...stockReport, local_routines: [] }, managed.secret)).status, 200);
    assert.equal((await send(managed.secret, result)).status, 403);
    assert.equal((await update({ ...stockReport, local_routines: ['open-asks'] }, managed.secret)).status, 200);
    assert.equal((await update(stockReport, managed.secret)).status, 200, 'older runtime resets the declaration');
    assert.equal((await send(managed.secret, result)).status, 403);
    const scheduled = await change(setting, restored.version);
    assert.ok(scheduled.routines[0].next_at);
    assert.equal((await send(managed.secret, result)).status, 200);
    const incomplete = await key(host);
    await report(incomplete.id, asks.actions, 'stock');
    assert.equal((await send(incomplete.secret, result)).status, 403, 'another stock key cannot supply a missing question action');
    await report(incomplete.id, asks.actions);
    assert.equal((await send(incomplete.secret, result)).status, 200, 'a custom report uses its own prerequisites');
    await change(localPause, scheduled.version);
    assert.equal((await send(incomplete.secret, result)).status, 403);
    assert.equal((await send(managed.secret, result)).status, 403);
    assert.ok(!routineAllowed('open-asks', { ...asks, runtime: null }, null));
    assert.ok(!routineAllowed('open-asks', { ...asks, runtime: 'stock', actions: [...asks.actions, 'questions.read'] }, null));
    assert.ok(routineAllowed('open-asks', asks, []), 'stock tools do not cap a custom runtime');
    assert.equal(stale.manual, false, 'an expired declaration must never imply active local defaults');
    await db.exec('ALTER TABLE pm.assistant_key_support RENAME COLUMN local_routines TO pending_local');
    assert.equal((await previous(managed.secret)).local_routines, undefined);
    assert.equal((await previous(managed.secret)).reported_runtime, 'stock');
    assert.equal((await update({ ...stockReport, local_routines: [] }, managed.secret)).status, 503);
    assert.equal((await update(stockReport, managed.secret)).status, 200);
    // Exercise the public reads with the pre-onboarding schema. This database
    // is disposable. Keep actual support rows in place, including an empty one.
    await query('UPDATE pm.api_keys SET host_all_assistants=true WHERE id=$1', [host]);
    await query("UPDATE pm.assistant_key_support SET actions='{}' WHERE api_key_id=$1", [incomplete.id]);
    await db.exec(`
      ALTER TABLE pm.assistant_key_support RENAME COLUMN routines TO pending_routines;
      ALTER TABLE pm.assistant_key_support RENAME COLUMN runtime TO pending_runtime;
      ALTER TABLE pm.assistant_preferences RENAME COLUMN routines TO pending_routines;
      ALTER TABLE pm.assistant_preferences RENAME COLUMN routine_person_id TO pending_person;
      ALTER TABLE pm.assistant_preferences RENAME COLUMN inbox_ids TO pending_inboxes;
      ALTER TABLE pm.assistant_delegations RENAME TO pending_delegations;
      ALTER TABLE pm.assistant_delegation_defaults RENAME TO pending_defaults;
      ALTER FUNCTION pm.manual_assistant_ids(uuid[]) RENAME TO pending_manual_ids;
    `);
    const legacy = await previous(managed.secret);
    assert.equal(legacy.reported_runtime, 'custom');
    assert.deepEqual(legacy.supported_routines, []);
    assert.deepEqual(legacy.routines, []);
    assert.ok(legacy.actions.some((a: { id: string }) => a.id === 'tasks.read'));
    assert.deepEqual((await previous(incomplete.secret)).actions, [], 'empty support never falls back to legacy actions');
    assert.equal((await update({ runtime: 'stock', routines: ['triage'] }, incomplete.secret)).status, 503);
    assert.deepEqual((await previous(incomplete.secret)).supported_actions, []);
    assert.equal((await update({}, incomplete.secret)).status, 200);
    assert.deepEqual((await previous(incomplete.secret)).supported_actions, ['tasks.read']);
    const roster = await listAiServerAgents(service, { access, apiKeyId: host, memberId: me, scopes: ['agents.host'] }, { offset: 0, limit: 10 });
    const row = roster.rows.find(r => r.id === agent);
    assert.ok(row && !row.needs_key && !row.assistant_routines?.length);
    assert.equal(row.key_management, 'manual', 'no automatic takeover until PM can prove key ownership');
    console.log('Routine scheduling, permission, rotation and outcome checks passed');
  } finally {
    await server.close();
    await db.close();
  }
}
verify().catch(error => { console.error(error); process.exitCode = 1; });
