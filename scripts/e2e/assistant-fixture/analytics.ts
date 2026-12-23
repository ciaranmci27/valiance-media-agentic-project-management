import assert from 'node:assert/strict';
import type { Page } from 'playwright-core';
import { NO_RUN_FILTERS } from '../../../src/lib/agents-tab';
import { DEMO_ATLAS, demoRunFeedPage } from '../../../src/lib/demo-agents-home';

export async function exerciseAnalytics(page: Page, screen: (name: string) => Promise<void>) {
  // The demo feed is relative to now. Keep the browser report and its source on the same day.
  const now = new Date();
  const { runs, next } = demoRunFeedPage(NO_RUN_FILTERS, null, 10_000);
  assert.equal(next, null);
  await page.clock.setFixedTime(now);
  await page.goto('/ai?directory&demo&tab=analytics&with-runs');
  const totals = page.getByRole('list', { name: 'Report totals' });
  const items = totals.getByRole('listitem');
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const metric = page.getByRole('combobox', { name: /^Chart metric/ });
  const chart = page.getByRole('slider');
  const choose = async (label: string) => {
    await metric.click();
    await page.getByRole('option', { name: new RegExp('^' + label + '\\b') }).click();
    await page.getByRole('combobox', { name: new RegExp('^Chart metric.*' + label) }).waitFor();
  };
  await totals.waitFor();
  await page.evaluate(() => document.fonts.ready);
  const checkMetricTitle = async () => assert(await metric.evaluate(el =>
    Array.from(el.querySelectorAll('span')).every(text => text.scrollWidth <= text.clientWidth + 1)), 'The selected metric is readable');
  await checkMetricTitle();
  const compact = await items.allTextContents();
  assert.equal(compact.length, 5, 'The partial-price example has five active measures');
  // A run can supply the Overview total even when the separate ledger is absent.
  if (await page.getByRole('heading', { name: 'Tokens', exact: true }).count()) {
    assert(compact.some(item => item.includes('AI usage')));
    assert(await page.getByText(/No usage ledger or turn attribution/).isVisible(),
      'Missing telemetry must not contradict the tokens reported on runs');
  }
  assert(compact.some(item => item.includes('AI cost (partial)')), 'Partial pricing stays visible without picking the cost chart');
  const checkAlignment = async () => {
    if (page.viewportSize()!.width >= 512) return;
    const rows = await items.evaluateAll(list => list.map(cell => {
      const [label, value] = Array.from(cell.querySelectorAll('span:not(:has(span))'), el => el.getBoundingClientRect());
      return { label: label.top + label.height / 2, value: value.top + value.height / 2, end: value.right };
    }));
    assert(rows.every(row => Math.abs(row.end - rows[0].end) < 1), 'Numbers share one right edge');
    assert(rows.every(row => Math.abs(row.label - row.value) <= 2), 'Each value is beside its label');
    const step = rows[1].label - rows[0].label;
    assert(step >= 20 && step <= 32 && rows.every((row, i) => Math.abs(row.label - rows[0].label - i * step) < 1), 'Even, compact rows');
  };
  await checkAlignment();
  assert.equal(await page.getByRole('button', { name: /^(switch to )?(compact|spotlight|trends|layout)\b/i }).count(), 0);
  await screen('analytics');

  // These are different controls but their neutral surface must look the same.
  const more = button('All totals');
  const filter = button('Filter');
  const dateRange = page.getByRole('combobox', { name: 'Date range' });
  const actions = page.getByRole('group', { name: 'Chart and totals' });
  assert.equal(await actions.getByRole('combobox', { name: /^Chart metric/ }).count(), 1);
  assert.equal(await actions.getByRole('button', { name: 'All totals' }).getAttribute('aria-expanded'), 'false');
  const controls = [filter, dateRange];
  assert(await filter.getByText('Filter', { exact: true }).isVisible(), 'Use words next to a labeled picker');
  assert.equal(await page.getByRole('heading', { name: 'Overview' }).locator('..').getByRole('button').count(), 1);
  assert((await more.boundingBox())!.y >= (await totals.boundingBox())!.y + (await totals.boundingBox())!.height - 1,
    'The disclosure follows the totals it expands');
  const finishTransitions = () => page.evaluate(async () => {
    await new Promise(requestAnimationFrame);
    await Promise.allSettled(document.getAnimations().filter(a => a instanceof CSSTransition).map(a => a.finished));
  });
  const surface = (control: typeof more) => control.evaluate(el => {
    const css = getComputedStyle(el);
    return { height: css.height, radius: css.borderRadius, shadow: css.boxShadow, edge: css.borderTop,
      fill: css.backgroundColor, weight: css.fontWeight, size: css.fontSize, color: css.color, outline: css.outline };
  });
  await page.mouse.move(1, 1);
  await finishTransitions();
  const normal = await surface(dateRange);
  assert.equal(normal.height, '36px');
  assert.equal(normal.shadow.match(/inset/g)?.length ?? 0, 1, 'A single edge without an extra highlight');
  for (const item of controls) assert.deepEqual(await surface(item), normal, 'Report controls share the same surface');
  const hovered = [];
  for (const item of controls) {
    await item.hover();
    await finishTransitions();
    hovered.push(await surface(item));
  }
  assert.notDeepEqual(hovered[0], normal);
  assert.deepEqual(hovered[1], hovered[0]);
  await page.mouse.move(1, 1);
  await dateRange.focus();
  await page.keyboard.press('Shift+Tab');
  for (const item of controls) {
    assert(await item.evaluate(el => el === document.activeElement));
    await finishTransitions();
    assert.match((await surface(item)).outline, /solid 2px/, 'Keyboard focus has a single visible outline');
    await page.keyboard.press('Tab');
  }

  const link = page.getByRole('link', { name: 'See these runs' });
  await finishTransitions();
  assert.deepEqual(await surface(link), normal);
  assert.deepEqual(await surface(page.getByRole('combobox', { name: 'Break down by' })), normal);
  const href = await link.getAttribute('href');
  assert(href);
  const target = new URL(href, page.url());
  const params = target.searchParams;
  assert.equal(target.pathname, '/ai');
  assert.equal(params.get('tab'), 'activity');
  assert.equal(params.get('view'), 'runs');
  const from = params.get('from');
  const to = params.get('to');
  assert(from && to && from < to);
  const zone = await page.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone);
  const day = new Intl.DateTimeFormat('sv-SE', { timeZone: zone });
  assert.equal(to, day.format(now));
  const dates = runs.map(run => day.format(new Date(run.started_at)));
  const checkDay = async (key: string) => {
    const date = new Date(key + 'T00:00Z');
    const title = date.toLocaleDateString('en-US', { timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric',
      year: key.slice(0, 4) === to.slice(0, 4) ? undefined : 'numeric' });
    const count = dates.filter(d => d === key).length;
    const text = await chart.getAttribute('aria-valuetext');
    assert(text && text.includes(title), 'Expected ' + title + ' in ' + text);
    assert.match(text.slice(text.indexOf(title) + title.length), new RegExp('\\b' + count + '\\b'));
  };

  await choose('Runs');
  assert(await page.getByText('3 succeeded, 2 failed · 4 in progress · 1 other', { exact: true }).isVisible(),
    'The report must account for all ten runs, including the blocked turn and the waiting run');
  await chart.press('End');
  await checkDay(to);
  const box = await chart.boundingBox();
  assert(box);
  await chart.hover({ position: { x: 2, y: box.height / 2 } });
  await checkDay(from);
  await chart.press('End');
  await checkDay(to);
  await chart.press('ArrowLeft');
  await checkDay(new Date(Date.parse(to) - 86_400_000).toISOString().slice(0, 10));
  await screen('analytics-review');

  const compare = button('Compare periods');
  const compareBox = await compare.boundingBox();
  const moreBox = await more.boundingBox();
  assert(compareBox && moreBox && Math.abs(compareBox.y + compareBox.height / 2 - moreBox.y - moreBox.height / 2) < 1,
    'The totals disclosure shares a row with comparison controls');
  assert(await compare.isVisible(), 'The demo has comparable run records');
  {
    const initial = await compare.getAttribute('aria-pressed');
    assert(initial === 'true' || initial === 'false');
    await compare.click();
    assert.equal(await compare.getAttribute('aria-pressed'), String(initial === 'false'));
    await chart.press('Home');
    assert.match(await chart.getAttribute('aria-valuetext') ?? '', /previous/);
    await screen('analytics-toggle');
    await compare.click();
    assert.equal(await compare.getAttribute('aria-pressed'), initial);
  }

  await more.click();
  assert.equal(await button('Fewer totals').getAttribute('aria-expanded'), 'true');
  assert(await items.count() > compact.length);
  await checkAlignment();
  assert.equal(await totals.locator('button, a, [role="button"], [tabindex="0"]').count(), 0);
  await choose('Tasks done');
  assert.equal(await compare.count(), 0, 'No previous totals from an incomplete task window');
  await button('Fewer totals').click();
  assert.match(await metric.getAttribute('aria-label') ?? '', /Tasks done/, 'Hiding zero totals leaves the selected chart alone');
  await more.click();
  await choose('Time working');
  assert.equal(await page.getByText(/Includes recorded time for runs and direct chat replies/).count(), 0);
  await checkMetricTitle();
  await chart.press('Home');
  assert.match(await chart.getAttribute('aria-valuetext') ?? '', /No work time recorded/);
  await chart.press('End');
  const working = await chart.getAttribute('aria-valuetext');
  assert(working);
  await screen('analytics-expanded');
  await button('Fewer totals').click();
  await more.waitFor();
  assert.deepEqual(await items.allTextContents(), compact);
  assert.match(await metric.getAttribute('aria-label') ?? '', /Time working/);
  await chart.press('End');
  assert.equal(await chart.getAttribute('aria-valuetext'), working);
  assert.equal(await link.getAttribute('href'), href);
  await filter.click();
  const panel = page.getByRole('dialog', { name: 'Show only' });
  const personal = panel.getByRole('group', { name: 'Personal assistants' });
  const agents = panel.getByRole('group', { name: 'Company agents' });
  const current = personal.getByRole('button', { name: 'Atlas P.', exact: true });
  const retired = agents.getByRole('button', { name: /Atlas.*Suspended/ });
  await retired.click();
  await page.getByText('No records match these filters', { exact: true }).first().waitFor();
  await current.click();
  assert.equal(await agents.getByRole('button', { pressed: true }).count(), 1);
  assert.equal(await current.getAttribute('aria-pressed'), 'true');
  assert(await button('Filter, 2 active').isVisible());
  await page.getByText('No matching records for Atlas (Suspended).', { exact: true }).waitFor();
  assert.equal(await page.getByRole('region', { name: 'Breakdown' }).getByRole('button', { name: /Atlas P\..*Personal/ })
    .getByText('AP', { exact: true }).count(), 1,
    'The identity hint must not change the personal agent’s avatar initials');
  const selected = new URL(await link.getAttribute('href') ?? '', 'https://pm.example').searchParams;
  assert.equal(selected.get('agent'), 'a1a1a1a1-0006-4000-8000-000000000006,a1a1a1a1-0099-4000-8000-000000000099');
  await screen('analytics-identities');
  const companyOnly = agents.getByRole('button', { name: 'Only company agents (3)' });
  await companyOnly.click();
  assert.equal(await current.getAttribute('aria-pressed'), 'false');
  assert.equal(await companyOnly.getAttribute('aria-pressed'), 'true');
  assert(await button('Filter, 3 active').isVisible());
  await panel.getByRole('button', { name: 'Clear all' }).click();
  assert.equal(await page.getByText(/No matching records for/).count(), 0);
  await filter.waitFor();
  assert.deepEqual(await items.allTextContents(), compact);
  await dateRange.click();
  await page.getByRole('option', { name: 'Custom', exact: true }).click();
  await page.mouse.move(1, 1);
  await finishTransitions();
  for (const label of ['Start date', 'End date']) {
    const picker = page.getByRole('combobox', { name: label });
    assert.deepEqual(await surface(picker), normal, label + ' matches the preset picker');
    assert.equal(await picker.innerText(), label);
  }
  await screen('analytics-custom');
  await dateRange.click();
  await page.getByRole('option', { name: 'Last 30 days', exact: true }).click();
  await page.goto('/ai?directory&demo&tab=analytics&with-runs&usage-only');
  await filter.click();
  await agents.getByRole('button', { name: 'Sky', exact: true }).click();
  await page.keyboard.press('Escape');
  await page.getByText(/AI usage was recorded on 1 day with no runs/).waitFor();
  assert.equal(await link.count(), 0, 'An independent usage event does not make a run');
  await choose('Time working');
  await page.getByText('No work time recorded for these dates and filters.', { exact: true }).waitFor();
  if (await page.getByRole('heading', { name: 'Time accounting', exact: true }).count()) {
    assert(await page.getByText(/No turn duration was recorded for these dates and filters\./).isVisible());
  }
  await screen('analytics-usage-only');
  await button('Filter, 1 active').click();
  await panel.getByRole('button', { name: 'Clear all' }).click();
  await filter.waitFor();
  assert.equal(await page.getByText('No work time recorded for these dates and filters.', { exact: true }).count(), 0);
  // Use the non-demo reader as well. The browser can reach only these
  // synthetic routes. No message body or individual chat timestamps.
  let today = '';
  let runs90 = 0;
  let questions90 = 0;
  let windows90 = 0;
  let prior90 = 0;
  let refreshFails = false;
  let priorRacedCurrent = false;
  const retry = Promise.withResolvers<void>();
  const windowRefresh = Promise.withResolvers<void>();
  const days = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000) + 1;
  await page.route('**/rest/v1/**', async route => {
    const resource = new URL(route.request().url()).pathname.split('/').pop();
    const respond = (json: unknown) => route.fulfill({ json });
    if (resource === 'agent_run_stats') {
      const { p_start: start, p_end: day } = route.request().postDataJSON();
      if (days(start, day) === 30 && day > today) today = day;
      if (days(start, day) === 90) {
        if (day === today) {
          runs90++;
          if (runs90 === 1) return route.fulfill({ status: 500, json: { code: '57014', message: 'canceling statement due to statement timeout' } });
          if (refreshFails) return route.fulfill({ status: 500, json: { code: '57014', message: 'canceling statement due to statement timeout' } });
          if (runs90 === 5) await retry.promise;
        } else {
          prior90++;
          if (runs90 < 2) priorRacedCurrent = true;
          if (prior90 === 2) return route.fulfill({ status: 400, json: { message: 'Previous period unavailable' } });
        }
      }
      return respond({
        roster: [[DEMO_ATLAS, true, 'Casey'], ['a1a1a1a1-0099-4000-8000-000000000099', false, null]],
        groups: [[DEMO_ATLAS, null, null, null, day, 2, 0, 0, 90000, 0, 0, 0, 0, 0, 0, 2]],
        chats: [[DEMO_ATLAS, day, 3, 2, 30000]], spend: [], failures: [],
      });
    }
    if (resource === 'agent_question_stats') {
      const { p_start, p_end } = route.request().postDataJSON();
      if (days(p_start, p_end) === 90) questions90++;
      return respond({ scope: 'all', groups: [] });
    }
    if (resource === 'agent_analytics_window_v2') {
      const { p_from, p_to } = route.request().postDataJSON();
      if (days(p_from.slice(0, 10), p_to.slice(0, 10)) === 92 && ++windows90 === 3) await windowRefresh.promise;
      return respond({ version: 2, turns: [], usage_hours: [], session_usage: [], events: [] });
    }
    if (resource === 'analytics_tracking_starts') return respond([{ started_at: '2026-01-01T00:00:00Z' }]);
    if (resource === 'task_reopens' || resource === 'provider_plans') return respond([]);
    return route.fallback();
  });
  await page.goto('/ai?directory&tab=analytics&with-runs');
  await page.getByText(/Runs include 2 silent checks/).waitFor();
  const measures = await items.allTextContents();
  assert(measures.some(text => /Time working.*2m/.test(text)), JSON.stringify(measures));
  assert(measures.some(text => /Chat replies.*3/.test(text)));
  assert(measures.some(text => /Runs.*2/.test(text)));
  await page.getByText(/1 reply has no recorded time/).waitFor();
  await choose('Chat replies');
  await chart.press('End');
  assert.match(await chart.getAttribute('aria-valuetext') ?? '', /\b3\b/);
  await choose('Time working');
  await page.getByText(/Includes recorded time for runs and direct chat replies/).waitFor();
  await filter.click();
  await personal.getByRole('button', { name: 'Atlas P. · Casey', exact: true }).click();
  assert.equal(await panel.getByText('Sky', { exact: true }).count(), 0, 'Only authorized agents appear');
  await screen('analytics-recorded');
  await page.keyboard.press('Escape');
  await page.reload();
  await button('Filter, 1 active').waitFor();
  assert.equal(new URL(await link.getAttribute('href') ?? '', 'https://pm.example').searchParams.get('agent'), DEMO_ATLAS);
  await button('Filter, 1 active').click();
  await panel.getByRole('button', { name: 'Clear all' }).click();
  await filter.waitFor();
  await page.keyboard.press('Escape');
  const pickRange = async (days: number) => {
    await dateRange.click();
    await page.getByRole('option', { name: 'Last ' + days + ' days', exact: true }).click();
  };
  const ready = page.getByText(/Runs include 2 silent checks/);
  await pickRange(90);
  await ready.waitFor();
  await compare.waitFor();
  assert.equal(runs90, 2, 'A statement timeout recovers once without a reload');
  assert(!priorRacedCurrent, 'Previous-period stats do not compete with the current read');
  await pickRange(30);
  await ready.waitFor();
  await pickRange(90);
  await ready.waitFor();
  assert.equal(runs90, 2, 'Switching back reuses the fresh 90-day figures');
  assert.equal(windows90, 1, 'A slow runs request does not refetch the event window');
  assert(questions90 > 0 && questions90 <= 2, 'At most one question read per period');

  // Age the cached report, then fail just its refresh. Keep the dated
  // figures visibly stale and let the person recover without reloading.
  await pickRange(30);
  refreshFails = true;
  await page.clock.setFixedTime(new Date(now.getTime() + 65_000));
  await pickRange(90);
  const stale = page.getByText(/Could not refresh/);
  await stale.waitFor();
  assert.equal(runs90, 4, 'A persistent timeout stops after one retry');
  assert.equal(prior90, 1, 'An expired comparison waits while the current report refreshes and after it fails');
  assert(await ready.isVisible(), 'A failed background refresh keeps the labelled earlier answer');
  await screen('analytics-refresh');
  refreshFails = false;
  const retryStarted = page.waitForRequest('**/rpc/agent_run_stats');
  await button('Try again').click();
  await retryStarted;
  await stale.waitFor({ state: 'hidden' });
  await ready.waitFor();
  assert.equal(runs90, 5);
  assert.equal(prior90, 1, 'The comparison waits for the manual retry to finish');
  retry.resolve();
  await page.getByText(/Could not load the previous period/).waitFor();
  assert(await ready.isVisible(), 'A failed comparison keeps the current report');
  await screen('analytics-prior');
  await button('Try again').click();
  await compare.waitFor();
  assert.equal(runs90, 5, 'Retrying the comparison leaves the current report alone');
  assert.equal(prior90, 3);

  await pickRange(30);
  await page.clock.setFixedTime(new Date(now.getTime() + 130_000));
  const windowStarted = page.waitForRequest('**/rpc/agent_analytics_window_v2');
  await pickRange(90);
  await windowStarted;
  await ready.waitFor();
  assert.equal(prior90, 3, 'An aged event window also gets priority over the comparison');
  windowRefresh.resolve();
  await page.getByText(/Could not load the previous period/).waitFor({ state: 'hidden' });
  await compare.waitFor();
  assert.equal(prior90, 4, 'A fresh comparison follows the selected window');
  await page.clock.setFixedTime(now);
  await pickRange(30);
  console.log('Passed analytics', page.viewportSize()?.width);
}
