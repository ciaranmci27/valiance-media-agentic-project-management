import assert from 'node:assert/strict';
import type { Page } from 'playwright-core';

/** Compare absolute positions through an actual tab change, with a scrollable queue. */
export async function exerciseHeader(page: Page) {
  await page.goto('/ai?directory&edit');
  await page.evaluate(() => localStorage.setItem('fixture-edits', JSON.stringify(Array.from({ length: 24 }, (_, n) => ({
    id: 'suggestion-' + n, project_id: 'site', proposed_by: 'dev', title: 'Review suggestion ' + n, status: 'pending',
    priority: 'medium', description: 'Review this task.', created_at: new Date().toISOString(),
  })))));
  await page.getByRole('link', { name: 'New agent', exact: true }).waitFor();
  await page.getByRole('link', { name: "See what's new" }).waitFor();
  await page.evaluate(() => document.fonts.ready);
  const read = () => page.evaluate(async () => {
    const frames = [];
    for (let i = 0; i < 4; i++) {
      await new Promise(requestAnimationFrame);
      frames.push(['header h1', 'header p', '#ai-tab-suggestions', '#ai-tab-agents', '[role="tabpanel"]:not([hidden])'].map(selector => {
        const { x, y } = document.querySelector(selector)!.getBoundingClientRect();
        return [x, y];
      }));
    }
    return frames;
  });
  const shifts: string[] = [];
  for (const width of [1920, 1280, 1024, 834, 640, 480, 430, 390, 320, 1440, 410]) {
    await page.evaluate(scaled => { document.documentElement.style.fontSize = scaled ? '19px' : ''; }, width === 1440 || width === 410);
    await page.setViewportSize({ width, height: 900 });
    const before = (await read()).at(-1)!;
    for (const name of ['Suggestions', 'Agents']) {
      await page.getByRole('tab', { name, exact: true }).click();
      if (name === 'Suggestions') await page.getByText('Review suggestion 0', { exact: true }).first().waitFor();
      for (const frame of await read()) {
        if (JSON.stringify(before) !== JSON.stringify(frame)) {
          shifts.push(width + ' ' + name + ' ' + JSON.stringify({ before, frame }));
          break;
        }
      }
    }
  }
  assert.deepEqual(shifts, [], 'Switching between Agents and populated Suggestions keeps the header, tabs and first card steady');
}
