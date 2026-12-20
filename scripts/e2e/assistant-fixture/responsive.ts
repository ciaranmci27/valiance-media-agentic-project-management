import assert from 'node:assert/strict';
import type { Page } from 'playwright-core';

/** Real components and responsive stylesheet, synthetic replies. Cover both sides of the shell changes. */
export const widths = [320, 359, 360, 390, 430, 568, 639, 640, 768, 834, 1023, 1024, 1180, 1280, 1440, 1920];
const cases = [
  ['agents', '', 'Company agents'],
  ['suggestions', '&tab=suggestions', 'No pending suggestions'],
  ['updates', '&demo&tab=activity', 'Agent updates'],
  ['runs', '&demo&tab=activity&view=runs', 'Runs'],
  ['decided', '&demo&tab=activity&view=decided', 'No recent decisions'],
  ['knowledge', '&tab=knowledge', 'Company knowledge'],
  ['analytics', '&demo&tab=analytics', 'Breakdown'],
  ['report', '&demo&tab=analytics&with-runs', 'See these runs'],
  ['budgets', '&demo&tab=budgets', 'Role budgets'],
  ['setup', '&demo&tab=setup', 'AI server'],
  ['member', '&member', 'No agent you can message yet'],
  ['personal', '&demo&tab=assistant', 'All agents'],
  ['settings', '&demo&tab=assistant&view=settings', 'All agents'],
] as const;

