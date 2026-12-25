/**
 * Your assistant, set up in the app (20261206400000_assistant_setup.sql),
 * over the real session and v1 routes and a fake PostgREST over PGlite with
 * the full schema:
 * - The migration runs twice on today's schema.
 * - The setup wizard's rules (lib/assistant-setup.ts): progress, skipping,
 *   finishing, resuming from what is stored; PATCH /api/workspace/assistant
 *   stores a step and the view reads it back.
 * - Asking for an assistant: a member asks, every active Owner gets one
 *   approval (assistant.create); asking again asks nobody twice (and the
 *   database refuses a second open ask); one Owner approving gives the
 *   member their assistant and closes the other Owner's ask; a rejected ask
 *   reads declined and may be asked again; an Owner makes their own (409
 *   owner); assistants off is 423; nobody asks for assistant.create through
 *   the approvals API (422 reserved_action_type); an agent is refused.
 * - What it remembers: a person lists only their own memory, grouped;
 *   forgets one or all (soft, Undo brings them back), never someone else's;
 *   forgotten notes past a day are deleted for good; an agent's key and a
 *   key without context.memory are refused.
 *
 *   npm run -s test:assistant-setup
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createHash, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { NextRequest } from 'next/server';
import { assistantMemoryRead, changeAssistantMemory } from '../src/components/ai/assistant/assistant-setup-client';
import { clearReads, peekRead, setReadData } from '../src/lib/query-cache';
import { personalSorting } from '../src/components/ai/assistant/inbox-status';
import { applyMigrationsFrom, createFullSchemaDatabase, schemaBeforeMigration } from './full-schema-db';
import { startFakePostgrest } from './fake-postgrest';
import {
  abilitiesLoaded, applySetupChange, assistantExamples, assistantRequestHint, assistantSetupStatus, readSetup, setupChangeSchema, EMPTY_SETUP, SETUP_STEPS,
  type AssistantSetupStatus, type AssistantSetupStored,
} from '../src/lib/assistant-setup';
import type { AccessContext } from '../src/lib/access-control';
import { DEFAULT_SWITCHES, type AssistantCapabilities, type AssistantState, type MyAssistantView } from '../src/lib/assistant';
import { DEMO_MY_ASSISTANT } from '../src/lib/assistant-demo';
import { helloState, RESUME_MS, SLOW_REPLY_MS } from '../src/components/setup/assistant/hello-state';
import { isFailedReply } from '../src/lib/chat/failed-reply';
import { ASSISTANT_SETUP_RETURN, receivingNext } from '../src/components/settings/email/email-links';
import { ASSISTANT_SETUP_PATH } from '../src/lib/setup/gate';
import { slashMatches } from '../src/lib/chat/compose';

let passed = 0;
const failures: string[] = [];
function check(label: string, ok: boolean, detail?: unknown) {
  if (ok) passed++;
  else failures.push(detail === undefined ? label : `${label}: ${JSON.stringify(detail)?.slice(0, 1500)}`);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- answers are untyped JSON read field by field
type Loose = any;
const loose = (value: unknown) => value as Loose;
type Answer = { status: number; body: Loose };

const APP = 'https://pm.example.com';
const MIGRATION_SQL = readFileSync(join(__dirname, '..', 'supabase', 'migrations', '20261206400000_assistant_setup.sql'), 'utf8');
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const LOGINS = {
  olivia: { id: id(901), email: 'olivia@agency.example' },
  owen: { id: id(902), email: 'owen@agency.example' },
  ana: { id: id(903), email: 'ana@agency.example' },
  ben: { id: id(904), email: 'ben@agency.example' },
  cara: { id: id(905), email: 'cara@agency.example' },
  gil: { id: id(906), email: 'gil@client.example' },
};
let signedIn = LOGINS.ana;

function standIn() {
  return async (request: IncomingMessage, response: ServerResponse, url: URL) => {
    if (url.pathname === '/auth/v1/user' && request.method === 'GET') {
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify({ id: signedIn.id, aud: 'authenticated', role: 'authenticated', email: signedIn.email, user_metadata: {}, app_metadata: {}, created_at: '2026-11-25T00:00:00Z' }));
      return true;
    }
    return false;
  };
}

function installSession(supabaseUrl: string) {
  const name = `sb-${new URL(supabaseUrl).hostname.split('.')[0]}-auth-token`;
  const part = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const store = {
    getAll: () => {
      const exp = Math.floor(Date.now() / 1000) + 3600;
      const user = { id: signedIn.id, email: signedIn.email, aud: 'authenticated', role: 'authenticated', app_metadata: {}, user_metadata: {}, created_at: '2026-11-25T00:00:00Z' };
      const session = {
        access_token: `${part({ alg: 'HS256', typ: 'JWT' })}.${part({ sub: signedIn.id, email: signedIn.email, role: 'authenticated', aud: 'authenticated', exp })}.sig`,
        refresh_token: 'fake-refresh', token_type: 'bearer', expires_in: 3600, expires_at: exp, user,
      };
      return [{ name, value: `base64-${Buffer.from(JSON.stringify(session)).toString('base64url')}` }];
    },
    get: (key: string) => store.getAll().find((cookie) => cookie.name === key),
    set: () => undefined,
  };
  const nextHeaders = createRequire(__filename)('next/headers') as { cookies: () => Promise<typeof store> };
  nextHeaders.cookies = async () => store;
}

function installAfter() {
  const nextServer = createRequire(__filename)('next/server') as { after: (work: () => unknown) => void };
  nextServer.after = (work) => { void Promise.resolve().then(work).catch(() => undefined); };
}

const NOW = '2026-12-04T10:00:00.000Z';
const PERSON: AccessContext = { role: 'member', member_id: 'me', status: 'active', project_ids: [], app_permissions: ['*'], api_permissions: ['*'] };

/** "It works" needs the assistant's own answer to the message they sent. */
function sayingHello() {
  const now = Date.parse(NOW);
  const at = (ago: number) => new Date(now - ago).toISOString();
  const row = (fields: Loose) => ({ id: 'q', from: 'me', text: 'Hi', at: at(5_000), provider: 'app', status: 'waiting', hold: null, reply_to: null, client_id: 'c', ...fields });
  const state = (messages: Loose[], extra: Loose = {}) => helloState({ thread: { messages }, outbox: [], sentId: null, now, ...extra });
  const answer = row({ id: 'a', from: 'agent', text: 'Hello', status: null, reply_to: 'q', client_id: null });
  check('hello: nothing asked yet', state([]).kind === 'idle' && helloState({ thread: undefined, outbox: [], sentId: null, now }).kind === 'idle');
  check('hello: its answer to this message is the only thing that counts', state([row({ status: 'answered' }), answer]).kind === 'replied'
    && state([row({}), { ...answer, reply_to: 'other' }]).kind === 'waiting' && state([row({}), { ...answer, from: 'app' }]).kind === 'waiting'
    && state([row({}), { ...answer, text: ' ' }]).kind === 'waiting' && state([answer]).kind === 'idle');
  const broke = loose(state([row({ status: 'answered' }), { ...answer, text: "I couldn't finish that request. If you asked me to take an action, please check what changed before trying again." }]));
  check('hello: a reply that says it could not finish never counts as working', broke.kind === 'broke' && broke.question === 'Hi', broke);
  const runtime = join(__dirname, '..', '..', 'runtime', 'agent_runtime', 'chat.py');
  if (existsSync(runtime)) {
    const source = readFileSync(runtime, 'utf8');
    for (const name of ['FAILED_REPLY', 'INTERRUPTED_REPLY', 'TOO_OLD_REPLY']) {
      const value = new RegExp(`^${name} = \\(?((?:\\s*"[^"]*")+)`, 'm').exec(source)?.[1];
      const text = [...(value ?? '').matchAll(/"([^"]*)"/g)].map(part => part[1]).join('');
      check(`hello: the app knows the runtime's ${name}`, text.length > 20 && isFailedReply(text), text);
    }
  }
  check('hello: an ordinary answer is not taken for a failure', !isFailedReply("Two tasks are due. I couldn't finish that request list yet.") && !isFailedReply(''));
  check('hello: a long wait says so', loose(state([row({})])).slow === false && loose(state([row({ at: at(SLOW_REPLY_MS + 1) })])).slow === true);
  check('hello: back after a refresh it picks up the question, but never an old chat', state([row({ at: at(RESUME_MS - 1) })]).kind === 'waiting'
    && state([row({ at: at(RESUME_MS) }), answer]).kind === 'idle' && state([row({ provider: 'telegram' }), answer]).kind === 'idle');
  check('hello: a new question never shows the last answer', state([row({}), answer], { sentId: 'new', outbox: [{ clientId: 'new', text: 'And?', state: 'sending' }] }).kind === 'sending');
  const failed = loose(state([], { sentId: 'c', outbox: [{ clientId: 'c', text: 'Hi', state: 'failed', error: 'No connection' }] }));
  check('hello: a message that did not go says why and can go again', failed.kind === 'failed' && failed.error === 'No connection' && failed.clientId === 'c');
  const refused = loose(state([row({ status: 'not_sent' }), row({ id: 'n', from: 'app', text: 'It is off.', client_id: null })]));
  check('hello: a refused message gives the app\'s reason', refused.kind === 'failed' && refused.error === 'It is off.' && refused.clientId === null, refused);
  check('hello: held and unanswered are told apart', state([row({ hold: 'held' })]).kind === 'held' && state([row({ status: 'unanswered' })]).kind === 'unanswered');
}

