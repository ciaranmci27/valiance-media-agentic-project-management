/**
 * The shared read cache (src/lib/query-cache.ts): a read again after a write
 * (`force`) gets an answer from after the write, even while an earlier
 * request for the same read is still running, and that earlier answer never
 * overwrites it when it lands late. Plain loads still share one request.
 *
 * Run: npx tsx --tsconfig tsconfig.mcp-test.json scripts/verify-query-cache.ts
 */
import { readSession, clearReads, invalidateAccessReads, invalidateAllReads, setReadData, invalidateTables, loadRead, passingFailure, peekRead, readSettled, type Read } from '../src/lib/query-cache';

import { portalRefreshScope } from '../src/lib/store';
import { changedAccessTables, createWorkspaceIdentity } from '../src/lib/workspace-identity';
import type { AccessContext } from '../src/lib/access-control';
import { analyticsQuestionsRead, analyticsQuestionStatsRead } from '../src/lib/agent-analytics-reads';
import { isMissingRpc } from '../src/lib/supabase/queries';
import { defaultAgentAnalyticsRange } from '../src/lib/agent-range';
import { dailyReads } from '../src/lib/daily-entry';
import { afterProjectIntent, requiresInvoiceData } from '../src/lib/route-loading';
import { emptyExperience, presets, publishExperience, type ExperienceData } from '../src/lib/project-experience';
import { billingCalendarRead, projectOverviewReads, scopedBriefRead, scopedBriefSearchRead, scopedBriefSectionRead } from '../src/lib/reads';

let passed = 0;
const failures: string[] = [];
function check(label: string, ok: boolean, detail?: unknown) {
  if (ok) passed++;
  else failures.push(detail === undefined ? label : `${label}: ${JSON.stringify(detail)}`);
}

/** A read whose server is a value the test changes, answering after a delay it controls. */
function fakeServer(key: string) {
  let value = 'before the write';
  let calls = 0;
  const pending: Array<() => void> = [];
  const read: Read<string> = {
    key,
    tables: ['fake_rows'],
    load: () => {
      calls++;
      const answer = value; // what the server held when the request reached it
      return new Promise<string>((resolve) => pending.push(() => resolve(answer)));
    },
  };
  return {
    read,
    write: (next: string) => { value = next; },
    calls: () => calls,
    /** Answer the requests in the order given (0 = the first one made). */
    answer: (order: number[]) => { const all = [...pending]; for (const index of order) all[index]?.(); },
  };
}

