/**
 * Needs you now, the list behind the My Tasks badge: a subtask in review is
 * one you only wait on, so it never counts, while a parent in review, a due
 * subtask of yours and an agent subtask holding for your merge still do.
 * A question or approval whose task or project went to Trash leaves every
 * Needs you list and count (the hub, an agent's own list, the badges) and
 * comes back with it. A budget used up this month is one row for whoever
 * manages AI budgets (gone once extended, snoozable, ranked with decisions).
 * A write an agent was held on (its autonomy level asked first) is an
 * ordinary approval row, worded as what it wants to do, and the level helpers
 * say the same words everywhere. Pure logic; nothing touches a database.
 *
 *   npm run -s test:needs-you
 */
import { computeNeedsYou } from '@/lib/autonomy';
import { buildAgentNeedsYou, needsForAgent } from '@/lib/agents-tab';
import {
  agentWriteRow, askedLine, autonomyChangedLine, autonomyRefusal, autonomyChoices, autonomyPill, isAutonomyLevel, mayChangeAutonomy, riskLabel,
} from '@/lib/autonomy-levels';
import { decisionLine, performedFailure, type QuestionView } from '@/lib/questions';
import { aiBudgetMonth, type AiBudgetUsage } from '@/lib/ai-budgets';
import { needsYouWithoutSnoozed, budgetSnoozeKey } from '@/lib/notifications';
import { budgetHubItems, hubOrder, needsSummary } from '@/lib/ai-home';
import type { Project, Task, TeamMember } from '@/lib/types';

const ME = 'member-owner';
const MATE = 'member-mate';
const PROJECT = { id: 'project-1', name: 'Site' } as Project;

let passed = 0;
const failures: string[] = [];
function check(label: string, ok: boolean, detail?: unknown) {
  if (ok) passed++;
  else failures.push(detail === undefined ? label : `${label}: ${JSON.stringify(detail)}`);
}

function task(id: string, fields: Partial<Task> = {}): Task {
  return {
    id,
    project_id: PROJECT.id,
    title: id,
    description: '',
    status: 'todo',
    priority: 'medium',
    assignee_ids: [ME],
    due_date: null,
    tags: [],
    comments: [],
    acceptance_criteria: [],
    blocked_by_ids: [],
    parent_task_id: null,
    created_at: '2026-11-01T00:00:00Z',
    updated_at: '2026-11-01T00:00:00Z',
    ...fields,
  };
}

const tasks: Task[] = [
  task('dashboard'),
  // Aleisha finished her piece and put it in review: you only wait on it.
  task('dashboard-chart', { parent_task_id: 'dashboard', status: 'in_review', assignee_ids: [ME, MATE] }),
  // A whole task of yours in review is still yours to review.
  task('logo', { status: 'in_review' }),
  // Your own subtask, due today and unstarted, is still a thing to do.
  task('dashboard-copy', { parent_task_id: 'dashboard', due_date: '2020-01-01' }),
  // An agent-built subtask holding for your merge is still one click for you.
  task('dashboard-api', { parent_task_id: 'dashboard', status: 'in_review', ai_readiness: 'ai_ready' }),
];

const items = computeNeedsYou({
  tasks,
  suggestions: [],
  projects: [PROJECT],
  teamMemberId: ME,
  includeSuggestions: false,
  oversight: true,
});
const kinds = items.map(item => `${item.kind}:${item.task?.id}`);

check('a subtask in review never counts as a thing to do', !kinds.some(k => k.endsWith(':dashboard-chart')), kinds);
check('a whole task in review still waits on your review', kinds.includes('review:logo'), kinds);
check('your due subtask still needs you', kinds.includes('due:dashboard-copy'), kinds);
check('an agent subtask holding for your merge still needs you', kinds.includes('merge:dashboard-api'), kinds);
check('the badge counts exactly those three', items.length === 3, kinds);

