import assert from 'node:assert/strict';
import type { Page, Route } from 'playwright-core';
import type { ProfileView } from '../../../src/lib/agent-personalization';
import { demoAgentAutonomy, demoAgentDetail } from '../../../src/lib/demo-agent-profile';
import { demoAgentAccess, demoAgentPowers, demoAgentTree } from '../../../src/lib/demo-agent-access';
import { DEMO_ATLAS } from '../../../src/lib/demo-agents-home';

export const original: ProfileView = {
  agent_id: 'test', revision: 'first', avatar_url: null, personal: false,
  can_edit: true, can_edit_style: true, can_edit_timezone: true,
  preview: { available: false, reason: null, delivery: '' },
  draft: {
    name: 'Robin', title: '', role: '', purpose: '', color: null, timezone: 'UTC', note: '',
    preset: 'custom', tone: 'warm', length: 'short', initiative: 'suggest', decisions: 'ask',
    emailTone: 'match', emailLength: 'match', greeting: '', signature: '', avoid: '', example: '',
  },
};

async function exerciseProfileTyping(page: Page) {
  const path = '**/api/workspace/agents/test/profile';
  const rolesPath = '**/api/workspace/agents/roles';
  const suggestions = (route: Route) => route.fulfill({ json: { success: true, data: [] } });
  await page.route(rolesPath, suggestions);
  let stored = original;
  const roles: string[] = [];
  const endpoint = async (route: Route) => {
    if (route.request().method() === 'PATCH') {
      const { draft } = route.request().postDataJSON();
      roles.push(draft.role);
      stored = { ...stored, revision: String(roles.length), draft: { ...draft, role: draft.role.trim().toLowerCase().replace(/\s+/g, '-') } };
    }
    return route.fulfill({ json: { success: true, data: stored } });
  };
  const patch = () => page.waitForResponse(response => response.request().method() === 'PATCH' && response.url().endsWith('/test/profile'));
  await page.route(path, endpoint);
  try {
    await page.goto('/ai?view=profile-check');
    const role = page.getByRole('textbox', { name: 'Role', exact: true });
    await Promise.all([patch(), role.fill('Code ')]);
    await page.waitForFunction(() => document.body.dataset.dirty === 'false');
    assert.equal(await role.inputValue(), 'Code ');
    await Promise.all([patch(), role.pressSequentially('Reviewer')]);
    await page.waitForFunction(() => document.body.dataset.dirty === 'false');
    assert.equal(await role.inputValue(), 'Code Reviewer');
    await role.blur();
    assert.equal(await role.inputValue(), 'code-reviewer');
    assert.deepEqual(roles, ['Code ', 'Code Reviewer']);
  } finally {
    await page.unroute(path, endpoint);
    await page.unroute(rolesPath, suggestions);
  }
}