async function workspaceAccess() {
  const initial: AccessContext = {
    member_id: 'member', role: 'member', status: 'active', modules: ['agents', 'inbox'],
    app_permissions: ['agents.manage', 'projects.read'], api_permissions: [], project_ids: ['a', 'b'],
  };
  let next = initial;
  let status = 200;
  const published: Array<AccessContext | null> = [];
  const identity = createWorkspaceIdentity(
    async () => Response.json(status === 200 ? { data: { access: next } } : { error: 'Denied' }, { status }),
    (access) => { published.push(access); },
  );
  const startup = identity.start();
  check('startup shares the session refresh', startup === identity.start());
  await identity.apply(startup);
  next = { ...initial, app_permissions: ['projects.read', 'agents.manage'], modules: ['inbox', 'agents'], project_ids: ['b', 'a'] };
  await identity.apply();
  check('unchanged access keeps its identity across row ordering', published[0] === published[1]);
  for (const change of [
    { project_ids: ['a'] }, { app_permissions: ['projects.read'] }, { api_permissions: ['team.read'] },
    { role: 'guest' }, { modules: ['inbox'] }, { member_id: 'other' },
  ] satisfies Partial<AccessContext>[]) {
    const previous = published.at(-1);
    next = { ...initial, ...change };
    await identity.apply();
    check('visibility changes replace access', !!published.at(-1) && published.at(-1) !== previous, change);
    next = initial;
    await identity.apply();
  }
  const count = published.length;
  status = 503;
  await identity.apply().catch(() => {});
  check('a transient failure retains confirmed access', published.length === count);
  for (const denial of [403, 401]) {
    status = 200;
    await identity.apply();
    status = denial;
    await identity.apply().catch(() => {});
    check('an authoritative refusal closes the workspace', published.at(-1) === null, denial);
    await identity.apply(startup);
    check('late startup cannot reopen the workspace', published.at(-1) === null, denial);
  }

  status = 200;
  await identity.apply();
  next = { ...initial, status: 'suspended' };
  await identity.apply().catch(() => {});
  check('a suspended member loses workspace access', published.at(-1) === null);

  const profile = fakeServer('private:profile');
  const scoped: Read<string> = { ...profile.read, discardOn: ['membership'] };
  const ordinary = fakeServer('ordinary');
  const range = defaultAgentAnalyticsRange('UTC');
  const stats = analyticsQuestionStatsRead(range, 'UTC');
  const denied = { code: '42501', message: 'permission denied for function agent_question_stats' };
  const timeout = { code: '57014', message: 'canceling statement due to statement timeout' };
  check('denied analytics functions do not trigger a raw fallback', !isMissingRpc(denied, 'agent_question_stats'));
  check('a database missing report functions still works', isMissingRpc({ code: 'PGRST202' }, 'agent_question_stats'));
  for (const [error, keep] of [[timeout, true], [denied, false]] as const) {
    const failing: Read<string> = { ...stats, load: async () => { throw error; } };
    setReadData(failing, () => 'earlier');
    await loadRead(failing, { force: true }).catch(() => undefined);
    check('only a transient report failure keeps prior data: ' + error.code, peekRead(failing) === (keep ? 'earlier' : undefined));
  }
  for (const error of [new TypeError('Failed to fetch'), { message: 'TypeError: fetch failed', code: '' }, { status: 503 }, { status: 408 }, { code: 'PGRST001' }]) {
    check('a dropped connection or busy server is asked again', passingFailure(error), error);
  }
  for (const error of [{ status: 403, message: 'Failed to fetch' }, { status: 409 }, denied, timeout, new Error('Not allowed'), undefined]) {
    check('an answer is never asked again', !passingFailure(error), error);
  }
  const ref = { scope_type: 'workspace', scope_id: null } as const;
  const privateReads: Read<unknown>[] = [
    analyticsQuestionsRead(range), analyticsQuestionStatsRead(range, 'UTC'),
    scopedBriefRead(ref), scopedBriefSearchRead(ref, 'title'), scopedBriefSectionRead(ref, 'overview', 2, 20),
  ];
  for (const read of privateReads) setReadData(read, () => 'existing');
  invalidateAccessReads(changedAccessTables(initial, { ...initial, project_ids: [] }));
  check('membership refresh removes the question totals but preserves a company editor',
    !peekRead(analyticsQuestionStatsRead(range, 'UTC')) && readSettled(scopedBriefRead(ref)));
  for (const read of privateReads) setReadData(read, () => 'old permissions');
  setReadData(ordinary.read, () => 'unrelated');
  setReadData(scoped, () => 'editor');
  const pending = loadRead(scoped, { force: true });
  invalidateAccessReads();
  for (const read of privateReads) check('access change withdraws ' + read.key, peekRead(read) === undefined);
  check('a new scope withdraws the private answer alone', peekRead(scoped) === undefined && readSettled(ordinary.read));
  profile.write('read-only');
  const fresh = loadRead(scoped);
  profile.answer([1, 0]);
  await Promise.all([pending, fresh]);
  check('a late response cannot restore earlier rights', profile.calls() === 2 && peekRead(scoped) === 'read-only');
  clearReads();
}

