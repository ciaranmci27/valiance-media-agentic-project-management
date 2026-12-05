/**
 * The panel stack's rules (src/lib/panels.ts), without a browser:
 * - layoutPanels: from 1024px a chat and a record show side by side (the
 *   record at the right edge); narrower, only the top panel, with a back
 *   control to the one under it; nothing else ever shows two panels.
 * - The page scroll lock is counted: closing one panel or dialog never frees
 *   the page while another is still open.
 * - The Ask button probes its centre and four inset corners, and only a
 *   control it would hide (not a card it sits inside) makes it fade.
 * - Task-shaped links are recognised in all three forms, others are not.
 * - openLink navigates when no peek host is mounted.
 *
 *   npx tsx --tsconfig tsconfig.mcp-test.json scripts/verify-panel-stack.ts
 */
import {
  createScrollLock, fabProbePoints, hidesControl, layoutPanels, openLink, setPanelNavigator, taskIdFromHref,
  type StackEntry,
} from '../src/lib/panels';
import { panelFocusTarget, trapTarget } from '../src/components/ui/panel-stack';

let passed = 0;
const failures: string[] = [];
function check(label: string, ok: boolean, detail?: unknown) {
  if (ok) passed++;
  else failures.push(detail === undefined ? label : `${label}: ${JSON.stringify(detail)}`);
}
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

// ── layoutPanels ──────────────────────────────────────────────────────

const chat: StackEntry = { id: 'chat', kind: 'chat' };
const task: StackEntry = { id: 'task', kind: 'record' };
const form: StackEntry = { id: 'form', kind: 'form' };

check('empty stack shows nothing', same(layoutPanels([], 1440), { mode: 'wide', visible: [], paired: false, backTo: null }));
check('one panel shows alone', same(layoutPanels([task], 1440).visible, ['task']));

// Ask open, then a task opened from it (the owner's bug): both show, record at the right edge.
for (const width of [1024, 1280, 1440]) {
  const layout = layoutPanels([chat, task], width);
  check(`${width}: chat then task show side by side, chat left`, same(layout.visible, ['chat', 'task']) && layout.paired && layout.backTo === null, layout);
}
// Ask AI from an open task: the chat opens on top, still both, record still at the right edge.
check('1440: task then chat show side by side, record right', same(layoutPanels([task, chat], 1440).visible, ['chat', 'task']));
// Under 1024: only the top, with back to the one under it.
check('1023: only the top panel, back to the chat', same(layoutPanels([chat, task], 1023), { mode: 'narrow', visible: ['task'], paired: false, backTo: 'chat' }));
check('800: chat on top of a task, back to the task', same(layoutPanels([task, chat], 800), { mode: 'narrow', visible: ['chat'], paired: false, backTo: 'task' }));
check('390: phone, only the top sheet, back to the chat', same(layoutPanels([chat, task], 390), { mode: 'phone', visible: ['task'], paired: false, backTo: 'chat' }));
check('639 is a phone, 640 is not', layoutPanels([task], 639).mode === 'phone' && layoutPanels([task], 640).mode === 'narrow');
// Only a chat and a record pair: two records, or a form, never sit side by side.
check('1440: a form over a chat shows alone', same(layoutPanels([chat, form], 1440).visible, ['form']) && layoutPanels([chat, form], 1440).backTo === 'chat');
check('1440: two records show only the top', same(layoutPanels([task, { id: 'task2', kind: 'record' }], 1440).visible, ['task2']));
// Three deep: only the top two count.
check('1440: record over chat over form pairs the top two', same(layoutPanels([form, chat, task], 1440).visible, ['chat', 'task']));

// ── Scroll lock ───────────────────────────────────────────────────────

{
  const style = { overflow: 'auto' };
  const lock = createScrollLock(style);
  const panel = lock.lock();
  const dialog = lock.lock();
  check('scroll: locked while anything is open', style.overflow === 'hidden');
  panel();
  check('scroll: closing the panel keeps the page locked under the dialog', style.overflow === 'hidden', style);
  panel();
  check('scroll: a release works only once', style.overflow === 'hidden' && lock.count === 1, { style, count: lock.count });
  dialog();
  check('scroll: the last release restores the page', style.overflow === 'auto', style);
}

// ── Ask button probes ─────────────────────────────────────────────────

{
  const points = fabProbePoints({ left: 100, top: 200, width: 52, height: 52 });
  check('probe: centre and four inset corners', same(points, [[126, 226], [108, 208], [144, 208], [108, 244], [144, 244]]), points);
}

