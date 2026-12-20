import assert from 'node:assert/strict';
import { NO_RUN_FILTERS, runFeedQuery, runFilterParams, runFiltersFrom } from '@/lib/agents-tab';
import { DEMO_ATLAS, DEMO_SCOUT, demoRunFeedPage } from '@/lib/demo-agents-home';

const crest = 'c3c3c3c3-0001-4000-8000-000000000001';
const bloomwell = 'c3c3c3c3-0002-4000-8000-000000000002';
const picks = {
  agentId: [DEMO_SCOUT, DEMO_ATLAS],
  status: ['running', 'blocked', 'waiting'],
  projectId: [bloomwell, crest],
} as const;
const query = runFeedQuery(picks);
assert.deepEqual(query.in, [
  ['agent_id', [DEMO_ATLAS, DEMO_SCOUT]],
  ['display_status', ['blocked', 'running', 'waiting']],
  ['project_id', [crest, bloomwell]],
]);
assert.deepEqual(query.eq, [], 'mixed statuses keep standalone turns');
const link = runFiltersFrom(new URLSearchParams(
  `agent=${DEMO_ATLAS},invalid,${DEMO_SCOUT}&status=blocked,waiting,running,other,blocked&project=${crest},${bloomwell}&page=5`,
));
assert.equal(runFeedQuery(link).key, query.key, 'order, duplicates and obsolete values do not fragment the cache');
assert.deepEqual(runFilterParams(link), runFilterParams(picks));
assert.equal(runFilterParams(link).status, 'blocked,running,waiting');
const single = runFiltersFrom(new URLSearchParams(`agent=${DEMO_ATLAS}&status=running&from=2026-12-01`));
assert.equal(runFeedQuery(single).key, runFeedQuery({ ...NO_RUN_FILTERS, agentId: DEMO_ATLAS, status: 'running', from: '2026-12-01' }).key);
assert.notEqual(runFeedQuery({ ...picks, agentId: DEMO_ATLAS }).key, query.key);
assert.notEqual(runFeedQuery({ ...picks, status: ['blocked', 'running'] }).key, query.key);
assert.notEqual(runFeedQuery({ ...picks, projectId: crest }).key, query.key);

const all = demoRunFeedPage(NO_RUN_FILTERS, null, 100).runs;
const expected = all.filter((r) => (r.agent_id === DEMO_ATLAS || r.agent_id === DEMO_SCOUT)
  && (r.project_id === crest || r.project_id === bloomwell)
  && ['running', 'waiting', 'blocked'].includes(r.display_status ?? ''));
const first = demoRunFeedPage(link, null, 2);
assert.equal(first.total, 4);
assert.ok(first.next);
const second = demoRunFeedPage(link, first.next, 2);
assert.equal(second.total, null);
assert.equal(second.next, null);
assert.deepEqual([...first.runs, ...second.runs].map((r) => r.id), expected.map((r) => r.id));
assert.equal(demoRunFeedPage({ ...picks, agentId: DEMO_SCOUT }, null, 2).total, 1);
