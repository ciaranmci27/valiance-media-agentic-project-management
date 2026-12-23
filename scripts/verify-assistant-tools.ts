/**
 * What a personal assistant's tools do for its person, through the real v1
 * routes on synthetic data: a reminder it adds rings its person, and it can
 * keep the ones they have. An agent acting for someone with X-Act-For keeps
 * its narrow reach.
 *
 *   npm run -s test:assistant-tools
 */
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { NextRequest } from 'next/server';
import { startFakePostgrest } from './fake-postgrest';
import { createFullSchemaDatabase } from './full-schema-db';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- answers are untyped JSON read field by field
type Loose = any;
const sha = (value: string) => createHash('sha256').update(value).digest('hex');

async function main() {
  const db = await createFullSchemaDatabase();
  const server = await startFakePostgrest(db, { keepAliveTimeout: 0 });
  Object.assign(process.env, { NEXT_PUBLIC_SUPABASE_URL: server.url, SUPABASE_SERVICE_ROLE_KEY: 'fake-service-key', NEXT_PUBLIC_APP_URL: 'http://localhost' });
  try {
    const q = async (sql: string, args: unknown[] = []) => (await db.query<Loose>(sql, args)).rows;
    const id = async (sql: string, args: unknown[] = []) => (await q(sql + ' RETURNING id', args))[0].id as string;
    await q("SELECT set_config('request.jwt.claim.role', 'service_role', false)");
    await q("INSERT INTO pm.business_settings(business_name) SELECT 'Example' WHERE NOT EXISTS (SELECT 1 FROM pm.business_settings)");
    await q('UPDATE pm.business_settings SET assistants_enabled=true');
    await q('UPDATE pm.workspace_modules SET enabled=true');
    const member = (name: string, role: string, person: string | null = null) =>
      id('INSERT INTO pm.team_members(name,email,role,delegate_of) VALUES ($1,$2,$3,$4)', [name, `${name.toLowerCase()}@example.test`, role, person]);
    await member('Olivia', 'owner');
    const pat = await member('Pat', 'member'), sam = await member('Sam', 'member');
    const helper = await member('Helper', 'agent', pat), company = await member('Company', 'agent');
    const shared = await id("INSERT INTO pm.projects(name) VALUES ('Shared')"), closed = await id("INSERT INTO pm.projects(name) VALUES ('Closed')");
    for (const who of [pat, sam, company]) await q('INSERT INTO pm.project_members(project_id,member_id) VALUES ($1,$2)', [shared, who]);
    for (const who of [pat, sam]) {
      await q(`INSERT INTO pm.team_member_permissions(member_id,permission_key,access_channel,effect)
        VALUES ($1,'projects.read_all','app','deny'),($1,'projects.read_all','api','deny') ON CONFLICT DO NOTHING`, [who]);
    }
    const scopes = ['projects.read', 'tasks.read', 'reminders.manage_own'];
    const issue = async (who: string, extra: string[] = []) => {
      const secret = 'pk_live_' + randomUUID().replaceAll('-', '');
      for (const scope of extra) {
        await q("INSERT INTO pm.team_member_permissions(member_id,permission_key,access_channel,effect) VALUES ($1,$2,'api','allow') ON CONFLICT DO NOTHING", [who, scope]);
      }
      const key = await id("INSERT INTO pm.api_keys(name,key_prefix,key_hash,team_member_id,scopes,permissions) VALUES ('Fixture','pk_live',$1,$2,$3,'scoped')", [sha(secret), who, [...scopes, ...extra]]);
      return { key, secret };
    };
    const assistant = await issue(helper), agent = await issue(company, ['agents.act_for']);
    const token = 'pd_' + randomUUID().replaceAll('-', '') + randomUUID().replaceAll('-', '');
    await q("INSERT INTO pm.delegation_tokens(token_hash,agent_id,principal_id,minted_via,expires_at) VALUES ($1,$2,$3,'session',now()+interval '15 minutes')", [sha(token), company, pat]);

    const collection = await import('../src/app/api/v1/reminders/route');
    const single = await import('../src/app/api/v1/reminders/[id]/route');
    const call = async (method: string, path: string, body?: object, secret = assistant.secret, actFor?: string) => {
      const url = new URL('http://localhost/api/v1/reminders' + path);
      const one = url.pathname.split('/')[4];
      const response: Response = await ((one ? single : collection) as Loose)[method](new NextRequest(url, {
        method, headers: { 'x-api-key': secret, 'content-type': 'application/json', ...(actFor && { 'x-act-for': actFor }) }, ...(body && { body: JSON.stringify(body) }),
      }), { params: Promise.resolve(one ? { id: one } : {}) });
      return { status: response.status, json: await response.json() as Loose };
    };
    const titles = (answer: Loose) => answer.json.data.map((row: Loose) => row.title).sort();
    const write = (owner: string, title: string, project: string | null = null) =>
      id("INSERT INTO pm.reminders(title,owner_id,created_by,project_id,remind_on) VALUES ($1,$2,$2,$3,'2026-12-24')", [title, owner, project]);

    const theirs = await write(pat, 'Pat private');
    const stranger = await write(sam, 'Sam private');
    await write(sam, 'Sam shared', shared);
    const hidden = await write(pat, 'Pat on a closed project', closed);

    // "Remind me tomorrow", with nobody named, is for the person.
    const added = await call('POST', '', { title: 'Call the bank', remind_on: '2026-12-23' });
    assert.equal(added.status, 201, JSON.stringify(added.json));
    assert.equal(added.json.data.owner_id, pat, 'the reminder rings the person, not the assistant');
    assert.equal(added.json.data.created_by, helper);
    const reminder = added.json.data.id as string;
    // The assistant can find, change and tick off what it wrote and what they have.
    assert.equal((await call('GET', '/' + reminder)).status, 200);
    assert.match((await call('PATCH', '/' + reminder, { remind_on: '2026-12-26' })).json.data?.remind_on, /^2026-12-26/);
    assert.equal((await call('GET', '/' + theirs)).status, 200);
    const done = await call('PATCH', '/' + theirs, { status: 'done' });
    assert.equal(done.json.data?.status, 'done', JSON.stringify(done.json));
    await call('PATCH', '/' + theirs, { status: 'open' });
    assert.deepEqual(titles(await call('GET', '')), ['Call the bank', 'Pat private', 'Sam shared']);
    assert.deepEqual(titles(await call('GET', '?owner=me')), ['Call the bank', 'Pat private']);
    // Never anyone else's private one, nor one on a project they both cannot open.
    for (const other of [stranger, hidden]) {
      assert.equal((await call('GET', '/' + other)).status, 404);
      assert.equal((await call('PATCH', '/' + other, { status: 'done' })).status, 404);
    }
    const project = await call('POST', '', { title: 'On the project', project_id: shared });
    assert.equal(project.json.data?.owner_id, pat, JSON.stringify(project.json));
    assert.equal((await call('POST', '', { title: 'For Sam', owner_id: sam })).json.data?.owner_id, sam, 'a named owner still wins');

    // An agent only acting for Pat keeps its narrow rule.
    assert.equal((await call('GET', '/' + theirs, undefined, agent.secret, token)).status, 404);
    assert.ok(!titles(await call('GET', '', undefined, agent.secret, token)).includes('Pat private'));
    const loaned = await call('POST', '', { title: 'Company note' }, agent.secret, token);
    assert.equal(loaned.status, 201, JSON.stringify(loaned.json));
    assert.equal(loaned.json.data.owner_id, company);
    assert.equal((await call('GET', '/' + loaned.json.data.id, undefined, agent.secret, token)).status, 404);
    assert.equal((await call('GET', '/' + loaned.json.data.id, undefined, agent.secret)).status, 200);

    // Over MCP, with sales, clients and billing switched on.
    const reach = ['leads.read', 'leads.read_all', 'leads.manage', 'contacts.read', 'contacts.read_all', 'contacts.manage', 'invoices.read', 'questions.ask', 'team.manage', 'projects.manage'];
    for (const who of [pat, helper]) {
      for (const scope of reach) for (const channel of ['app', 'api']) {
        await q('INSERT INTO pm.team_member_permissions(member_id,permission_key,access_channel,effect) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING', [who, scope, channel, 'allow']);
      }
    }
    await q("UPDATE pm.team_members SET agent_profile='lean-assistant' WHERE id=$1", [helper]);
    const full = await issue(helper, reach);
    const actions = ['tasks.read', 'projects.read', 'projects.edit', 'questions.read', 'leads.read', 'leads.edit', 'contacts.read', 'contacts.edit', 'invoices.read'];
    await q("INSERT INTO pm.assistant_key_support(api_key_id,agent_id,person_id,actions,runtime) VALUES ($1,$2,$3,$4,'stock')", [full.key, helper, pat, actions]);
    const switches = (extra: object = {}) => q(`INSERT INTO pm.assistant_preferences(agent_id,updated_by,switches) VALUES ($1,$2,$3)
      ON CONFLICT (agent_id) DO UPDATE SET switches=excluded.switches`, [helper, pat, JSON.stringify({ read_work: true, edit_work: true, read_sales: true, edit_sales: true, read_clients: true, edit_clients: true, read_billing: true, ...extra })]);
    await switches();
    const mcp = await import('../src/app/api/mcp/route');
    const rpc = async (method: string, params?: unknown) => {
      const response = await mcp.POST(new NextRequest('http://localhost/api/mcp', {
        method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'x-api-key': full.secret, 'mcp-protocol-version': '2025-06-18' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      }));
      const text = await response.text();
      return JSON.parse(/^data: (.*)$/m.exec(text)?.[1] ?? text).result as Loose;
    };
    const names = async () => (await rpc('tools/list')).tools.map((tool: Loose) => tool.name) as string[];
    const run = async (name: string, args = {}) => (await rpc('tools/call', { name, arguments: args })).structuredContent as Loose;

    const contact = await id("INSERT INTO pm.contacts(name,email) VALUES ('Dana','dana@old.example')");
    const lead = await id("INSERT INTO pm.leads(name,email,contact_id) VALUES ('Dana','dana@old.example',$1)", [contact]);
    await q("INSERT INTO pm.lead_interactions(lead_id,title,type) VALUES ($1,'Intro call','call')", [lead]);
    const listed = await names();
    for (const name of ['list_lead_interactions', 'get_unbilled_hours', 'cancel_question']) assert.ok(listed.includes(name), name + ' is offered');
    // What was said with a lead.
    const history = await run('list_lead_interactions', { lead_id: lead });
    assert.equal(history.data?.[0]?.title, 'Intro call', JSON.stringify(history));
    // What a project has not invoiced yet, on its person's projects only.
    assert.equal((await run('get_unbilled_hours', { project_id: shared })).data?.hours, 0);
    assert.equal((await run('get_unbilled_hours', { project_id: closed })).status, 403);

    // A lead's email reaches its contact only while its person lets it edit contacts.
    const emailOf = async () => (await q('SELECT email FROM pm.contacts WHERE id=$1', [contact]))[0].email;
    await switches({ edit_clients: false });
    const kept = await run('update_lead', { lead_id: lead, email: 'dana@new.example' });
    assert.equal(kept.ok, true, JSON.stringify(kept));
    assert.equal(await emailOf(), 'dana@old.example');
    assert.equal(kept.meta?.linked_contact?.not_changed?.[0]?.reason, 'needs_contacts_manage', JSON.stringify(kept));
    await switches();
    await run('update_lead', { lead_id: lead, email: 'dana@old.example' });
    assert.deepEqual((await run('update_lead', { lead_id: lead, email: 'dana@new.example' })).meta?.linked_contact?.updated, ['email']);
    assert.equal(await emailOf(), 'dana@new.example');

    // It takes back a question it asked, never someone else's, even with team.manage on its key.
    const asked = await run('ask_human', { question: 'Blue or green?' });
    const question = asked.data?.id ?? asked.data?.question?.id;
    assert.ok(question, JSON.stringify(asked));
    assert.equal((await run('cancel_question', { question_id: question })).data?.status, 'cancelled');
    const other = await id("INSERT INTO pm.questions(asked_by,asked_to,question,project_id) VALUES ($1,$2,'From the company agent',$3)", [company, pat, shared]);
    assert.equal((await run('get_question', { question_id: other })).ok, true, 'it can read that one');
    assert.equal((await run('cancel_question', { question_id: other })).status, 403);
    assert.equal((await q('SELECT status FROM pm.questions WHERE id=$1', [other]))[0].status, 'open');

    // A field it may not set is named, never its value.
    const projects = await import('../src/app/api/v1/projects/route');
    const refusal = await projects.POST(new NextRequest('http://localhost/api/v1/projects', {
      method: 'POST', headers: { 'x-api-key': full.secret, 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Priced', hourly_rate: 12345 }),
    }), { params: Promise.resolve({}) });
    const refused = await refusal.json() as Loose;
    assert.equal(refusal.status, 403, JSON.stringify(refused));
    assert.match(refused.error.message, /personal assistant with hourly_rate as sent/);
    assert.deepEqual(refused.error.details.fields, ['hourly_rate']);
    assert.ok(!JSON.stringify(refused).includes('12345'));
    console.log('Assistant tools passed');
  } finally { await server.close(); await db.close(); }
}

main().then(() => process.exit(0), error => { console.error(error); process.exit(1); });
