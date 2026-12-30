import assert from 'node:assert/strict';
import type { Page } from 'playwright-core';
import { emptyExperience } from '../../../src/lib/project-experience';

export async function exerciseProjectTasks(page: Page, screenshot: (name: string) => Promise<void>, handoffOnly = false) {
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  await page.route('**/api/workspace/projects/sample/initiatives**', route => route.fulfill({ json: { data: {
    initiatives: [{ id: 'design', name: 'Design', sort_order: 1, status: 'active', project_id: 'sample' }],
  } } }));
  await page.route('**/api/workspace/project-experience**', route => route.fulfill({ json: { data: emptyExperience() } }));
  const menu = page.getByRole('menu');
  const item = (name: string) => menu.getByRole('menuitemcheckbox', { name, exact: true });
  const filter = button('Filter, 1 active');
  const search = page.getByRole('searchbox', { name: 'Search tasks' });
  const tasks = page.locator('main');
  await page.route('**/rest/v1/*activities?**', route => route.fulfill({ json: [] }));
  await page.route('**/api/workspace/schedules**', route => route.fulfill({ json: { data: { schedules: [], total: 0 } } }));
  await page.route('**/api/workspace/app-chat/unread', route => route.fulfill({ json: { data: {
    unread: 0, working: [], agents: [], available: true,
  } } }));
  await page.route('**/api/workspace/tasks/*/files**', route => route.fulfill({ json: { data: [] } }));
  await page.route('**/api/workspace/questions**', route => route.fulfill({ json: { data: [] } }));
  await page.route('**/api/workspace/tasks/*/source**', route => route.fulfill({ json: { data: null } }));
  await page.route('**/api/workspace/app-chat/conversations', route => route.fulfill({ json: { data: { chats: [
    { agent: { id: 'builder', name: 'Builder', kind: 'company', state: 'ready', avatar: null, role: 'Developer' },
      unread: 0, last_message: null, read_at: null },
  ] } } }));
  await page.route('**/api/workspace/app-chat/settings', route => route.fulfill({ json: { data: { away_forward: false, away_channel: null } } }));
  await checkHandoff(page, screenshot);
  if (handoffOnly) return;
  await page.goto('/project-tasks?unavailable');
  await button('Filter, 3 active').click();
  for (const name of ['Unavailable member', 'Unavailable section', 'old tag']) {
    const option = page.getByRole('dialog', { name: 'Filters' }).getByRole('button', { name, exact: true });
    await option.waitFor({ timeout: 3000 });
    assert.equal(await option.getAttribute('aria-pressed'), 'true');
    await option.click();
  }
  await button('Filter').waitFor();
  await page.goto('/project-tasks?saved&news');
  await button('Reset view').waitFor();
  await button('Show only these').waitFor();
  await filter.waitFor();
  assert.equal(await button('List by section').count(), 1, 'Single layout and grouping control');
  assert.equal(await button('Mine').count(), 0);
  assert.equal(await button('Clear filters').count(), 0);
  const notice = page.getByRole('group', { name: 'Current saved view' });
  assert(await notice.evaluate(el => el.nextElementSibling?.nextElementSibling?.getAttribute('role') === 'status'));
  await screenshot('project-combined');
  await button('Show only these').click();
  await button('Filter, 2 active').waitFor();
  await button('Show every task').click();
  await button('Mark all read').click();
  await button('Show only these').waitFor({ state: 'detached' });
  await screenshot('project-saved');
  await button('Reset view').click();
  await button('Filter').waitFor();
  await search.fill('release');
  await tasks.getByText('Check the release', { exact: true }).and(page.locator(':visible')).first().waitFor();
  await search.fill('');
  await button('List by section').click();
  await item('By section').waitFor();
  assert.equal(await menu.getByText('Section progress').count(), 0, 'The list by section shows progress itself');
  await screenshot('project-menu');
  await item('By status').click();
  assert.equal(await item('By status').getAttribute('aria-checked'), 'true');
  await item('By section').click();
  await item('Show completed (1)').click();
  await page.keyboard.press('Escape');
  assert(await button('List by section').evaluate(el => el === document.activeElement));
  await tasks.getByText('Confirm the launch date', { exact: true }).and(page.locator(':visible')).first().waitFor();
  await screenshot('project-list');
  const initial = page.viewportSize()!;
  await page.setViewportSize({ width: initial.width, height: 350 });
  await button('List by section').click();
  await page.keyboard.press('End');
  await page.waitForFunction(() => document.activeElement?.textContent?.includes('New section'));
  const bottom = await menu.evaluate(el => el.getBoundingClientRect().bottom);
  assert(bottom <= 350, 'All menu actions fit short screens, with scrolling when needed');
  await page.keyboard.press('Escape');
  await page.setViewportSize(initial);
  await button('List by section').click();
  await item('Calendar').click();
  await item('Timeline').click();
  await item('Board').click();
  await page.keyboard.press('Escape');
  await button('Board').waitFor();
  const toggleTray = page.getByRole('button', { name: /^Subtasks/ }).first();
  if (await toggleTray.getAttribute('aria-expanded') === 'false') await toggleTray.click();
  const tray = page.getByLabel('Subtasks of Refresh the home page');
  await tray.waitFor();
  const quickDate = (title: string) => page.getByRole('combobox', { name: title + ', Add due date' });
  const picker = page.getByRole('dialog', { name: 'Date picker' });
  const compact = async (board: boolean) => {
    const more = (title: string) => button('More actions for ' + title);
    await more('Check copy').waitFor();
    const row = more('Check copy').locator('xpath=ancestor::*[@aria-busy][1]');
    assert((await row.boundingBox())!.height <= 44, 'Short subtask fits one row');
    assert(await row.evaluate(node => node.scrollWidth <= node.clientWidth + 1));
    const boardDate = async (title: string, action = 'Add due date') => {
      await more(title).click();
      await menu.getByText(action, { exact: true }).click();
    };
    if (board) {
      assert.equal(await quickDate('Check copy').count(), 0, 'No calendar column competing with board titles');
      const overdue = tray.getByRole('img', { name: 'Overdue' });
      assert(await overdue.isVisible(), 'Overdue dates have a visible cue in addition to color');
      const overdueDate = overdue.locator('xpath=ancestor::button[1]').getByText('Due', { exact: true }).locator('..');
      assert((await overdueDate.boundingBox())!.height < 24, 'Overdue date fits on one line');
      await boardDate('Check copy');
      await page.keyboard.press('Escape');
      await picker.waitFor({ state: 'detached' });
      assert(await more('Check copy').evaluate(el => el === document.activeElement));
      await boardDate('Check copy');
    } else await quickDate('Check copy').click();
    await picker.getByText('Today', { exact: true }).click();
    if (board) {
      await row.getByText('Due', { exact: true }).waitFor({ state: 'attached' });
      await boardDate('Check copy', 'Change due date');
    } else await page.getByRole('combobox', { name: /^Check copy, Due / }).click();
    await picker.getByText('Clear date').click();
    if (board) {
      await row.getByText('Due', { exact: true }).waitFor({ state: 'detached' });
      await boardDate('Prepare final artwork');
    } else {
      await quickDate('Check copy').waitFor();
      await quickDate('Prepare final artwork').click();
    }
    const first = picker.getByRole('grid').locator('button:enabled').first();
    assert.match(await first.getAttribute('aria-label') ?? '', /2098/);
    await first.click();
    if (board) {
      const assigned = tray.getByText('Start and due', { exact: true }).locator('..');
      await assigned.waitFor();
      assert((await assigned.boundingBox())!.height < 24, 'A date with a year fits beneath the Board title');
    } else await page.getByRole('combobox', { name: /^Prepare final artwork, Start and due/ }).waitFor();
    await page.mouse.move(1, 1);
  };
  await compact(true);
  await screenshot('subtasks-board');
  await page.goto('/project-tasks?panel=0');
  await compact(false);
  await screenshot('subtasks-panel');
  await page.goto('/project-tasks?mine');
  await filter.click();
  const dialog = page.getByRole('dialog', { name: 'Filters' });
  assert.equal(await dialog.getByText('Me', { exact: true }).locator('..').getAttribute('aria-pressed'), 'true');
  await button('Clear all').click();
  await button('Filter').waitFor();
  await page.goto('/project-tasks?member');
  await button('List by section').click();
  assert.equal(await menu.getByText('New section').count(), 0);
  await page.keyboard.press('Escape');
  assert.equal(await button('Templates').count(), 0);
  assert.equal(await button('Add task').count(), 0);
  await page.goto('/project-tasks?section');
  await button('List').click();
  assert.equal(await menu.getByRole('menuitemcheckbox').count(), 4);
  assert.equal(await menu.getByRole('menuitem').count(), 0);
  await item('Board').click();
  await page.keyboard.press('Escape');
  await button('Board').waitFor();
}

