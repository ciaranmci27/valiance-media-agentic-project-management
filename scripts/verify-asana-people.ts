/**
 * Import from Asana, who is who (src/lib/import/asana/people.ts), on the
 * full schema in PGlite behind the real v1 routes and MCP server, against
 * the stub Asana (scripts/asana-stub.ts):
 *
 * - The list names people with work in the chosen projects (assignees and
 *   project members) whom no teammate's email matches, with their counts;
 *   email matches are only counted. Teammates to pick are active people,
 *   never agents.
 * - A pick (a teammate, or Nobody) is saved with the name and email Asana
 *   gives, shows in the list even for someone matched by email or with no
 *   work in the chosen projects, and can be dropped again.
 * - data.import gates the routes and the tools; bad input is refused.
 *
 *   npm run -s test:asana-people
 */
import { createHarness, type Handler, type Harness } from './parity/harness';
import { sampleData, startAsanaStub } from './asana-stub';

let passed = 0;
const failures: string[] = [];
const check: Harness['check'] = (label, ok, detail) => {
  if (ok) passed++;
  else failures.push(detail === undefined ? label : `${label}: ${JSON.stringify(detail)?.slice(0, 1500)}`);
};
const routes = <M extends object>(module: M) => module as unknown as Record<keyof M, Handler>;

type Person = { id: string; tasks: number; projects: number; email_match: { id: string } | null; pick: { member: { id: string } | null } | null };

async function main() {
  const data = sampleData();
  data.tasks['2001'][1].completed = false;
  data.tasks['2001'][1].completed_at = null;
  data.tasks['2001'][1].memberships[0].section.gid = '901';
  data.tasks['2001'][0].memberships[0].section.gid = '902';
  // A project member with no tasks, whom nobody here matches.
  data.users.push({ gid: '9003', name: 'Pat Partner', email: 'pat@partner.test' });
  data.projects[0].members = [{ gid: '9000', name: 'Olive Owner', email: 'owner@example.com' }, { gid: '9003', name: 'Pat Partner', email: 'pat@partner.test' }];
  const h = await createHarness(check);
  const stub = await startAsanaStub(data);
  process.env.ASANA_API_URL = stub.url;
  try {
    await scenario(h);
  } catch (error) {
    check('ran without throwing', false, (error as Error).stack);
  } finally {
    await stub.close();
    await h.close();
  }
  if (failures.length) {
    console.error(`asana-people: ${failures.length} failed, ${passed} passed`);
    for (const failure of failures) console.error(`  FAIL ${failure}`);
    process.exit(1);
  }
  console.log(`asana-people: all ${passed} checks passed`);
}