// --- Trash: a question or approval goes with its task or project ---------------------
const AGENT = 'member-agent';
const OTHER = { id: 'project-2', name: 'Shop' } as Project;
const team = [{ id: ME, role: 'owner' }, { id: MATE, role: 'member' }, { id: AGENT, role: 'agent' }] as Pick<TeamMember, 'id' | 'role'>[];
function question(id: string, fields: Partial<QuestionView> = {}): QuestionView {
  return {
    id, project_id: null, project_name: null, task_id: null, task_title: null,
    asked_by: AGENT, asked_by_name: 'Nova', asked_to: ME, asked_to_name: 'Owner',
    question: id, choices: null, allow_other: true, status: 'open',
    answer_choice: null, answer_text: null, answered_by: null, answered_by_name: null, answered_at: null,
    cancelled_by: null, cancelled_at: null, expires_at: null,
    created_at: '2026-11-20T00:00:00Z', updated_at: '2026-11-20T00:00:00Z',
    can_answer: true, can_cancel: false,
    ...fields,
  } as QuestionView;
}
const questions = [
  question('on-nothing'),
  question('on-live-task', { project_id: PROJECT.id, project_name: 'Site', task_id: 'logo', task_title: 'logo' }),
  question('on-trashed-task', { project_id: PROJECT.id, project_name: 'Site', task_id: 'gone-task', task_title: 'Old task' }),
  question('approval-in-trashed-project', { kind: 'approval', project_id: OTHER.id, project_name: 'Shop' }),
  question('task-in-trashed-project', { project_id: OTHER.id, project_name: 'Shop', task_id: 'shop-task', task_title: 'Shop task' }),
  // Asked to you on a project you cannot open: no name, so the screen cannot tell; the server leaves it out once it is in Trash.
  question('on-place-you-cannot-open', { project_id: 'project-closed', task_id: 'closed-task' }),
];
const live = (taskList: Task[], projectList: Project[], placesLoaded = true) => computeNeedsYou({
  tasks: taskList, suggestions: [], projects: projectList, teamMemberId: ME, includeSuggestions: false, oversight: true,
  questions, placesLoaded,
});
const questionIds = (list: ReturnType<typeof computeNeedsYou>) => list.flatMap(item => (item.openQuestion ? [item.openQuestion.id] : []));

// 'gone-task' is in Trash (not in the live tasks); project-2 is in Trash (not in the live projects).
const trashedOut = live(tasks, [PROJECT]);
const shown = questionIds(trashedOut);
check('a question on a task in Trash leaves Needs you', !shown.includes('on-trashed-task'), shown);
check('an approval on a project in Trash leaves Needs you', !shown.includes('approval-in-trashed-project'), shown);
check('a question on a task in a project in Trash leaves Needs you', !shown.includes('task-in-trashed-project'), shown);
check('questions on live places and on nothing stay', shown.includes('on-live-task') && shown.includes('on-nothing'), shown);
check('a question on a place the viewer cannot open stays (the server judges it)', shown.includes('on-place-you-cannot-open'), shown);

const agentNeeds = buildAgentNeedsYou({ needsYou: trashedOut, tasks, team, suggestions: [], projects: [PROJECT] });
const novaNeeds = needsForAgent(agentNeeds, AGENT);
check("the hub and the agent's own Needs you count the same, without what is in Trash",
  agentNeeds.questions.length === 3 && novaNeeds.questions.length === 3 && novaNeeds.total === 3,
  { hub: agentNeeds.questions.map(q => q.id), agent: novaNeeds.questions.map(q => q.id) });

// Restored: the task and the project are back in the live lists, and so are their questions.
const restored = questionIds(live([...tasks, task('gone-task'), task('shop-task', { project_id: OTHER.id })], [PROJECT, OTHER]));
check('restored from Trash, they show again', ['on-trashed-task', 'approval-in-trashed-project', 'task-in-trashed-project'].every(id => restored.includes(id)), restored);

