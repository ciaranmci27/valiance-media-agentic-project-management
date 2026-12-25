import { exerciseAssistantViews } from './assistant-views';
import assert from 'node:assert/strict';
import type { Page, Route } from 'playwright-core';
import { DEMO_ASSISTANT_SETUPS, DEMO_CHAT_CONNECTIONS, demoAiServerView } from '../../../src/lib/assistant-demo';
import { DEMO_AI_BUDGETS } from '../../../src/lib/ai-budgets-demo';

/** Read failures must not look like an empty workspace or a closed invitation. */
export async function exerciseSetupRecovery(page: Page) {
  const jumps = await exerciseAssistantViews(page);
  let chats = 0;
  let invitations = 0;
  let searches = 0;
  let moved = false;
  let assignments = 0;
  let features = 0;
  let releaseSettings!: () => void;
  let releaseAssignments!: () => void;
  let releaseFeatures!: () => void;
  const settings = new Promise<void>(resolve => { releaseSettings = resolve; });
  const recipients = new Promise<void>(resolve => { releaseAssignments = resolve; });
  const access = new Promise<void>(resolve => { releaseFeatures = resolve; });
  let writes = 0;
  let release!: () => void;
  const saving = new Promise<void>(resolve => { release = resolve; });
  const entry = { id: 'visible', content: 'First page', section: 'overview', updated_at: new Date().toISOString() };
  const api = '**/api/workspace/**';
  const respond = async (route: Route) => {
    const req = route.request();
    const { pathname, searchParams } = new URL(req.url());
    const ok = (data: unknown) => route.fulfill({ json: { success: true, data } });
    const fail = () => route.fulfill({ status: 400, json: { success: false, error: 'Fixture offline' } });
    switch (pathname.slice('/api/workspace/'.length)) {
      case 'ai-server':
        await settings;
        return ok(demoAiServerView());
      case 'assistants/settings':
        await settings;
        return route.fallback();
      case 'assistants/setups':
        await recipients;
        return ++assignments === 1 ? fail() : ok({ setups: DEMO_ASSISTANT_SETUPS });
      case 'groups': return ok({ groups: [] });
      case 'assistant/access':
        await access;
        return ++features === 1 ? ok({ agent_id: 'other', options: [] }) : route.fallback();
      case 'chat-connections':
        if (++chats === 1) return fail();
        return ok({ connections: chats === 2 ? [DEMO_CHAT_CONNECTIONS[0], DEMO_CHAT_CONNECTIONS[3]] : [] });
      case 'ai-server/handoff':
        if (!searchParams.has('id')) return route.fallback();
        if (++invitations === 1) return fail();
        return ok(invitations === 2 ? { state: 'pending', expires_at: new Date(Date.now() + 3600000).toISOString() } : { state: 'revoked' });
      case 'context/workspace/visible':
        if (req.method() !== 'PATCH' || req.postDataJSON().section !== 'rules') return fail();
        moved = true;
        return ok({});
      case 'context/workspace':
        return ok({ can_edit: true, sections: moved
          ? [{ key: 'rules', label: 'Rules and constraints', total: 1, entries: [{ ...entry, section: 'rules' }] }]
          : [{ key: 'overview', label: 'Overview', total: 1, entries: [entry] }] });
      case 'context/workspace/search':
        if (++searches === 1 || searchParams.get('q') === 'first') return fail();
        return ok({ entries: searchParams.get('q') === 'manual' ? [{ ...entry, id: 'later', content: 'Staff manual' }] : [] });
      case 'ai-budgets/usage': return ok({ rows: [], migration_pending: false });
      case 'ai-budgets':
        if (req.method() === 'GET') return ok(DEMO_AI_BUDGETS);
        writes++;
        await saving;
        return writes === 1 ? fail() : ok({ ...DEMO_AI_BUDGETS.roles[0], monthly_usd: 75 });
      default: return route.fallback();
    }
  };
  const retry = page.getByRole('button', { name: 'Try again', exact: true });
  await page.route(api, respond);
  try {
    await page.goto('/ai?tab=setup');
    const apps = page.locator('#chat-connections');
    const grid = apps.getByRole('list', { name: 'Chat apps to connect' });
    await apps.getByRole('alert').waitFor();
    const loading = (name: string) => page.getByRole('status', { name, exact: true });
    await loading('Loading assistant settings').waitFor();
    const server = page.locator('#ai-server');
    await loading('Checking the AI server').waitFor();
    assert.equal(await server.getByText('Not connected yet').count(), 0, 'An unread server is not a missing one');
    assert.equal(await server.getByRole('link', { name: 'Set up your AI' }).count(), 0);
    releaseSettings();
    await loading('Checking existing assignments').waitFor();
    await server.getByRole('link', { name: 'Manage', exact: true }).waitFor();
    const setups = page.locator('#assistant-setups');
    const review = setups.getByRole('button', { name: 'Preview recipients' });
    // Until the rules are known, none can be added twice or handed out.
    const undecided = async () => {
      assert(await setups.getByRole('combobox', { name: 'Add a role or group' }).isDisabled());
      assert.equal(await review.count(), 0);
    };
    await undecided();
    releaseAssignments();
    const again = setups.getByRole('button', { name: 'Try again' });
    await again.waitFor();
    await undecided();
    await again.click();
    await review.waitFor();
    assert.equal(assignments, 2);
    assert.equal(await grid.count(), 0);
    assert.equal(await apps.getByText('Add chat app').count(), 0);
    await apps.getByRole('button', { name: 'Try again' }).click();
    await apps.getByText('Off', { exact: true }).waitFor();
    assert.equal(await apps.getByText('Acme Studio', { exact: false }).count(), 2);
    assert.equal(await grid.count(), 0);
    await page.reload();
    await grid.waitFor();

    await page.goto('/ai?tab=assistant&view=settings');
    await loading('Loading additional features').waitFor();
    await page.getByRole('button', { name: 'Edit schedule' }).waitFor();
    releaseFeatures();
    await retry.click();
    await page.getByRole('button', { name: 'Request access' }).waitFor();
    assert.equal(features, 2);

    await page.goto('/ai?directory&tab=knowledge');
    const search = page.getByRole('searchbox', { name: 'Search company knowledge' });
    await search.fill('manual');
    await retry.waitFor();
    assert.equal(await page.getByText('0 matches').count(), 0);
    await retry.click();
    await page.getByText('Staff manual', { exact: true }).waitFor();
    assert.equal(await search.inputValue(), 'manual');
    await search.fill('missing');
    await page.getByRole('button', { name: 'Clear filters' }).click();
    assert.equal(await search.inputValue(), '');
    assert(await search.evaluate(input => document.activeElement === input));

    // A section can contain both a new entry and an edit. Closing one must not lose the other.
    const edit = async () => {
      await page.getByRole('button', { name: 'Entry actions' }).click();
      await page.getByRole('menuitem', { name: 'Edit', exact: true }).click();
      await page.getByRole('textbox', { name: 'Entry', exact: true }).fill('Unfinished draft');
      assert(await search.isDisabled());
    };
    await edit();
    const overview = page.locator('#brief-overview');
    await overview.getByRole('button', { name: 'Add', exact: true }).click();
    await overview.getByRole('textbox', { name: 'New entry' }).fill('Another draft');
    await overview.getByRole('button', { name: 'Cancel' }).first().click();
    assert(await search.isDisabled());
    assert.equal(await overview.getByRole('textbox', { name: 'Entry', exact: true }).inputValue(), 'Unfinished draft');
    await overview.getByRole('button', { name: 'Cancel' }).click();
    await search.fill('manual');
    await page.getByText('Staff manual', { exact: true }).waitFor();
    await edit();
    await page.getByRole('button', { name: 'Cancel' }).click();
    assert(await search.isEnabled());

    // A failed search can still show local matches. Retrying also replaces that list.
    await search.fill('first');
    await retry.waitFor();
    await edit();
    assert.equal(await retry.count(), 0);
    await page.getByRole('button', { name: 'Cancel' }).click();
    await retry.waitFor();

    // Moving the only saved entry must not unmount this section's Add form.
    await search.fill('');
    await overview.getByRole('button', { name: 'Add', exact: true }).click();
    const draft = overview.getByRole('textbox', { name: 'New entry' });
    await draft.fill('Keep this while moving');
    await overview.getByRole('button', { name: 'Entry actions' }).click();
    await page.getByRole('menuitem', { name: 'Move to Rules and constraints' }).click();
    await page.locator('#brief-rules').getByText('First page', { exact: true }).waitFor();
    assert.equal(await draft.count(), 1, 'Moving the last entry keeps the Add form open');
    assert.equal(await draft.inputValue(), 'Keep this while moving');
    assert(await search.isDisabled());
    await overview.getByRole('button', { name: 'Cancel' }).click();
    await overview.waitFor({ state: 'detached' });
    assert(await search.isEnabled());

    await page.goto('/ai/server-preparation?member&id=invitation');
    await retry.click();
    const checklist = page.getByText('Prepare the computer', { exact: true });
    await checklist.waitFor();
    await page.reload();
    await page.getByText('Invitation unavailable', { exact: true }).waitFor();
    assert.equal(await checklist.count() + await retry.count(), 0);
    await page.goto('/ai/server-preparation?member');
    await page.getByText('Incomplete invitation link').waitFor();
    assert.equal(invitations, 3);
    assert.equal(await retry.count(), 0);

    await page.goto('/ai?directory&tab=budgets');
    await page.getByRole('button', { name: 'Add budget' }).click();
    await page.getByRole('radio', { name: /Everyone with a role/ }).click();
    const role = page.getByRole('combobox', { name: 'Role', exact: true });
    await role.click();
    await page.getByRole('option', { name: 'Owners' }).click();
    const amount = page.getByRole('spinbutton', { name: 'Monthly amount' });
    await amount.fill('75');
    const submit = page.getByRole('button', { name: 'Set budget', exact: true });
    await submit.click();
    await page.getByRole('button', { name: 'Saving' }).waitFor();
    assert(await amount.isDisabled() && await role.isDisabled());
    assert(await page.getByRole('radio', { name: /One agent/ }).isDisabled());
    release();
    await submit.waitFor();
    assert.equal(Number(await amount.inputValue()), 75);
    assert(await amount.isEnabled() && await role.isEnabled());
    await submit.click();
    await amount.waitFor({ state: 'hidden' });
    assert.equal(writes, 2);
    assert.deepEqual(jumps, [], 'Nothing moves while an assistant page loads');
  } finally {
    releaseSettings();
    releaseAssignments();
    releaseFeatures();
    release();
    await page.unroute(api, respond);
  }
}
