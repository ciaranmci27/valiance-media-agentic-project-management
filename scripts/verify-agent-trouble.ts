/**
 * Agents that are connected but not getting work done (lib/agent-trouble.ts,
 * lib/api/agent-trouble.ts):
 *
 * - Every kind has words and a fix, and names what the runtime names.
 * - The AI server's word on its AI account is stored, told to the Owners
 *   once when it starts and once when it ends, and kept over a restart.
 * - An older runtime that never says it is read from its agents' own jobs.
 * - Three failed jobs in a row tell the agent's managers once; one that
 *   works clears it.
 * - Each person reads only the agents they see, errors only if they manage agents.
 *
 *   npm run -s test:agent-trouble
 */
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { awayLine, chatPresence } from '../src/components/chat/chat-ui';
import { AGENT_STATE, type AgentState } from '../src/lib/agent-state';
import { ACCOUNT_TROUBLES, classifyFailure, stateWithTrouble, troubleFix, troubleHolds, troubleLine, troubleShort, failingStreak, type AgentTrouble, type AgentTroubleKind } from '../src/lib/agent-trouble';
import { orgPresence } from '../src/lib/ai-home';
import { isFailedReply } from '../src/lib/chat/failed-reply';
import { liveChecks, serverStage, type AiServerHeartbeat } from '../src/lib/ai-server';
import { computeNeedsYou } from '../src/lib/autonomy';
import { createFullSchemaDatabase } from './full-schema-db';
import { startFakePostgrest } from './fake-postgrest';