// Before the workspace's tasks and projects have loaded, nothing is judged missing.
const loading = questionIds(live([], [], false));
check('while tasks and projects load, no question is hidden', loading.length === questions.length, loading);

// ── AI budgets used up (slice 2): one row each for whoever manages budgets ──
{
  const month = aiBudgetMonth();
  const usage = (id: string, name: string, state: AiBudgetUsage['state'], periodStart = month.start.toISOString()): AiBudgetUsage => ({
    subject: { id, kind: 'person', name, avatar_url: null, role: 'member', delegate_of: null, assistants: [{ id: `${id}-aria`, name: 'Aria' }] },
    binding: 'role', base_usd: 50, extended_usd: 0, limit_usd: 50, used_usd: state === 'used_up' ? 50.2 : 30, percent: state === 'used_up' ? 1.004 : 0.6, state,
    period_start: periodStart, period_end: month.end.toISOString(), warned_at: null, reached_at: state === 'used_up' ? '2026-12-03T10:00:00Z' : null, told: null, extend_step_usd: 15, about: true,
  });
  const dana = usage('dana', 'Dana', 'used_up');
  const base = { tasks: [] as Task[], suggestions: [], projects: [PROJECT], teamMemberId: ME, includeSuggestions: false, oversight: true };
  const budgets = (input: Partial<Parameters<typeof computeNeedsYou>[0]>) => computeNeedsYou({ ...base, ...input }).filter((item) => item.kind === 'budget');

  const managed = budgets({ manageBudgets: true, usedUpBudgets: [dana, usage('lee', 'Lee', 'near'), dana] });
  check('a used-up budget is one Needs you row for a budget manager', managed.length === 1 && managed[0].budget?.subject.id === 'dana', managed.map((i) => i.budget?.subject.id));
  check('it waits since the budget ran out', managed[0]?.since === '2026-12-03T10:00:00Z', managed[0]?.since);
  check('without agents.budgets there is no budget row', budgets({ manageBudgets: false, usedUpBudgets: [dana] }).length === 0);
  check('once extended (no longer used up) the row is gone', budgets({ manageBudgets: true, usedUpBudgets: [{ ...dana, state: 'near', extended_usd: 25, limit_usd: 75 }] }).length === 0);
  const lastMonth = new Date(Date.UTC(month.start.getUTCFullYear(), month.start.getUTCMonth() - 1, 1)).toISOString();
  check("last month's used-up budget is not this month's row", budgets({ manageBudgets: true, usedUpBudgets: [usage('old', 'Old', 'used_up', lastMonth)] }).length === 0);

  const all = computeNeedsYou({ ...base, manageBudgets: true, usedUpBudgets: [dana] });
  check('snoozed by its subject, it leaves Needs you', needsYouWithoutSnoozed(all, new Set([budgetSnoozeKey('dana')])).every((i) => i.kind !== 'budget'));
  check('a snooze of another subject leaves it', needsYouWithoutSnoozed(all, new Set([budgetSnoozeKey('lee')])).some((i) => i.kind === 'budget'));

  const hub = budgetHubItems(all);
  check('the hub keys it by its subject (g:<id>), never an agent for a person', hub.length === 1 && hub[0].key === 'g:dana' && hub[0].kind === 'budget' && hub[0].agentId === null, hub);
  const ordered = hubOrder([{ key: 's:1', kind: 'suggestion', at: '2026-12-01T00:00:00Z', agentId: null, taskId: null }, ...hub, { key: 'b:1', kind: 'blocked', at: '2026-12-04T00:00:00Z', agentId: null, taskId: null }]);
  check('stuck work first, then the budget, then ideas', ordered.map((i) => i.kind).join(',') === 'blocked,budget,suggestion', ordered.map((i) => i.kind));
  check('the strip names it', needsSummary(hub) === '1 budget used up', needsSummary(hub));
}

