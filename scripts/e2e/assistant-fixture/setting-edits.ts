import assert from 'node:assert/strict';
import type { Page, Route } from 'playwright-core';
import { DEFAULT_BRAND, EMPTY_BRAND_SETTINGS } from '../../../src/lib/brand';
import { compatibility, emptyExperience, publishExperience, type ExperienceWrite } from '../../../src/lib/project-experience';
import { DEFAULT_REGION } from '../../../src/lib/region';
import { DATA_RETENTION_DEFAULTS } from '../../../src/lib/data-retention';

/** Real settings controls and cache. All network actions terminate inside this fixture. */
export async function exerciseSettingEdits(page: Page, screenshot: (name: string) => Promise<void>) {
  await exerciseProjectDefaults(page, screenshot);
  const forms: Record<string, object> = {
    'fixture-invoice': {}, 'fixture-profile': {},
    'me/sign-in': { email: 'member@example.test', methods: 'password', has_password: true,
      login_owned: true, google: { linked: false }, refusals: {} },
    brand: { settings: EMPTY_BRAND_SETTINGS, defaults: DEFAULT_BRAND, brand: DEFAULT_BRAND },
    region: { region: DEFAULT_REGION, defaults: DEFAULT_REGION },
    'data-retention': { ...DATA_RETENTION_DEFAULTS, chat_retention_days: 90 },
    'audit-settings': { retention_days: 90, redact_keys: ['address'] },
    'key-settings': { agent_key_lifetime_days: 90 },
    'key-settings/personal': { personal_key_lifetime_days: 90 },
  };
  const writes: [string, object][] = [];
  const routeSettings = async (route: Route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname.slice('/api/workspace/'.length);
    const ok = (data: object) => route.fulfill({ json: { success: true, data } });
    if (path === 'retention-preview') return ok({ rows: { chat_retention_days: 2, audit_retention_days: 3 } });
    if (!(path in forms)) return route.fallback();
    if (request.method() !== 'GET') {
      const body = request.postDataJSON();
      writes.push([path, body]);
      if (path === 'region') forms.region = { region: body, defaults: DEFAULT_REGION };
      else if (path === 'brand') forms.brand = { ...forms.brand, settings: { ...EMPTY_BRAND_SETTINGS, ...body } };
      else forms[path] = { ...forms[path], ...body };
    }
    await ok(forms[path]);
  };
  await page.route('**/api/workspace/**', routeSettings);
  await page.goto('/settings/security?manager&autosave');
  const select = (name: string) => page.getByRole('combobox', { name, exact: true });
  const choose = async (label: string, value: string) => {
    await select(label).click();
    await page.getByRole('option', { name: value, exact: true }).click();
  };
  const commit = (path: string) => page.waitForResponse(response =>
    response.url().endsWith('/' + path) && response.request().method() !== 'GET' && response.ok());
  const cancel = page.getByRole('button', { name: 'Cancel', exact: true });
  const shorten = page.getByRole('button', { name: 'Shorten retention' });
  await select("People's keys").waitFor();
  await select('Keep rows for').waitFor();
  await select('Chat message text').waitFor();
  assert.equal(await page.getByRole('button', { name: /^Save/ }).count(), 0);
  assert.deepEqual(writes, []);
  await Promise.all([commit('key-settings/personal'), choose("People's keys", '30 days')]);
  assert.deepEqual(writes.splice(0), [['key-settings/personal', { personal_key_lifetime_days: 30 }]]);
  await choose('Chat message text', '30 days');
  await shorten.waitFor();
  await screenshot('autosave-confirm');
  await cancel.click();
  await select('Chat message text').filter({ hasText: '90 days' }).waitFor();
  assert.deepEqual(writes, [], 'Cancelling the shorter period must restore the previous choice');
  await choose('Chat message text', '30 days');
  await shorten.waitFor();
  assert.deepEqual(writes, [], 'A shorter retention always asks before the write');
  await Promise.all([commit('data-retention'), shorten.click()]);
  assert.deepEqual(writes.splice(0), [['data-retention', { chat_retention_days: 30 }]]);
  await Promise.all([commit('data-retention'), choose('Chat message text', '90 days')]);
  assert.deepEqual(writes.splice(0), [['data-retention', { chat_retention_days: 90 }]]);
  await choose('Keep rows for', '30 days');
  await cancel.click();
  await select('Keep rows for').filter({ hasText: '90 days' }).waitFor();
  const keys = page.getByRole('textbox', { name: 'More fields to leave out' });
  await keys.fill('address, invo');
  await keys.fill('address, invoice');
  assert.deepEqual(writes, [], 'Never submit partial privacy settings');
  await Promise.all([commit('audit-settings'), keys.blur()]);
  assert.deepEqual(writes, [['audit-settings', { retention_days: 90, redact_keys: ['address', 'invoice'] }]]);
  await screenshot('autosave-settings');

  writes.length = 0;
  await page.goto('/settings/workspace?manager&autosave');
  const name = page.locator('#profile-display-name');
  const business = page.getByRole('textbox', { name: 'Business name', exact: true });
  await name.waitFor();
  assert.deepEqual(writes, []);
  await Promise.all([commit('fixture-profile'), name.fill('Jordan ')]);
  await page.waitForTimeout(100);
  assert.equal(await name.inputValue(), 'Jordan ', 'An accepted edit preserves a trailing space while typing');
  assert.deepEqual(writes.splice(0), [['fixture-profile', { id: 'owner', name: 'Jordan' }]]);
  await Promise.all([commit('fixture-profile'), name.pressSequentially('Price')]);
  assert.deepEqual(writes.splice(0), [['fixture-profile', { id: 'owner', name: 'Jordan Price' }]]);
  await business.fill('Studio X');
  await Promise.all([commit('fixture-invoice'), business.fill('Studio XR')]);
  assert.deepEqual(writes.splice(0), [['fixture-invoice', { business_name: 'Studio XR' }]]);
  const address = page.getByRole('textbox', { name: 'Address', exact: true });
  await Promise.all([commit('fixture-invoice'), address.fill('123 Main St\n')]);
  await page.waitForTimeout(100);
  assert.equal(await address.inputValue(), '123 Main St\n', 'The next line must survive a pause');
  await Promise.all([commit('fixture-invoice'), address.pressSequentially('Unit 2')]);
  assert.deepEqual(writes.splice(0), [
    ['fixture-invoice', { business_address: '123 Main St' }],
    ['fixture-invoice', { business_address: '123 Main St\nUnit 2' }],
  ]);
  const terms = page.getByRole('textbox', { name: 'Payment terms', exact: true });
  await terms.fill('');
  await page.waitForTimeout(850);
  assert.equal(await terms.inputValue(), '', 'Never insert default payment terms during typing');
  assert.deepEqual(writes, []);
  await terms.pressSequentially('Net 30');
  await Promise.all([commit('fixture-invoice'), terms.blur()]);
  assert.deepEqual(writes.splice(0), [['fixture-invoice', { payment_terms: 'Net 30' }]]);
  const email = page.getByRole('textbox', { name: 'Billing email', exact: true });
  await email.fill('draft@');
  await page.getByText(/Enter a full email address/).first().waitFor();
  await screenshot('autosave-workspace');
  const leave = page.getByRole('link', { name: 'Security settings' });
  const discard = page.getByRole('dialog', { name: 'Discard changes?' });
  await leave.click();
  await discard.getByRole('button', { name: 'Cancel' }).click();
  assert.equal(await email.inputValue(), 'draft@', 'Leaving still protects invalid edits');
  await Promise.all([commit('fixture-invoice'), email.fill('info@example.test')]);
  assert.deepEqual(writes.splice(0), [['fixture-invoice', { business_email: 'info@example.test' }]]);
  await Promise.all([commit('region'), page.getByText('Sunday', { exact: true }).first().click()]);
  assert.deepEqual(writes.splice(0), [['region', { ...DEFAULT_REGION, weekStart: 0 }]]);
  await Promise.all([commit('region'), page.getByRole('button', { name: 'Undo', exact: true }).click()]);
  assert.deepEqual(writes.splice(0), [['region', DEFAULT_REGION]]);
  const tagline = page.getByRole('textbox', { name: 'Tagline' });
  await Promise.all([commit('brand'), tagline.fill('New tagline ')]);
  await page.waitForTimeout(100);
  assert.equal(await tagline.inputValue(), 'New tagline ');
  await tagline.blur();
  assert.equal(await tagline.inputValue(), 'New tagline');
  assert.equal(writes.length, 1);
  assert.equal(writes[0][0], 'brand');
  assert.equal((writes[0][1] as { tagline: string }).tagline, 'New tagline');
  writes.length = 0;
  await business.fill('New studio');
  await leave.click();
  assert(!await discard.isVisible(), 'Following a link waits for valid changes without asking to discard');
  await page.waitForURL('**/settings/security?manager&autosave', { timeout: 5000 });
  assert.deepEqual(writes, [['fixture-invoice', { business_name: 'New studio' }]]);
}