function pureRules() {
  const view = (setup: Partial<AssistantSetupStored> = {}, change: { sorting?: boolean; state?: AssistantState; capabilities?: Partial<AssistantCapabilities> } = {}): MyAssistantView => ({
    ...DEMO_MY_ASSISTANT,
    capabilities: { configurable: ['read_work', 'create_tasks'], enabled: ['read_work'], actions: ['tasks.read'], revocable: [], inboxSetup: true, ...change.capabilities },
    assistant: {
      ...DEMO_MY_ASSISTANT.assistant!, state: change.state ?? 'working', reason: null, has_personal_inbox: false,
      preferences: { ...DEMO_MY_ASSISTANT.assistant!.preferences, switches: { ...DEFAULT_SWITCHES, sort_inbox: change.sorting ?? false } },
      setup: { ...EMPTY_SETUP, ...setup },
    },
  });
  const keys = (status: AssistantSetupStatus | null) => status?.steps.map((step) => step.key).join(',');
  const fresh = assistantSetupStatus(view(), PERSON)!;
  check('rules: a fresh setup is name, help, hello', keys(fresh) === 'name,help,hello' && fresh.next === 'name' && fresh.left.length === 3 && !fresh.finished && fresh.ready, fresh);
  check('rules: no assistant, nothing to set up', assistantSetupStatus({ ...view(), assistant: null }, PERSON) === null);
  check('rules: email is a step only for someone who wants help with it', keys(assistantSetupStatus(view({ email: true }), PERSON)) === 'name,help,email,hello'
    && keys(assistantSetupStatus(view({}, { sorting: true }), PERSON)) === 'name,help,email,hello'
    && keys(assistantSetupStatus(view({ email: false }, { sorting: true }), PERSON)) === 'name,help,hello');
  check('rules: no email step without the Inbox or permission to connect one', keys(assistantSetupStatus(view({ email: true }), { ...PERSON, modules: ['agents'] })) === 'name,help,hello'
    && keys(assistantSetupStatus(view({ email: true }), { ...PERSON, app_permissions: ['tasks.read'] })) === 'name,help,hello');

  // The bug this replaces: before the AI server collected its key the server
  // lists no abilities, and setup dropped the email and permission steps.
  const empty = { configurable: [], enabled: [], actions: [], inboxSetup: false };
  for (const state of ['getting_ready', 'broken', 'on_hold', 'paused'] as const) {
    const starting = assistantSetupStatus(view({ email: true }, { state, capabilities: empty }), PERSON)!;
    check(`rules: no step vanishes while its abilities have not loaded (${state})`, keys(starting) === 'name,help,email,hello' && !starting.ready, starting);
  }
  const early = applySetupChange(applySetupChange(EMPTY_SETUP, { step: 'meet', state: 'done' }), { step: 'try', state: 'done' }, NOW, false);
  const unfinished = assistantSetupStatus(view(early, { state: 'getting_ready', capabilities: empty }), PERSON)!;
  check('rules: setup cannot finish before its abilities load, and what they chose is kept', early.finished_at === null && early.steps.meet === 'done'
    && !unfinished.finished && unfinished.left.map((step) => step.key).join(',') === 'help,hello', { early, unfinished });
  check('rules: a step it could not offer yet is still there once it can', assistantSetupStatus(view(early), PERSON)!.next === 'help');
  check('rules: an online assistant with nothing on offer has loaded', abilitiesLoaded(view({}, { capabilities: empty })) && !abilitiesLoaded({ ...view(), capabilities: undefined }));

  let stored = applySetupChange(EMPTY_SETUP, { step: 'meet', state: 'done' });
  stored = applySetupChange(stored, { email: true });
  stored = applySetupChange(stored, { step: 'may_do', state: 'done' });
  const half = assistantSetupStatus(view(readSetup(JSON.parse(JSON.stringify(stored)))), PERSON)!;
  check('rules: another device resumes at the first open step, email choice included', half.next === 'email' && half.left.map((step) => step.key).join(',') === 'email,hello', half);
  stored = applySetupChange(stored, { step: 'inbox', state: 'skipped' });
  const deferred = readSetup(applySetupChange(stored, { deferred: true }));
  const later = assistantSetupStatus(view(deferred), PERSON)!;
  check('rules: Finish later keeps every choice and is not finishing', later.deferred && !later.finished && later.next === 'hello' && deferred.email === true, later);
  check('rules: going on with setup ends Finish later', !applySetupChange(deferred, { step: 'may_do', state: 'done' }).deferred);
  check('rules: wanting email again opens the step they skipped', assistantSetupStatus(view(applySetupChange(applySetupChange(stored, { email: false }), { email: true })), PERSON)!.next === 'email');
  stored = applySetupChange(stored, { step: 'try', state: 'done' }, NOW);
  const done = assistantSetupStatus(view(stored), PERSON)!;
  check('rules: saying hello finishes it, stamped once', done.finished && done.next === null && !done.left.length && stored.finished_at === NOW
    && applySetupChange(stored, { step: 'try', state: 'done' }).finished_at === NOW, { done, stored });
  const skipped = applySetupChange({ ...stored, steps: { ...stored.steps, try: undefined }, finished_at: null }, { step: 'try', state: 'skipped' }, NOW);
  check('rules: hello is optional: nothing is needed once the rest is chosen, and skipping it finishes setup',
    fresh.needed && half.needed && !later.needed && !done.needed && skipped.finished_at === NOW && readSetup(skipped).steps.try === 'skipped');
  check('rules: a reset starts again', assistantSetupStatus(view(applySetupChange(stored, { reset: true })), PERSON)!.next === 'name');

  // Progress stored by the old wizard, under the keys it used.
  const before = (value: unknown) => assistantSetupStatus(view(readSetup(value)), PERSON)!;
  check('rules: whoever finished the old setup stays finished, whatever is offered since', before({ steps: { meet: 'done', chat: 'done', try: 'done' }, finished_at: NOW }).finished
    && assistantSetupStatus(view(readSetup({ steps: {}, finished_at: NOW }), { state: 'getting_ready', capabilities: empty }), PERSON)!.finished);
  check('rules: old progress carries over and a linked chat account is no step', before({ steps: { meet: 'done', inbox: 'done', chat: 'skipped' }, finished_at: null }).next === 'help'
    && before({ steps: { meet: 'done', may_do: 'done', inbox: 'skipped' }, finished_at: null }).next === 'hello');
  check('rules: the API still takes the old step keys, and only inbox, chat and hello can be skipped', SETUP_STEPS.every((step) => setupChangeSchema.safeParse({ step, state: 'done' }).success)
    && !setupChangeSchema.safeParse({ step: 'meet', state: 'skipped' }).success && setupChangeSchema.safeParse({ step: 'chat', state: 'skipped' }).success);
  check('rules: odd stored values read as not started', readSetup({ steps: { meet: 'maybe', may_do: 'skipped', try: 'done' }, finished_at: 'not a date' }).steps.try === 'done'
    && readSetup({ steps: { meet: 'maybe', may_do: 'skipped' } }).steps.meet === undefined && readSetup({ steps: { may_do: 'skipped' } }).steps.may_do === undefined
    && readSetup('nonsense').finished_at === null && !('email' in readSetup({ email: 'yes' })));
  const caps: NonNullable<MyAssistantView['capabilities']> = {
    configurable: ['create_tasks', 'remind_me', 'read_work', 'remember'], enabled: ['create_tasks', 'read_work', 'remind_me'],
    actions: ['tasks.create', 'tasks.read', 'reminders.create'], revocable: [], inboxSetup: false,
  };
  const examples = assistantExamples(caps);
  check('rules: three examples, fitted to allowed work', examples.length === 3 && examples[0] === 'What needs my attention today?', examples);
  check('rules: turning on a feature can offer a matching example without suggesting unrelated actions',
    assistantExamples(caps, 'remind_me').join('') === examples[1] && !assistantExamples(caps, 'read_billing').length);
  check('rules: disabled switches, missing tools and absent access never suggest work',
    !assistantExamples({ ...caps, enabled: [] }).length && !assistantExamples({ ...caps, actions: [] }).length && !assistantExamples(undefined).length);
  check('rules: task creation still works alone without inbox or a task list',
    assistantExamples({ ...caps, actions: ['tasks.create'] }).join('') === examples[2]);
  check('rules: reading projects alone does not imply reading tasks',
    assistantExamples({ ...caps, actions: ['projects.read'] }).every(line => !/task|plate|remind|mail|inbox/i.test(line)));
  check('rules: inbox examples require enabled mail reading', !assistantExamples({ ...caps, actions: ['inbox.read'] }).length
    && assistantExamples({ ...caps, actions: ['inbox.read'], enabled: ['sort_inbox'] }).some(text => /inbox/i.test(text)));
  check('rules: the chat menu filters private actions independently and keeps new topics',
    !slashMatches('', { assistantActions: [] }).length
    && slashMatches('', { assistantActions: ['tasks.create'] }).map(action => action.id).join() === 'create_task'
    && slashMatches('', { assistantActions: [], newTopic: true }).map(action => action.id).join() === 'new_topic'
    && slashMatches('').length === 4);
}

