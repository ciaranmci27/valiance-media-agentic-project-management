/**
 * Task links: one model (chat UX spec 2f), without a browser.
 * - A task's address is /tasks/<id> (taskPath), absolute via taskUrl.
 * - The history rule for the task peek (taskUrlStep): the first open pushes,
 *   a task replacing a task replaces, closing steps back only off an entry
 *   this session pushed, else drops the param.
 * - No code outside chat builds /projects/<pid>?task=<id> or
 *   /projects/<pid>/tasks/<id> links any more.
 * - Stored links keep the old form until the SQL link migration ships
 *   (after 2.0.86): the old forms still open the task (taskIdFromHref).
 *
 *   npx tsx --tsconfig tsconfig.mcp-test.json scripts/verify-task-links.ts
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { oldTaskLinkTarget, taskPath, taskUrl } from '../src/lib/task-path';
import { taskUrlStep, withTaskParam } from '../src/lib/use-task-url';
import { taskIdFromHref } from '../src/lib/panels';

let passed = 0;
const failures: string[] = [];
function check(label: string, ok: boolean, detail?: unknown) {
  if (ok) passed++;
  else failures.push(detail === undefined ? label : `${label}: ${JSON.stringify(detail)}`);
}
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

const ROOT = join(__dirname, '..');
const A = '0f4c3a2b-1111-4222-8333-944455556666';
const B = '1a2b3c4d-1111-4222-8333-944455556666';

// ── Paths ─────────────────────────────────────────────────────────────

check('taskPath is /tasks/<id>', taskPath(A) === `/tasks/${A}`);
process.env.NEXT_PUBLIC_APP_URL = 'https://pm.example.com/';
check('taskUrl on the server uses the configured address', taskUrl(A) === `https://pm.example.com/tasks/${A}`, taskUrl(A));
check('a task path is task-shaped for openLink', taskIdFromHref(taskPath(A)) === A);
check('stored links in the old form still name the task (bells and emails until the SQL migration ships)',
  taskIdFromHref(`/projects/${B}?task=${A}`) === A && taskIdFromHref(`/projects/${B}?tab=tasks&task=${A}`) === A && taskIdFromHref(`/projects/${B}/tasks/${A}`) === A);
// Opened cold, an old link lands on the task's own page, never the project page.
const q = (query: string) => new URLSearchParams(query);
check('old link: /projects/<pid>?task=<id> goes to /tasks/<id>', oldTaskLinkTarget(`/projects/${B}`, q(`task=${A}`)) === `/tasks/${A}`);
check('old link: with other params too', oldTaskLinkTarget(`/projects/${B}/`, q(`tab=tasks&task=${A}`)) === `/tasks/${A}`);
check('old link: a project without ?task= stays put', oldTaskLinkTarget(`/projects/${B}`, q('tab=tasks')) === null);
check('old link: only project pages, not other pages with ?task=', oldTaskLinkTarget('/my-tasks', q(`task=${A}`)) === null && oldTaskLinkTarget(`/projects/${B}/initiatives`, q(`task=${A}`)) === null);
check('old link: a task id that is not an id is ignored', oldTaskLinkTarget(`/projects/${B}`, q('task=../../evil')) === null && oldTaskLinkTarget(`/projects/${B}`, q('task=https://x.test')) === null
  && oldTaskLinkTarget(`/projects/${B}`, q('task=deadbeef')) === null && oldTaskLinkTarget(`/projects/${B}`, q('task=--------')) === null);
{
  const proxy = readFileSync(join(ROOT, 'src/proxy.ts'), 'utf8');
  check('old link: the proxy sends page loads on, never the app\'s own RSC requests',
    proxy.includes("if (dest) return dest === 'document';") && proxy.includes("!request.headers.has('next-router-state-tree')") && proxy.includes('oldTaskLinkTarget(request.nextUrl.pathname, request.nextUrl.searchParams)') && /NextResponse\.redirect\(new URL\(target, request\.url\), 307\)/.test(proxy));
}

// ── History ───────────────────────────────────────────────────────────

check('history: nothing changed, nothing to do', same(taskUrlStep(A, A, true), { kind: 'none' }) && same(taskUrlStep(null, null, false), { kind: 'none' }));
check('history: the first task opened pushes', same(taskUrlStep(null, A, false), { kind: 'push', taskId: A }));
check('history: a task replacing a task replaces', same(taskUrlStep(A, B, true), { kind: 'replace', taskId: B }) && same(taskUrlStep(A, B, false), { kind: 'replace', taskId: B }));
check('history: closing what this session pushed goes back', same(taskUrlStep(A, null, true), { kind: 'back' }));
check('history: closing a cold-loaded ?task= drops the param, no back', same(taskUrlStep(A, null, false), { kind: 'clear' }));
check('url: ?task= set beside other params', withTaskParam('/ai/chat?agent=x#end', A) === `/ai/chat?agent=x&task=${A}#end`, withTaskParam('/ai/chat?agent=x#end', A));
check('url: ?task= dropped, others kept', withTaskParam(`/projects/p?tab=tasks&task=${A}`, null) === '/projects/p?tab=tasks');
check('url: replacing keeps one ?task=', withTaskParam(`/dashboard?task=${A}`, B) === `/dashboard?task=${B}`);

// ── No old-style task links built outside chat ─────────────────────────

const OLD_LINK = /\/projects\/\$\{[^}]+\}(?:\?task=|\/tasks\/\$\{)|'\?task='|\/projects\/'\s*\|\|[^;\n]*\?task=/;
function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) walk(path, out);
    else if (/\.(ts|tsx)$/.test(name)) out.push(path);
  }
  return out;
}
// Chat builds its own links (its tests cover them); panels.ts only recognises the old forms.
const exempt = (file: string) => file.startsWith('src/components/chat/') || file.startsWith('src/lib/chat/') || file === 'src/lib/panels.ts';
const offenders = walk(join(ROOT, 'src'))
  .map((path) => relative(ROOT, path))
  .filter((file) => !exempt(file))
  .flatMap((file) => readFileSync(join(ROOT, file), 'utf8').split('\n')
    .map((line, i) => (OLD_LINK.test(line) && !line.includes('/api/') ? `${file}:${i + 1}` : null))
    .filter((hit): hit is string => !!hit));
check('src: no task link builds /projects/<pid>?task= or /projects/<pid>/tasks/<id>', offenders.length === 0, offenders);

if (failures.length) {
  console.error(`task-links: ${failures.length} failed, ${passed} passed`);
  for (const f of failures) console.error(`  FAIL ${f}`);
  process.exit(1);
}
console.log(`task-links: ${passed} passed`);