export async function exerciseResponsive(page: Page) {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const failures = new Set<string>();
  const mode = process.argv.find(arg => arg.startsWith('--surface='))?.split('=')[1];
  const theme = await page.evaluate(() => document.documentElement.dataset.theme);
  for (const [name, query, anchor] of cases) {
    if (mode && name !== mode) continue;
    await page.goto('/ai?directory' + query);
    await page.getByText(anchor, { exact: !['agents', 'analytics'].includes(name) }).first().waitFor();
    await page.evaluate(() => document.fonts.ready);
    if (name === 'agents') {
      await page.getByRole('button', { name: 'Manage', exact: true }).waitFor();
      const action = page.locator('header a[href*="/ai/agents/new"]');
      assert.equal(await page.locator('header a[href^="/guides/"]').count(), 0, 'Directory guides belong with their sections');
      assert.equal(await action.innerText(), 'New');
      assert.equal(await action.getAttribute('aria-label'), 'New agent');
    }
    if (name === 'personal' || name === 'settings') {
      const header = page.locator('header').first();
      const back = header.getByRole('link', { name: 'All agents', exact: true });
      const title = header.getByRole('heading', { level: 1 });
      const guide = header.getByRole('link', { name: 'Guide, How your assistant works', exact: true });
      assert.equal(await guide.getAttribute('href'), '/guides/your-assistant', 'The profile guide returns to the assistant');
      assert.equal(await header.locator('a[href^="/guides/"]').count(), 1);
      assert((await back.boundingBox())!.y < (await title.boundingBox())!.y, 'Back belongs above the profile name');
      assert((await back.getAttribute('href'))?.startsWith('/ai?tab=agents'));
    }
    if (name === 'member') assert.equal(await page.locator('a[href*="/ai/agents/new"]').count(), 0);
    if (name === 'analytics' || name === 'report') await page.getByRole('combobox', { name: 'Date range' }).waitFor();
    for (const width of widths) {
      const height = width === 568 ? 320 : width < 640 ? 800 : width >= 1180 ? 980 : 900;
      await page.setViewportSize({ width, height });
      const issues = await page.evaluate(async () => {
        // The chart, compact controls and height fill recalculate from ResizeObserver.
        for (let i = 0; i < 3; i++) await new Promise(requestAnimationFrame);
        const issues: string[] = [];
        if (document.documentElement.scrollWidth > innerWidth + 1) issues.push('page overflow');
        for (const toolbar of document.querySelectorAll('.card-toolbar')) {
          for (const control of toolbar.querySelectorAll<HTMLElement>('[role="tablist"], [role="combobox"], .liquid-primary, .liquid-glass, .filter-trigger')) {
            if (control.offsetWidth && control.offsetHeight !== 36) issues.push('unexpected height: ' + control.innerText);
          }
          const filter = toolbar.querySelector<HTMLElement>('[aria-label^="Filter"]');
          if (filter?.offsetWidth && !filter.innerText.includes('Filter')) issues.push('missing filter label');
          const group = toolbar.querySelector<HTMLElement>('[role="tablist"]');
          if (group?.offsetWidth) {
            const peer = filter ?? toolbar.querySelector<HTMLElement>('button.liquid-glass');
            if (peer && Math.abs(group.getBoundingClientRect().top - peer.getBoundingClientRect().top) > 1)
              issues.push('view switch and actions split');
          }
        }
        const metric = document.querySelector<HTMLElement>('[aria-label^="Chart metric"]');
        if (metric) {
          const totals = document.querySelector<HTMLElement>('[aria-label="Report totals"]');
          if (totals && !totals.hasAttribute('aria-busy')) {
            const cells = Array.from(totals.querySelectorAll('li'));
            const rows = new Set(cells.map(cell => cell.offsetTop));
            if (cells.length % rows.size) issues.push('incomplete row of totals');
            if (totals.clientWidth < 512 && rows.size !== cells.length) issues.push('narrow totals are not a list');
            if (cells.length === 5 && totals.clientWidth >= 720 && rows.size !== 1) issues.push('five totals should fit side by side');
            for (const cell of cells) {
              if (cell.innerText.trim().split('\n').length > 2) issues.push('extra line in a total');
              if (Array.from(cell.querySelectorAll('span')).some(el => el.scrollWidth > el.clientWidth + 1)) issues.push('clipped total');
              if (totals.clientWidth < 512 && getComputedStyle(cell).boxShadow !== 'none') issues.push('stray divider in total');
            }
          }
          const filter = document.querySelector<HTMLElement>('[aria-labelledby="analytics-overview"] [aria-label^="Filter"]');
          const date = document.querySelector<HTMLElement>('[aria-label="Date range"]');
          if (date && filter && Math.abs(filter.getBoundingClientRect().top - date.getBoundingClientRect().top) > 5)
            issues.push('report controls split');
          if ([...metric.querySelectorAll<HTMLElement>('span')].some(el => el.scrollWidth > el.clientWidth + 1))
            issues.push('report metric truncated');
          const chart = document.querySelector('svg[role="slider"]');
          if (chart) {
            const labels = Array.from(chart.querySelectorAll('text')).filter(el => el.getAttribute('y') !== null && Number(el.getAttribute('y')) >= chart.clientHeight - 12);
            if (labels.some((el, i) => i > 0 && labels[i - 1].getBoundingClientRect().right + 2 > el.getBoundingClientRect().left))
              issues.push('date labels collide');
          }
        }
        for (const row of document.querySelectorAll<HTMLElement>('[role="tablist"]')) {
          if (!row.offsetWidth || row.scrollWidth <= row.clientWidth) continue;
          const active = row.querySelector('[role="tab"][aria-selected="true"]')?.getBoundingClientRect();
          const edge = row.getBoundingClientRect();
          if (active && (active.left < edge.left - 1 || active.right > edge.right + 1)) issues.push('active tab moved outside the row');
        }
        const title = document.querySelector('header h1')?.getBoundingClientRect();
        const createAgent = document.querySelector('header a[href*="/ai/agents/new"]');
        if (title && createAgent && title.bottom < createAgent.getBoundingClientRect().top) {
          issues.push('Keep the New action beside the title');
        }
        for (const el of document.querySelectorAll<HTMLElement>('section.glass-card, section.glass-card button, section.glass-card [role="tablist"], section.glass-card a, header button')) {
          const rect = el.getBoundingClientRect();
          const label = (el.getAttribute('aria-label') ?? el.innerText ?? '').trim().slice(0, 36);
          if (!rect.width || !rect.height || el.closest('[role="region"][aria-label="Agent org chart"]')) continue;
          if (el.closest('[hidden], .overflow-x-auto, [data-radix-scroll-area-viewport]')) continue;
          if (rect.left < -1 || rect.right > innerWidth + 1) issues.push('outside: ' + label);
          if (el.matches('section.glass-card') && el.scrollWidth > el.clientWidth + 1) issues.push('card overflow: ' + label);
          if (el.matches('button, a') && !el.matches('.truncate') && el.scrollWidth > el.clientWidth + 1) issues.push('clipped: ' + label);
          if (el.matches('.seg-track') && el.clientHeight > 40) issues.push('segmented control wrapped: ' + label);
        }
        return issues;
      });
      for (const issue of issues) failures.add(`${name} ${width}: ${issue}`);
      if (process.argv.includes('--screenshots') && ([320, 768, 1024, 1440].includes(width) || issues.length)) {
        await page.screenshot({ path: `.playwright/sizes/${name}-${width}-${theme}.png`, animations: 'disabled' });
      }
    }
    console.log('layout', name, theme, widths.length, [...failures].filter(f => f.startsWith(name + ' ')).slice(0, 6));
  }
  assert.deepEqual([...failures], []);
}
