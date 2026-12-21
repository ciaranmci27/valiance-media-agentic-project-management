/** tsx --tsconfig tsconfig.mcp-test.json scripts/e2e/portal-timeline.ts
 * Add --communication for the direct Sent link check. Supply --baseline=path/to/component.tsx
 * to exercise an earlier PortalAnalytics or CommunicationTab respectively. */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { build } from 'esbuild';
import { findBrowser, launch } from './browser';

const project = 'c3c3c3c3-0001-4000-8000-000000000001';
const portal = 'ps-0001-4000-8000-000000000001';
const communication = process.argv.includes('--communication');

async function bundle() {
  const baseline = process.argv.find(arg => arg.startsWith('--baseline='))?.slice('--baseline='.length);
  const shell = resolve(__dirname, 'assistant-fixture/providers.tsx');
  const alias = Object.fromEntries(['@/lib/auth-context', '@/lib/demo-context', '@/lib/brand/context',
    '@/components/layout/TimeZoneSync', 'next/navigation', 'next/link'].map(name => [name, shell]));
  alias['@/lib/store'] = alias['@/lib/supabase/client'] = resolve(__dirname, 'work-fixture/providers.ts');
  for (const name of ['react', 'react-dom']) alias[name] = resolve(require.resolve(name + '/package.json'), '..');
  const screen = communication ? `
    import { CommunicationTab } from '@/components/projects/CommunicationTab';
    function mail(view) {
      root.render(<div hidden={view === 'hidden'}>
        <CommunicationTab projectId="sample" canReadSent canReadInbox visible={view !== 'hidden'}
          view={view === 'sent' ? 'sent' : null} onViewChange={mail} />
      </div>);
    }
    document.querySelector('#switch').onclick = () => mail('hidden');
    document.querySelector('#inbox').onclick = () => mail('inbox');
    mail('sent');
  ` : `
    import { PortalAnalytics } from '@/components/projects/PortalAnalytics';
    import { invalidateAllReads } from '@/lib/query-cache';
    function open(projectId, hideLocal = true) {
      root.render(<PortalAnalytics projectId={projectId} portalSettingsId="${portal}"
        hideLocal={hideLocal} hideTeam onClearFilters={() => {}} />);
    }
    document.querySelector('#refresh').onclick = invalidateAllReads;
    document.querySelector('#switch').onclick = () => open('second');
    document.querySelector('#filter').onclick = () => open('${project}', false);
    open('${project}');
  `;
  const js = await build({
    stdin: { loader: 'tsx', resolveDir: process.cwd(), contents: `
      import { createRoot } from 'react-dom/client';
      const root = createRoot(document.querySelector('main'));
      ${screen}
    ` },
    plugins: baseline ? [{ name: 'baseline', setup(builder) {
      const filter = communication ? /\/projects\/CommunicationTab\.tsx$/ : /\/projects\/PortalAnalytics\.tsx$/;
      builder.onLoad({ filter }, async () => ({
        contents: await readFile(baseline, 'utf8'), loader: 'tsx',
      }));
    } }] : [],
    tsconfig: 'tsconfig.json', jsx: 'automatic', bundle: true, write: false, alias, loader: { '.css': 'empty' },
    define: { 'process.env': JSON.stringify({ NODE_ENV: 'production' }) },
  });
  return js.outputFiles[0].text;
}

