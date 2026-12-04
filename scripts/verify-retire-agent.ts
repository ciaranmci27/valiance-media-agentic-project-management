/**
 * Retiring an agent, restoring it, and deleting one that never did anything
 * (20261204600000_retire_agent.sql), through the real v1 routes (withApi,
 * supabase-js, a fake PostgREST over PGlite) and MCP:
 * - The migration mirrors schema.sql word for word, upgrades cleanly and
 *   runs twice.
 * - An Owner retires an agent: it is suspended and retired, its keys (and
 *   the keys they made) revoked, it leaves agent server keys, inbox handling
 *   and the chart, its open questions are withdrawn, its runs stopped, its
 *   claims released and its timers finished (a running one at now, a paused
 *   one at its pause). Its history stays.
 * - An admin with team.manage is refused (owner_only); an agent key is
 *   refused (people_only) and never sees the tools. An orchestrator with
 *   agents under it is refused (orchestrates_agents, naming them).
 * - Only restore brings a retired agent back (the API and the database both
 *   refuse any other write); its keys stay revoked.
 * - Delete permanently: refused with history (has_history, naming it),
 *   allowed without; its setup goes with it.
 * - Retired agents leave pickers and the chart by default.
 *
 *   npm run -s test:retire-agent
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { applyMigrationsFrom, createFullSchemaDatabase, SCHEMA_PATH } from './full-schema-db';
import { createHarness, type Harness } from './parity/harness';
import { canBeAssignedInProject } from '../src/lib/access-control';
import { agentHolds } from '../src/lib/agent-profile';
import { splitRetired } from '../src/lib/agent-retire-ui';
import { historyWords } from '../src/lib/api/agent-retire';

const MIGRATION = '20261204600000_retire_agent.sql';
const MIGRATION_SQL = readFileSync(join(__dirname, '..', 'supabase', 'migrations', MIGRATION), 'utf8').replace(/\r\n/g, '\n');
const SCHEMA_SQL = readFileSync(SCHEMA_PATH, 'utf8').replace(/\r\n/g, '\n');
const BANNER = `\n-- ============================================================\n-- RETIRING AGENTS (${MIGRATION})\n-- ============================================================\n`;

let passed = 0;
const failures: string[] = [];
const check: Harness['check'] = (label, ok, detail) => {
  if (ok) passed++;
  else failures.push(detail === undefined ? label : `${label}: ${JSON.stringify(detail)?.slice(0, 1500)}`);
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- rows are read field by field
type Loose = any;

async function migrationChecks() {
  const at = SCHEMA_SQL.indexOf(BANNER);
  const next = SCHEMA_SQL.indexOf('\n-- ============================================================\n-- ', at + BANNER.length);
  check('schema.sql: its section is the migration, word for word', at > 0 && SCHEMA_SQL.slice(at + BANNER.length, next < 0 ? undefined : next) === MIGRATION_SQL);
  check('migration: no em or en dash', !MIGRATION_SQL.includes(String.fromCharCode(0x2013)) && !MIGRATION_SQL.includes(String.fromCharCode(0x2014)));
  const prior = await createFullSchemaDatabase({ schemaSql: SCHEMA_SQL.slice(0, at) });
  await prior.exec('RESET ROLE');
  const agent = (await prior.query<{ id: string }>("INSERT INTO pm.team_members (name, email, role) VALUES ('Old', 'old@agents.invalid', 'agent') RETURNING id")).rows[0].id;
  await applyMigrationsFrom(prior, MIGRATION);
  await prior.exec(MIGRATION_SQL);
  const row = (await prior.query<Loose>('SELECT status, retired_at FROM pm.team_members WHERE id = $1', [agent])).rows[0];
  check('migration: an existing agent is untouched (active, not retired) and it runs twice', row?.status === 'active' && row?.retired_at === null, row);
  // The previous release's writes still work: suspending and reactivating an agent that is not retired.
  await prior.query("UPDATE pm.team_members SET status = 'suspended' WHERE id = $1", [agent]);
  await prior.query("UPDATE pm.team_members SET status = 'active' WHERE id = $1", [agent]);
  check('migration: a plain suspend and reactivate still work', (await prior.query<Loose>('SELECT status FROM pm.team_members WHERE id = $1', [agent])).rows[0]?.status === 'active');
  await prior.close();
}

function pureChecks() {
  const base = { suspended: true, workspacePausedAt: null, person: null, pausedAt: null, budgetSpent: false, budgetPeriod: 'month' as const };
  check('holds: a retired agent shows only that it is retired', agentHolds({ ...base, retiredAt: '2026-12-03T10:00:00Z' }).map((h) => h.kind).join() === 'retired');
  check('holds: a suspended agent that is not retired still reads suspended', agentHolds(base).map((h) => h.kind).join() === 'suspended');
  const nodes = [{ id: 'a', retired_at: null }, { id: 'b', retired_at: '2026-12-03T10:00:00Z' }, { id: 'c' }];
  const split = splitRetired(nodes);
  check('chart: retired agents are held apart, the rest kept in order', split.current.map((n) => n.id).join() === 'a,c' && split.retired.map((n) => n.id).join() === 'b', split);
  check('pickers: a retired agent (suspended) cannot be assigned', !canBeAssignedInProject({ id: 'b', status: 'suspended', project_access: 'all' }, { member_ids: ['b'] }));
  check('history words read as a list', historyWords([{ label: 'runs' }, { label: 'comments' }, { label: 'runs' }, { label: 'time entries' }]) === 'runs, comments and time entries');
}

async function behaviour() {
  const h = await createHarness(check);
  const { q, key, call, tool, toolNames, members } = h;
  const one = async <T = Loose>(sql: string, params: unknown[] = []) => (await q<T>(sql, params))[0];
  const retireRoute = await import('../src/app/api/v1/agents/[id]/retire/route');
  const restoreRoute = await import('../src/app/api/v1/agents/[id]/restore/route');
  const agentRoute = await import('../src/app/api/v1/agents/[id]/route');
  const teamMemberRoute = await import('../src/app/api/v1/team-members/[id]/route');
  const treeRoute = await import('../src/app/api/v1/agents/tree/route');
  try {
    await q("UPDATE pm.workspace_modules SET enabled = true WHERE module_id = 'agents'").catch(() => undefined);
    const agent = async (name: string) => (await one<{ id: string }>("INSERT INTO pm.team_members (name, email, role) VALUES ($1, $2, 'agent') RETURNING id", [name, `${name.toLowerCase()}@agents.invalid`])).id;
    const bot = await agent('Bot');
    const P = (await one<{ id: string }>("INSERT INTO pm.projects (name) VALUES ('Retire project') RETURNING id")).id;
    await q('INSERT INTO pm.project_members (project_id, member_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [P, bot]);

    // Its keys: one it uses, and one that key made.
    const botKeyId = (await one<{ id: string }>(`INSERT INTO pm.api_keys (name, key_prefix, key_hash, team_member_id, scopes, permissions)
      VALUES ('Bot key', 'pk_live', 'hash-bot-1', $1, ARRAY['tasks.read'], 'scoped') RETURNING id`, [bot])).id;
    const childKeyId = (await one<{ id: string }>(`INSERT INTO pm.api_keys (name, key_prefix, key_hash, team_member_id, scopes, permissions, created_by_key_id)
      VALUES ('Bot child', 'pk_live', 'hash-bot-2', $1, ARRAY['tasks.read'], 'scoped', $2) RETURNING id`, [bot, botKeyId])).id;
    // An agent server key serving Bot and Alexa.
    const hostKeyId = (await one<{ id: string }>(`INSERT INTO pm.api_keys (name, key_prefix, key_hash, team_member_id, scopes, permissions, host_agent_ids)
      VALUES ('Host', 'pk_live', 'hash-host', $1, ARRAY['agents.host'], 'scoped', ARRAY[$2::uuid, $3::uuid]) RETURNING id`, [members.owner, bot, members.agent])).id;
    // A shared inbox it handles (primary), and one whose default assignee it is.
    const inbox = (await one<{ id: string }>("INSERT INTO pm.inboxes (name, address, handler_member_id) VALUES ('Support', 'support@agency.example', $1) RETURNING id", [bot])).id;
    const inbox2 = (await one<{ id: string }>("INSERT INTO pm.inboxes (name, address, default_assignee_member_id) VALUES ('Sales', 'sales@agency.example', $1) RETURNING id", [bot])).id;
    // Work in flight: a running run, a waiting run, a claim, a running and a paused timer, an open question.
    const running = (await one<{ id: string }>("INSERT INTO pm.agent_runs (agent_id, status) VALUES ($1, 'running') RETURNING id", [bot])).id;
    const waiting = (await one<{ id: string }>("INSERT INTO pm.agent_runs (agent_id, status) VALUES ($1, 'waiting') RETURNING id", [bot])).id;
    const T = (await one<{ id: string }>("INSERT INTO pm.tasks (project_id, title, claimed_by, claimed_at, claim_expires_at) VALUES ($1, 'Claimed work', $2, now(), now() + interval '30 minutes') RETURNING id", [P, bot])).id;
    const start = new Date(Date.now() - 3600_000).toISOString();
    const pausedEnd = new Date(Date.now() - 1800_000).toISOString();
    const runningTimer = (await one<{ id: string }>(`INSERT INTO pm.project_time_entries (project_id, member_id, start_time, segments)
      VALUES ($1, $2, $3::timestamptz, jsonb_build_array(jsonb_build_object('start', $3::text, 'end', null))) RETURNING id`, [P, bot, start])).id;
    const P2 = (await one<{ id: string }>("INSERT INTO pm.projects (name) VALUES ('Second project') RETURNING id")).id;
    const pausedTimer = (await one<{ id: string }>(`INSERT INTO pm.project_time_entries (project_id, member_id, start_time, segments)
      VALUES ($1, $2, $3::timestamptz, jsonb_build_array(jsonb_build_object('start', $3::text, 'end', $4::text))) RETURNING id`, [P2, bot, start, pausedEnd])).id;
    const question = (await one<{ id: string }>("INSERT INTO pm.questions (asked_by, asked_to, question) VALUES ($1, $2, 'Ship it?') RETURNING id", [bot, members.owner])).id;

    // Keys that call: an Owner, an admin who holds team.manage, an agent that holds it.
    const ownerKey = await key(members.owner, ['team.manage', 'team.read']);
    // An admin who holds team.manage on the API: past withApi, refused for not being an Owner.
    await q("INSERT INTO pm.team_member_permissions (member_id, permission_key, access_channel, effect) VALUES ($1, 'team.manage', 'api', 'allow') ON CONFLICT DO NOTHING", [members.admin]);
    const adminKey = await key(members.admin, ['team.manage', 'team.read']);
    await q("INSERT INTO pm.team_member_permissions (member_id, permission_key, access_channel, effect) VALUES ($1, 'team.manage', 'api', 'allow') ON CONFLICT DO NOTHING", [members.agent]);
    const agentKey = await key(members.agent, ['team.manage', 'team.read']);

    // ── Refused ───────────────────────────────────────────────────────
    const byAdmin = await call(retireRoute.POST, adminKey, 'POST', `/api/v1/agents/${bot}/retire`, { id: bot });
    check('retire: an admin with team.manage is refused, owner_only', byAdmin.status === 403 && byAdmin.json.error?.details?.reason === 'owner_only', byAdmin.json);
    const byAgent = await call(retireRoute.POST, agentKey, 'POST', `/api/v1/agents/${bot}/retire`, { id: bot });
    check('retire: an agent key is refused, people_only', byAgent.status === 403 && byAgent.json.error?.details?.reason === 'people_only', byAgent.json);
    const agentTools = await toolNames(agentKey);
    check('mcp: an agent never sees retire_agent, restore_agent or delete_agent', !['retire_agent', 'restore_agent', 'delete_agent'].some((name) => agentTools.includes(name)), agentTools.filter((n) => /agent/.test(n)));
    check('refused: nothing changed', (await one<Loose>('SELECT status, retired_at FROM pm.team_members WHERE id = $1', [bot])).retired_at === null);

    // An orchestrator with an agent under it is refused, naming it.
    const lead = await agent('Lead');
    const sub = await agent('Sub');
    await q('UPDATE pm.team_members SET orchestrator_id = $1 WHERE id = $2', [lead, sub]);
    const orchestrating = await call(retireRoute.POST, ownerKey, 'POST', `/api/v1/agents/${lead}/retire`, { id: lead });
    check('retire: an orchestrator with agents under it is refused (409 orchestrates_agents, naming them)',
      orchestrating.status === 409 && orchestrating.json.error?.details?.reason === 'orchestrates_agents' && orchestrating.json.error?.details?.agents?.[0]?.name === 'Sub'
      && /Sub/.test(orchestrating.json.error?.message ?? ''), orchestrating.json);
    const personal = await call(retireRoute.POST, ownerKey, 'POST', `/api/v1/agents/${members.personal}/retire`, { id: members.personal });
    check('retire: a personal assistant is refused (422 personal_agent)', personal.status === 422 && personal.json.error?.details?.reason === 'personal_agent', personal.json);

    // ── Retire, over MCP ──────────────────────────────────────────────
    const retired = await tool(ownerKey, 'retire_agent', { agent_id: bot });
    check('mcp: an Owner sees and calls retire_agent', retired.listed && retired.result.ok === true, retired.result);
    const r = await one<Loose>('SELECT status, retired_at, retired_by, suspended_by FROM pm.team_members WHERE id = $1', [bot]);
    check('retire: the agent is suspended and retired, by the Owner', r.status === 'suspended' && r.retired_at !== null && r.retired_by === members.owner && r.suspended_by === members.owner, r);
    const keys = await q<Loose>('SELECT id, revoked_at FROM pm.api_keys WHERE id = ANY($1::uuid[])', [[botKeyId, childKeyId]]);
    check('retire: its keys, and the keys they made, are revoked', keys.length === 2 && keys.every((k) => k.revoked_at !== null), keys);
    const host = await one<Loose>('SELECT host_agent_ids, revoked_at FROM pm.api_keys WHERE id = $1', [hostKeyId]);
    check('retire: agent server keys stop serving it, and keep the others', host.revoked_at === null && !host.host_agent_ids.includes(bot) && host.host_agent_ids.includes(members.agent), host);
    const inboxes = await q<Loose>('SELECT id, handler_member_id, default_assignee_member_id FROM pm.inboxes WHERE id = ANY($1::uuid[])', [[inbox, inbox2]]);
    const handlers = await q<Loose>('SELECT * FROM pm.inbox_handlers WHERE handler_member_id = $1', [bot]);
    check('retire: it handles no inbox, and defaults naming it fall back to none',
      handlers.length === 0 && inboxes.every((i) => i.handler_member_id === null && i.default_assignee_member_id === null), { inboxes, handlers });
    const runs = await q<Loose>('SELECT id, status, finished_at FROM pm.agent_runs WHERE id = ANY($1::uuid[])', [[running, waiting]]);
    check('retire: its running and waiting runs are stopped (cancelled, finished)', runs.length === 2 && runs.every((x) => x.status === 'cancelled' && x.finished_at !== null), runs);
    const task = await one<Loose>('SELECT claimed_by, claim_expires_at FROM pm.tasks WHERE id = $1', [T]);
    check('retire: its claim is released', task.claimed_by === null && task.claim_expires_at === null, task);
    const timers = new Map((await q<Loose>('SELECT id, end_time, segments FROM pm.project_time_entries WHERE member_id = $1', [bot])).map((e) => [e.id, e]));
    const rt = timers.get(runningTimer);
    const pt = timers.get(pausedTimer);
    const rtEnd = rt?.segments?.[0]?.end;
    check('retire: its running timer ends now, its segment closed at the same moment',
      rt?.end_time && rtEnd && Math.abs(new Date(rt.end_time).getTime() - Date.now()) < 60_000 && new Date(rtEnd).getTime() === new Date(rt.end_time).getTime(), rt);
    check('retire: its paused timer ends at its pause (no unworked time billed)', pt?.end_time && new Date(pt.end_time).toISOString() === pausedEnd, pt);
    const asked = await one<Loose>('SELECT status, cancelled_by FROM pm.questions WHERE id = $1', [question]);
    check('retire: its open question is withdrawn', asked.status === 'cancelled' && asked.cancelled_by === members.owner, asked);
    check('retire: its history stays (runs, time)', runs.length === 2 && timers.size === 2);
    check('retire: the answer says what it did', retired.result.data?.keys_revoked === 2 && retired.result.data?.run_ids?.length === 2
      && retired.result.data?.released_task_ids?.[0] === T && retired.result.data?.time_entry_ids?.length === 2 && retired.result.data?.host_key_ids?.[0] === hostKeyId, retired.result.data);
    const again = await call(retireRoute.POST, ownerKey, 'POST', `/api/v1/agents/${bot}/retire`, { id: bot });
    check('retire: again changes nothing (already_retired)', again.status === 200 && again.json.data?.already_retired === true, again.json);

    // ── Out of the chart and pickers ──────────────────────────────────
    const tree = await call(treeRoute.GET, ownerKey, 'GET', '/api/v1/agents/tree');
    const node = (tree.json.data?.agents ?? []).find((n: Loose) => n.id === bot);
    check('chart: the tree marks it retired, so AI Agents leaves it out by default', tree.status === 200 && !!node?.retired_at, tree.json);
    check('pickers: it is suspended, so pickers leave it out', !canBeAssignedInProject({ id: bot, status: r.status }, { member_ids: [bot] }));

    // ── Only restore brings it back ───────────────────────────────────
    const patch = await call(teamMemberRoute.PATCH, ownerKey, 'PATCH', `/api/v1/team-members/${bot}`, { id: bot }, { status: 'active' });
    check('reactivate: a status change of a retired agent is refused (409 agent_retired)', patch.status === 409 && patch.json.error?.details?.reason === 'agent_retired', patch.json);
    let direct: string | null = null;
    try {
      await q("UPDATE pm.team_members SET status = 'active' WHERE id = $1", [bot]);
    } catch (error) {
      direct = (error as Error).message;
    }
    check('reactivate: the database refuses any other write too (agent_retired)', !!direct && /agent_retired/.test(direct), direct);
    const restoreByAdmin = await call(restoreRoute.POST, adminKey, 'POST', `/api/v1/agents/${bot}/restore`, { id: bot });
    check('restore: an admin is refused, owner_only', restoreByAdmin.status === 403 && restoreByAdmin.json.error?.details?.reason === 'owner_only', restoreByAdmin.json);
    const restoreByAgent = await call(restoreRoute.POST, agentKey, 'POST', `/api/v1/agents/${bot}/restore`, { id: bot });
    check('restore: an agent key is refused, people_only', restoreByAgent.status === 403 && restoreByAgent.json.error?.details?.reason === 'people_only', restoreByAgent.json);
    const restored = await tool(ownerKey, 'restore_agent', { agent_id: bot });
    const back = await one<Loose>('SELECT status, retired_at, suspended_at FROM pm.team_members WHERE id = $1', [bot]);
    check('restore: an Owner brings it back (active, not retired)', restored.result.ok === true && back.status === 'active' && back.retired_at === null && back.suspended_at === null, { restored: restored.result, back });
    check('restore: its keys stay revoked', (await q<Loose>('SELECT revoked_at FROM pm.api_keys WHERE id = ANY($1::uuid[])', [[botKeyId, childKeyId]])).every((k) => k.revoked_at !== null));
    const notRetired = await call(restoreRoute.POST, ownerKey, 'POST', `/api/v1/agents/${bot}/restore`, { id: bot });
    check('restore: an agent that is not retired answers 409 not_retired', notRetired.status === 409 && notRetired.json.error?.details?.reason === 'not_retired', notRetired.json);

    // ── Delete permanently ────────────────────────────────────────────
    const withHistory = await call(agentRoute.DELETE, ownerKey, 'DELETE', `/api/v1/agents/${bot}`, { id: bot });
    const labels: string[] = (withHistory.json.error?.details?.history ?? []).map((item: Loose) => item.label);
    check('delete: refused with history (409 has_history, naming runs and time entries)',
      withHistory.status === 409 && withHistory.json.error?.details?.reason === 'has_history' && labels.includes('runs') && labels.includes('time entries'), withHistory.json);
    check('delete: refused, the agent stays', !!(await one<Loose>('SELECT id FROM pm.team_members WHERE id = $1', [bot])));

    // An unused agent: a key, limits, an owner and a project, but nothing it did.
    const test = await agent('Test');
    const testKey = (await one<{ id: string }>(`INSERT INTO pm.api_keys (name, key_prefix, key_hash, team_member_id, scopes, permissions)
      VALUES ('Test key', 'pk_live', 'hash-test', $1, ARRAY['tasks.read'], 'scoped') RETURNING id`, [test])).id;
    await q('INSERT INTO pm.project_members (project_id, member_id) VALUES ($1, $2)', [P, test]);
    await q('INSERT INTO pm.agent_owners (agent_id, member_id) VALUES ($1, $2)', [test, members.owner]);
    await q('INSERT INTO pm.agent_limits (agent_id, max_concurrent_runs) VALUES ($1, 2)', [test]);
    await q('UPDATE pm.api_keys SET host_agent_ids = host_agent_ids || $1::uuid WHERE id = $2', [test, hostKeyId]);
    const history = (await one<{ h: Loose }>('SELECT pm.agent_history($1) AS h', [test])).h;
    check('history: an agent with only its setup has none', Array.isArray(history) && history.length === 0, history);
    const detailOwner = await call(agentRoute.GET, ownerKey, 'GET', `/api/v1/agents/${test}`, { id: test });
    check('detail: an Owner reads history [] for an unused agent (Delete permanently is offered)', detailOwner.status === 200 && Array.isArray(detailOwner.json.data?.history) && detailOwner.json.data.history.length === 0, detailOwner.json.data?.history);
    const detailAdmin = await call(agentRoute.GET, adminKey, 'GET', `/api/v1/agents/${test}`, { id: test });
    check('detail: anyone else gets no history', detailAdmin.status === 200 && !('history' in (detailAdmin.json.data ?? {})), Object.keys(detailAdmin.json.data ?? {}));
    const delByAdmin = await call(agentRoute.DELETE, adminKey, 'DELETE', `/api/v1/agents/${test}`, { id: test });
    check('delete: an admin is refused, owner_only', delByAdmin.status === 403 && delByAdmin.json.error?.details?.reason === 'owner_only', delByAdmin.json);
    const delByAgent = await call(agentRoute.DELETE, agentKey, 'DELETE', `/api/v1/agents/${test}`, { id: test });
    check('delete: an agent key is refused, people_only', delByAgent.status === 403 && delByAgent.json.error?.details?.reason === 'people_only', delByAgent.json);
    const deleted = await tool(ownerKey, 'delete_agent', { agent_id: test });
    check('delete: an Owner deletes an unused agent for good', deleted.result.ok === true && deleted.result.data?.deleted === true && !(await one<Loose>('SELECT id FROM pm.team_members WHERE id = $1', [test])), deleted.result);
    const left = await one<Loose>('SELECT revoked_at, team_member_id FROM pm.api_keys WHERE id = $1', [testKey]);
    check('delete: its key is revoked first', left?.revoked_at !== null, left);
    const setup = await one<Loose>(`SELECT (SELECT count(*) FROM pm.project_members WHERE member_id = $1)::int AS members,
      (SELECT count(*) FROM pm.agent_owners WHERE agent_id = $1)::int AS owners, (SELECT count(*) FROM pm.agent_limits WHERE agent_id = $1)::int AS limits`, [test]);
    check('delete: its setup goes with it', setup.members === 0 && setup.owners === 0 && setup.limits === 0, setup);
    check('delete: agent server keys stop naming it', !(await one<Loose>('SELECT host_agent_ids FROM pm.api_keys WHERE id = $1', [hostKeyId])).host_agent_ids.includes(test));

    // A comment is history too.
    const chatty = await agent('Chatty');
    await q("INSERT INTO pm.task_comments (task_id, user_id, text) VALUES ($1, $2, 'Done')", [T, chatty]);
    const chattyDel = await call(agentRoute.DELETE, ownerKey, 'DELETE', `/api/v1/agents/${chatty}`, { id: chatty });
    check('delete: a comment counts as history', chattyDel.status === 409 && (chattyDel.json.error?.details?.history ?? []).some((item: Loose) => item.label === 'comments'), chattyDel.json);
    const leadDel = await call(agentRoute.DELETE, ownerKey, 'DELETE', `/api/v1/agents/${lead}`, { id: lead });
    check('delete: an orchestrator with agents under it is refused (orchestrates_agents)', leadDel.status === 409 && leadDel.json.error?.details?.reason === 'orchestrates_agents', leadDel.json);
  } finally {
    await h.close();
  }
}

async function main() {
  pureChecks();
  await migrationChecks();
  await behaviour();
  if (failures.length) {
    console.error(`retire-agent: ${failures.length} failed, ${passed} passed`);
    for (const failure of failures) console.error(`  FAIL ${failure}`);
    process.exit(1);
  }
  console.log(`retire-agent: all ${passed} checks passed`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