async function exerciseProjectDefaults(page: Page, screenshot: (name: string) => Promise<void>) {
  const url = '/settings/workspace?experience';
  const endpoint = '**/api/workspace/project-experience';
  const writes: ExperienceWrite[] = [];
  let reads = 0;
  let fail: 'transient' | 'stale' | undefined;
  let data = emptyExperience();
  const handle = async (route: Route) => {
    const req = route.request();
    if (req.method() === 'GET') reads++;
    else {
      const body = req.postDataJSON() as ExperienceWrite;
      writes.push(body);
      if (fail) {
        const conflict = fail === 'stale';
        fail = undefined;
        if (conflict) data = publishExperience(data, { ...body, scope: 'workspace', apply: 'new', defaults: compatibility }, '2026-02-01T10:00:00Z');
        return route.fulfill({ status: conflict ? 409 : 503, json: { error: 'Try again' } });
      }
      data = publishExperience(data, body, '2026-02-01T09:00:00Z');
    }
    return route.fulfill({ json: { success: true, data: { ...data, overrides: [] } } });
  };
  await page.route(endpoint, handle);
  const section = page.locator('#project-experience');
  const option = (name: string) => section.getByRole('radio', { name, exact: true });
  const toggle = (name: string) => section.getByRole('switch', { name, exact: true });
  const button = (name: string) => section.getByRole('button', { name, exact: true });
  const select = (name: string) => section.getByRole('combobox', { name, exact: true });
  const choose = async (name: string, value: string | RegExp) => {
    await select(name).click();
    await page.getByRole('option', { name: value, exact: true }).click();
  };
  await page.goto(url + '&member');
  await section.waitFor({ state: 'attached' });
  assert.equal(await section.getByRole('heading').count(), 0);
  assert.equal(reads, 0, 'Members do not load workspace defaults');
  await page.goto(url);
  await select('Task layout').waitFor();
  assert.equal(await section.getByText(/Sample project|Edit defaults|Close editor|Publish|Open editor/).count(), 0);
  assert.equal(await section.getByRole('group', { name: 'Form actions' }).count(), 0);
  await option('New projects only').click();
  await screenshot('experience-new');
  assert.equal(writes.length, 0, 'Changing the audience alone never edits projects');
  await option('List by section').click();
  await section.getByText(/Version 1 is current/).waitFor();
  await select('Group list by').filter({ hasText: 'Section' }).waitFor();
  for (const name of ['Open on', 'Task layout', 'Starting task filter', 'Group list by']) {
    assert.equal((await select(name).boundingBox())!.height, 36, name + ' matches the standard Workspace input');
  }
  await choose('Starting task filter', 'My tasks');
  await section.getByText(/Version 2 is current/).waitFor();
  await toggle('Allow personal choices').click();
  await section.getByText(/Version 3 is current/).waitFor();
  await toggle('Allow personal choices').and(page.locator('[aria-checked=false]:enabled')).waitFor();
  assert.deepEqual(writes.map(w => [w.revision, w.scope === 'workspace' && w.apply]), [[0, 'new'], [1, 'new'], [2, 'new']]);
  const list = { ...compatibility, landing: 'tasks', layout: 'list', group: 'section', pins: false };
  assert.deepEqual(data.workspace.history.at(-1)?.defaults, list);
  await option('New and existing projects').click();
  await screenshot('experience-all');
  assert.equal(writes.length, 3);
  await button('Apply to existing projects').click();
  await button('Apply to existing projects').waitFor({ state: 'hidden' });
  assert.deepEqual(writes[3], { scope: 'workspace', apply: 'all', defaults: list, revision: 3 });
  fail = 'transient';
  await toggle('Priority column').click();
  await button('Try again').waitFor();
  assert.equal(writes.length, 5);
  await button('Try again').click();
  await section.getByText(/Version 5 is current/).waitFor();
  await toggle('Priority column').and(page.locator('[aria-checked=false]:enabled')).waitFor();
  assert.equal(writes.length, 6);
  assert.deepEqual(writes[5], writes[4]);
  assert.equal((await select('Earlier version').boundingBox())!.height, 36, 'History matches the Workspace inputs');
  await choose('Earlier version', /^Original defaults/);
  await button('Restore version').waitFor();
  assert.equal(writes.length, 6, 'Selecting a historical version only previews the differences');
  await button('Restore version').click();
  await select('Task layout').filter({ hasText: 'Board' }).waitFor();
  assert.deepEqual(writes[6], { scope: 'workspace', apply: 'all', defaults: compatibility, revision: 5 });
  fail = 'stale';
  await choose('Task layout', 'List');
  await section.getByText(/changed elsewhere/).waitFor();
  assert.equal(await button('Try again').count(), 0, 'A stale version cannot overwrite another owner');
  await button('Discard').click();
  await select('Task layout').filter({ hasText: 'Board' }).waitFor();
  assert.equal(writes.length, 8);
  await page.unroute(endpoint, handle);
}