/**
 * Upgrading: an assistant that existed before the wizard counts as set up, so the
 * update never sends its person back through setup. Only the first run marks:
 * an assistant made later, whose person has not started, stays not started.
 */
async function upgrade() {
  const db = await createFullSchemaDatabase({ schemaSql: schemaBeforeMigration('20261206300000_guest_privacy.sql') });
  const q = async <T,>(sql: string, params: unknown[] = []) => (await db.query<T>(sql, params)).rows;
  try {
    const pat = (await q<{ id: string }>("INSERT INTO pm.team_members (name, email, role) VALUES ('Pat', 'pat@example.com', 'member') RETURNING id"))[0].id;
    const old = (await q<{ id: string }>("INSERT INTO pm.team_members (name, email, role, delegate_of) VALUES ('Pat''s Assistant', 'pat.a@example.com', 'agent', $1) RETURNING id", [pat]))[0].id;
    await applyMigrationsFrom(db, '20261206300000_guest_privacy.sql');
    const before = (await q<{ setup: unknown }>('SELECT setup FROM pm.assistant_preferences WHERE agent_id = $1', [old]))[0]?.setup;
    const status = assistantSetupStatus({ assistant: { ...DEMO_MY_ASSISTANT.assistant!, setup: readSetup(before) } }, PERSON);
    check('upgrade: an assistant from before the wizard reads as set up', status?.finished === true, before);
    const sam = (await q<{ id: string }>("INSERT INTO pm.team_members (name, email, role) VALUES ('Sam', 'sam@example.com', 'member') RETURNING id"))[0].id;
    const fresh = (await q<{ id: string }>("INSERT INTO pm.team_members (name, email, role, delegate_of) VALUES ('Sam''s Assistant', 'sam.a@example.com', 'agent', $1) RETURNING id", [sam]))[0].id;
    await q('INSERT INTO pm.assistant_preferences (agent_id) VALUES ($1)', [fresh]);
    await db.exec(readFileSync(join(process.cwd(), 'supabase/migrations/20261206400000_assistant_setup.sql'), 'utf8'));
    const later = (await q<{ setup: unknown }>('SELECT setup FROM pm.assistant_preferences WHERE agent_id = $1', [fresh]))[0]?.setup;
    check('upgrade: running the migration again never marks a newer assistant as set up', JSON.stringify(later) === '{}', later);
  } finally {
    await db.close();
  }
}

