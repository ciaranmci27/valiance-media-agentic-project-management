import { chatReply } from './chat-reply';
import { mobileEdges } from './mobile-edges';
import { chatScroll } from './chat-scroll';
import type { Page } from 'playwright-core';
import type { Scenario } from './run';
import { check, dataOf, equal, hire, makeProject, OWNER_SETUP_SCOPES, personalKey, retireAgent, step, tag, waitFor, type Ctx } from './harness';
import { findBrowser, gotoReady, launch, signInPage, skippedLine, type BrowserFound } from './browser';

/**
 * The screens people use, in a real browser (the system Chrome through
 * playwright-core), as the seeded Owner: sign in, answer a question in
 * My Tasks, hire a company agent step by step, edit an agent's
 * Access, move a task to Trash and Undo, and keep Tab inside an open task
 * panel (the page behind inert). Each flow is checked in the
 * database afterwards, not only on screen. With no browser on the machine
 * it prints "skipped: no browser" and passes (browser.ts).
 */
export async function runBrowserFlows(ctx: Ctx, found: BrowserFound = findBrowser()): Promise<'skipped' | 'ran'> {
  if (found.path === null) {
    step(skippedLine(found));
    return 'skipped';
  }
  const session = await launch(found.path, ctx.baseUrl);
  try {
    const { page } = session;
    await signInPage(page, ctx.env.LOCAL_OWNER_EMAIL, ctx.env.LOCAL_OWNER_PASSWORD);
    check(!new URL(page.url()).pathname.startsWith('/login'), 'Signing in through the login page left the login page', page.url());
    step(`Browser (${found.source}): the Owner signed in through the login page`);

    await gotoReady(page, '/dashboard');
    await ownerOnboarding(ctx, page);
    await mobileEdges(page);
    await answerInMyTasks(ctx, page);
    await hireStepByStep(ctx, page);
    await editAccess(ctx, page);
    await trashAndUndo(ctx, page);
    await panelKeepsFocus(ctx, page);
    await chatScroll(page);
    await chatReply(page);
  } finally {
    await session.close();
  }
  return 'ran';
}

/** Preview never saves. AI setup is available without a goal selection. */
async function ownerOnboarding(ctx: Ctx, page: Page) {
  const { owner, requester } = ctx.people;
  const state = dataOf(await owner.get('/api/workspace/modules'), 200, 'Owner reads the workspace setup state');
  if (!state.setupCompleted) {
    step('Owner preview skipped because first-run setup is incomplete');
    return;
  }
  equal((await requester.get('/api/workspace/modules')).status, 403, 'A member cannot read Owner setup settings');
  await gotoReady(page, '/welcome?preview=1');
  const close = page.getByRole('button', { name: 'Close preview' });
  await close.waitFor();
  const steps = ['Create your account', 'Make it yours', 'How will you use it?',
    ...(state.modules.includes('billing') ? ['Who invoices are from'] : []),
    'Email', 'Invite your team', 'Add your first projects'];
  for (const name of steps) {
    const heading = page.getByRole('heading', { name, level: 1, exact: true });
    // The shared step footer submits the active form by ID.
    const formId = await page.locator('form').filter({ has: heading }).getAttribute('id');
    check(formId, `The ${name} step has a form for its footer`);
    await page.locator(`button[type="submit"][form="${formId}"]`).click();
  }
  const agents = state.modules.includes('agents');
  const goals = page.getByRole('group', { name: 'What would you like to set up?' });
  await page.getByRole('heading', { name: "Review setup", exact: true }).waitFor();
  equal(await goals.count(), 0, 'Welcome needs no AI goal');
  equal(await page.getByRole('button', { name: 'Finish and open AI setup' }).count(), 0, 'Preview cannot complete setup');
  await close.click();
  await page.waitForURL(url => url.pathname === '/settings/workspace');
  if (agents) {
    await gotoReady(page, '/ai?tab=setup');
    const panel = page.locator('#ai-server').getByRole('heading', { name: 'AI server', exact: true });
    await panel.waitFor();
    equal(await goals.count(), 0, 'Company setup is available without a saved goal');
    // Connecting the server is full screen. It opens where things stand and leads back.
    await gotoReady(page, '/setup/ai');
    await page.getByRole('heading', { level: 1 }).waitFor();
    equal(await goals.count(), 0, 'The full-screen AI setup needs no saved goal either');
    await page.getByRole('button', { name: /^(Finish later|Close)$/ }).click();
    await page.waitForURL(url => url.pathname === '/ai' && url.searchParams.get('tab') === 'setup');
    await panel.waitFor();
    await gotoReady(page, '/dashboard');
    await gotoReady(page, '/ai?tab=setup');
    await panel.waitFor();
  }
  await gotoReady(page, '/dashboard');
  step(agents ? 'Owner opened Setup directly after the welcome preview' : 'Welcome omitted AI while Agents was off');
}