export async function exerciseProfileCheck(page: Page, screenshot: (name: string) => Promise<void>) {
  await exerciseProfileTyping(page);
  await exerciseEmailAccess(page);
  const late = await exerciseProfileSections(page, screenshot);
  await exerciseProjectSetup(page);
  const moved = await exerciseProfileResume(page);
  const path = '**/api/workspace/agents/test/profile';
  const check = () => page.evaluate(() => window.dispatchEvent(new Event('check-profile')));
  const name = page.getByRole('textbox', { name: 'Name', exact: true });
  const retry = page.getByRole('button', { name: 'Try again' });
  const dirty = () => page.locator('body').getAttribute('data-dirty');
  const draft = 'Robin edited';
  let status = 200;
  let releaseCheck!: () => void;
  let releaseSave!: () => void;
  const saving = new Promise<void>(resolve => { releaseSave = resolve; });
  let checking = Promise.resolve();
  const endpoint = async (route: Route) => {
    if (route.request().method() === 'PATCH') {
      await saving;
      return route.fulfill({ json: { success: true, data: { ...original, revision: 'second', draft: route.request().postDataJSON().draft } } });
    }
    await checking;
    if (status !== 200) return route.fulfill({ status, json: { success: false, error: 'Access check failed' } });
    return route.fulfill({ json: { success: true, data: original } });
  };
  await page.route(path, endpoint);
  try {
    await page.goto('/ai?view=profile-check');
    const patch = page.waitForRequest(request => request.method() === 'PATCH' && request.url().endsWith('/test/profile'));
    await name.fill(draft);
    checking = new Promise<void>(resolve => { releaseCheck = resolve; });
    await check();
    await name.waitFor({ state: 'hidden' });
    assert.equal(await dirty(), 'true', 'A pending access check keeps the discard guard');
    releaseCheck();
    assert.equal(await name.inputValue(), draft, 'An unrelated group change preserves edits');

    status = 503;
    await check();
    await retry.waitFor();
    assert(!await name.isVisible());
    assert.equal(await dirty(), 'true', 'A temporary failure keeps the discard guard');
    status = 200;
    await retry.click();
    assert.equal(await name.inputValue(), draft, 'Retry recovers the draft');

    assert.equal(await page.getByRole('button', { name: 'Save', exact: true }).count(), 0);
    const request = await patch;
    assert.equal(request.postDataJSON().draft.name, draft);
    status = 403;
    await check();
    const unavailable = page.getByText('Profile unavailable', { exact: true });
    await unavailable.waitFor();
    assert.equal(await dirty(), 'false', 'Confirmed access loss drops the draft');

    // Keep any follow-up read pending so it cannot mask a late cache write.
    checking = new Promise<void>(resolve => { releaseCheck = resolve; });
    releaseSave();
    await (await request.response())!.finished();
    await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    assert(!await name.isVisible(), 'A delayed save cannot restore a revoked profile');
    releaseCheck();
    status = 200;
    await check();
    assert.equal(await name.inputValue(), original.draft.name, 'A new grant starts with server data');
    assert.equal(await dirty(), 'false');
  } finally {
    releaseCheck?.();
    releaseSave();
    await page.unroute(path, endpoint);
  }
  assert.deepEqual({ late, moved }, { late: [], moved: [] },
    'A direct link starts its own section read before the agent detail returns, and nothing moves once access is confirmed');
}

/** Keep the real page, including its ownership gate, mounted across background checks.
 * Answers what moved, so one jump does not hide the other checks. */