// --- A write an agent was held on: an approval row in people's words -------------------
const heldWrite = question('held-write', {
  kind: 'approval', asked_by_name: 'Aria', choices: ['approve', 'reject'], allow_other: false,
  action: { type: 'agent.write', summary: "email Acme Site's client", details: { pending_write_id: 'pw-1', agent_id: AGENT, risk_class: 3, preview: 'Hi Dana,\n  the  launch is set.' } },
});
const heldItems = computeNeedsYou({ tasks: [], suggestions: [], projects: [], teamMemberId: ME, includeSuggestions: false, oversight: false, questions: [heldWrite] });
check('a held write asked to you is one Needs you question row', heldItems.length === 1 && heldItems[0].kind === 'question' && heldItems[0].openQuestion?.id === 'held-write', heldItems.map(i => i.kind));
const heldOther = computeNeedsYou({ tasks: [], suggestions: [], projects: [], teamMemberId: MATE, includeSuggestions: false, oversight: true, questions: [heldWrite] });
check('a held write asked to someone else is not yours', heldOther.length === 0, heldOther.map(i => i.kind));
const row = agentWriteRow(heldWrite);
check('the row reads as what the agent wants to do', row?.headline === "Aria wants to email Acme Site's client", row);
check('its meta line has the preview on one line and the risk', row?.preview === 'Hi Dana, the launch is set.' && row?.risk === 'Risky: outward', row);
check('the screen may name the agent itself', agentWriteRow(heldWrite, 'Nova')?.headline === "Nova wants to email Acme Site's client");
check('a summary ending in a full stop reads once', agentWriteRow(question('dot', { kind: 'approval', action: { type: 'agent.write', summary: 'pay the March invoice.', details: {} } }), 'Aria')?.headline === 'Aria wants to pay the March invoice');
check('any other approval keeps its own words', agentWriteRow(question('merge', { kind: 'approval', action: { type: 'merge', summary: 'Merge it', details: {} } })) === null);
check('risk words by class', riskLabel(2) === 'Internal change' && riskLabel(3) === 'Risky: outward' && riskLabel(4) === 'Risky: money' && riskLabel(5) === 'Risky: delete or access' && riskLabel(1) === null && riskLabel('4') === 'Risky: money' && riskLabel(null) === null);
const longPreview = agentWriteRow(question('long', { kind: 'approval', action: { type: 'agent.write', summary: 'post', details: { preview: 'x'.repeat(400) } } }))?.preview ?? '';
check('a long preview is cut to fit the meta line', longPreview.length === 140 && longPreview.endsWith('…'), longPreview.length);

// --- Autonomy levels: the words and choices every screen shares ---------------------------
const labels = (choices: ReturnType<typeof autonomyChoices>) => choices.map(c => c.label);
check('without the permission only the first two levels are offered',
  JSON.stringify(labels(autonomyChoices({ level: 'ask_risky', may_set: ['ask_all', 'ask_risky'] }))) === JSON.stringify(['Ask me first', 'Ask for risky things']));
check('with it, all three in order',
  JSON.stringify(labels(autonomyChoices({ level: 'ask_all', may_set: ['autonomous', 'ask_all', 'ask_risky'] }))) === JSON.stringify(['Ask me first', 'Ask for risky things', 'Fully autonomous']));
check('a level someone else set still shows as chosen',
  labels(autonomyChoices({ level: 'autonomous', may_set: ['ask_all', 'ask_risky'] })).includes('Fully autonomous'));
check('each choice carries its one-line description',
  autonomyChoices({ level: 'ask_risky', may_set: ['ask_risky'] })[0].detail === 'Asks before emailing clients, posting outside, money, deleting or access.');