/** A routine question goes to review. The same question must never badge the agent roster or the urgent list. */
async function answerInMyTasks(ctx: Ctx, page: Page): Promise<void> {
  const asker = await hire(ctx, { name: `E2E Asker ${tag}`, scopes: ['questions.ask', 'tasks.read'] });
  const text = `Ship the spring landing page today? ${tag}`;
  const asked = dataOf(await asker.key.post('/api/v1/questions', { question: text, asked_to: ctx.people.owner.memberId, choices: ['Ship it', 'Not yet'] }), 201, 'the agent asks the Owner');
  ctx.cleanup.add(`cancel question ${asked.id}`, () => ctx.db.query(`UPDATE pm.questions SET status = 'cancelled', cancelled_at = now() WHERE id = $1 AND status = 'open'`, [asked.id]));
  await gotoReady(page, '/ai');
  const nav = page.getByRole('tablist', { name: 'AI', exact: true });
  await nav.getByRole('tab', { name: 'Agents', exact: true }).waitFor();
  await page.getByText('Company agents', { exact: true }).first().waitFor();
  equal(await nav.getByRole('tab', { name: /Company AI|Your assistant|Needs you/ }).count(), 0, 'one unified Agents home');
  equal(await page.getByText(text, { exact: true }).count(), 0, 'no duplicate question on the agent roster');
  await nav.getByRole('tab', { name: 'Suggestions', exact: true }).click();
  await page.getByRole('region', { name: /^Suggestions/ }).getByRole('button', { name: /^Filter/ }).click();
  const pending = page.getByRole('dialog', { name: 'Filters' }).getByRole('button', { name: 'Pending', exact: true });
  equal(await pending.getAttribute('aria-pressed'), 'true', 'Suggestions starts on pending items');
  await page.keyboard.press('Escape');
  await nav.getByRole('tab', { name: 'Activity', exact: true }).click();
  await page.waitForURL(url => url.searchParams.get('tab') === 'activity');
  await page.getByRole('region', { name: 'Recent decisions' }).waitFor();
  await gotoReady(page, '/ai?tab=company&view=needs');
  await page.waitForURL(url => url.pathname === '/my-tasks');
  const reviews = page.locator('#ready-for-review');
  await reviews.waitFor({ state: 'visible', timeout: 30_000 });
  const row = reviews.getByRole('listitem').filter({ hasText: text });
  const more = reviews.getByRole('button', { name: /^Show \d+ more of \d+$/ });
  for (let remaining = 20; remaining > 0 && !(await row.count()) && await more.isVisible(); remaining--) await more.click();
  await row.waitFor({ state: 'visible', timeout: 30_000 });
  equal(await page.locator('#needs-you').getByText(text, { exact: true }).count(), 0, 'routine questions do not count as blockers');
  const expand = row.getByRole('button', { name: 'Read and answer' });
  const expanded = await expand.isVisible();
  if (expanded) await expand.click();
  await row.getByRole('button', { name: 'Ship it', exact: true }).click();
  if (expanded) await row.getByRole('button', { name: 'Answer', exact: true }).click();
  const answered = await waitFor('the answer is stored', async () => {
    const found = (await ctx.db.query(`SELECT status, answer_choice, answered_by FROM pm.questions WHERE id = $1`, [asked.id])).rows[0];
    return found?.status === 'answered' ? found : null;
  });
  equal(answered.answer_choice, 'Ship it', 'answer chosen in My Tasks');
  equal(answered.answered_by, ctx.people.owner.memberId, 'answered by the Owner');
  await row.waitFor({ state: 'detached' });
  step('Browser: one agent roster, legacy link to My Tasks, routine question cleared from Ready for review');
}