{
  const fab = { left: 314, top: 760, right: 366, bottom: 812 };
  // From 640px it fades only while it hides a real share (40%+) of a control; never on phones.
  check('covers: a small button mostly under it', hidesControl(fab, { left: 330, top: 790, right: 380, bottom: 820 }, 1440));
  check('covers: an icon wholly under it', hidesControl(fab, { left: 330, top: 776, right: 350, bottom: 796 }, 1440));
  check('covers: a card it sits wholly inside does not count', !hidesControl(fab, { left: 16, top: 700, right: 374, bottom: 900 }, 1440));
  check('covers: a card edge just past the button does not count', !hidesControl(fab, { left: 16, top: 700, right: 370, bottom: 900 }, 1440));
  check('covers: a dashboard row ending under it does not count', !hidesControl(fab, { left: 280, top: 770, right: 1400, bottom: 830 }, 1440));
  check('covers: a row it only clips the end of does not count', !hidesControl(fab, { left: 40, top: 780, right: 340, bottom: 820 }, 1440));
  check('covers: a button it only slivers does not count', !hidesControl(fab, { left: 350, top: 780, right: 420, bottom: 812 }, 1440));
  check('covers: never on a phone, even over an icon', !hidesControl(fab, { left: 330, top: 776, right: 350, bottom: 796 }, 390));
}

// ── Task links ────────────────────────────────────────────────────────

const ID = '0b6f1b0e-6c4a-4e57-9d7e-2f6b9a0f5c11';
const PID = '7d0a1c55-1111-4a2b-8c3d-9e8f7a6b5c4d';
check('link: /tasks/<id>', taskIdFromHref(`/tasks/${ID}`) === ID);
check('link: /projects/<pid>/tasks/<id>', taskIdFromHref(`/projects/${PID}/tasks/${ID}`) === ID);
check('link: /projects/<pid>?task=<id>', taskIdFromHref(`/projects/${PID}?task=${ID}`) === ID);
check('link: ?task= among other params', taskIdFromHref(`/projects/${PID}?tab=board&task=${ID}#c`) === ID);
check('link: a project is not a task', taskIdFromHref(`/projects/${PID}`) === null);
check('link: another page is not a task', taskIdFromHref(`/inbox?task=${ID}`) === null);
check('link: a malformed id is not a task', taskIdFromHref('/tasks/not-an-id') === null);

// ── Record request and openLink ───────────────────────────────────────

{
  const pushed: string[] = [];
  setPanelNavigator((href) => pushed.push(href));
  openLink(`/tasks/${ID}`);
  check('openLink: with no peek host it navigates', same(pushed, [`/tasks/${ID}`]), pushed);
  openLink('/inbox');
  check('openLink: any other link navigates', pushed[1] === '/inbox', pushed);
  setPanelNavigator(null);
}

// ── Focus when a panel opens ──────────────────────────────────────────
{
  const node = (name: string, children: unknown[] = []) => ({ name, contains: (n: unknown) => n === node || children.includes(n) });
  const title = node('editable title');
  const panel = node('panel', [title]);
  const outside = node('composer');
  check('focus: a panel opening takes focus itself, not its editable title', panelFocusTarget(panel, outside) === panel);
  check('focus: a panel with focus already inside (its autofocus field) keeps it', panelFocusTarget(panel, title) === null);
}

// ── The Tab trap ──────────────────────────────────────────────────────
{
  const items = ['title', 'menu', 'close', 'comment'];
  check('trap: Tab from the last control wraps to the first', trapTarget(items, 'comment', false, true) === 'title');
  check('trap: Shift+Tab from the first control wraps to the last', trapTarget(items, 'title', true, true) === 'comment');
  check('trap: Shift+Tab from a panel region (where opening put focus) goes to the last', trapTarget(items, 'region', true, true) === 'comment');
  check('trap: Tab from a panel region goes on by itself (its first control)', trapTarget(items, 'region', false, true) === null);
  check('trap: focus outside the panels (the page, body) comes back in', trapTarget(items, 'body', false, false) === 'title' && trapTarget(items, 'body', true, false) === 'comment');
  check('trap: Tab between controls is left to the browser', trapTarget(items, 'menu', false, true) === null && trapTarget(items, 'close', true, true) === null);
  check('trap: nothing to focus, nothing done', trapTarget([], 'body', false, false) === null);
}

if (failures.length) {
  console.error(`panel-stack: ${failures.length} failed, ${passed} passed`);
  for (const f of failures) console.error(`  FAIL ${f}`);
  process.exit(1);
}
console.log(`panel-stack: ${passed} passed`);