async function memoryRollback() {
  const ana = assistantMemoryRead(false, id(1));
  const ben = assistantMemoryRead(false, id(2));
  const original = await assistantMemoryRead(true, 'demo').load();
  const newer = { ...original, remembering: null };
  for (const outcome of ['unchanged', 'refreshed', 'cleared'] as const) {
    setReadData(ana, () => original);
    let reject!: () => void;
    const pending = changeAssistantMemory(ana, view => ({ ...view, remembering: true }),
      () => new Promise((_, fail) => { reject = () => fail(new Error('Offline')); }));
    check('memory: a pending edit is private to the viewer', peekRead(ana)?.remembering === true && !peekRead(ben));
    if (outcome === 'refreshed') setReadData(ana, () => newer);
    if (outcome === 'cleared') clearReads();
    reject();
    const failed = await pending.then(() => false, () => true);
    const expected = outcome === 'cleared' ? undefined : outcome === 'refreshed' ? newer : original;
    check('memory: late failure preserves ' + outcome + ' cache', failed && peekRead(ana) === expected);
  }
  clearReads();
}

async function main() {
  await memoryRollback();
  await upgrade();
  pureRules();
  sayingHello();

  const db = await createFullSchemaDatabase();
  await db.exec('RESET ROLE');
  const q = async <T = Loose>(sql: string, params: unknown[] = []) => {
    await db.exec('RESET ROLE');
    return (await db.query<T>(sql, params)).rows;
  };
  await db.exec('DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users');
  await q('UPDATE pm.workspace_modules SET enabled = true');
  await q("INSERT INTO pm.business_settings (business_name) SELECT 'Acme' WHERE NOT EXISTS (SELECT 1 FROM pm.business_settings)");
  await q('UPDATE pm.business_settings SET assistants_enabled = true');

  // The migration, twice more on today's schema: safe to run again.
  let reran = true;
  try {
    await db.exec(MIGRATION_SQL);
    await db.exec(MIGRATION_SQL);
  } catch (error) {
    reran = false;
    console.error(error);
  }
  check('migration: runs twice on a database that already has it', reran);

  const member = async (name: string, role: string, login?: { id: string; email: string }) => {
    const memberId = (await q<{ id: string }>('INSERT INTO pm.team_members (name, email, role) VALUES ($1, $2, $3) RETURNING id', [name, login?.email ?? `${name.toLowerCase()}@agency.example`, role]))[0].id;
    if (login) {
      await q('INSERT INTO auth.users (id, email, email_confirmed_at) VALUES ($1, $2, now())', [login.id, login.email]);
      await q('UPDATE pm.team_members SET auth_user_id = $1 WHERE id = $2', [login.id, memberId]);
    }
    return memberId;
  };
  const olivia = await member('Olivia', 'owner', LOGINS.olivia);
  const owen = await member('Owen', 'owner', LOGINS.owen);
  const ana = await member('Ana Lee', 'member', LOGINS.ana);
  const ben = await member('Ben', 'member', LOGINS.ben);
  const cara = await member('Cara', 'member', LOGINS.cara);
  const nova = await member('Nova', 'agent');
  await member('Gil', 'guest', LOGINS.gil);
  const key = async (memberId: string, scopes: string[]) => {
    const secret = `pk_live_${randomUUID().replace(/-/g, '')}`;
    await q(`INSERT INTO pm.api_keys (name, key_prefix, key_hash, team_member_id, scopes, permissions)
      VALUES ('Key', 'pk_live', $1, $2, $3, 'scoped')`, [createHash('sha256').update(secret).digest('hex'), memberId, scopes]);
    await q(`INSERT INTO pm.team_member_permissions (member_id, permission_key, access_channel, effect)
      SELECT $1, key, 'api', 'allow' FROM unnest($2::text[]) AS key ON CONFLICT DO NOTHING`, [memberId, scopes]);
    return secret;
  };
  const keys = {
    ana: await key(ana, ['tasks.read', 'tasks.manage_assigned', 'context.memory']),
    anaPlain: await key(ana, ['tasks.read', 'tasks.manage_assigned']),
    nova: await key(nova, ['tasks.read', 'tasks.manage_assigned', 'context.memory', 'approvals.decide']),
  };

  const server = await startFakePostgrest(db, { handle: standIn() });
  Object.assign(process.env, {
    NEXT_PUBLIC_SUPABASE_URL: server.url, SUPABASE_SERVICE_ROLE_KEY: 'fake-service-key', NEXT_PUBLIC_SUPABASE_ANON_KEY: 'fake-anon-key', NEXT_PUBLIC_APP_URL: APP,
  });
  installSession(server.url);
  installAfter();
  try {
    const requestRoute = await import('../src/app/api/workspace/assistant/request/route');
    const assistantRoute = await import('../src/app/api/workspace/assistant/route');
    const memoryRoute = await import('../src/app/api/workspace/assistant/memory/route');
    const forgetRoute = await import('../src/app/api/workspace/assistant/memory/forget/route');
    const restoreRoute = await import('../src/app/api/workspace/assistant/memory/restore/route');
    const personalRoute = await import('../src/app/api/workspace/agents/personal/route');
    const answerRoute = await import('../src/app/api/workspace/questions/[id]/answer/route');
    const v1Request = await import('../src/app/api/v1/me/assistant/request/route');
    const v1Memory = await import('../src/app/api/v1/me/assistant/memory/route');
    const v1Forget = await import('../src/app/api/v1/me/assistant/memory/forget/route');
    const v1Approvals = await import('../src/app/api/v1/approvals/route');
    const { PARITY_TOOLS } = await import('../src/lib/mcp/parity');

    const session = async (handler: (request: Request, context: never) => Promise<Response>, method: string, path: string, body?: unknown, params: Record<string, string> = {}): Promise<Answer> => {
      const response = await handler(new Request(`${APP}${path}`, {
        method, headers: { 'content-type': 'application/json', origin: APP }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }), { params: Promise.resolve(params) } as never);
      return { status: response.status, body: await response.json().catch(() => null) };
    };
    const v1 = async (handler: (request: NextRequest, context: never) => Promise<Response>, method: string, path: string, apiKey: string, body?: unknown): Promise<Answer> => {
      const response = await handler(new NextRequest(`http://localhost${path}`, {
        method, headers: { 'x-api-key': apiKey, 'content-type': 'application/json' }, ...(method === 'GET' ? {} : { body: JSON.stringify(body ?? {}) }),
      }), { params: Promise.resolve({}) } as never);
      return { status: response.status, body: await response.json().catch(() => null) };
    };
    const reason = (answer: Answer) => answer.body?.error?.details?.reason;
    const as = (login: { id: string; email: string }) => { signedIn = login; };
    const asks = (personId: string) => q<{ id: string; asked_to: string; status: string }>(
      "SELECT id, asked_to, status FROM pm.questions WHERE asked_by = $1 AND kind = 'approval' AND performs->>'type' = 'assistant.create' ORDER BY created_at", [personId]);
    const assistantOf = async (personId: string) => (await q<{ id: string }>("SELECT id FROM pm.team_members WHERE delegate_of = $1 AND role = 'agent'", [personId]))[0]?.id ?? null;

    // ── Asking for an assistant ──
    as(LOGINS.ana);
    const before = await session(requestRoute.GET, 'GET', '/api/workspace/assistant/request');
    check('ask: a member without one may ask', before.status === 200 && before.body?.data?.state === 'none', before.body);
    const asked = await session(requestRoute.POST, 'POST', '/api/workspace/assistant/request');
    const first = await asks(ana);
    check('ask: every active Owner gets one approval, and the ask reads pending', asked.status === 200 && asked.body?.data?.state === 'pending' && asked.body?.data?.created === true
      && first.length === 2 && new Set(first.map((row) => row.asked_to)).size === 2 && first.every((row) => [olivia, owen].includes(row.asked_to)), { asked: asked.body, first });
    const again = await session(requestRoute.POST, 'POST', '/api/workspace/assistant/request');
    const overApi = await v1(v1Request.POST, 'POST', '/api/v1/me/assistant/request', keys.ana);
    check('ask: asking again (in the app or over the API) asks nobody twice', again.body?.data?.created === false && overApi.status === 200 && overApi.body?.data?.created === false
      && (await asks(ana)).length === 2, { again: again.body, overApi: overApi.body });
    let refused = false;
    try {
      await q(`INSERT INTO pm.questions (asked_by, asked_to, question, kind, action, choices, allow_other, performs)
        VALUES ($1, $2, 'Again', 'approval', '{"type":"assistant.create","summary":"x"}', '["approve","reject"]', false, $3)`,
      [ana, olivia, JSON.stringify({ type: 'assistant.create', details: { person_id: ana }, on_choice: 'approve' })]);
    } catch {
      refused = true;
    }
    check('ask: the database refuses a second open ask to the same Owner', refused);
    const approvalText = (await q<{ question: string }>('SELECT question FROM pm.questions WHERE id = $1', [first[0].id]))[0]?.question;
    check('ask: the approval names the person in plain words', /^Ana Lee asked for their own assistant/.test(approvalText ?? ''), approvalText);

    // Owner Olivia approves hers: Ana gets her assistant, Owen's ask closes.
    as(LOGINS.olivia);
    const oliviaAsk = first.find((row) => row.asked_to === olivia)!;
    const approved = await session(answerRoute.POST, 'POST', `/api/workspace/questions/${oliviaAsk.id}/answer`, { choice: 'approve' }, { id: oliviaAsk.id });
    const agentId = await assistantOf(ana);
    const after = await asks(ana);
    check('approve: one tap gives the member their assistant', approved.status === 200 && !!agentId && approved.body?.data?.performed?.status === 'done', approved.body);
    check("approve: the other Owner's ask closes", after.find((row) => row.asked_to === owen)?.status === 'cancelled', after);
    check('approve: the approval said what approving does', (approved.body?.data?.proposed_actions?.[0]?.sentence ?? '') === 'Approving gives Ana Lee their own assistant.', approved.body?.data?.proposed_actions);
    as(LOGINS.ana);
    const has = await session(requestRoute.GET, 'GET', '/api/workspace/assistant/request');
    check('approve: then asking no longer applies (has_assistant)', has.body?.data?.state === 'unavailable' && has.body?.data?.reason === 'has_assistant', has.body);
    const askHas = await session(requestRoute.POST, 'POST', '/api/workspace/assistant/request');
    check('ask: someone with an assistant is refused (409 has_assistant)', askHas.status === 409 && reason(askHas) === 'has_assistant', askHas.body);

    // Ben asks; both Owners say no; he may ask again.
    as(LOGINS.ben);
    await session(requestRoute.POST, 'POST', '/api/workspace/assistant/request');
    for (const row of await asks(ben)) {
      as(row.asked_to === olivia ? LOGINS.olivia : LOGINS.owen);
      await session(answerRoute.POST, 'POST', `/api/workspace/questions/${row.id}/answer`, { choice: 'reject' }, { id: row.id });
    }
    as(LOGINS.ben);
    const declined = await session(requestRoute.GET, 'GET', '/api/workspace/assistant/request');
    check('decline: rejected by the Owners reads declined, with no assistant made', declined.body?.data?.state === 'declined' && !(await assistantOf(ben)), declined.body);
    const askAgain = await session(requestRoute.POST, 'POST', '/api/workspace/assistant/request');
    check('decline: asking again asks the Owners again', askAgain.body?.data?.state === 'pending' && (await asks(ben)).filter((row) => row.status === 'open').length === 2, askAgain.body);

    // Owners make their own; assistants off; agents; the reserved action.
    as(LOGINS.olivia);
    const ownerAsk = await session(requestRoute.POST, 'POST', '/api/workspace/assistant/request');
    check('ask: an Owner makes their own instead (409 owner)', ownerAsk.status === 409 && reason(ownerAsk) === 'owner', ownerAsk.body);
    await q('UPDATE pm.business_settings SET assistants_enabled = false');
    as(LOGINS.ben);
    await q("UPDATE pm.questions SET status = 'cancelled' WHERE asked_by = $1 AND status = 'open'", [ben]);
    const off = await session(requestRoute.POST, 'POST', '/api/workspace/assistant/request');
    check('ask: assistants off is 423 assistants_off', off.status === 423 && reason(off) === 'assistants_off', off.body);
    await q('UPDATE pm.business_settings SET assistants_enabled = true');
    // A guest (a client) is never offered an assistant, and cannot ask for one.
    as(LOGINS.gil);
    const guestView = await session(requestRoute.GET, 'GET', '/api/workspace/assistant/request');
    const guestAsk = await session(requestRoute.POST, 'POST', '/api/workspace/assistant/request');
    check('ask: a guest is never offered one (unavailable guest) and cannot ask (403 guest)', guestView.body?.data?.state === 'unavailable'
      && guestView.body?.data?.reason === 'guest' && guestAsk.status === 403 && reason(guestAsk) === 'guest', [guestView.body, guestAsk.body]);
    as(LOGINS.ben);
    const agentAsk = await v1(v1Request.POST, 'POST', '/api/v1/me/assistant/request', keys.nova);
    check('ask: an agent is refused (403 people_only)', agentAsk.status === 403 && reason(agentAsk) === 'people_only', agentAsk.body);
    const reserved = await v1(v1Approvals.POST, 'POST', '/api/v1/approvals', keys.nova, {
      action: { type: 'assistant.create', summary: 'Give Ben an assistant', details: { person_id: ben } }, asked_to: olivia,
    });
    check('ask: nobody asks for assistant.create through the approvals API (422 reserved_action_type)', reserved.status === 422 && reason(reserved) === 'reserved_action_type', reserved.body);

    // An Owner gives Ben one directly (the hire screen): his open asks close.
    as(LOGINS.ben);
    await session(requestRoute.POST, 'POST', '/api/workspace/assistant/request');
    const benOpen = (await asks(ben)).filter((row) => row.status === 'open').length;
    as(LOGINS.olivia);
    const direct = await session(personalRoute.POST, 'POST', '/api/workspace/agents/personal', { person_id: ben });
    const benAfter = (await asks(ben)).filter((row) => row.status === 'open').length;
    check('hire: giving one directly closes the open asks for it', benOpen === 2 && (direct.status === 200 || direct.status === 201) && !!(await assistantOf(ben)) && benAfter === 0,
      { benOpen, direct: direct.status, body: direct.body, benAfter });

    // Cara asks, then leaves the team before an Owner approves: the ask closes, it does not reopen.
    as(LOGINS.cara);
    await session(requestRoute.POST, 'POST', '/api/workspace/assistant/request');
    await q("UPDATE pm.team_members SET status = 'suspended' WHERE id = $1", [cara]);
    as(LOGINS.olivia);
    const caraAsk = (await asks(cara)).find((row) => row.asked_to === olivia)!;
    const gone = await session(answerRoute.POST, 'POST', `/api/workspace/questions/${caraAsk.id}/answer`, { choice: 'approve' }, { id: caraAsk.id });
    const caraAfter = await asks(cara);
    check('approve: someone who left gets no assistant, and their asks close instead of reopening (409)', gone.status === 409 && /no longer active/.test(JSON.stringify(gone.body))
      && caraAfter.length === 2 && caraAfter.every((row) => row.status === 'cancelled') && !(await assistantOf(cara)), { status: gone.status, gone: gone.body, caraAfter });

    // ── Setup progress ──
    as(LOGINS.ana);
    const step = await session(assistantRoute.PATCH, 'PATCH', '/api/workspace/assistant', { setup: { step: 'meet', state: 'done' } });
    const read = await session(assistantRoute.GET, 'GET', '/api/workspace/assistant');
    check('setup: a step saves and reads back on the assistant', step.status === 200 && read.body?.data?.assistant?.setup?.steps?.meet === 'done', { step: step.body, read: read.body?.data?.assistant });
    const badSkip = await session(assistantRoute.PATCH, 'PATCH', '/api/workspace/assistant', { setup: { step: 'meet', state: 'skipped' } });
    check('setup: Meet it cannot be skipped (422)', badSkip.status === 422, badSkip.body);
    // It has no key yet, so its abilities have not loaded. Their choice still saves.
    const wants = await session(assistantRoute.PATCH, 'PATCH', '/api/workspace/assistant', { setup: { email: true } });
    check('setup: wanting email is kept with the rest', wants.status === 200 && wants.body?.data?.assistant?.setup?.email === true
      && wants.body.data.assistant.setup.steps.meet === 'done' && !abilitiesLoaded(wants.body.data)
      && assistantSetupStatus(wants.body.data, PERSON)?.left.map((left) => left.key).join(',') === 'help,email,hello', wants.body);
    // Finishing says so when it is too early, whether they said hello or skipped it. A step never ends quietly unfinished.
    for (const state of ['done', 'skipped'] as const) {
      const early = await session(assistantRoute.PATCH, 'PATCH', '/api/workspace/assistant', { setup: { step: 'try', state } });
      const still = await session(assistantRoute.GET, 'GET', '/api/workspace/assistant');
      check(`setup: finishing before its abilities load is refused with a reason (${state})`, early.status === 409 && /not online yet/.test(JSON.stringify(early.body))
        && !still.body?.data?.assistant?.setup?.finished_at && !still.body?.data?.assistant?.setup?.steps?.try, { early: early.body, still: still.body?.data?.assistant?.setup });
    }
    // Online with nothing on offer still finishes: the server uses the same rule as the page.
    await key((await assistantOf(ana))!, ['tasks.read']);
    const online = await session(assistantRoute.GET, 'GET', '/api/workspace/assistant');
    const ended = await session(assistantRoute.PATCH, 'PATCH', '/api/workspace/assistant', { setup: { step: 'try', state: 'done' } });
    check('setup: once it is online the same finish is kept', online.body?.data?.assistant?.state === 'working' && ended.status === 200 && !!ended.body?.data?.assistant?.setup?.finished_at, { online: online.body?.data?.assistant?.state, ended: ended.body });

    // ── What it remembers ──
    const note = async (personId: string, content: string, section = 'overview', source = 'human') => (await q<{ id: string }>(
      "INSERT INTO pm.project_context (scope_type, scope_id, category, section, content, source) VALUES ('member', $1, 'business_context', $2, $3, $4) RETURNING id",
      [personId, section, content, source]))[0].id;
    const anaShort = await note(ana, 'Prefers short updates', 'rules', 'agent');
    const anaKids = await note(ana, 'Picks up the kids at 3 on Fridays');
    const benNote = await note(ben, 'Ben is vegetarian');
    const list = await session(memoryRoute.GET, 'GET', '/api/workspace/assistant/memory');
    const ids = (list.body?.data?.groups ?? []).flatMap((group: Loose) => group.entries.map((entry: Loose) => entry.id));
    check("memory: a person lists only their own memory, grouped", list.status === 200 && list.body?.data?.total === 2 && ids.includes(anaShort) && ids.includes(anaKids) && !ids.includes(benNote)
      && list.body?.data?.groups?.some((group: Loose) => group.label === 'How you like things done' && group.entries[0].written_by === 'assistant'), list.body);
    const crossForget = await session(forgetRoute.POST, 'POST', '/api/workspace/assistant/memory/forget', { entry_ids: [benNote] });
    const benStill = (await q<{ is_active: boolean }>('SELECT is_active FROM pm.project_context WHERE id = $1', [benNote]))[0];
    check("memory: another person's note cannot be forgotten (skipped, untouched)", crossForget.status === 200 && crossForget.body?.data?.forgotten?.length === 0 && benStill?.is_active === true, crossForget.body);
    const forgot = await session(forgetRoute.POST, 'POST', '/api/workspace/assistant/memory/forget', { entry_ids: [anaKids] });
    const afterForget = await session(memoryRoute.GET, 'GET', '/api/workspace/assistant/memory');
    check('memory: Forget takes it out at once, and the list says what was forgotten (for Undo)', forgot.body?.data?.forgotten?.[0] === anaKids && afterForget.body?.data?.total === 1
      && afterForget.body?.data?.forgotten?.count === 1 && afterForget.body?.data?.forgotten?.ids?.[0] === anaKids && !!afterForget.body?.data?.forgotten?.forgotten_at
      && afterForget.body?.data?.forgotten?.groups?.[0]?.key === 'overview', afterForget.body?.data?.forgotten);
    await session(forgetRoute.POST, 'POST', '/api/workspace/assistant/memory/forget', { entry_ids: [anaShort] });
    const twoForgotten = await session(memoryRoute.GET, 'GET', '/api/workspace/assistant/memory');
    check('memory: forgetting a second note keeps the first one undoable, per group', twoForgotten.body?.data?.forgotten?.count === 2
      && twoForgotten.body?.data?.forgotten?.ids?.includes(anaKids) && twoForgotten.body?.data?.forgotten?.groups?.length === 2, twoForgotten.body?.data?.forgotten);
    await session(restoreRoute.POST, 'POST', '/api/workspace/assistant/memory/restore', { entry_ids: [anaShort] });
    const back = await session(restoreRoute.POST, 'POST', '/api/workspace/assistant/memory/restore', { entry_ids: [anaKids, benNote] });
    check('memory: Undo brings it back (only her own)', back.body?.data?.restored?.length === 1 && back.body?.data?.restored[0] === anaKids, back.body);
    const all = await v1(v1Forget.POST, 'POST', '/api/v1/me/assistant/memory/forget', keys.ana, { all: true });
    check("memory: Forget everything over the API forgets all of hers, none of Ben's", all.status === 200 && all.body?.data?.forgotten?.length === 2
      && (await q<{ n: number }>("SELECT count(*)::int AS n FROM pm.project_context WHERE scope_type = 'member' AND scope_id = $1 AND is_active", [ben]))[0].n === 1, all.body);
    // Two days on (the updated_at trigger held off, so the clock can be set).
    const age = async (entryId: string) => {
      await q('ALTER TABLE pm.project_context DISABLE TRIGGER set_project_context_updated_at');
      await q("UPDATE pm.project_context SET updated_at = now() - interval '2 days' WHERE id = $1", [entryId]);
      await q('ALTER TABLE pm.project_context ENABLE TRIGGER set_project_context_updated_at');
    };
    const exists = async (entryId: string) => (await q('SELECT id FROM pm.project_context WHERE id = $1', [entryId])).length === 1;
    await age(anaShort);
    const retention = (await q<{ r: Loose }>('SELECT pm.apply_data_retention() AS r'))[0]?.r;
    check('retention: the daily job deletes notes forgotten over a day ago, nobody else\'s and nothing newer', retention?.forgotten_memories === 1
      && !(await exists(anaShort)) && await exists(anaKids) && await exists(benNote), retention);
    const audit = (await q<{ body: Loose }>("SELECT request_body AS body FROM pm.api_audit_log WHERE endpoint = '/app/data/retention' ORDER BY timestamp DESC LIMIT 1"))[0]?.body;
    check('retention: what it deleted is in the audit log', audit?.forgotten_memories === 1, audit);
    await age(anaKids);
    const backstop = await session(memoryRoute.GET, 'GET', '/api/workspace/assistant/memory');
    check('memory: reading the list deletes them too, in case the job has not run', !(await exists(anaKids)) && backstop.body?.data?.forgotten?.count === 0, backstop.body?.data?.forgotten);
    const readApi = await v1(v1Memory.GET, 'GET', '/api/v1/me/assistant/memory', keys.ana);
    const plainKey = await v1(v1Memory.GET, 'GET', '/api/v1/me/assistant/memory', keys.anaPlain);
    const agentRead = await v1(v1Memory.GET, 'GET', '/api/v1/me/assistant/memory', keys.nova);
    check('memory: her own key with context.memory reads it', readApi.status === 200 && Array.isArray(readApi.body?.data?.groups), readApi.body);
    check('memory: a key without context.memory is refused (403)', plainKey.status === 403, plainKey.body);
    check('memory: an agent is refused (403 people_only)', agentRead.status === 403 && reason(agentRead) === 'people_only', agentRead.body);

    // ── MCP parity ──
    const tools = new Map(PARITY_TOOLS.map((tool) => [tool.name, tool]));
    const expected: [string, string][] = [['get_my_assistant_request', 'tasks.read'], ['request_my_assistant', 'tasks.manage_assigned'],
      ['list_my_assistant_memory', 'context.memory'], ['forget_my_assistant_memory', 'context.memory'], ['restore_my_assistant_memory', 'context.memory']];
    check('mcp: each action has its people-only tool with the route\'s permission', expected.every(([name, permission]) => tools.get(name)?.permission === permission && tools.get(name)?.peopleOnly === true),
      expected.map(([name]) => [name, tools.get(name)?.permission, tools.get(name)?.peopleOnly]));
    check('a pending request never prompts for a second request, and declined requests stay reachable',
      assistantRequestHint({ state: 'pending', at: null, reason: null }).action === 'View request'
      && assistantRequestHint({ state: 'declined', at: null, reason: null }).action === 'View request'
      && assistantRequestHint({ state: 'unavailable', reason: 'no_owner', at: null }).action === 'View details'
      && assistantRequestHint({ state: 'none', at: null, reason: null }).action === 'Get started');
    const sorting = { connected: true, enabled: true, state: 'working', inboxes: ['configured'] } as const;
    check('assistant card: sorting reflects actual inbox access and assistant state',
      personalSorting(sorting).summary === 'Sorting allowed'
      && personalSorting({ ...sorting, enabled: false }).summary === 'Inbox sorting off'
      && personalSorting({ ...sorting, state: 'paused' }).summary === 'Inbox sorting paused'
      && personalSorting({ ...sorting, connected: false }).summary === 'No inbox connected'
      && personalSorting({ ...sorting, inboxes: ['configured', 'missing_access'] }).summary === 'Inbox needs repair'
      && personalSorting({ ...sorting, inboxes: [] }).summary === 'Check inbox access');

    const source = (path: string) => readFileSync(join(process.cwd(), 'src/components', path), 'utf8');
    const wizard = source('setup/assistant/AssistantSetup.tsx');
    const hello = source('setup/assistant/HelloStep.tsx');
    check('setup: only a real reply offers Finish, and only Finish completes it', wizard.match(/STORED_STEP\.hello, state: 'done'/g)?.length === 1
      && hello.includes('primaryDisabled={hello.kind === \'idle\' ? checking || !text.trim() : open}') && /hello\.kind === 'replied' && \(\s*<p role="status"[^>]*>.*It works/.test(hello));
    check('setup: turning on company email comes back to the wizard, and older links still work', receivingNext(ASSISTANT_SETUP_PATH) === ASSISTANT_SETUP_PATH
      && receivingNext(ASSISTANT_SETUP_RETURN) === ASSISTANT_SETUP_RETURN && receivingNext('/setup/other') === null);
    check('assistant: no second decision queue in personal views', !/NeedsYouView|hub\.mine/.test(source('ai/YourAssistantTab.tsx') + source('ai/assistant/AssistantHome.tsx')));
  } finally {
    await server.close();
    await db.close();
  }
  console.log(`\n${passed} passed, ${failures.length} failed`);
  for (const failure of failures) console.log(`  FAIL ${failure}`);
  process.exit(failures.length ? 1 : 0);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