/** Create a company agent from scratch in the New agent wizard. */
async function hireStepByStep(ctx: Ctx, page: Page): Promise<void> {
  const name = `E2E Browser Agent ${tag}`;
  const next = (label = 'Next') => page.getByRole('button', { name: label, exact: true }).click();
  await gotoReady(page, '/ai/agents/new');
  await page.getByRole('heading', { name: 'New agent', exact: true }).waitFor();
  await page.getByRole('radio', { name: /Start blank/ }).click();
  await next();
  await page.getByLabel('Name', { exact: false }).first().fill(name);
  await next(); // Who is it?
  await next(); // Who does it work for?
  await next(); // Who can use it?
  await page.getByRole('button', { name: /^(Next|Skip for now)$/ }).click(); // Where does it work?
  // What may it do? A blank start has no powers, and the step asks for at least one.
  await page.getByRole('checkbox', { name: 'Projects: View', exact: true }).first().check({ force: true }); // the styled box hides the real input
  await page.getByRole('button', { name: 'Review', exact: true }).last().click();
  await page.getByRole('heading', { name: `Create ${name}?`, exact: true }).waitFor();
  await next('Create agent');
  const agent = await waitFor('the new agent', async () =>
    (await ctx.db.query(`SELECT id, role, status FROM pm.team_members WHERE name = $1`, [name])).rows[0] ?? null, 30_000);
  ctx.cleanup.add(`retire agent ${agent.id}`, () => retireAgent(ctx.db, agent.id));
  equal(agent.role, 'agent', 'created member is an agent');
  await page.getByRole('button', { name: /^(I saved the key|Next)$/ }).click();
  await page.getByRole('heading', { name: 'Agent created', exact: true }).waitFor();
  step(`Browser: the Owner created ${name} step by step, and it is an agent in the team`);
}

/** Switch on manager approval and verify the saved setting. */
async function editAccess(ctx: Ctx, page: Page): Promise<void> {
  const agent = await hire(ctx, { name: `E2E Access ${tag}`, scopes: ['tasks.read'] });
  await gotoReady(page, `/ai/agents/${agent.agent.id}?tab=people`);
  const toggle = page.getByRole('switch', { name: 'Managers approve work from others', exact: true });
  await toggle.waitFor({ state: 'visible' });
  check((await toggle.getAttribute('aria-checked')) === 'false', 'Manager approval starts off');
  await toggle.click();
  const saved = await waitFor('Manager approval is saved', async () => {
    const row = (await ctx.db.query(`SELECT ask_first FROM pm.team_members WHERE id = $1`, [agent.agent.id])).rows[0];
    return row?.ask_first === true ? row : null;
  });
  check(saved.ask_first === true, 'Manager approval is on in the database');
  step('Browser: the Owner turned on manager approval in Connections and the change saved at once');
}