async function exerciseProfileResume(page: Page) {
  const moved: string[] = [];
  const sample = demoAgentDetail(DEMO_ATLAS)!;
  const detail = { ...sample, agent: { ...sample.agent, id: 'test' }, is_owner: true, can_manage: true };
  let includeKeys = true;
  const resume = () => page.evaluate(() => window.dispatchEvent(new Event('resume-profile')));
  const canLeave = () => page.evaluate(() => window.dispatchEvent(new Event('beforeunload', { cancelable: true })));
  const name = page.getByRole('textbox', { name: 'Name', exact: true });
  const retry = page.getByRole('button', { name: 'Try again' });
  let code = 200;
  let pending = Promise.resolve();
  let resolve!: () => void;
  const endpoint = async (route: Route) => {
    const path = new URL(route.request().url()).pathname.slice('/api/workspace/'.length);
    const reply = (data: unknown) => route.fulfill({ json: { success: true, data } });
    if (path === 'agents/test' || path === 'agents/dev') {
      await pending;
      if (code !== 200) return route.fulfill({ status: code, json: { success: false, error: 'Check failed' } });
      if (path === 'agents/dev') return reply({ ...detail, agent: { ...detail.agent, id: 'dev' } });
      return reply(includeKeys ? detail : { ...detail, keys: undefined });
    }
    if (path === 'agents/test/profile') return reply(original);
    if (path === 'agents/test/autonomy') return reply(null);
    if (path === 'agents/tree') return reply(demoAgentTree());
    if (path === 'agents/troubles') return reply({ agents: {} });
    if (path === 'agents/test/billing') return reply({ may_bill: false, project_ids: [], projects: 'all', billing_multiplier: 1, hourly_rate: null });
    if (path === 'agents/test/access') return reply({ ...demoAgentAccess(DEMO_ATLAS), agent_id: 'test' });
    if (path === 'agents/test/powers') return reply({ ...demoAgentPowers(DEMO_ATLAS), agent_id: 'test' });
    return reply([]);
  };
  await page.route('**/api/workspace/**', endpoint);
  try {
    await page.goto('/ai?activity-retry');
    await page.getByRole('alert').filter({ hasText: 'Could not load activity' }).getByRole('button', { name: 'Try again' }).click();
    await page.getByText('No agent activity yet', { exact: true }).waitFor();

    // A known roster member still has a usable overview if the first detail read fails.
    code = 503;
    pending = new Promise<void>(r => { resolve = r; });
    await page.goto('/ai/agents/dev?edit');
    await page.getByRole('status', { name: 'Loading agent owners' }).waitFor();
    assert.equal(await page.getByText('Workspace Owners', { exact: true }).count(), 0);
    resolve();
    const failed = page.getByRole('alert').filter({ hasText: 'Could not load agent details' });
    await failed.waitFor();
    assert(await page.getByRole('heading', { name: /^Runs/ }).isVisible(), 'Its runs stay on the page');
    code = 200;
    await failed.getByRole('button', { name: 'Try again' }).click();
    await page.getByRole('heading', { name: 'How to use ' + detail.agent.name }).waitFor();
    assert.equal(await failed.count(), 0);

    pending = new Promise<void>(r => { resolve = r; });
    await page.goto('/ai/agents/test?tab=runs&member#rp-identity');
    const gate = page.getByRole('status', { name: 'Checking access' });
    await gate.waitFor();
    assert.equal(await gate.locator('[aria-label="Loading profile"]').count(), 1, 'The legacy identity anchor wins while access is checked');
    await page.evaluate(() => { location.hash = ''; });
    await gate.locator('[aria-label="Loading overview"]').waitFor();
    assert.equal(await gate.locator('[aria-label="Loading runs"]').count(), 0, 'Only managers can open runs');
    await page.evaluate(() => history.pushState(null, '', '?tab=profile&member'));
    await gate.locator('[aria-label="Loading profile"]').waitFor();
    const top = (await gate.locator('section.glass-card').first().boundingBox())!.y;
    assert.equal(await page.getByRole('tab').count(), 0, 'An unverified owner cannot use an agent editor');
    assert.equal(await page.locator('input').count(), 0);
    resolve();
    await name.waitFor();
    // An owner without agents.manage keeps the Profile card in place.
    const shift = (await page.getByRole('tabpanel').locator('section.glass-card').first().boundingBox())!.y - top;
    if (Math.abs(shift) >= 2) moved.push(`Profile card by ${Math.round(shift)}px`);
    await name.fill('Still editing');
    pending = new Promise<void>(r => { resolve = r; });
    await resume();
    await name.waitFor({ state: 'hidden' });
    assert.equal(await canLeave(), false, 'Reconnect keeps the unsaved-change warning');
    resolve();
    assert.equal(await name.inputValue(), 'Still editing', 'A group owner keeps a profile draft on return');
    code = 503;
    await resume();
    await retry.waitFor();
    assert(!await name.isVisible());
    assert.equal(await canLeave(), false, 'A failed access check still protects the draft');
    await page.getByRole('link', { name: 'Leave the profile' }).click();
    const warning = page.getByRole('dialog', { name: 'Discard changes?' });
    await warning.getByRole('button', { name: 'Cancel' }).click();
    await warning.waitFor({ state: 'hidden' });
    code = 200;
    await retry.click();
    assert.equal(await name.inputValue(), 'Still editing', 'An offline owner can recover without starting over');
    code = 403;
    await resume();
    await page.getByRole('link', { name: 'Open its Team profile' }).waitFor();
    assert.equal(await page.locator('input').count(), 0, 'Revocation removes the previous editors');
    assert.equal(await canLeave(), true, 'Revocation removes the guard too');

    code = 200;
    await page.goto('/ai/agents/test?tab=access');
    await page.getByRole('button', { name: 'New key', exact: true }).click();
    await page.getByRole('button', { name: 'Replace key', exact: true }).click();
    const once = page.getByRole('dialog', { name: 'Key replaced' });
    await once.waitFor();
    pending = new Promise<void>(r => { resolve = r; });
    await resume();
    await once.waitFor({ state: 'hidden', timeout: 3000 });
    resolve();
    await once.waitFor();
    includeKeys = false;
    await resume();
    await page.getByText(/someone who manages every API key, makes and rotates agent keys/).waitFor({ state: 'attached' });
    assert.equal(await page.getByText('Key replaced', { exact: true }).count(), 0, 'A restricted answer clears the old one-time dialog');
    code = 403;
    await resume();
    await page.getByRole('link', { name: 'Open its Team profile' }).waitFor();
    assert.equal(await page.getByText('Key replaced', { exact: true }).count(), 0);
    return moved;
  } finally {
    resolve?.();
    await page.unroute('**/api/workspace/**', endpoint);
  }
}