async function routeLoading() {
  check('unrelated pages open before invoice history arrives',
    ['/finances', '/time', '/notifications', '/contacts', '/team', '/guides/start', '/ai', '/ai/agents/a', '/leads'].every(path => !requiresInvoiceData(path)));
  check('invoice details, extensions and unrecognized routes still wait',
    ['/finances/billing', '/contacts/a', '/projects/a', '/extensions', '/notifications-other', '/custom'].every(requiresInvoiceData));
  const enabled = { isDemo: false, agents: true, inbox: true, invoices: true, today: '2026-12-19' };
  const person: AccessContext = { member_id: 'me', role: 'member', status: 'active', modules: ['inbox'],
    app_permissions: ['inbound_email.personal'], api_permissions: [], project_ids: [] };
  const entry = (path: string, search = '', access = person) => dailyReads(path, search, access, 'me', false, 'team').map(r => r.key);
  check('mail landing and intent start only the default list', entry('/inbox').length === 1 && entry('/inbox')[0].startsWith('inbox-threads:'));
  check('a filtered inbox does not load the unfiltered list', !entry('/inbox', '?q=documents').length);
  check('no preloading without permission', !entry('/inbox', '', { ...person, app_permissions: [] }).length);
  check('no preloading after suspension', !entry('/notifications', '', { ...person, status: 'suspended' }).length);
  check('notification entry starts only the requested view', entry('/notifications')[0].startsWith('notification-groups:team:')
    && entry('/notifications', '?view=done')[0].startsWith('notifications:done:team'));
  check('My Tasks skips agent data without agents', entry('/my-tasks').length === 2);
  check('no global route warm-up', !entry('/dashboard').length && !entry('/settings').length);
  const agents = { ...person, modules: ['agents'] } as AccessContext;
  check('each setup wizard is read while the workspace starts', entry('/setup/assistant', '', agents).join() === 'my-assistant'
    && entry('/setup/ai', '', { ...agents, role: 'owner' }).join() === 'ai-server,assistant-settings');
  check('setup reads nothing for whoever cannot use it', !entry('/setup/assistant').length && !entry('/setup/assistant', '', { ...agents, role: 'guest' }).length && !entry('/setup/ai', '', agents).length);
  const calendar = billingCalendarRead('2026-08-31', 6);
  check('forecast keys include the actual first and last day of this range', calendar.key.includes('2026-08-31:2027-02-28'));
  check('leap February keeps its last day', billingCalendarRead('2023-08-31', 6).key.endsWith('2024-02-29'));
  check('another range cannot display the last response', calendar.key !== billingCalendarRead('2026-08-31', 3).key);
  check('billing edits and project access invalidate the calendar',
    !!calendar.tables?.includes('project_invoices') && !!calendar.discardOn?.includes('project_members'));
  const inventory = Array.from({ length: 8 }, (_, i) => projectOverviewReads(String(i), enabled));
  check('eight full overviews cost 24 separate cache loads', inventory.flat().length === 24);
  check('disabled modules and a demo skip inapplicable reads', projectOverviewReads('a', {
    ...enabled, inbox: false, invoices: false, agents: false, isDemo: true,
  }).length === 0);
  const created = '2026-12-01T00:00:00Z';
  const empty = emptyExperience();
  const tasks = publishExperience(empty, { scope: 'workspace', defaults: presets.list, apply: 'all', revision: 0 }, created);
  for (const state of ['tasks', 'overview', 'changed', 'sign-out'] as const) {
    clearReads();
    let counts = 0;
    let overviews = 0;
    const read: Read<ExperienceData> = {
      key: 'experience', tables: ['project_experience'],
      load: async () => { counts++; return state === 'tasks' ? tasks : empty; },
    };
    const load = () => afterProjectIntent(read, created, () => { overviews++; });
    const first = load();
    const click = loadRead(read);
    if (state === 'sign-out') clearReads();
    if (state === 'changed') invalidateTables(['project_experience']);
    await Promise.all([first, click]);
    check('project intent and entry share preferences, ' + state, counts === 1);
    check('only a current overview warms dependent reads, ' + state, overviews === (state === 'overview' ? 1 : 0));
  }
  clearReads();
}