check('nobody who may set nothing can change it', !mayChangeAutonomy({ level: 'ask_risky', may_set: [] }) && !mayChangeAutonomy({ level: 'ask_risky', may_set: ['ask_risky'] }) && mayChangeAutonomy({ level: 'autonomous', may_set: ['ask_all', 'ask_risky'] }));
check('the undo line', autonomyChangedLine('Aria', 'ask_risky') === 'Aria now asks for risky things');
check('the Overview pill: only off the default',
  autonomyPill('autonomous')?.label === 'Fully autonomous' && autonomyPill('autonomous')?.tone === 'info'
  && autonomyPill('ask_all')?.label === 'Asks first' && autonomyPill('ask_all')?.tone === 'neutral'
  && autonomyPill('ask_risky') === null && autonomyPill(null) === null);
check('the stored ids, never ask_first', isAutonomyLevel('ask_all') && isAutonomyLevel('autonomous') && !isAutonomyLevel('ask_first'));

// --- Approved, but it could not be done: never reads as a success ------------------------
const decidedWrite = {
  decision: 'approved' as const, decided_by_name: 'Mia', decided_via: 'app' as const, answer_text: null,
  action: { type: 'agent.write', summary: 'email the client', details: {} },
  performed: { type: 'agent.write', status: 'failed' as const, by: ME, at: '2026-12-05T00:00:00Z', result: { outcome: 'failed', status: 403, error: { code: 'FORBIDDEN', message: 'The agent is paused.', reason: 'paused' } } },
};
check('a failed approved write says so, with the reason', decisionLine({ ...decidedWrite, decided_by_name: null, decided_via: null }, false) === "Approved, but it couldn't be done: The agent is paused", decisionLine({ ...decidedWrite, decided_by_name: null, decided_via: null }, false));
check('and names who approved it', decisionLine(decidedWrite, true) === "You approved, but it couldn't be done: The agent is paused", decisionLine(decidedWrite, true));
check('a failure with no message still says it failed', performedFailure({ performed: { ...decidedWrite.performed, result: {} } }) === 'it was refused');
check('a done write reads as approved', decisionLine({ ...decidedWrite, performed: { ...decidedWrite.performed, status: 'done' } }, true) === 'You approved');
check('a held write is declined, the word on its button', decisionLine({ ...decidedWrite, decision: 'rejected', performed: null }, true) === 'You declined'
  && decisionLine({ ...decidedWrite, decision: 'rejected', performed: null, action: { type: 'merge', summary: 'Merge it', details: {} } }, true) === 'You rejected');

// --- Request full autonomy, and what a held write changes ---------------------------------
check('who was asked, in a sentence', askedLine([{ name: 'Dana' }, { name: 'Sam' }]) === 'Dana and Sam have been asked.'
  && askedLine([{ name: 'Dana' }]) === 'Dana has been asked.'
  && askedLine([{ name: 'Dana' }, { name: 'Sam' }, { name: 'Lee' }]) === 'Dana, Sam and Lee have been asked.'
  && askedLine([{ name: '' }]) === 'The people who can allow it have been asked.');
check('the request refusals in plain words', autonomyRefusal('already_autonomous', 'Aria') === 'Aria already works fully on its own.'
  && /yourself/.test(autonomyRefusal('can_set_yourself') ?? '') && /Roles & permissions/.test(autonomyRefusal('no_approver') ?? '')
  && autonomyRefusal('something_else') === null);
const targeted = agentWriteRow(question('target', { kind: 'approval', asked_by_name: null, action: { type: 'agent.write', summary: 'delete task "Homepage" in Acme Site', details: {
  agent_name: 'Aria', risk_class: 5, target: { type: 'task', id: 't1', title: 'Homepage', project: 'Acme Site' }, preview: 'x'.repeat(200) } } }));
check('Open names the record it changes and keeps the whole preview', targeted?.target === 'task "Homepage" in Acme Site' && targeted?.fullPreview?.length === 200 && targeted?.headline.startsWith('Aria wants to'), targeted);

if (failures.length) {
  console.error(`needs-you: ${failures.length} failed, ${passed} passed`);
  for (const failure of failures) console.error(`  x ${failure}`);
  process.exit(1);
}
console.log(`needs-you: all ${passed} checks passed`);