async function exerciseProjectSetup(page: Page) {
  const sample = demoAgentDetail(DEMO_ATLAS)!;
  const detail = {
    ...sample, agent: { ...sample.agent, id: 'test' }, is_owner: true, can_manage: true,
    projects: [], projects_total: 0, template_key: 'writer',
    project_access: { projects: [{ id: 'launch', name: 'Launch', status: 'active' }], total: 1, hidden_count: 0 },
  };
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  let tries = 0;
  const writes: unknown[] = [];
  const endpoint = async (route: Route) => {
    const path = new URL(route.request().url()).pathname.slice('/api/workspace/'.length);
    const reply = (data: unknown) => route.fulfill({ json: { success: true, data } });
    if (path === 'agents/test') return reply(detail);
    if (path === 'agents/troubles') return reply({ agents: {} });
    if (path === 'agents/tree') return reply(demoAgentTree());
    if (path === 'agents/test/access') return reply({ ...demoAgentAccess(DEMO_ATLAS), agent_id: 'test' });
    if (path === 'agent-templates') {
      await pending;
      if (++tries === 1) return route.fulfill({ status: 400, json: { success: false, error: 'Offline' } });
      if (tries === 2) return reply({ templates: [] });
      return reply({ templates: [{ key: 'writer', label: 'Writer', settings: [
        { key: 'tone', label: 'Tone', type: 'text', default: 'friendly' },
      ] }] });
    }
    if (route.request().method() === 'PUT') writes.push(route.request().postDataJSON());
    return reply([]);
  };
  await page.route('**/api/workspace/**', endpoint);
  try {
    await page.goto('/ai/agents/test?tab=projects');
    await page.getByRole('link', { name: 'Launch' }).waitFor();
    const projects = page.getByRole('region', { name: 'Project access', exact: true });
    assert.equal(await page.getByText('No project setup yet', { exact: true }).count(), 0, 'Membership is not an empty list');
    const launch = projects.getByRole('listitem').filter({ hasText: 'Launch' });
    assert(await launch.getByText('Access only', { exact: true }).isVisible(), 'The row distinguishes membership from setup');
    const setup = launch.getByRole('button', { name: 'Set up', exact: true });
    assert(await setup.isDisabled(), 'Setup waits for template defaults while project links remain available');
    release();
    const retry = page.getByRole('button', { name: 'Try again' });
    await retry.waitFor();
    assert(await setup.isDisabled(), 'Failed templates cannot submit empty settings');
    await retry.click();
    await page.getByText('Project template unavailable', { exact: true }).waitFor();
    assert(await setup.isDisabled(), 'A missing template is different from an empty settings form');
    await retry.click();
    const saved = page.waitForRequest(request => request.method() === 'PUT' && request.url().endsWith('/projects/launch/agents/test'));
    await setup.click();
    await (await saved).response();
    assert.deepEqual(writes, [{ status: 'active', template_key: 'writer', settings: { tone: 'friendly' }, instructions: '' }]);
  } finally {
    release();
    await page.unroute('**/api/workspace/**', endpoint);
  }
}

/** Hold the detail and the selected section separately. Direct links have no hover to warm them.
 * Answers the tabs whose own read waited for the detail, so one slow tab does not hide the other checks. */