/** Open a saved task link, move the task to Trash, then Undo from the toast. */
async function trashAndUndo(ctx: Ctx, page: Page): Promise<void> {
  const ownerKey = (await personalKey(ctx, ctx.people.owner, OWNER_SETUP_SCOPES, 'browser setup')).caller;
  const project = await makeProject(ctx, ownerKey, 'Browser trash', [ctx.people.owner.memberId]);
  const task = dataOf(await ownerKey.post('/api/v1/tasks', { project_id: project.id, title: `E2E Trash me ${tag}`, assignee_ids: [ctx.people.owner.memberId] }), 201, 'a task to trash');
  await gotoReady(page, `/projects/${project.id}?task=${task.id}`);
  await page.getByRole('button', { name: 'Task actions' }).first().click();
  await page.getByRole('menuitem', { name: 'Move to Trash' }).click();
  await waitFor('the task is in Trash', async () =>
    (await ctx.db.query(`SELECT 1 FROM pm.tasks WHERE id = $1 AND deleted_at IS NOT NULL`, [task.id])).rows[0] ?? null);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await waitFor('the task is back', async () =>
    (await ctx.db.query(`SELECT 1 FROM pm.tasks WHERE id = $1 AND deleted_at IS NULL`, [task.id])).rows[0] ?? null);
  step('Browser: the Owner moved a task to Trash from its page and brought it back with Undo');
}

/**
 * With a task panel open, Tab and Shift+Tab stay in the panels, wrapping at
 * either end, and the page behind is inert. Returns what went wrong (empty
 * when all is well), so it can run against any signed-in page.
 */
export async function panelFocusProblems(page: Page): Promise<string[]> {
  const problems: string[] = [];
  const panel = page.locator('[data-panel-root] [data-panel-slot="record"]');
  await panel.waitFor({ state: 'visible', timeout: 30_000 });
  await page.waitForTimeout(500);
  const inPanels = () => page.evaluate(() => !!document.activeElement?.closest('[data-panel-root]'));
  await page.keyboard.press('Shift+Tab');
  if (!(await inPanels())) problems.push('Shift+Tab from the panel just opened left the panels');
  await page.keyboard.press('Shift+Tab');
  if (!(await inPanels())) problems.push('a second Shift+Tab left the panels');
  // From the last control, Tab wraps to the first.
  await page.evaluate(() => {
    const items = [...document.querySelectorAll<HTMLElement>('[data-panel-root] a[href], [data-panel-root] button:not([disabled]), [data-panel-root] input:not([disabled]), [data-panel-root] textarea:not([disabled]), [data-panel-root] [tabindex]:not([tabindex="-1"])')]
      .filter((el) => !el.closest('[inert]') && el.getClientRects().length > 0);
    items[items.length - 1]?.focus();
  });
  await page.keyboard.press('Tab');
  if (!(await inPanels())) problems.push('Tab from the last control left the panels');
  const behind = await page.evaluate(() => { const main = document.querySelector('main'); return !!main && !!main.closest('[inert]'); });
  if (!behind) problems.push('the page behind an open panel is not inert');
  return problems;
}

/** Open a task's panel and walk Tab and Shift+Tab around it. */
async function panelKeepsFocus(ctx: Ctx, page: Page): Promise<void> {
  const ownerKey = (await personalKey(ctx, ctx.people.owner, OWNER_SETUP_SCOPES, 'browser focus')).caller;
  const project = await makeProject(ctx, ownerKey, 'Browser focus', [ctx.people.owner.memberId]);
  const title = `E2E Focus ${tag}`;
  const task = dataOf(await ownerKey.post('/api/v1/tasks', { project_id: project.id, title, assignee_ids: [ctx.people.owner.memberId] }), 201, 'a task to open');
  // A cold task link opens the full task page. Open the panel in the project.
  await gotoReady(page, `/projects/${project.id}?tab=tasks&layout=list`);
  await page.getByRole('button', { name: title, exact: true }).click();
  await page.waitForURL(url => url.searchParams.get('task') === task.id);
  const problems = await panelFocusProblems(page);
  check(problems.length === 0, 'Tab stays inside an open task panel and the page behind is inert', problems);
  step('Browser: Tab and Shift+Tab stay inside an open task panel; the page behind is inert');
}

const scenario: Scenario = {
  name: 'Browser: sign in, My Tasks, create an agent step by step, Access, Trash and Undo',
  run: async (ctx) => { await runBrowserFlows(ctx); },
};

export default scenario;