async function scenario(h: Harness) {
  const { q, key, call, tool, toolNames, members } = h;
  const token = routes(await import('../src/app/api/v1/imports/asana/token/route'));
  const list = routes(await import('../src/app/api/v1/imports/asana/people/route'));
  const one = routes(await import('../src/app/api/v1/imports/asana/people/[id]/route'));
  const owner = await key(members.owner, ['data.import']);
  const noScope = await key(members.owner, ['tasks.read']);
  const people = (project = '2001') => call(list.GET, owner, 'GET', `/api/v1/imports/asana/people?workspace_id=1001&project_ids=${project}`);
  const byId = (answer: { json: { data?: { people?: Person[] } } }, id: string) => answer.json.data?.people?.find((p) => p.id === id);

  const missing = await people();
  check('list: without a token, 409 token_missing', missing.status === 409 && missing.json.error?.details?.reason === 'token_missing', missing.json);
  await call(token.PUT, owner, 'PUT', '/api/v1/imports/asana/token', {}, { token: 'stub-token' });

  // ── Who has work ──────────────────────────────────────────────────────
  const first = await people();
  const preview = first.json.data?.sections;
  check('preview: open work under Done and dates kept in notes, with optional status mapping',
    preview?.some((s: { section_id: string; conflicts: string[] }) => s.section_id === '901' && s.conflicts.includes('Write the copy'))
    && preview?.some((s: { section_id: string; suggestion: string }) => s.section_id === '902' && s.suggestion === 'in_progress')
    && first.json.data?.details?.['Start date'] === 1, first.json.data);
  const ids = (first.json.data?.people ?? []).map((p: Person) => p.id);
  check('list: the unmatched assignee and the unmatched project member, nobody matched by email', first.status === 200
    && JSON.stringify(ids) === JSON.stringify(['9002', '9003']), first.json);
  check('list: counts per person (tasks assigned, projects they belong to)', byId(first, '9002')?.tasks === 1 && byId(first, '9002')?.projects === 0
    && byId(first, '9003')?.tasks === 0 && byId(first, '9003')?.projects === 1, first.json.data?.people);
  check('list: the two matched by email are counted, the counts are complete', first.json.data?.matched === 2 && first.json.data?.complete === true, first.json.data);
  const choices = (first.json.data?.members ?? []) as { id: string }[];
  check('list: teammates to pick are people, never agents', choices.some((m) => m.id === members.owner) && !choices.some((m) => m.id === members.agent), choices);

  const refused = await call(list.GET, noScope, 'GET', '/api/v1/imports/asana/people?workspace_id=1001&project_ids=2001');
  const noProjects = await call(list.GET, owner, 'GET', '/api/v1/imports/asana/people?workspace_id=1001');
  check('list: a key without data.import is refused; no projects is 422', refused.status === 403 && noProjects.status === 422, { refused: refused.json, noProjects: noProjects.json });

  // ── Picks ─────────────────────────────────────────────────────────────
  const picked = await call(one.PUT, owner, 'PUT', '/api/v1/imports/asana/people/9002', { id: '9002' }, { member_id: members.member });
  const row = (await q<{ name: string; email: string; member_id: string | null; set_by: string }>("SELECT name, email, member_id, set_by FROM pm.import_people WHERE source = 'asana' AND external_id = '9002'"))[0];
  check('pick: a teammate is saved with the name and email Asana gives, and who set it', picked.status === 200 && picked.json.data?.member?.id === members.member
    && row?.name === 'Zed Outsider' && row?.email === 'zed@elsewhere.test' && row?.member_id === members.member && row?.set_by === members.owner, { answer: picked.json, row });
  check('pick: the list shows it', byId(await people(), '9002')?.pick?.member?.id === members.member);

  const agent = await call(one.PUT, owner, 'PUT', '/api/v1/imports/asana/people/9002', { id: '9002' }, { member_id: members.agent });
  const nobodyHere = await call(one.PUT, owner, 'PUT', '/api/v1/imports/asana/people/9999', { id: '9999' }, { member_id: null });
  const notMine = await call(one.PUT, noScope, 'PUT', '/api/v1/imports/asana/people/9002', { id: '9002' }, { member_id: null });
  check('pick: an agent cannot be picked (422 unknown_member), a person Asana does not know is 404, and data.import is needed',
    agent.status === 422 && agent.json.error?.details?.reason === 'unknown_member' && nobodyHere.status === 404 && notMine.status === 403,
    { agent: agent.json, nobodyHere: nobodyHere.json, notMine: notMine.json });

  const nobody = await call(one.PUT, owner, 'PUT', '/api/v1/imports/asana/people/9001', { id: '9001' }, { member_id: null });
  const afterNobody = await people();
  check('pick: Nobody for someone matched by email lists them with the pick, and they leave the matched count',
    nobody.status === 200 && nobody.json.data?.member === null && byId(afterNobody, '9001')?.pick?.member === null
    && byId(afterNobody, '9001')?.email_match !== null && afterNobody.json.data?.matched === 1, afterNobody.json.data);
  check('pick: Nobody is a row with no member', (await q("SELECT 1 FROM pm.import_people WHERE external_id = '9001' AND member_id IS NULL")).length === 1);
  const other = await people('2002');
  check('list: a pick shows even with no work in the chosen projects', byId(other, '9002')?.pick?.member?.id === members.member && byId(other, '9002')?.tasks === 0, other.json.data);

  const cleared = await call(one.DELETE, owner, 'DELETE', '/api/v1/imports/asana/people/9001', { id: '9001' });
  const again = await call(one.DELETE, owner, 'DELETE', '/api/v1/imports/asana/people/9001', { id: '9001' });
  check('clear: the pick goes, back to email matching; clearing again says there was none', cleared.json.data?.cleared === true && again.json.data?.cleared === false
    && !byId(await people(), '9001'), { cleared: cleared.json, again: again.json });

  // ── Across runs ───────────────────────────────────────────────────────
  // Someone an earlier import met (and the newest one did not) is still listed, so the step is complete on a re-run.
  await q(`INSERT INTO pm.import_jobs (source, status, workspace_id, started_at, finished_at, unmatched) VALUES
    ('asana', 'finished', '1001', now() - interval '2 days', now() - interval '2 days', '[{"id": "9100", "name": "Old Olga", "email": null, "items": 3}]'::jsonb),
    ('asana', 'finished', '1001', now() - interval '1 day', now() - interval '1 day', '[{"id": "9002", "name": "Zed Outsider", "email": "zed@elsewhere.test", "items": 1}]'::jsonb)`);
  const across = await people('2002');
  check('list: everyone earlier imports of the workspace met unmatched is listed, with their items from the newest import that met them',
    byId(across, '9100') !== undefined && (across.json.data?.people ?? []).find((p: { id: string }) => p.id === '9100')?.last_import_items === 3
    && (across.json.data?.people ?? []).find((p: { id: string }) => p.id === '9002')?.last_import_items === 1, across.json.data?.people);
  await q("DELETE FROM pm.import_jobs WHERE workspace_id = '1001'");

  // ── MCP ───────────────────────────────────────────────────────────────
  const names = await toolNames(owner);
  const without = await toolNames(noScope);
  const tools = ['list_asana_import_people', 'set_asana_import_person', 'clear_asana_import_person'];
  check('mcp: the people tools are listed only with data.import', tools.every((t) => names.includes(t)) && !tools.some((t) => without.includes(t)), names.filter((t) => t.includes('asana')));
  const mcpList = await tool(owner, 'list_asana_import_people', { workspace_id: '1001', project_ids: ['2001'] });
  check('mcp: list_asana_import_people answers as the route', mcpList.result.ok === true && mcpList.result.data?.people?.length === 2, mcpList.result);
  const mcpSet = await tool(owner, 'set_asana_import_person', { person_id: '9003', member_id: members.admin });
  const mcpClear = await tool(owner, 'clear_asana_import_person', { person_id: '9003' });
  check('mcp: set and clear a pick', mcpSet.result.ok === true && mcpSet.result.data?.member?.id === members.admin && mcpClear.result.data?.cleared === true, { mcpSet: mcpSet.result, mcpClear: mcpClear.result });
}

void main();