async function main() {
  const browser = findBrowser();
  if (browser.path === null) throw new Error(browser.reason);
  const code = await bundle();
  const session = await launch(browser.path, 'http://portal.test');
  const { page } = session;
  page.setDefaultTimeout(8000);
  const calls: string[] = [];
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  const now = new Date().toISOString();
  const event = { session_id: 'one', id: 'view', event_type: 'portal_view', created_at: now, metadata: null };
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  let releaseFilter!: () => void;
  const filterPending = new Promise<void>(resolve => { releaseFilter = resolve; });
  let summaryReads = 0;
  let inboxReads = 0;
  try {
    await page.route('**/*', async route => {
      const url = new URL(route.request().url());
      if (url.origin !== 'http://portal.test') return route.abort();
      if (url.pathname === '/') return route.fulfill({ contentType: 'text/html; charset=utf-8',
        body: '<button id="switch">Switch project</button><button id="refresh">Refresh</button>' +
          '<button id="filter">Change filter</button><button id="inbox">Show inbox</button><main></main><script src="/page.js"></script>' });
      if (url.pathname === '/page.js') return route.fulfill({ contentType: 'application/javascript; charset=utf-8', body: code });
      if (url.pathname === '/api/projects/sample/client-communications') return route.fulfill({ json: { communications: [] } });
      if (url.pathname === '/api/workspace/inbox/threads') {
        inboxReads++;
        return route.fulfill({ json: { success: true, data: {
          threads: [], total: 0, inboxes: [], waiting: 0, latest_code: null,
          counts: { all: 0, updates: 0, ignored: 0, fyi: 0, codes: 0, everything: 0 },
        } } });
      }
      const id = url.pathname.match(/^\/api\/projects\/([^/]+)\/portal-analytics$/)?.[1];
      if (!id) return route.abort();
      const row = url.searchParams.get('session');
      const filtered = url.searchParams.has('hide_local');
      if (!row && filtered) await filterPending;
      if (!row && id === project && !filtered && ++summaryReads === 2) return route.fulfill({ status: 503, json: {} });
      if (!row) return route.fulfill({ json: {
        totals: { total_sessions: 2, total_events: 2, unique_ip_hashes: 2, avg_duration_seconds: 1, last_seen_at: now, total_pin_failures: 0 },
        top_sections: [], top_files: [], top_invoices: [], pin_failures: [],
        sessions: ['one', 'two'].map(key => ({
          session_id: key, project_id: id, portal_settings_id: portal, browser: (filtered ? 'filtered' : id) + ' ' + key,
          started_at: now, last_seen_at: now, duration_seconds: 1, ip_address: null,
          files_previewed: 0, files_downloaded: 0, invoices_viewed: 0, invoice_pdfs_downloaded: 0,
        })),
      } });
      calls.push(id + '/' + row);
      if (row === 'two') {
        await pending;
        return route.fulfill({ json: { events: [] } });
      }
      if (id === 'second') return route.abort();
      if (calls.length === 1) return route.fulfill({ status: 503, json: {} });
      if (calls.length === 2) return route.fulfill({ json: { events: [{ ...event, session_id: 'two' }] } });
      return route.fulfill({ json: { events: [event] } });
    });

    if (communication) {
      await page.goto('/?mail&member');
      const sent = page.getByText('No emails sent yet');
      await sent.waitFor().catch(error => { assert.deepEqual(errors, []); throw error; });
      await page.locator('#switch').click();
      await sent.waitFor({ state: 'hidden' });
      const inbox = page.locator('section[aria-label="Project email"]');
      assert.equal(await inbox.count(), 0, 'Leaving Sent must not mount the unseen Inbox');
      assert.equal(inboxReads, 0);
      await page.locator('#inbox').click();
      await page.getByText('No email for this project yet').waitFor();
      assert.equal(inboxReads, 1, 'Only opening Inbox requests mail');
      assert.deepEqual(errors, []);
      console.log('Passed direct Sent navigation and Inbox first read');
      return;
    }
    await page.goto('/');
    const first = page.getByRole('button', { name: new RegExp(project + ' one') });
    const second = page.getByRole('button', { name: new RegExp(project + ' two') });
    const retry = page.getByRole('button', { name: 'Try again' });
    const opened = page.getByText('Opened portal', { exact: true });
    const loading = page.getByRole('status', { name: 'Loading timeline' });
    await first.waitFor().catch(error => { assert.deepEqual(errors, []); throw error; });
    await page.locator('#refresh').click();
    await page.getByRole('alert').filter({ hasText: 'Could not refresh portal activity' }).waitFor();
    assert(await first.isVisible(), 'Keep matching cached sessions on refresh failure');
    const refreshed = page.waitForResponse(response => response.url().includes('range=30d') && response.ok());
    await retry.click();
    await retry.waitFor({ state: 'hidden' });
    await refreshed;
    assert.equal(summaryReads, 3);
    assert.deepEqual(calls, [], 'Only expanded sessions request events');
    await first.press('Enter');
    await retry.waitFor();
    assert.equal(await loading.count(), 0, 'A failed read ends the skeleton');
    const mismatch = page.waitForResponse(response => response.url().includes('session=one') && response.ok());
    await retry.press('Enter');
    await mismatch;
    await retry.waitFor();
    assert.equal(await opened.count(), 0, 'Reject another row’s events');
    await retry.press('Enter');
    await opened.waitFor();
    assert(await first.evaluate(el => el === document.activeElement));
    await second.press('Space');
    await loading.waitFor({ state: 'attached' });
    await first.press('Enter');
    await opened.waitFor();
    const arrived = page.waitForResponse(response => response.url().includes('session=two'));
    release();
    await arrived;
    await second.press('Enter');
    await page.getByText('No events recorded for this session.').waitFor();
    assert.deepEqual(calls, [project + '/one', project + '/one', project + '/one', project + '/two']);
    await page.locator('#filter').click();
    await page.getByRole('status', { name: 'Loading portal activity' }).waitFor({ state: 'attached' });
    assert.equal(await first.count(), 0, 'Previous filter results must not remain actionable');
    releaseFilter();
    await page.getByRole('button', { name: /filtered one/ }).waitFor();
    await page.getByRole('button', { name: 'Switch project' }).click();
    const other = page.getByRole('button', { name: /second one/ });
    await other.waitFor();
    assert.equal(await other.getAttribute('aria-expanded'), 'false');
    await other.press('Enter');
    await retry.waitFor();
    assert.equal(await opened.count(), 0, 'No cached timeline from the previous project');
    assert.equal(calls.at(-1), 'second/one');

    const beforeDemo = calls.length;
    await page.goto('/?demo');
    await page.getByRole('button', { name: /Safari 18/ }).first().click();
    await opened.waitFor();
    assert.equal(calls.length, beforeDemo, 'Demo timelines stay local');
    assert.deepEqual(errors, []);
    console.log('Passed portal timeline failure, retry, scope, keyboard, cache and demo checks');
  } finally {
    release();
    releaseFilter();
    await session.close();
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
