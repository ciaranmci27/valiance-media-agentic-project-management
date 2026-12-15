import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { NextRequest } from 'next/server';
import { createFullSchemaDatabase } from './full-schema-db';
import { startFakePostgrest } from './fake-postgrest';

async function verify() {
  const { PM_TOOLS } = await import('../src/lib/mcp/tools');
  const { endpoints, getEndpointScopes } = await import('../src/app/api/docs/docs-data');
  const { isPeopleOnlyWrite, riskOf } = await import('../src/lib/api/write-risk');
  const profile = '/api/v1/agents/{id}/profile';
  const samples = profile + '/previews';
  for (const [method, path, name, risk] of [
    ['GET', profile, 'get_agent_personalization', 1],
    ['PATCH', profile, 'update_agent_personalization', 2],
    ['POST', samples, 'preview_agent_reply', 4],
    ['GET', samples + '/{previewId}', 'get_agent_reply_preview', 1],
    ['POST', '/api/v1/ai-server/profile-previews/{id}/claim', null, 1],
    ['POST', '/api/v1/ai-server/profile-previews/{id}/complete', null, 1],
  ] as const) {
    const doc = endpoints.find((d) => d.method === method && d.path === path.replace(/\{(\w+)\}/g, ':$1'));
    assert.ok(doc, method + ' ' + path);
    assert.equal(riskOf(method, path).class, risk);
    const tools = PM_TOOLS.filter((tool) => tool.routes.some((r) => r.method === method && r.path === path));
    if (!name) {
      assert.equal(tools.length, 0);
      assert.ok(doc.restOnly);
      assert.ok(getEndpointScopes(doc)[0].includes('agents.host'));
    } else {
      assert.deepEqual(tools.map((t) => t.name), [name]);
      assert.equal(tools[0].peopleOnly, true);
      assert.deepEqual(getEndpointScopes(doc), tools[0].permission);
      if (method !== 'GET') assert.equal(isPeopleOnlyWrite(method, path.replace('{id}', randomUUID())), true);
    }
  }
  const db = await createFullSchemaDatabase();
  const server = await startFakePostgrest(db, { strictColumns: true });
  try {
    Object.assign(process.env, { NEXT_PUBLIC_SUPABASE_URL: server.url, SUPABASE_SERVICE_ROLE_KEY: 'fake-service-key', NEXT_PUBLIC_SUPABASE_ANON_KEY: 'fake-anon-key' });
    const permissions = await db.query<{ may_read: boolean }>(`SELECT has_table_privilege('authenticated','pm.profile_previews','select') AS may_read`);
    assert.equal(permissions.rows[0].may_read, false);
    const rowId = async (sql: string, args: unknown[] = []) =>
      (await db.query<{ id: string }>(sql + ' RETURNING id', args)).rows[0].id;
    const person = (name: string) => rowId("INSERT INTO pm.team_members (name,email,role) VALUES ($1,$2,'owner')", [name, name + '@example.com']);
    const owner = await person('Ava');
    const other = await person('Bo');
    const agent = await rowId("INSERT INTO pm.team_members (name,email,role,runtime_hosted) VALUES ('Test','test@example.com','agent',true)");
    const key = async (member: string, host = false, maker: string | null = null) => {
      const secret = 'pk_live_' + randomUUID().replaceAll('-', '');
      const scopes = host ? ['agents.host', 'assistants.provision'] : ['team.read', 'team.manage', 'tasks.manage_assigned'];
      const id = await rowId(`INSERT INTO pm.api_keys
        (name,key_prefix,key_hash,team_member_id,scopes,permissions,ai_server,host_all_runtime_agents,created_by_key_id)
        VALUES ('Key','pk_live',$1,$2,$3,'scoped',$4,$4,$5)`, [createHash('sha256').update(secret).digest('hex'), member, scopes, host, maker]);
      return { id, secret };
    };
    const maker = await key(owner, true);
    const rival = await key(other, true);
    const editor = await key(owner);
    const stranger = await key(other);
    const worker = await key(agent, false, maker.id);
    await db.query(`INSERT INTO pm.ai_server_heartbeats(api_key_id,instance_id,version,provider_ready)
      VALUES ($1,'local','0.2.0',true),($2,'local','0.2.0',true)`, [maker.id, rival.id]);
    const { autonomyGate } = await import('../src/lib/api/autonomy');
    const { routeCaller } = await import('../src/lib/mcp/server');
    const { createPmClient } = await import('../src/lib/supabase/pm-client');
    const { profileDraftOf, profileLines } = await import('../src/lib/agent-personalization');
    const { profilePreviewAvailability, pendingPreviews } = await import('../src/lib/api/profile-previews');
    const { POST: enqueue } = await import('../src/app/api/v1/agents/[id]/profile/previews/route');
    const { GET: read } = await import('../src/app/api/v1/agents/[id]/profile/previews/[previewId]/route');
    const { POST: take } = await import('../src/app/api/v1/ai-server/profile-previews/[id]/claim/route');
    const { POST: finish } = await import('../src/app/api/v1/ai-server/profile-previews/[id]/complete/route');
    const { GET: roster } = await import('../src/app/api/v1/ai-server/agents/route');
    const { GET: events } = await import('../src/app/api/v1/events/route');
    const service = createPmClient(server.url, 'fake-service-key');
    const call = async (handler: (r: NextRequest, context: never) => Promise<Response>, path: string,
      params: Record<string, string>, apiKey: string, body?: unknown, headers: Record<string, string> = {}) => {
      const response = await handler(new NextRequest('http://localhost/api/v1/' + path, {
        method: body === undefined ? 'GET' : 'POST', headers: { 'x-api-key': apiKey, 'content-type': 'application/json', ...headers },
        body: JSON.stringify(body),
      }), { params: Promise.resolve(params) } as never);
      return { status: response.status, body: await response.json(), cache: response.headers.get('Cache-Control') };
    };
    for (const [method, target] of [['PATCH', profile], ['POST', samples]]) {
      assert.equal(await autonomyGate(service, {
        agentId: agent, keyId: worker.id, principalId: owner, via: 'mcp', method,
        pathname: target.replace('{id}', agent), search: '', replay: null, permissions: ['team.read'],
        bodyText: async () => { throw new Error('The approval gate must never collect a profile or preview'); },
      }), null);
    }
    const draft = { ...profileDraftOf({ name: 'Test' }, null, false), note: 'private-note', example: 'private-example' };
    const input = { draft, mode: 'email', question: 'private-question' };
    const usage = { provider: 'openai', model: 'test-model', input_tokens: 15, output_tokens: 18, cached_tokens: 11 };
    const result = { answer: 'private-answer', usage };
    const path = 'agents/' + agent + '/profile/previews';
    const start = (body: unknown = input, user = editor) => call(enqueue, path, { id: agent }, user.secret, body);
    const poll = (previewId: string, user = editor) => call(read, path + '/' + previewId, { id: agent, previewId }, user.secret);
    const claim = (id: string, host = maker, instance = 'local', headers = {}) =>
      call(take, 'ai-server/profile-previews/' + id + '/claim', { id }, host.secret, {}, { 'x-runtime-instance': instance, ...headers });
    const complete = (id: string, body: unknown = result, host = maker, instance = 'local') =>
      call(finish, 'ai-server/profile-previews/' + id + '/complete', { id }, host.secret, body, { 'x-runtime-instance': instance });
    const hints = (instance = 'local') => call(events, 'events', {}, maker.secret, undefined, { 'x-profile-preview': instance });
    const hosted = async (instance: string) => {
      const response = await call(roster, 'ai-server/agents', {}, maker.secret, undefined, { 'x-runtime-instance': instance });
      assert.equal(response.status, 200);
      const rows = response.body.data as { id: string; profile_preview_id: string | null; profile_revision: string }[];
      const row = rows.find((item) => item.id === agent);
      assert.ok(row);
      return row;
    };
    const setBeat = (changes: string) => db.query('UPDATE pm.ai_server_heartbeats SET ' + changes + ' WHERE api_key_id=$1', [maker.id]);
    const setKey = (id: string, changes: string) => db.query('UPDATE pm.api_keys SET ' + changes + ' WHERE id=$1', [id]);
    const expire = (id: string) => db.query("UPDATE pm.profile_previews SET deadline=now()-interval '1 second' WHERE id=$1", [id]);
    const stored = async (id: string) => (await db.query("SELECT prompt,answer FROM pm.profile_previews WHERE id=$1", [id])).rows;
    const status = () => profilePreviewAvailability(service, agent);
    assert.equal((await status()).available, true);
    await setBeat("version='0.1.9'");
    assert.match((await status()).reason!, /Update/);
    assert.equal((await start()).status, 503);
    await setBeat("version='0.2.0', reported_at=now()-interval '4 minutes'");
    assert.equal((await status()).available, false);
    await setBeat('reported_at=now()');
    await setKey(worker.id, 'paused_at=now()');
    assert.equal((await start()).status, 503);
    await setKey(worker.id, 'paused_at=null');
    assert.equal((await start({ ...input, question: 'x'.repeat(601) })).status, 422);
    assert.equal((await start({ ...input, usage })).status, 422);
    const starts = await Promise.all([start(), start()]);
    assert.deepEqual(starts.map((s) => s.status).sort(), [200, 409]);
    const first = starts.find((s) => s.status === 200)!.body.data;
    assert.deepEqual(first, { id: first.id, state: 'pending', answer: null });
    assert.equal((await poll(first.id, stranger)).status, 404);
    assert.deepEqual((await hints()).body.meta.profile_previews, [{ id: first.id, agent_id: agent }]);
    assert.equal((await hints('other')).body.meta.profile_previews, undefined);
    const listed = await hosted('local');
    assert.equal(listed.profile_preview_id, first.id);
    assert.equal((await hosted('other')).profile_preview_id, null);
    assert.ok(!JSON.stringify(listed).includes('private-'));
    assert.deepEqual(await pendingPreviews(service, rival.id, 'local'), []);
    assert.equal((await claim(first.id, rival)).status, 404);
    await setBeat("instance_id='new-server'");
    assert.equal((await claim(first.id)).status, 404);
    assert.equal((await claim(first.id, maker, 'new-server')).status, 404);
    await setBeat("instance_id='local'");
    assert.equal((await claim(first.id, maker, 'other')).status, 404);
    assert.equal((await claim(first.id, maker, '')).status, 409);
    assert.equal((await claim(first.id, maker, 'local', { 'idempotency-key': randomUUID() })).status, 400);
    assert.equal((await complete(first.id)).status, 404);
    await setKey(maker.id, 'host_all_runtime_agents=false');
    assert.deepEqual(await pendingPreviews(service, maker.id, 'local'), []);
    assert.equal((await claim(first.id)).status, 404);
    await setKey(maker.id, 'host_all_runtime_agents=true');
    await setKey(editor.id, 'paused_at=now()');
    assert.equal((await claim(first.id)).status, 404);
    await setKey(editor.id, 'paused_at=null');
    await db.query('UPDATE pm.team_members SET agent_paused_at=now() WHERE id=$1', [agent]);
    assert.equal((await claim(first.id)).status, 404);
    await db.query('UPDATE pm.team_members SET agent_paused_at=null WHERE id=$1', [agent]);
    const claims = await Promise.all([claim(first.id), claim(first.id)]);
    assert.deepEqual(claims.map((c) => c.status).sort(), [200, 404]);
    const one = claims.find((c) => c.status === 200)!;
    assert.equal(one.cache, 'no-store');
    assert.deepEqual(one.body.data, { agent_id: agent, profile: { says: profileLines(draft) }, question: input.question, mode: input.mode });
    assert.deepEqual(await stored(first.id), [{ prompt: null, answer: null }]);
    assert.equal((await complete(first.id, result, rival)).status, 404);
    assert.equal((await complete(first.id, result, maker, 'other')).status, 404);
    assert.equal((await complete(first.id, { ...result, usage: null })).status, 422);
    assert.equal((await complete(first.id, { ...result, answer: 'x'.repeat(4001) })).status, 422);
    assert.equal((await complete(first.id, { ...result, usage: { ...usage, cost_usd: 45 } })).status, 422);
    const finishes = await Promise.all([complete(first.id), complete(first.id)]);
    assert.deepEqual(finishes.map((c) => c.status), [200, 200]);
    assert.equal((await complete(first.id, { ...result, answer: 'replacement' })).status, 200);
    const sample = await poll(first.id);
    assert.equal(sample.cache, 'no-store');
    assert.deepEqual(sample.body.data, { id: first.id, state: 'ready', answer: result.answer });
    assert.equal((await poll(first.id, stranger)).status, 404);
    const facts = await db.query<{ metadata: Record<string, unknown> }>(
      "SELECT metadata FROM pm.agent_activities WHERE agent_id=$1 AND activity_type='usage.recorded'", [agent]);
    assert.equal(facts.rows.length, 1);
    const { recorded_at, ...metadata } = facts.rows[0].metadata;
    assert.ok(recorded_at);
    assert.deepEqual(metadata, { ...usage, source_usage_id: 'profile-preview:' + first.id, cost_usd: 0, cost_status: 'unknown' });
    for (const table of ['api_audit_log', 'event_feed', 'api_idempotency_keys', 'agent_activities']) {
      assert.deepEqual((await db.query("SELECT 1 FROM pm." + table + " t WHERE to_jsonb(t)::text LIKE '%private-%'")).rows, [], table);
    }

    // Agent token caps count input and output. AI budgets price cached reads too.
    const spend = await db.query(`SELECT spent_tokens::int, tokens_cached::int, unpriced_tokens::int
      FROM pm.agent_spend(now()-interval '1 day', now(), ARRAY[$1]::uuid[])`, [agent]);
    assert.deepEqual(spend.rows, [{ spent_tokens: 33, tokens_cached: 11, unpriced_tokens: 44 }]);
    const second = (await start()).body.data.id;
    await db.query('INSERT INTO pm.agent_limits(agent_id,budget_tokens) VALUES ($1,33)', [agent]);
    assert.match((await status()).reason!, /budget/i);
    assert.equal((await start()).status, 402);
    assert.equal((await claim(second)).status, 404);
    await db.query('UPDATE pm.agent_limits SET budget_tokens=NULL WHERE agent_id=$1', [agent]);
    await expire(second);
    assert.equal((await poll(second)).body.data.state, 'failed');
    assert.equal((await claim(second)).status, 404);
    await pendingPreviews(service, maker.id, 'local');
    assert.deepEqual(await stored(second), [{ prompt: null, answer: null }]);
    const third = (await start()).body.data.id;
    assert.equal((await claim(third)).status, 200);
    await expire(third);
    assert.equal((await complete(third)).status, 200);
    assert.deepEqual((await poll(third)).body.data, { id: third, state: 'failed', answer: null });
    assert.deepEqual(await stored(third), [{ prompt: null, answer: null }]);
    for (let i = 0; i < 2; i++) {
      const next = (await start()).body.data.id;
      assert.equal((await claim(next)).status, 200);
      assert.equal((await complete(next, { answer: null, usage: null })).status, 200);
      assert.equal((await poll(next)).body.data.state, 'failed');
    }
    assert.equal((await start()).status, 429);
    await db.query("UPDATE pm.profile_previews SET created_at=now()-interval '4 minutes' WHERE member_id=$1", [owner]);
    assert.equal((await poll(first.id)).status, 404);
    await db.exec('SELECT pm.expire_profile_previews()');
    assert.deepEqual(await stored(first.id), []);
    const runTool = async (name: string, input: Record<string, unknown>) => {
      const tool = PM_TOOLS.find((t) => t.name === name)!;
      const args = tool.input.parse({ agent_id: agent, ...input }) as Record<string, unknown>;
      const outcome = await tool.run(args, routeCaller({ key: editor.secret, origin: 'http://localhost' }), { memberId: owner });
      assert.equal(outcome.kind, 'route');
      assert.equal(outcome.result.status, 200, name);
      return outcome.result.envelope!.data;
    };
    const current = await runTool('get_agent_personalization', {}) as import('../src/lib/agent-personalization').ProfileView;
    const saved = await runTool('update_agent_personalization', {
      revision: current.revision, draft: { ...current.draft, tone: 'formal' },
    }) as typeof current;
    assert.equal(saved.draft.tone, 'formal');
    const refreshed = await hosted('local');
    assert.notEqual(refreshed.profile_revision, listed.profile_revision);
    assert.equal(refreshed.profile_preview_id, null);
    const preview = await runTool('preview_agent_reply', input) as { id: string };
    assert.equal((await claim(preview.id)).status, 200);
    assert.equal((await complete(preview.id)).status, 200);
    assert.deepEqual(await runTool('get_agent_reply_preview', { preview_id: preview.id }),
      { id: preview.id, state: 'ready', answer: result.answer });
    const assistant = await rowId(`INSERT INTO pm.team_members(name,email,role,delegate_of,assistant_template)
      VALUES ('Personal','personal@example.com','agent',$1,'personal-assistant')`, [owner]);
    await db.exec('UPDATE pm.business_settings SET assistants_enabled=true');
    await key(assistant, false, maker.id);
    await setKey(maker.id, 'host_all_assistants=true');
    // A purpose inherited from a member description can exceed 500 characters.
    const inherited = { ...input, draft: { ...draft, purpose: 'Review the schedule. '.repeat(60).trim() } };
    const personal = (user = editor) => call(enqueue, 'agents/' + assistant + '/profile/previews', { id: assistant }, user.secret, inherited);
    assert.equal((await personal(stranger)).status, 403, 'workspace owner cannot try another person’s private style');
    const queued = await personal();
    assert.equal(queued.status, 200);
    await db.exec('UPDATE pm.business_settings SET assistants_enabled=false');
    assert.equal((await claim(queued.body.data.id)).status, 404);
    console.log('Profile previews passed routing, privacy, rate, budget, timeout and metering checks.');
  } finally {
    await server.close();
    await db.close();
  }
}
verify().catch((error) => { console.error(error); process.exitCode = 1; });