async function exerciseProfileSections(page: Page, screenshot: (name: string) => Promise<void>) {
  const sample = demoAgentDetail(DEMO_ATLAS)!;
  const detail = { ...sample, agent: { ...sample.agent, id: 'test' }, is_owner: true, can_manage: true };
  const heading = (name: string) => page.getByRole('heading', { name, exact: true });
  const loading = (name: string) => page.getByRole('status', { name, exact: true });
  const routes = [
    ['rules', 'When it asks first', 'autonomy'],
    ['people', 'Works for', 'access'],
    ['access', 'Agent keys', 'billing'],
    ['billing', 'Billing', 'billing'],
    ['projects', 'Project access', ''],
    ['overview', 'Try asking', ''],
  ] as const;
  const late: string[] = [];
  for (const [tab, title, section] of routes) {
    let autonomy = demoAgentAutonomy('test');
    const levels: string[] = [];
    let releaseDetail!: () => void;
    let releaseSection!: () => void;
    const waitDetail = new Promise<void>(r => { releaseDetail = r; });
    const waitSection = new Promise<void>(r => { releaseSection = r; });
    const reads: string[] = [];
    const endpoint = async (route: Route) => {
      const path = new URL(route.request().url()).pathname.slice('/api/workspace/'.length);
      reads.push(path);
      const reply = (data: unknown) => route.fulfill({ json: { success: true, data } });
      if (path === 'agents/test') { await waitDetail; return reply(detail); }
      if (path === 'agents/test/' + section) await waitSection;
      if (path === 'agents/test/billing') return reply({ may_bill: false, project_ids: [], projects: 'all', billing_multiplier: 1, hourly_rate: null });
      if (path === 'agents/test/autonomy' && tab === 'rules' && reads.filter(p => p === path).length === 1) {
        return route.fulfill({ status: 400, json: { success: false, error: 'Interrupted' } });
      }
      if (path === 'agents/test/autonomy') {
        if (route.request().method() === 'PUT') {
          const { level } = route.request().postDataJSON();
          levels.push(level);
          autonomy = { ...autonomy, level };
        }
        return reply(autonomy);
      }
      if (path === 'agents/test/access') return reply({ ...demoAgentAccess(DEMO_ATLAS), agent_id: 'test' });
      if (path === 'agents/test/powers') return reply({ ...demoAgentPowers(DEMO_ATLAS), agent_id: 'test' });
      if (path === 'agents/tree') return reply(demoAgentTree());
      if (path === 'agents/troubles') return reply({ agents: {} });
      return reply([]);
    };
    // The tab before this one can still be reading; its requests are not this one's.
    await page.goto('about:blank');
    await page.route('**/api/workspace/**', endpoint);
    try {
      await page.goto('/ai/agents/test?tab=' + tab);
      await loading('Loading actions').waitFor();
      assert(await heading(title).isVisible(), tab + ' should reserve its final heading on first paint');
      assert.equal(await page.getByRole('button', { name: 'Edit profile', exact: true }).count(), 0);
      assert.equal(await page.getByRole('button', { name: 'Pause', exact: true }).count(), 0);
      if (section && !reads.includes('agents/test/' + section)) late.push(tab + ': ' + section);
      // The header's status and Chat belong to every tab. The rest of Overview does not.
      if (tab !== 'overview' && tab !== 'rules') assert(!reads.includes('agents/test/autonomy'), tab + ' does not start overview reads');
      if (tab === 'billing') {
        assert(!reads.includes('groups') && !reads.includes('agent-templates'));
        assert(await page.getByText('Bills time', { exact: true }).isVisible());
      }
      const panel = page.getByRole('tabpanel');
      // On the page, not the screen: a link to the keys scrolls down to them once they are there.
      const place = () => panel.evaluate(el => el.getBoundingClientRect().top + scrollY);
      const top = await place();
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), tab + ' fits while loading');
      releaseDetail();
      await loading('Loading actions').waitFor({ state: 'hidden' });
      assert(Math.abs(await place() - top) < 2, tab + ' stays in place when the owner actions appear');
      if (tab === 'projects') {
        const projects = panel.getByRole('region', { name: 'Project access', exact: true });
        await projects.getByText('Access only', { exact: true }).waitFor();
        assert(await projects.getByRole('link').evaluateAll(links => links.length > 0 &&
          links.every(link => link.scrollWidth <= link.clientWidth + 1)), 'Project names fit without clipping');
        await screenshot('agent-projects');
        assert.equal(await projects.getByRole('list').count(), 1, 'Setups and other memberships share a list');
        assert.equal(await projects.getByRole('listitem').count(), sample.project_access!.projects.length, 'Each project appears once');
      }
      if (tab === 'rules') {
        await loading('Loading approval choices').waitFor();
        assert(await heading('How it works').isVisible());
      }
      if (tab === 'people') assert(await heading('Who can use it').isVisible());
      if (tab === 'access') {
        assert(await heading('Where it runs').isVisible());
        assert(await page.getByRole('button', { name: 'New key', exact: true }).isVisible());
      }
      releaseSection();
      if (tab === 'people') await loading('Loading access').waitFor({ state: 'hidden' });
      if (section === 'billing') await loading('Loading billing').waitFor({ state: 'hidden' });
      if (tab === 'rules') {
        const failure = page.getByRole('alert').filter({ hasText: 'Could not load approval choices' });
        await failure.waitFor();
        assert(await page.getByRole('switch', { name: 'Stream replies' }).isEnabled(), 'Its other abilities stay usable');
        await failure.getByRole('button', { name: 'Try again' }).click();
        await failure.waitFor({ state: 'hidden' });
        await loading('Loading approval choices').waitFor({ state: 'hidden' });
        await page.evaluate(() => history.pushState(null, '', '?tab=projects'));
        await heading('Project access').waitFor();
        await page.evaluate(() => history.pushState(null, '', '?tab=rules'));
        await heading(title).waitFor();
        assert.equal(reads.filter(path => path === 'agents/test/autonomy').length, 2, 'Warm Abilities reuses the same answer');
        const choose = async (name: string) => {
          await page.getByRole('combobox', { name: 'How much it asks' }).click();
          await page.getByRole('option', { name: new RegExp(name) }).click();
        };
        const dialog = page.getByRole('dialog', { name: 'Allow more autonomy?' });
        const saved = () => page.waitForResponse(r => r.request().method() === 'PUT' && r.url().endsWith('/autonomy'));
        await choose('Fully autonomous');
        await dialog.waitFor();
        await page.waitForTimeout(800);
        assert.deepEqual(levels, [], 'More autonomy always needs explicit approval');
        await dialog.getByRole('button', { name: 'Cancel' }).click();
        await choose('Fully autonomous');
        await Promise.all([saved(), dialog.getByRole('button', { name: 'Allow', exact: true }).click()]);
        await Promise.all([saved(), choose('Ask me first')]);
        assert.deepEqual(levels, ['autonomous', 'ask_all'], 'Tightening approvals saves immediately');
      }
      assert(await heading(title).isVisible());
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), tab + ' fits when ready');
    } finally {
      releaseDetail();
      releaseSection();
      await page.unroute('**/api/workspace/**', endpoint);
    }
  }
  return late;
}

