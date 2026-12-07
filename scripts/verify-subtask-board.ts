/**
 * How a project's Board and List find subtasks (lib/subtasks): they show
 * top-level tasks only, never a subtask as its own card; a parent shows when
 * it, or any one of its subtasks, passes every filter at once, and a parent
 * shown only through its subtasks names which ones and says why. Pure logic;
 * nothing touches a database.
 *
 *   npm run -s test:subtask-board
 */
import { parentsMatching, subtaskMatchLabel } from '@/lib/subtasks';

let passed = 0;
const failures: string[] = [];
function check(label: string, ok: boolean, detail?: unknown) {
  if (ok) passed++;
  else failures.push(detail === undefined ? label : `${label}: ${JSON.stringify(detail)}`);
}
const same = (a: string[], b: string[]) => a.length === b.length && a.every((v, i) => v === b[i]);

interface T {
  id: string;
  parent_task_id: string | null;
  status: string;
  assignee_ids: string[];
  initiative_id: string | null;
  title: string;
}
const t = (id: string, over: Partial<T> = {}): T =>
  ({ id, parent_task_id: null, status: 'todo', assignee_ids: [], initiative_id: null, title: id, ...over });

const me = 'me';
const tasks: T[] = [
  t('launch', { assignee_ids: ['ana'], status: 'in_progress', initiative_id: 'q1' }),
  t('launch-copy', { parent_task_id: 'launch', assignee_ids: [me], status: 'todo', initiative_id: 'q1' }),
  t('launch-dns', { parent_task_id: 'launch', assignee_ids: [me], status: 'done', initiative_id: 'q1' }),
  t('launch-qa', { parent_task_id: 'launch', assignee_ids: ['ana'], status: 'todo', initiative_id: 'q1' }),
  t('blog', { assignee_ids: [me], status: 'todo' }),
  t('blog-draft', { parent_task_id: 'blog', assignee_ids: [me] }),
  t('invoice', { assignee_ids: ['ana'] }),
  t('invoice-send', { parent_task_id: 'invoice', assignee_ids: ['ana'], status: 'in_review' }),
  // A subtask whose parent is not in the list (another view's, or in Trash) never shows.
  t('stray', { parent_task_id: 'gone', assignee_ids: [me] }),
];
const ids = (rows: T[]) => rows.map((row) => row.id);

{
  const all = parentsMatching(tasks, null);
  check('no filter: every top-level task, in order, and no subtask', same(ids(all.parents), ['launch', 'blog', 'invoice']), ids(all.parents));
  check('no filter: nothing shows through a subtask', all.throughSubtasks.size === 0);
}

{
  const mine = parentsMatching(tasks, (task) => task.assignee_ids.includes(me));
  check('mine: a parent shows when it or a subtask is mine', same(ids(mine.parents), ['launch', 'blog']), ids(mine.parents));
  check('mine: never a subtask as its own card', mine.parents.every((task) => !task.parent_task_id));
  check('mine: a parent shown only through subtasks names exactly those subtasks',
    same(mine.throughSubtasks.get('launch') ?? [], ['launch-copy', 'launch-dns']), mine.throughSubtasks.get('launch'));
  check('mine: a parent that passes itself is not marked as shown through subtasks', !mine.throughSubtasks.has('blog'));
  check('mine: a subtask without its parent in the list never shows', !mine.parents.some((task) => task.id === 'gone' || task.id === 'stray'));
}

{
  // Every filter is tested on the same task: mine AND open, not mine on one and open on another.
  const mineOpen = parentsMatching(tasks, (task) => task.assignee_ids.includes(me) && task.status !== 'done');
  check('all filters together: only the subtask that passes both counts',
    same(mineOpen.throughSubtasks.get('launch') ?? [], ['launch-copy']), mineOpen.throughSubtasks.get('launch'));
  const mineInReview = parentsMatching(tasks, (task) => task.assignee_ids.includes(me) && task.status === 'in_review');
  check('all filters together: one filter on the parent and another on a subtask is no match',
    mineInReview.parents.length === 0, ids(mineInReview.parents));
}

{
  // Status: a parent matched through a subtask keeps its own status, so it lands in its own column.
  const inReview = parentsMatching(tasks, (task) => task.status === 'in_review');
  check('status: the parent of an in-review subtask shows', same(ids(inReview.parents), ['invoice']), ids(inReview.parents));
  check('status: the parent is returned as it is, in its own status', inReview.parents[0]?.status === 'todo');
}

{
  // A subtask follows its parent's initiative, so the test reads the parent passed in.
  const q1 = parentsMatching(tasks, (_task, parent) => parent.initiative_id === 'q1');
  check('initiative: tested on the parent, so a parent in it shows as itself', same(ids(q1.parents), ['launch']) && q1.throughSubtasks.size === 0, q1);
  const q1Mine = parentsMatching(tasks, (task, parent) => parent.initiative_id === 'q1' && task.assignee_ids.includes(me));
  check('initiative and person: a parent in the initiative shows through my subtasks',
    same(ids(q1Mine.parents), ['launch']) && same(q1Mine.throughSubtasks.get('launch') ?? [], ['launch-copy', 'launch-dns']), q1Mine);
}

{
  const unassigned = parentsMatching([t('a', { assignee_ids: ['x'] }), t('a1', { parent_task_id: 'a' })], (task) => task.assignee_ids.length === 0);
  check('unassigned: a parent with an unassigned subtask shows through it', same(unassigned.throughSubtasks.get('a') ?? [], ['a1']), unassigned);
}

check('label: the viewer\'s own', subtaskMatchLabel(2, true) === '2 yours');
check('label: one of the viewer\'s own', subtaskMatchLabel(1, true) === '1 yours');
check('label: any other filter', subtaskMatchLabel(2, false) === '2 subtasks match');
check('label: one subtask', subtaskMatchLabel(1, false) === '1 subtask matches');

if (failures.length) {
  console.error(`subtask board: ${passed} checks passed, ${failures.length} failed:`);
  for (const failure of failures) console.error(` - ${failure}`);
  process.exit(1);
}
console.log(`subtask board: ${passed} checks passed.`);