let passed = 0;
const failures: string[] = [];
function check(label: string, ok: boolean, detail?: unknown) {
  if (ok) passed++;
  else failures.push(detail === undefined ? label : `${label}: ${JSON.stringify(detail)?.slice(0, 1500)}`);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- rows are read field by field
type Loose = any;

const KINDS: AgentTroubleKind[] = [...ACCOUNT_TROUBLES, 'failing', 'key_refused'];
const LIMIT = 'HTTP 429: The usage limit has been reached';
const trouble = (kind: AgentTroubleKind, extra: Partial<AgentTrouble> = {}): AgentTrouble => ({ kind, since: new Date().toISOString(), resets_at: null, detail: null, ...extra });

function wordChecks() {
  for (const kind of KINDS) {
    const t = trouble(kind);
    check(`words: ${kind} says what, what to do, and who does it`, !!troubleShort(t) && troubleLine(t).endsWith('.') && troubleFix(t, true) !== troubleFix(t, false), t);
  }
  const line = troubleLine({ kind: 'usage_limit', resets_at: '2026-12-26T22:10:46Z' }, new Date('2026-12-25T12:00:00Z'), 'America/Denver');
  check('words: a usage limit says when it resets, in the reader\'s zone', line === 'The AI account is out of usage until Dec 26, 3:10 PM.', line);
  check('trouble: over once its reset time passes', !troubleHolds({ resets_at: '2020-01-01T00:00:00Z' }) && troubleHolds({ resets_at: null }));

  const shown = (state: AgentState, kind: AgentTroubleKind) => stateWithTrouble(state, trouble(kind));
  check('status: an account that cannot be used is Offline, a failing agent keeps its status', shown('online', 'usage_limit') === 'offline' && shown('online', 'failing') === 'online');
  check('status: a paused, starting or waiting agent keeps its own reason', (['paused', 'starting', 'needs_you'] as const).every((s) => shown(s, 'signed_out') === s));
  const org = orgPresence('idle', 0, { trouble: trouble('no_credit') });
  check('org chart: Offline with the reason beside it', org.label === AGENT_STATE.offline.label && org.detail === 'Out of AI credit', org);
  const chat = { name: 'Alex', state: 'not_responding' as const, state_words: 'Out of AI usage', trouble: trouble('usage_limit') };
  check('chat: Offline, and the line above the box says why without promising to hold the message', chatPresence(chat).label === 'Offline'
    && awayLine(chat) === "Alex can't answer right now. The AI account is out of usage.", awayLine(chat));

  const beat: AiServerHeartbeat = { version: null, provider: 'codex', provider_ready: true, feed_connected: true, agents_hosted: 3, chat_workers: 3, errors: [], reported_at: new Date().toISOString() };
  const provider = (account: AgentTrouble | null) => liveChecks({ heartbeat: { ...beat, account }, agents: { total: 0, assistants: 0, company: 0, needs_key: 0 } } as Loose, null).find((c) => c.key === 'provider')!;
  check('setup: the provider check is a problem with the reason, then done', provider(trouble('usage_limit')).state === 'problem' && provider(trouble('usage_limit')).line.startsWith('The AI account is out of usage.')
    && provider(trouble('signed_out')).line.includes('runtime login') && provider(null).state === 'done');
  check('setup: signed out resumes at the sign-in step, a usage limit needs no setup', serverStage({ heartbeat: { ...beat, account: trouble('signed_out') }, paused_at: null }) === 'provider'
    && serverStage({ heartbeat: { ...beat, account: trouble('usage_limit') }, paused_at: null }) === 'ready');

  const needs = (aiServer: Loose, teamMemberId: string | null = 'me') => computeNeedsYou({ tasks: [], suggestions: [], projects: [], teamMemberId, includeSuggestions: false, oversight: false, aiServer } as Loose);
  check('needs you: one row, the server first', needs({ down_since: null, account: trouble('usage_limit') })[0]?.account?.kind === 'usage_limit'
    && needs({ down_since: '2026-12-25T00:00:00Z', account: trouble('usage_limit') }).length === 1 && !needs({ down_since: '2026-12-25T00:00:00Z', account: trouble('usage_limit') })[0].account
    && needs({ down_since: null, account: trouble('usage_limit', { resets_at: '2020-01-01T00:00:00Z' }) }).length === 0);
}

/** The same words on both sides, so an older runtime's errors read as a newer one's. */
function runtimeChecks() {
  for (const [error, kind] of [
    [LIMIT, 'usage_limit'], ["Error code: 429 - {'error': {'type': 'usage_limit_reached'}}", 'usage_limit'],
    ["{'error': {'code': 'insufficient_quota'}}", 'no_credit'], ["{'error': {'code': 'token_expired'}}", 'signed_out'],
    ['429 rate_limit_exceeded, try again in 2s', null], ['PM answered 401 for this key', null], ['model timeout', null], [null, null],
  ] as const) check(`classify: ${error}`, classifyFailure(error) === kind, classifyFailure(error));
  const file = join(__dirname, '..', '..', 'runtime', 'agent_runtime', 'trouble.py');
  if (!existsSync(file)) return;
  const source = readFileSync(file, 'utf8');
  const kinds = [...source.matchAll(/^[A-Z_]+ = "([a-z_]+)"$/gm)].map((m) => m[1]);
  check('runtime: it sends exactly the kinds the app knows', JSON.stringify([...kinds].sort()) === JSON.stringify([...ACCOUNT_TROUBLES].sort()), kinds);
  const opening = /^OPENING = "([^"]+)"$/m.exec(source)?.[1] ?? '';
  check('runtime: a reply that only says why is never taken for an answer', opening.length > 10 && isFailedReply(`${opening} The AI account I run on is out of usage.`), opening);
}