async function checkHandoff(page: Page, screenshot: (name: string) => Promise<void>) {
  const id = '0044b36b-597f-474c-81fe-50d502b22590';
  await page.goto('/project-tasks?handoff&task=' + id);
  await page.locator('main').evaluate(el => el.classList.add('app-main'));
  const slot = page.locator('[data-panel-slot="record"]');
  const dock = page.locator('[data-ask-dock]');
  await slot.getByRole('button', { name: 'Task actions' }).click();
  const before = (await slot.boundingBox())!;
  await page.getByRole('menuitem', { name: 'Ask AI', exact: true }).click();
  if (page.viewportSize()!.width < 1280) {
    await page.locator('[data-panel-slot="chat"]').waitFor();
    assert.equal(await dock.count(), 0);
    assert.equal(new URL(page.url()).searchParams.get('task'), id);
    await screenshot('ask-overlay');
  } else {
    await page.waitForFunction(id => document.body.dataset.destination === '/tasks/' + id, id);
    assert.equal(await dock.count(), 0, 'Chat does not squeeze the peek while navigation is pending');
    assert.equal((await slot.boundingBox())!.x, before.x, 'Task stays in place');
    await page.evaluate(() => window.dispatchEvent(new Event('fixture-release-route')));
    await dock.waitFor();
    await page.getByRole('button', { name: 'Back to Design' }).waitFor();
    assert.equal(new URL(page.url()).pathname, '/tasks/' + id);
    assert.equal(await slot.count(), 0);
    await dock.getByText('Builder', { exact: true }).waitFor();
    await page.waitForFunction(() => {
      const content = document.querySelector('main > .min-h-screen');
      const chat = document.querySelector('[data-ask-dock]');
      return content && chat && content.getBoundingClientRect().right <= chat.getBoundingClientRect().left + 1;
    });
    const copy = page.getByRole('button', { name: 'More actions for Check copy', exact: true });
    const fits = () => copy.evaluate(el => {
      const line = el.closest('li')!;
      return line.clientWidth >= 250 && line.scrollWidth <= line.clientWidth + 1;
    });
    assert(await fits(), 'Subtasks get enough room beside a docked chat');
    await screenshot('ask-docked');
    const handle = dock.getByRole('separator', { name: 'Resize the chat' });
    await handle.press('End');
    await page.waitForFunction(() => document.documentElement.style.getPropertyValue('--ask-dock') === '640px');
    assert(await fits(), 'Widening chat stacks task cards before they overflow');
    await handle.press('Home');
    await page.waitForFunction(() => document.documentElement.style.getPropertyValue('--ask-dock') === '360px');
    assert(await fits());
  }
  await page.evaluate(() => localStorage.removeItem('pm.ask.dock'));
}
