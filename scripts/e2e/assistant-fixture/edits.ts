import assert from 'node:assert/strict';
import type { Page, Route } from 'playwright-core';

/** Exercise the queue and both dialogs, delaying and failing the first save at the store boundary. */
export async function exerciseSuggestionEdits(page: Page) {
  const source = {
    id: 'suggestion', project_id: 'site', goal_id: null, proposed_by: 'dev', assigned_to: null,
    title: 'Check redirects', description: 'The old page moved.', reasoning: '', status: 'pending',
    priority: 'medium', effort_estimate: null, task_type: null, created_at: new Date().toISOString(),
    metadata: {
      ai_readiness_recommendation: 'ai_ready', acceptance_criteria: ['Check the old link'],
      evidence: [{ quote: 'Page not found' }], subject_key: 'redirects',
    },
  };
  const path = '**/api/workspace/fixture-edit';
  let release!: () => void;
  const saving = new Promise<void>(resolve => { release = resolve; });
  const writes: { metadata: Record<string, unknown> }[] = [];
  const save = async (route: Route) => {
    const patch = route.request().postDataJSON();
    writes.push(patch);
    if (writes.length === 1) {
      await saving;
      return route.fulfill({ status: 500, json: { success: false } });
    }
    return route.fulfill({ json: { ...source, ...patch } });
  };
  await page.route(path, save);
  try {
    const rows = [
      source,
      { ...source, id: 'question', status: 'needs_info', title: 'Confirm the URL' },
      { ...source, id: 'web-question', project_id: 'web', status: 'needs_info', title: 'Check web access' },
      { ...source, id: 'done', status: 'approved', title: 'Review reports' },
    ];
    await page.evaluate(items => localStorage.setItem('fixture-edits', JSON.stringify(items)), rows);
    await page.goto('/ai?directory&tab=suggestions&edit');
    const queue = page.getByRole('region', { name: /^Suggestions/ });
    const filter = queue.getByRole('button', { name: /^Filter/ });
    const panel = page.getByRole('dialog', { name: 'Filters' });
    const option = (name: string) => panel.getByRole('button', { name, exact: true });
    const titles = () => queue.getByRole('heading', { level: 3 }).allTextContents();
    await filter.click();
    assert.equal(await option('Pending').getAttribute('aria-pressed'), 'true');
    await option('Waiting').click();
    await option('Site').click();
    assert.equal(await filter.getAttribute('aria-label'), 'Filter, 3 active');
    assert.deepEqual(await titles(), ['Check redirects', 'Confirm the URL']);
    await option('Web').click();
    assert.equal(await filter.getAttribute('aria-label'), 'Filter, 4 active');
    assert.deepEqual(await titles(), ['Check redirects', 'Confirm the URL', 'Check web access']);
    await option('Web').click();
    await option('Pending').click();
    await option('Approved').click();
    assert.deepEqual(await titles(), ['Confirm the URL', 'Review reports']);
    await option('Clear all').click();
    assert.equal(await filter.getAttribute('aria-label'), 'Filter');
    assert.deepEqual(await titles(), ['Check redirects', 'Confirm the URL', 'Review reports', 'Check web access']);
    await filter.click();
    await option('Pending').click();
    await page.keyboard.press('Escape');
    assert.deepEqual(await titles(), ['Check redirects']);

    const edit = page.getByRole('button', { name: 'Edit', exact: true });
    const editor = page.getByRole('dialog', { name: 'Edit suggestion' });
    const title = editor.getByRole('textbox', { name: /Title/ });
    const criteria = editor.getByRole('textbox', { name: /Acceptance criteria/ });
    const recommendation = editor.getByRole('combobox', { name: 'AI readiness recommendation' });
    const approve = page.getByRole('button', { name: 'Approve', exact: true });
    const approval = page.getByRole('dialog', { name: 'Approve suggestion' });
    const assignee = approval.getByRole('combobox', { name: 'Assign to' });

    await approve.click();
    await approval.getByRole('button', { name: /AI ready/, pressed: true }).waitFor();
    assert.match(await assignee.innerText(), /Builder/);
    await approval.getByRole('button', { name: 'Cancel' }).click();

    await edit.click();
    await editor.locator('label', { hasText: 'Title' }).click();
    assert(await title.evaluate(input => input === document.activeElement));
    await title.fill('Redirect the old page');
    await criteria.fill('Check the old link\nConfirm the new URL');
    await recommendation.click();
    await page.getByRole('option', { name: 'Unclassified' }).click();
    await page.keyboard.press('Escape');
    const discard = page.getByRole('dialog', { name: 'Discard changes?' });
    await discard.getByRole('button', { name: 'Cancel' }).click();
    assert.equal(await title.inputValue(), 'Redirect the old page');

    const submit = editor.getByRole('button', { name: 'Save changes' });
    const pending = page.waitForRequest(path);
    await submit.click();
    await pending;
    assert(await editor.getByRole('button', { name: 'Saving' }).isDisabled());
    assert(await title.isDisabled() && await criteria.isDisabled());
    await editor.locator('form').evaluate(form => (form as HTMLFormElement).requestSubmit());
    await page.keyboard.press('Escape');
    assert(await editor.isVisible());
    release();
    await editor.getByRole('alert').waitFor();
    assert.equal(await title.inputValue(), 'Redirect the old page');
    assert.equal(await criteria.inputValue(), 'Check the old link\nConfirm the new URL');
    assert.match(await recommendation.innerText(), /Unclassified/);
    await submit.click();
    await editor.waitFor({ state: 'hidden' });
    assert.equal(writes.length, 2);
    assert.deepEqual(writes[0], writes[1]);
    assert.deepEqual(Object.keys(writes[1]).sort(), ['metadata', 'title'], 'Do not overwrite fields someone else changed');
    const meta = writes[1].metadata;
    assert(!('ai_readiness_recommendation' in meta));
    assert.equal(meta.subject_key, source.metadata.subject_key);
    assert.deepEqual(meta.evidence, source.metadata.evidence);
    assert.deepEqual(meta.acceptance_criteria, ['Check the old link', 'Confirm the new URL']);

    await page.reload();
    await edit.click();
    assert.match(await recommendation.innerText(), /Unclassified/);
    await title.fill('Discard this draft');
    await editor.getByRole('button', { name: 'Cancel' }).click();
    await discard.getByRole('button', { name: 'Discard', exact: true }).click();
    await approve.click();
    await approval.getByText('Redirect the old page', { exact: true }).waitFor();
    await approval.getByRole('button', { name: /Needs spec/, pressed: true }).waitFor();
    await approval.getByRole('button', { name: 'Advanced' }).click();
    assert.match(await assignee.innerText(), /Unassigned/);
    await approval.getByRole('button', { name: 'Cancel' }).click();
  } finally {
    release();
    await page.unroute(path, save);
    await page.evaluate(() => localStorage.removeItem('fixture-edits'));
  }
}