async function main() {
  const session = readSession();
  clearReads();
  check('clearing the cache invalidates pending work from earlier visits', session !== readSession());
  await routeLoading();
  await workspaceAccess();

  for (const cached of [false, true]) {
    const profile = fakeServer('restricted:' + cached);
    const scoped: Read<string> = { ...profile.read, discardOn: ['membership'] };
    if (cached) setReadData(scoped, () => 'editable');
    const oldRequest = loadRead(scoped, { force: true });
    invalidateTables(['fake_rows']);
    check('ordinary refresh keeps visible work', peekRead(scoped) === (cached ? 'editable' : undefined));
    invalidateTables(['membership']);
    check('ownership change withdraws editor immediately', peekRead(scoped) === undefined);
    profile.answer([0]);
    await oldRequest;
    check('an answer started with old access cannot put the editor back', peekRead(scoped) === undefined);
    const failed = await loadRead({ ...scoped, load: async () => { throw new Error('offline'); } }).catch(() => 'offline');
    check('recheck failure cannot expose a previous answer', failed === 'offline' && peekRead(scoped) === undefined);
    profile.write('read-only');
    const next = loadRead(scoped);
    profile.answer([1]);
    check('a new answer can restore the view', await next === 'read-only' && peekRead(scoped) === 'read-only');
    invalidateAllReads();
    check('a reconnect checks access before showing a private answer again', peekRead(scoped) === undefined);
  }

  // A refresh started before the write is still running when the caller writes and reads again.
  const thread = fakeServer('thread:a');
  const early = loadRead(thread.read);
  thread.write('after the write');
  const forced = loadRead(thread.read, { force: true });
  check('a forced read starts its own request instead of joining the running one', thread.calls() === 2, thread.calls());
  thread.answer([1, 0]); // the forced one answers first, the early one lands late
  check('the forced read answers with data from after the write', (await forced) === 'after the write', await forced);
  check('the early request still answers its own caller', (await early) === 'before the write', await early);
  check('the late, older answer does not overwrite the newer one in the cache', peekRead(thread.read) === 'after the write', peekRead(thread.read));

  // In order, the newer answer wins too.
  const list = fakeServer('thread:b');
  const first = loadRead(list.read);
  list.write('after the write');
  const second = loadRead(list.read, { force: true });
  list.answer([0, 1]);
  await Promise.all([first, second]);
  check('answering in order keeps the newer answer', peekRead(list.read) === 'after the write', peekRead(list.read));

  // Without force, concurrent callers share one request.
  const shared = fakeServer('thread:c');
  const one = loadRead(shared.read);
  const two = loadRead(shared.read);
  check('plain loads share one request', shared.calls() === 1 && one === two, shared.calls());
  shared.answer([0]);
  await one;
  check('a fresh cached answer is used without a request', (await loadRead(shared.read)) === 'before the write' && shared.calls() === 1, shared.calls());
  check('settled: a fresh cached answer is current', readSettled(shared.read));
  invalidateTables(shared.read.tables ?? []);
  check('settled: a cached page marked stale is not (a chat opened on it would miss the unread answers)', !readSettled(shared.read));
  const refreshing = loadRead(shared.read);
  check('settled: not while its refresh runs', !readSettled(shared.read));
  shared.answer([1]);
  await refreshing;
  check('settled: once the refresh is in', readSettled(shared.read));

  for (const mode of ['cold', 'warm', 'reconnect', 'edit', 'logout']) {
    const test = fakeServer(mode);
    if (mode === 'warm') setReadData(test.read, () => 'cached');
    const pending = loadRead(test.read, { force: true });
    test.write('new');
    if (mode === 'logout') clearReads();
    else if (mode === 'edit') setReadData(test.read, () => 'new');
    else if (mode === 'reconnect') invalidateAllReads();
    else for (let i = 0; i < 10; i++) invalidateTables(['fake_rows']);
    test.answer([0]);
    await pending;
    if (mode === 'edit') check('late response leaves local edit visible', peekRead(test.read) === 'new');
    else {
      check(mode + ': late answer is not fresh', !readSettled(test.read));
      const next = loadRead(test.read);
      const shared = loadRead(test.read);
      test.answer([1]);
      check(mode + ': one shared follow-up', test.calls() === 2 && await next === 'new' && await shared === 'new');
    }
  }

  // Realtime batches may arrive in either order. Only a settings UPDATE
  // alone can skip the portal updates and attachments reads.
  const edit = { table: 'portal_settings', eventType: 'UPDATE' };
  const settings = portalRefreshScope(undefined, edit);
  check('a burst of portal edits needs settings only', portalRefreshScope(settings, edit) === 'settings');
  for (const event of [
    undefined, // reconnect, focus, trash or a superseded read
    { ...edit, eventType: 'INSERT' },
    { ...edit, eventType: 'DELETE' },
    { table: 'portal_updates', eventType: 'UPDATE' },
    { table: 'portal_update_attachments', eventType: 'INSERT' },
  ]) {
    const reason = event ? event.table + '.' + event.eventType : 'catch-up';
    check(reason + ' after settings still refreshes all portal data', portalRefreshScope(settings, event) === 'all');
    check(reason + ' before settings still refreshes all portal data', portalRefreshScope(portalRefreshScope(undefined, event), edit) === 'all');
  }

  if (failures.length) {
    console.error(`query cache: ${passed} checks passed, ${failures.length} failed:\n - ${failures.join('\n - ')}`);
    process.exitCode = 1;
  } else {
    console.log(`query cache: ${passed} checks passed.`);
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.stack ?? error.message : error);
  process.exitCode = 1;
});