async function serverChecks() {
  const db = await createFullSchemaDatabase();
  const q = async <T = Loose>(sql: string, params: unknown[] = []) => { await db.exec('RESET ROLE'); return (await db.query<T>(sql, params)).rows; };
  const person = async (name: string, role: string) => {
    const user = randomUUID();
    await q('INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES ($1, $2, jsonb_build_object(\'display_name\', $3::text))', [user, `${name.toLowerCase()}@example.com`, name]);
    return (await q<{ id: string }>('UPDATE pm.team_members SET role = $2 WHERE auth_user_id = $1 RETURNING id', [user, role]))[0].id;
  };
  const owner = await person('Olivia', 'owner');
  const dana = await person('Dana', 'member');
  const agent = async (name: string, extra: { delegate_of?: string; hosted?: boolean } = {}) => (await q<{ id: string }>(
    "INSERT INTO pm.team_members (name, email, role, delegate_of, runtime_hosted, assistant_template) VALUES ($1, $2, 'agent', $3, $4, $5) RETURNING id",
    [name, `${name.toLowerCase()}@agents.example.com`, extra.delegate_of ?? null, extra.hosted ?? false, extra.delegate_of ? 'personal-assistant' : null]))[0].id;
  const danas = await agent('Danabot', { delegate_of: dana });
  const olivias = await agent('Olibot', { delegate_of: owner });
  const hosted = await agent('Hosted', { hosted: true });
  const elsewhere = await agent('Elsewhere');
  await q('UPDATE pm.business_settings SET assistants_enabled = true');
  const keyId = (await q<{ id: string }>(`INSERT INTO pm.api_keys (name, key_prefix, key_hash, team_member_id, scopes, permissions, ai_server, host_all_assistants, host_all_runtime_agents)
    VALUES ('AI server', 'pk_live', 'h', $1, ARRAY['agents.host'], 'scoped', true, true, true) RETURNING id`, [owner]))[0].id;
  let clock = Date.now() - 3600_000;
  const job = async (id: string, ok: boolean, error = 'Process exited') => {
    clock += 1000;
    await q('INSERT INTO pm.agent_activities (agent_id, activity_type, title, metadata, created_at) VALUES ($1, $2, $3, $4, $5)',
      [id, ok ? 'turn.completed' : 'turn.failed', 'Job', JSON.stringify({ source_turn_id: randomUUID(), ...(ok ? {} : { error }) }), new Date(clock).toISOString()]);
  };
  const server = await startFakePostgrest(db);
  Object.assign(process.env, { NEXT_PUBLIC_SUPABASE_URL: server.url, SUPABASE_SERVICE_ROLE_KEY: 'fake-service-key', NEXT_PUBLIC_SUPABASE_ANON_KEY: 'fake-anon-key' });
  try {
    const { createPmClient } = await import('../src/lib/supabase/pm-client');
    const { resolveMemberAccess } = await import('../src/lib/api/access');
    const { aiServerHeartbeatSchema, aiServerView, recordAiServerHeartbeat } = await import('../src/lib/api/ai-server');
    const { accountTroubleByAgent, agentTroublesView, tellOfFailingAgent } = await import('../src/lib/api/agent-trouble');
    const service = createPmClient(server.url, 'fake-service-key');
    const ownerAccess = (await resolveMemberAccess(service, owner))!;
    const danaAccess = (await resolveMemberAccess(service, dana))!;
    const seen = async (access = ownerAccess, id = owner) => (await agentTroublesView(service, access, id)).agents;
    const beat = async (extra: Record<string, unknown> = {}) => {
      const input = aiServerHeartbeatSchema.parse({ provider: 'codex', provider_ready: true, feed_connected: true, agents_hosted: 3, chat_workers: 3, instance_id: 'rt-1', ...extra });
      await recordAiServerHeartbeat(service, { apiKeyId: keyId } as Loose, input);
    };
    const notices = (entity: string) => q("SELECT user_id, title, category, link FROM pm.team_member_notifications WHERE entity_id = $1 ORDER BY created_at, id", [entity]);

    // A runtime too old to say: its agents' own jobs do.
    await beat();
    check('old runtime: nothing wrong, nothing shown', Object.keys(await seen()).length === 0);
    await job(hosted, true);
    await job(hosted, false, LIMIT);
    const inferred = await seen();
    check('old runtime: a job that failed on the account shows on every agent of that server, and only those',
      [danas, olivias, hosted].every((id) => inferred[id]?.kind === 'usage_limit') && !inferred[elsewhere] && inferred[hosted].detail === LIMIT, inferred);
    check('old runtime: the Owner\'s setup card says it too', (await aiServerView(service, ownerAccess)).heartbeat?.account?.kind === 'usage_limit');
    check('old runtime: chat reads it for the agents it asks about', [...(await accountTroubleByAgent(service, [danas, elsewhere])).keys()].join() === danas);
    const danaSees = await seen(danaAccess, dana);
    check('privacy: a member sees their own assistant and company agents, never the error\'s words', !!danaSees[danas] && !!danaSees[hosted] && !danaSees[olivias]
      && Object.values(danaSees).every((t) => t.detail === null), danaSees);
    await job(danas, true);
    check('old runtime: one job that works clears it', Object.keys(await seen()).length === 0, await seen());

    // A runtime that says it.
    const since = new Date().toISOString();
    await beat({ account: null });
    check('account: working from the start tells nobody', (await notices(`${keyId}:account`)).length === 0);
    const account = { kind: 'usage_limit', since, resets_at: new Date(Date.now() + 86400_000).toISOString() };
    await beat({ account });
    await beat({ account });
    const told = await notices(`${keyId}:account`);
    check('account: the Owners hear once, with a link to the fix', told.length === 1 && told[0].user_id === owner && told[0].title === "AI agents can't answer. The AI account is out of usage."
      && told[0].category === 'agent_offline' && String(told[0].link).startsWith('/ai?tab=setup'), told);
    const said = await seen();
    check('account: every agent on it, with the reset time', said[danas]?.resets_at === account.resets_at && said[hosted]?.kind === 'usage_limit' && !said[elsewhere], said);
    await beat();
    check('account: a runtime that just restarted keeps what it last said', (await seen())[danas]?.kind === 'usage_limit' && (await notices(`${keyId}:account`)).length === 1);
    await beat({ account: null });
    const after = await notices(`${keyId}:account`);
    check('account: working again clears it and tells the Owners once', Object.keys(await seen()).length === 0 && after.filter((n: Loose) => n.title === 'AI agents can answer again' && n.category === 'agent_back').length === 1, after);
    await beat({ account: { ...account, resets_at: new Date(Date.now() - 1000).toISOString() } });
    check('account: past its reset time it no longer holds', Object.keys(await seen()).length === 0);
    // Restarted while the limit held, then the reset passed: the runtime still says nothing, and the end is told by one beat only.
    const backs = async () => (await notices(`${keyId}:account`)).filter((n: Loose) => n.category === 'agent_back').length;
    await beat({ account: { ...account, resets_at: new Date(Date.now() + 86400_000).toISOString() } });
    await beat();
    await q("UPDATE pm.team_member_notifications SET is_read = true WHERE entity_id = $1", [`${keyId}:account`]);
    const earlier = await backs();
    await q("UPDATE pm.ai_server_heartbeats SET capacity = jsonb_set(capacity, '{account,resets_at}', to_jsonb($2::text)) WHERE api_key_id = $1", [keyId, new Date(Date.now() - 1000).toISOString()]);
    await beat();
    await q("UPDATE pm.team_member_notifications SET is_read = true WHERE entity_id = $1", [`${keyId}:account`]);
    const once = await backs();
    await beat();
    await beat();
    const kept = (await q("SELECT capacity->'account' AS account FROM pm.ai_server_heartbeats WHERE api_key_id = $1", [keyId]))[0];
    check('account: a carried limit that ran out is told once, not on every report', once === earlier + 1 && await backs() === once && kept.account === null, { earlier, once, now: await backs(), kept });
    await beat({ account: null });
    check('account: anything else in it is refused', !aiServerHeartbeatSchema.safeParse({ provider_ready: true, feed_connected: true, agents_hosted: 1, chat_workers: 1, account: { kind: 'tired', since } }).success);

    // An agent of its own whose jobs keep failing.
    const alerts = async () => (await notices(elsewhere)).filter((n: Loose) => /last 3 jobs failed/.test(n.title)).length;
    const failJob = async () => { await job(elsewhere, false, 'Tool crashed'); return tellOfFailingAgent(service, elsewhere); };
    await job(elsewhere, true);
    await failJob();
    await failJob();
    check('failing: two in a row say nothing', !(await seen())[elsewhere] && await alerts() === 0);
    await failJob();
    const failing = (await seen())[elsewhere];
    check('failing: the third shows on its page and tells its managers', failing?.kind === 'failing' && failing.detail === 'Tool crashed' && await alerts() === 1, failing);
    check('failing: the fourth tells nobody again', await failJob() === false && await alerts() === 1);
    check('failing: chat still reads it as able to answer', (await accountTroubleByAgent(service, [elsewhere])).size === 0);
    await job(elsewhere, true);
    check('failing: one that works clears it', !(await seen())[elsewhere]);
    // A daily job: its first failure counts, once.
    clock += 24 * 3600_000;
    check('failing: a job a day apart is told the first time', await failJob() === true && (await seen())[elsewhere]?.jobs === 1
      && (await notices(elsewhere)).some((n: Loose) => /last job failed/.test(n.title)), await notices(elsewhere));
    clock += 24 * 3600_000;
    check('failing: and not again the next day', await failJob() === false);
    await job(elsewhere, true);
    const at = (hours: number) => new Date(Date.now() - hours * 3600_000).toISOString();
    check('streak: minutes apart waits for three; far apart, or the first job ever, counts at once',
      failingStreak([{ ok: false, at: at(0) }, { ok: true, at: at(0.1) }]).count === 0
      && failingStreak([{ ok: false, at: at(0) }, { ok: true, at: at(24) }]).first && failingStreak([{ ok: false, at: at(0) }]).first
      && failingStreak([{ ok: true, at: at(0) }, { ok: false, at: at(1) }]).count === 0);
    // What the database checks told about.
    await q("INSERT INTO pm.watchdog_marks (kind, subject_id, since, failures, detail) VALUES ('run_failed', $1, now(), 1, '{\"summary\":\"Store down\",\"status\":\"failed\"}'), ('key_refused', $2, now(), 0, '{\"reason\":\"replaced\"}')", [elsewhere, hosted]);
    const marked = await seen();
    check('marks: failed runs and a refused key show on their agents', marked[elsewhere]?.kind === 'failing' && marked[elsewhere].jobs === 1 && marked[elsewhere].detail === 'Store down'
      && marked[hosted]?.kind === 'key_refused' && marked[hosted].key_reason === 'replaced' && /old key/.test(troubleLine(marked[hosted])), marked);
    await q("INSERT INTO pm.agent_runs (agent_id, status, started_at, finished_at) VALUES ($1, 'succeeded', now(), now() + interval '1 second')", [elsewhere]);
    await q("INSERT INTO pm.api_keys (name, key_prefix, key_hash, team_member_id, scopes, permissions, last_used_at) VALUES ('Back', 'pk', 'back', $1, '{tasks.read}', 'scoped', now() + interval '1 second')", [hosted]);
    const cleared = await seen();
    check('marks: a run that works and a key that gets in clear them at once', !cleared[elsewhere] && cleared[hosted]?.kind !== 'key_refused', cleared);
    for (let i = 0; i < 3; i++) { await job(hosted, false, LIMIT); await tellOfFailingAgent(service, hosted); }
    check('failing: a failure the AI account explains is not told again per agent', (await notices(hosted)).length === 0, await notices(hosted));
  } finally {
    await server.close();
    await db.close();
  }
}

async function main() {
  wordChecks();
  runtimeChecks();
  await serverChecks();
  if (failures.length) {
    console.error(`${failures.length} failed:\n- ${failures.join('\n- ')}`);
    process.exit(1);
  }
  console.log(`agent trouble: ${passed} passed`);
}
void main().catch((error) => { console.error(error); process.exit(1); });