/** The profile may return before the independent read of personal email capabilities. */
async function exerciseEmailAccess(page: Page) {
  const detail = demoAgentDetail(DEMO_ATLAS)!;
  const path = '**/api/workspace/**';
  let failed = false;
  let email = true;
  const endpoint = async (route: Route) => {
    const reply = (data: unknown) => route.fulfill({ json: { success: true, data } });
    switch (new URL(route.request().url()).pathname.slice('/api/workspace/'.length)) {
      case 'agents/test': return reply({ ...detail, agent: { ...detail.agent, id: 'test', delegate_of: 'owner' },
        person: { id: 'owner', name: 'Casey' }, can_manage: true, is_owner: true });
      case 'agents/test/profile': return reply({ ...original, personal: true, can_edit_timezone: false });
      case 'assistant':
        if (failed) return route.fulfill({ status: 503, json: { success: false, error: 'Offline' } });
        return reply({ assistant: { id: 'test' }, capabilities: { configurable: email ? ['draft_replies'] : [] } });
      case 'context/agent': return reply({ can_edit: true, sections: [] });
      case 'agents-pause': return reply({ paused_at: null });
      case 'app-chat/conversations': return reply({ chats: [] });
      default: return route.fallback();
    }
  };
  const avoid = page.getByRole('textbox', { name: 'Phrases to avoid' });
  const name = page.getByRole('textbox', { name: 'Name', exact: true });
  const resume = () => page.evaluate(() => window.dispatchEvent(new Event('resume-profile')));
  await page.route(path, endpoint);
  try {
    await page.goto('/ai/agents/test?tab=profile');
    await name.fill('Edited name');
    await avoid.fill('Checking in');
    failed = true;
    await resume();
    const retry = page.getByRole('alert').filter({ hasText: 'Could not load email access' });
    await retry.waitFor();
    assert.equal(await avoid.count(), 0);
    failed = false;
    await retry.getByRole('button', { name: 'Try again' }).click();
    assert.equal(await avoid.inputValue(), 'Checking in', 'A temporary access failure keeps the email draft');
    email = false;
    await resume();
    await avoid.waitFor({ state: 'hidden' });
    assert.equal(await name.inputValue(), 'Edited name');
    email = true;
    await resume();
    assert.equal(await avoid.inputValue(), '', 'A confirmed denial drops the email draft');
  } finally {
    await page.unroute(path, endpoint);
  }
}
