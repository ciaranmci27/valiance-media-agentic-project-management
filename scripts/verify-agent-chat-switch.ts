/**
 * "People can chat with this agent" (lib/agent-chat.ts, lib/api/agent-chat.ts),
 * end to end over the real v1 routes and the signed-in screens' functions, on
 * PGlite with the full schema:
 *
 * - Hired on the AI server with chat: the agent, the scopes its key is
 *   collected with and the AI server's own key all carry both powers, so a
 *   person's message is answered. Without it, chat is off and says so.
 * - The switch on an existing agent: one key by hand, a key the AI server
 *   collected, no key yet; off closes it everywhere and stays off after the
 *   next key; on again after a deny. A failure leaves nothing half set.
 * - Nothing listening, several keys and no key each say so.
 * - An agent whose key cannot answer is never listed in chat, nor written to.
 * - Only an Owner, never an agent, never for an assistant; a key grants only
 *   what it carries.
 * - An AI setup session: acting for people waits on the Owner's Allow, which
 *   then opens chat fully.
 *
 *   npm run -s test:agent-chat-switch
 */
import { createHash, randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { PGlite } from '@electric-sql/pglite';
import { NextRequest } from 'next/server';
import { createFullSchemaDatabase } from './full-schema-db';
import { startFakePostgrest } from './fake-postgrest';
import { CHAT_POWERS, hasChatPowers, withChatPowers } from '../src/lib/agent-chat';

let passed = 0;
const failures: string[] = [];
function check(label: string, ok: boolean, detail?: unknown) {
  if (ok) passed++;
  else failures.push(detail === undefined ? label : `${label}: ${JSON.stringify(detail)?.slice(0, 1500)}`);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- answers are untyped JSON read field by field
type Loose = any;
type Answer = { status: number; body: Loose };
const sha = (text: string) => createHash('sha256').update(text).digest('hex');

{
  check('powers: both or not at all', hasChatPowers([...CHAT_POWERS, 'tasks.read']) && !hasChatPowers(['agents.act_for']) && !hasChatPowers(null));
  check('powers: on adds both once', withChatPowers(['tasks.read', 'agents.act_for'], true).sort().join() === 'agents.act_for,notifications.manage_own,tasks.read');
  check('powers: off takes acting for people only', withChatPowers(['tasks.read', ...CHAT_POWERS], false).join() === 'tasks.read,notifications.manage_own');
}

/** Supabase Auth as hiring uses it: a login made for a new agent. */
function authStandIn(db: PGlite) {
  return async (request: IncomingMessage, response: ServerResponse, url: URL) => {
    if (url.pathname !== '/auth/v1/admin/users' || request.method !== 'POST') return false;
    let raw = '';
    for await (const chunk of request) raw += chunk;
    const body = JSON.parse(raw || '{}');
    const id = randomUUID();
    await db.exec('RESET ROLE');
    await db.query('INSERT INTO auth.users (id, email, email_confirmed_at) VALUES ($1, $2, now())', [id, String(body.email).toLowerCase()]);
    response.writeHead(200, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify({ id, aud: 'authenticated', role: 'authenticated', email: body.email, user_metadata: body.user_metadata ?? {}, app_metadata: {}, created_at: '2026-12-04T00:00:00Z' }));
    return true;
  };
}

async function main() {
  const db = await createFullSchemaDatabase();
  const q = async <T = Loose>(sql: string, params: unknown[] = []) => (await db.query<T>(sql, params)).rows;
  await db.exec(`DROP FUNCTION pm.consume_api_rate_limit(uuid, integer, integer);
    CREATE FUNCTION pm.consume_api_rate_limit(p_api_key_id uuid, p_limit integer, p_window_seconds integer)
    RETURNS jsonb LANGUAGE sql AS $$ SELECT jsonb_build_object('allowed', true, 'remaining', p_limit - 1,
      'reset_at', now() + make_interval(secs => p_window_seconds)) $$;`);
  const member = async (name: string, role: string) => {
    const user = randomUUID();
    await q("INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES ($1, $2, jsonb_build_object('display_name', $3::text))", [user, `${name.toLowerCase()}@example.com`, name]);
    return (await q<{ id: string }>('UPDATE pm.team_members SET role = $2 WHERE auth_user_id = $1 RETURNING id', [user, role]))[0].id;
  };
  const owner = await member('Olivia', 'owner');
  const admin = await member('Adam', 'admin');
  const morgan = await member('Morgan', 'member');
  const agentRow = async (name: string, extra: { delegateOf?: string; runtime?: boolean; template?: string } = {}) =>
    (await q<{ id: string }>(`INSERT INTO pm.team_members (name, email, role, delegate_of, assistant_template, runtime_hosted, agent_template_key)
      VALUES ($1, $2, 'agent', $3, $4, $5, $6) RETURNING id`, [name, `${name.toLowerCase()}@example.com`, extra.delegateOf ?? null, extra.delegateOf ? 'personal-assistant' : null,
      extra.runtime ?? false, extra.template ?? null]))[0].id;
  // A key exactly as given: unlike other suites' helper, it grants its member nothing.
  const key = async (memberId: string, scopes: string[], extra = '') => {
    const secret = `pk_live_${randomUUID().replace(/-/g, '')}`;
    const id = (await q<{ id: string }>(`INSERT INTO pm.api_keys (name, key_prefix, key_hash, team_member_id, scopes, permissions)
      VALUES ('Key', 'pk_live', $1, $2, $3, 'scoped') RETURNING id`, [sha(secret), memberId, scopes]))[0].id;
    if (extra) await q(`UPDATE pm.api_keys SET ${extra} WHERE id = $1`, [id]);
    return { id, secret };
  };
  const listens = (agentId: string) => q(`INSERT INTO pm.webhook_endpoints (name, url, secret, events, member_id, created_by)
    VALUES ('Host', 'https://host.example.com/hook', 'sealed', '{chat.message}', $1, $2)`, [agentId, owner]);
  await q('UPDATE pm.business_settings SET assistants_enabled = true');

  const server = await startFakePostgrest(db, { handle: authStandIn(db), strictColumns: true });
  Object.assign(process.env, { NEXT_PUBLIC_SUPABASE_URL: server.url, SUPABASE_SERVICE_ROLE_KEY: 'fake-service-key', NEXT_PUBLIC_SUPABASE_ANON_KEY: 'fake-anon-key' });
  try {
    const { createPmClient } = await import('../src/lib/supabase/pm-client');
    const { resolveMemberAccess } = await import('../src/lib/api/access');
    const { apiScopesFor } = await import('../src/lib/access-control');
    const { makeAiServerKey } = await import('../src/lib/api/ai-server');
    const { AGENT_TEMPLATES } = await import('../src/lib/agent-templates');
    const { agentDetail, hireAgent, patchAgent } = await import('../src/lib/api/agent-workspace');
    const { hireAgentSchema, patchAgentSchema } = await import('../src/lib/schemas/agent-workspaces');
    const { listAppChats } = await import('../src/lib/chat/app');
    const { apiRequestContext } = await import('../src/lib/api/request-context');
    const { decideSetupConfirm } = await import('../src/lib/api/ai-setup');
    const collectRoute = await import('../src/app/api/v1/ai-server/agents/[id]/key/route');
    const agentRoute = await import('../src/app/api/v1/agents/[id]/route');
    const hireRoute = await import('../src/app/api/v1/agents/hire/route');
    const sendRoute = await import('../src/app/api/v1/chat/app/messages/route');
    const startRoute = await import('../src/app/api/v1/chat/messages/[id]/start/route');
    const replyRoute = await import('../src/app/api/v1/chat/messages/[id]/reply/route');
    const service = createPmClient(server.url, 'fake-service-key');

    const call = async (handler: (request: NextRequest, context: never) => Promise<Response>, method: string, path: string, params: Record<string, string>, apiKey: string, body?: unknown, headers: Record<string, string> = {}): Promise<Answer> => {
      const response = await handler(new NextRequest(`http://localhost${path}`, {
        method, headers: { 'x-api-key': apiKey, 'content-type': 'application/json', ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }), { params: Promise.resolve(params) } as never);
      return { status: response.status, body: await response.json().catch(() => null) };
    };
    const reason = (answer: Answer) => answer.body?.error?.details?.reason;
    const caught = async (work: Promise<unknown>): Promise<Loose> => work.then(() => null, (error) => error);

    const accessOf = async (id: string) => (await resolveMemberAccess(service, id))!;
    const ownerAccess = await accessOf(owner);
    // The screens' caller: signed in, no key.
    const signedIn = { memberId: owner, access: ownerAccess, scopes: null };
    const granter = { memberId: owner, access: ownerAccess, scopes: apiScopesFor(ownerAccess) as string[] };
    const ownerKey = (await key(owner, granter.scopes.filter((s) => s !== 'agents.host'))).secret;
    const morganKey = (await key(morgan, ['notifications.manage_own'])).secret;
    const patch = (id: string, body: unknown) => patchAgent(service, signedIn, id, patchAgentSchema.parse(body));
    const detail = (id: string) => agentDetail(service, signedIn, id);
    const hire = (body: unknown) => hireAgent(service, signedIn, granter, hireAgentSchema.parse(body), 'http://localhost');
    const holds = async (id: string) => hasChatPowers(apiScopesFor(await accessOf(id)) as string[]);
    const keyScopes = async (id: string) => (await q<{ scopes: string[] }>('SELECT scopes FROM pm.api_keys WHERE id = $1', [id]))[0].scopes;
    const stored = async (id: string) => (await q<{ s: string[] | null }>('SELECT runtime_key_scopes AS s FROM pm.team_members WHERE id = $1', [id]))[0].s;
    const listed = async (personId: string, agentId: string) =>
      (await listAppChats(service, { id: personId, access: await accessOf(personId), channel: 'app' } as never)).chats.some((chat) => chat.agent.id === agentId);

    const ai = await makeAiServerKey(service, ownerAccess, owner);
    const aiScopes = () => keyScopes(ai.key.id as string);
    const collect = (id: string) => call(collectRoute.POST, 'POST', `/api/v1/ai-server/agents/${id}/key`, { id }, ai.secret);
    const template = AGENT_TEMPLATES.find((t) => t.key !== 'personal-assistant' && !t.audience && (t.scopes ?? []).length > 0)!;
    check('setup: the AI server key starts without acting for people', !(await aiScopes()).includes('agents.act_for'));

    // ── Hired on the AI server ──────────────────────────────────────────
    const plain = await hire({ name: 'Plain', template_key: template.key, runtime_hosted: true });
    check('hire: left out, a core template still has no chat, and the answer says so', plain.chat?.on === false && plain.chat.answers && plain.chat.issue === null && !(await listed(morgan, plain.agent.id)), plain.chat);

    const nova = await hire({ name: 'Nova', template_key: template.key, runtime_hosted: true, chat: true });
    const novaId = nova.agent.id;
    check('hire: chat is on', nova.chat?.on === true && nova.chat.issue === null && nova.chat.can_change, nova.chat);
    const novaStored = (await stored(novaId)) ?? [];
    check('hire: the agent holds both powers and its next key is collected with them, beside its template\'s', await holds(novaId) && hasChatPowers(await stored(novaId)) && template.scopes.every((s) => novaStored.includes(s)), await stored(novaId));
    check('hire: the AI server key can hand them on', hasChatPowers(await aiScopes()), await aiScopes());
    const collected = await collect(novaId);
    check('hire: the key the AI server collects leaves nothing out', collected.status === 201 && hasChatPowers(collected.body.data.key.scopes) && !collected.body.data.left_out.includes('agents.act_for'), collected.body);
    check('hire: a member sees it in chat', await listed(morgan, novaId));

    // A person writes, the agent answers with the key it collected: the whole point.
    const sent = await call(sendRoute.POST, 'POST', '/api/v1/chat/app/messages', {}, morganKey, { agent_id: novaId, text: 'What is due today?' });
    const messageId = sent.body?.data?.message?.id;
    check('chat: a member writes to it', sent.status < 300 && !!messageId, sent.body);
    const started = await call(startRoute.POST, 'POST', `/api/v1/chat/messages/${messageId}/start`, { id: messageId }, collected.body.data.secret, { instance: 'worker-1' });
    const pass = started.body?.data?.act_for?.token;
    check('chat: it may act for whoever asked', started.status < 300 && !!pass && !started.body.data.act_for_error, started.body);
    const reply = await call(replyRoute.POST, 'POST', `/api/v1/chat/messages/${messageId}/reply`, { id: messageId }, collected.body.data.secret,
      { text: 'Two tasks.', instance_id: 'worker-1' }, { 'x-act-for': pass });
    check('chat: its answer is accepted', reply.status < 300, reply.body);

    // ── Off, and on again ───────────────────────────────────────────────
    const novaKey = collected.body.data.key.id as string;
    const off = await patch(novaId, { chat: false });
    check('off: the agent, its key and its next key stop acting for people; hearing messages stays', off.chat?.on === false && !(await holds(novaId)) && !(await keyScopes(novaKey)).includes('agents.act_for')
      && !(await stored(novaId))!.includes('agents.act_for') && (await keyScopes(novaKey)).includes('notifications.manage_own'), { chat: off.chat, key: await keyScopes(novaKey), stored: await stored(novaId) });
    check('off: it leaves the chat list, and a message to it is refused in plain words', !(await listed(morgan, novaId)));
    const refusedSend = await call(sendRoute.POST, 'POST', '/api/v1/chat/app/messages', {}, morganKey, { agent_id: novaId, text: 'Hello?' });
    check('off: writing to it is refused in plain words', refusedSend.status === 403 && reason(refusedSend) === 'agent_cannot_act_for' && /People can chat with this agent/.test(refusedSend.body.error.message), refusedSend.body);
    const again = await patch(novaId, { chat: true });
    check('on again: both, on the agent, its key and its next key', again.chat?.on === true && await holds(novaId) && hasChatPowers(await keyScopes(novaKey)) && hasChatPowers(await stored(novaId)) && await listed(morgan, novaId), again.chat);
    const audits = await q<{ n: number }>("SELECT count(*)::int AS n FROM pm.api_audit_log WHERE entity_id = $1 AND request_body ? 'chat'", [novaId]);
    check('audit: each turn is recorded once, and a repeat records nothing', audits[0].n === 2 && (await patch(novaId, { chat: true })).chat?.on === true
      && (await q<{ n: number }>("SELECT count(*)::int AS n FROM pm.api_audit_log WHERE entity_id = $1 AND request_body ? 'chat'", [novaId]))[0].n === 2, audits);

    // The agent role itself may give it: off then denies this agent alone, and on lifts it.
    await q("INSERT INTO pm.role_permissions (role, permission_key, access_channel) VALUES ('agent', 'agents.act_for', 'api') ON CONFLICT DO NOTHING");
    await patch(novaId, { chat: false });
    check('role grant: off wins for this agent alone', !(await holds(novaId)) && await holds(plain.agent.id));
    check('role grant: an agent whose key cannot answer is not on, whatever its role gives', (await detail(plain.agent.id)).chat?.on === false);
    await patch(novaId, { chat: true });
    check('role grant: on lifts the refusal', await holds(novaId) && (await detail(novaId)).chat?.on === true);
    await q("DELETE FROM pm.role_permissions WHERE role = 'agent' AND permission_key = 'agents.act_for'");

    // ── An existing agent on the AI server ──────────────────────────────
    const old = await hire({ name: 'Olden', template_key: template.key, runtime_hosted: true });
    const oldCollected = (await collect(old.agent.id)).body.data.key;
    const oldKey = oldCollected.id as string;
    check('existing: its page offers the switch, off', JSON.stringify((await detail(old.agent.id)).chat) === JSON.stringify({ on: false, answers: true, issue: null, can_change: true }), (await detail(old.agent.id)).chat);
    await patch(old.agent.id, { chat: true });
    check('existing: on reaches the key already in use, with nothing else lost', JSON.stringify((await keyScopes(oldKey)).slice().sort()) === JSON.stringify(withChatPowers(oldCollected.scopes, true).sort())
      && hasChatPowers(await stored(old.agent.id)) && await listed(morgan, old.agent.id), await keyScopes(oldKey));

    // ── By hand ─────────────────────────────────────────────────────────
    const hank = await agentRow('Hank');
    check('by hand: no key and nothing listening says so', (await detail(hank)).chat?.issue === 'no_listener' && (await detail(hank)).chat?.answers === false);
    const hankKey = await key(hank, ['tasks.read']);
    check('by hand: a key alone is not a listener', (await detail(hank)).chat?.issue === 'no_listener');
    await listens(hank);
    check('by hand: a webhook for its chat is', (await detail(hank)).chat?.issue === null && (await detail(hank)).chat?.answers === true);
    await patch(hank, { chat: true });
    check('by hand: its one key gets both, beside what it had', (await keyScopes(hankKey.id)).slice().sort().join() === 'agents.act_for,notifications.manage_own,tasks.read' && await holds(hank) && await listed(morgan, hank), await keyScopes(hankKey.id));

    // A key that already carries it while the agent does not: the half set state people were left in.
    const half = await agentRow('Halle');
    const halfKey = await key(half, ['tasks.read', ...CHAT_POWERS]);
    await listens(half);
    check('half set: a key with the powers on an agent without them is off', (await detail(half)).chat?.on === false && !(await listed(morgan, half)));
    await patch(half, { chat: true });
    check('half set: on completes it', (await detail(half)).chat?.on === true && await listed(morgan, half) && hasChatPowers(await keyScopes(halfKey.id)));

    const silent = await agentRow('Silas');
    await key(silent, ['tasks.read', 'notifications.manage_own']);
    await q("INSERT INTO pm.team_member_permissions (member_id, permission_key, access_channel, effect) VALUES ($1, 'agents.act_for', 'api', 'allow')", [silent]);
    check('half set: an agent whose key cannot answer is not listed to write into silence', !(await listed(morgan, silent)));

    const twins = await agentRow('Tess');
    await listens(twins);
    await key(twins, ['tasks.read']);
    await key(twins, ['projects.read']);
    check('several keys: which one answers is the Owner\'s to say', (await detail(twins)).chat?.issue === 'keys');
    const several = await caught(patch(twins, { chat: true }));
    check('several keys: refused, and nothing half set', several?.details?.reason === 'multiple_live_keys' && !(await holds(twins)), several);
    const hears = await key(twins, ['notifications.manage_own']);
    await patch(twins, { chat: true });
    check('several keys: the one that hears messages is the one', hasChatPowers(await keyScopes(hears.id)) && (await detail(twins)).chat?.on === true);

    const keyless = await agentRow('Kim');
    const noKey = await caught(patch(keyless, { chat: true }));
    check('no key: refused with what to do', noKey?.details?.reason === 'no_live_key' && !(await holds(keyless)), noKey);

    // A key that cannot be changed leaves everything as it was.
    const stuck = await agentRow('Stu', { runtime: true, template: template.key });
    const stuckKey = await key(stuck, ['tasks.read']);
    await db.exec(`CREATE FUNCTION pm.stuck() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.id = '${stuckKey.id}' THEN RAISE EXCEPTION 'stuck'; END IF; RETURN NEW; END $$;
      CREATE TRIGGER stuck BEFORE UPDATE ON pm.api_keys FOR EACH ROW EXECUTE FUNCTION pm.stuck();`);
    const failed = await caught(patch(stuck, { chat: true }));
    check('failure: nothing is left half set', !!failed && !(await holds(stuck)) && await stored(stuck) === null && (await detail(stuck)).chat?.on === false, { failed, stored: await stored(stuck) });
    await db.exec('DROP TRIGGER stuck ON pm.api_keys; DROP FUNCTION pm.stuck();');

    // Moved off the AI server its key stops. A renewed key never gains powers, so chat opens once that key exists, and no edit is refused half way.
    const roamer = await hire({ name: 'Rhea', template_key: template.key, runtime_hosted: true, chat: false });
    await collect(roamer.agent.id);
    await patch(roamer.agent.id, { runtime_hosted: false });
    const goneNoKey = await caught(patch(roamer.agent.id, { chat: true, name: 'Renamed' }));
    check('moving: with its key gone the switch is refused before anything is saved', goneNoKey?.details?.reason === 'no_live_key' && (await detail(roamer.agent.id)).agent.name === 'Rhea', goneNoKey);
    const both = await caught(patch(roamer.agent.id, { runtime_hosted: true, chat: true }));
    check('moving back with chat in one edit is refused before it moves', both?.details?.reason === 'no_live_key' && (await detail(roamer.agent.id)).agent.runtime_hosted === false, both);
    await patch(roamer.agent.id, { runtime_hosted: true });
    const early = await caught(patch(roamer.agent.id, { chat: true }));
    check('moved back, chat waits for its new key and says so', /still connecting/.test(early?.message ?? '') && (await detail(roamer.agent.id)).chat?.issue === 'connecting' && !(await holds(roamer.agent.id)), early);
    await collect(roamer.agent.id);
    check('its new key is there: the switch works', (await patch(roamer.agent.id, { chat: true })).chat?.on === true && await listed(morgan, roamer.agent.id));
    await patch(roamer.agent.id, { runtime_hosted: false });
    const carried = await caught(patch(roamer.agent.id, { runtime_hosted: true }));
    const carriedKey = await collect(roamer.agent.id);
    check('moved off and back while chat is on, it stays on', carried === null && hasChatPowers(carriedKey.body?.data?.key?.scopes) && (await detail(roamer.agent.id)).chat?.on === true, { carried, key: carriedKey.body });
    const leaving = await caught(patch(roamer.agent.id, { runtime_hosted: false, chat: true }));
    check('moving off with chat on in one edit is refused, and it stays where it is', leaving?.statusCode === 422 && (await detail(roamer.agent.id)).agent.runtime_hosted === true, leaving);

    // A key ended by hand never works again, so what it carries does not block the switch; a second live one does.
    const spare = await agentRow('Spence');
    await listens(spare);
    await key(spare, ['tasks.read']);
    await patch(spare, { chat: true });
    await key(spare, ['tasks.read', ...CHAT_POWERS], 'disabled_at = now()');
    await patch(spare, { chat: false });
    check('on again beside an ended key that carries it', (await patch(spare, { chat: true })).chat?.on === true);

    // ── Chosen before it has a key ──────────────────────────────────────
    const later = await hire({ name: 'Lane', template_key: template.key, chat: true });
    check('no key yet: the choice is kept on the agent', await holds(later.agent.id) && await stored(later.agent.id) === null);
    await patch(later.agent.id, { runtime_hosted: true });
    const laterKey = await collect(later.agent.id);
    check('no key yet: moved onto the AI server, it is still open to chat', laterKey.status === 201 && hasChatPowers(laterKey.body.data.key.scopes) && await listed(morgan, later.agent.id), laterKey.body);

    const keyed = await hire({ name: 'Kara', create_key: true, scopes: ['tasks.read'], chat: true });
    check('with its own key: the key made carries both', hasChatPowers(keyed.key?.scopes) && keyed.scopes_beyond_role.includes('agents.act_for'), keyed.key?.scopes);
    const refusedChat = await hire({ name: 'Quinn', create_key: true, scopes: ['tasks.read', 'agents.act_for'], chat: false });
    check('chat: false leaves acting for people out', !refusedChat.key?.scopes.includes('agents.act_for'), refusedChat.key?.scopes);

    // ── Who may ─────────────────────────────────────────────────────────
    const adminAccess = await accessOf(admin);
    const byAdmin = await caught(patchAgent(service, { memberId: admin, access: adminAccess, scopes: null }, old.agent.id, { chat: false }));
    check('who: only an Owner', byAdmin?.details?.reason === 'owner_only' && (await agentDetail(service, { memberId: admin, access: adminAccess, scopes: null }, old.agent.id)).chat?.can_change === false, byAdmin);
    const narrow = (await key(owner, ['team.read', 'team.manage', 'api_keys.manage_all'])).secret;
    const beyond = await call(agentRoute.PATCH, 'PATCH', `/api/v1/agents/${plain.agent.id}`, { id: plain.agent.id }, narrow, { chat: true });
    check('who: a key grants only what it carries', beyond.status === 403 && reason(beyond) === 'scope_escalation', beyond.body);
    const itself = await caught(patchAgent(service, { memberId: novaId, access: await accessOf(novaId), scopes: await keyScopes(novaKey) }, novaId, { chat: false }));
    check('who: never an agent, itself included', itself?.statusCode === 403 && (await detail(novaId)).chat?.on === true, itself);
    const ashley = await agentRow('Ashley', { delegateOf: morgan });
    const assistant = await caught(patch(ashley, { chat: true }));
    check('who: an assistant has no such switch', assistant?.details?.reason === 'chat_company_only' && (await detail(ashley)).chat === null, assistant);

    // Over the API, the same switch.
    const overApi = await call(agentRoute.PATCH, 'PATCH', `/api/v1/agents/${plain.agent.id}`, { id: plain.agent.id }, ownerKey, { chat: true });
    check('API: PATCH turns it on and answers how it stands', overApi.status === 200 && overApi.body.data.chat?.on === true, overApi.body);
    const apiHire = await call(hireRoute.POST, 'POST', '/api/v1/agents/hire', {}, ownerKey, { name: 'Ari', template_key: template.key, runtime_hosted: true, chat: true });
    check('API: hire takes it', apiHire.status === 201 && apiHire.body.data.chat?.on === true, apiHire.body);

    // ── An AI setup session ─────────────────────────────────────────────
    const session = (await q<{ id: string }>(`INSERT INTO pm.ai_setup_sessions (member_id, kind, client_name, expires_at) VALUES ($1, 'key', 'Tool', now() + interval '1 hour') RETURNING id`, [owner]))[0].id;
    const inSession = <T>(work: () => Promise<T>) => apiRequestContext.run({ via: 'rest', aiSetup: { sessionId: session, memberId: owner, clientName: 'Tool' } }, work);
    const setUp = await inSession(() => hire({ name: 'Sara', template_key: template.key, runtime_hosted: true, chat: true }));
    check('AI setup: acting for people waits on the Owner', setUp.chat?.on === false && !(await holds(setUp.agent.id)) && !!setUp.needs_owner_confirm && (await stored(setUp.agent.id))!.includes('notifications.manage_own'), { chat: setUp.chat, waits: setUp.needs_owner_confirm });
    const sneaky = await caught(inSession(() => patch(setUp.agent.id, { chat: true })));
    check('AI setup: the switch cannot go around that', sneaky?.details?.reason === 'ai_setup_owner_allows' && !(await holds(setUp.agent.id)), sneaky);
    const unconnected = await caught(inSession(() => hire({ name: 'Uma', template_key: template.key, chat: true })));
    check('AI setup: chat with nothing to connect it is refused, and says what to add', unconnected?.details?.reason === 'chat_needs_connection'
      && (await q("SELECT id FROM pm.team_members WHERE name = 'Uma'")).length === 0, unconnected);
    const confirm = (await q<{ id: string }>("SELECT id FROM pm.ai_setup_confirms WHERE agent_id = $1 AND status = 'pending'", [setUp.agent.id]))[0];
    await decideSetupConfirm(service, { memberId: owner, access: ownerAccess }, confirm.id, true);
    const allowed = await collect(setUp.agent.id);
    check('AI setup: Allow opens chat fully', (await detail(setUp.agent.id)).chat?.on === true && hasChatPowers(allowed.body?.data?.key?.scopes) && await listed(morgan, setUp.agent.id), allowed.body);
  } finally {
    await server.close();
    await db.close();
  }

  if (failures.length) {
    console.error(`agent-chat-switch: ${failures.length} failed, ${passed} passed`);
    for (const failure of failures) console.error(`  x ${failure}`);
    process.exit(1);
  }
  console.log(`agent-chat-switch: all ${passed} checks passed`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
