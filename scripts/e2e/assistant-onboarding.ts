/**
 * From app, against a local forced demo with Agents on:
 * E2E_BASE_URL=http://127.0.0.1:3011 ../node_modules/.bin/tsx --tsconfig tsconfig.mcp-test.json scripts/e2e/assistant-onboarding.ts [--screenshots]
 * Scenario 08 covers welcome and persistence, which demo mode deliberately skips.
 */
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import type { Page } from 'playwright-core';
import { findBrowser, gotoReady, launch } from './browser';

const capture = process.argv.includes('--screenshots');

async function screen(page: Page, name: string, width: number, theme: string) {
  const layout = await page.evaluate(async () => {
    await document.fonts.ready;
    const root = document.documentElement;
    const main = document.querySelector('main');
    return {
      theme: root.dataset.theme, width: window.innerWidth,
      overflow: Math.max(root.scrollWidth - root.clientWidth, main ? main.scrollWidth - main.clientWidth : 0),
    };
  });
  assert.equal(layout.theme, theme);
  assert.equal(layout.width, width);
  assert(layout.overflow <= 1, `${name} overflows horizontally by ${layout.overflow}px`);
  if (capture) {
    await mkdir('.playwright', { recursive: true });
    await page.screenshot({ path: `.playwright/assistant-${name}-${width}-${theme}.png`, animations: 'disabled', fullPage: true });
  }
}

async function demo(page: Page, width: number, theme: 'light' | 'dark') {
  await page.setViewportSize({ width, height: width === 390 ? 844 : 1080 });
  await page.emulateMedia({ colorScheme: theme });
  await gotoReady(page, '/ai?tab=setup');
  await page.getByText('Sample assistants: changes are off in the demo.', { exact: true }).first().waitFor();
  const server = page.locator('#ai-server');
  await server.getByRole('heading', { name: 'AI server', exact: true }).waitFor();
  assert.equal(await server.getByRole('link', { name: /^(Set up your AI|Continue setup|Fix it|Manage)$/ }).count(), 0, 'The demo has no server to connect');
  await page.locator('#assistant-setups').getByText('Who gets an assistant', { exact: true }).waitFor();
  await screen(page, 'setup', width, theme);

  const advanced = page.locator('#ai-server-options-toggle');
  const keys = server.getByRole('link', { name: 'Manage keys' });
  assert(!await keys.isVisible(), 'Key management starts collapsed');
  await advanced.click();
  await keys.waitFor();
  await advanced.click();
  await keys.waitFor({ state: 'hidden' });
  const choices = page.getByRole('group', { name: 'What would you like to set up?' });
  assert.equal(await choices.count(), 0);
  await page.locator('#assistant-status').getByRole('link', { name: /^(View them|See which)$/ }).click();
  await page.getByRole('tablist', { name: 'AI', exact: true }).getByRole('tab', { name: 'Agents', exact: true, selected: true }).waitFor();

  // A direct link to the server setup says why it is not here, and never claims a reply worked.
  await gotoReady(page, '/setup/ai');
  await page.getByRole('heading', { name: 'Not in the sample workspace', exact: true }).waitFor();
  assert.equal(await page.getByRole('heading', { name: /^(Your AI is running|It works|Your server is connected)$/ }).count(), 0);
  await screen(page, 'setup-ai', width, theme);
  await page.getByRole('button', { name: 'Back to AI Agents', exact: true }).click();
  await page.waitForURL(url => url.pathname === '/ai');

  await gotoReady(page, '/ai?tab=assistant');
  const views = page.getByRole('tablist', { name: 'Assistant sections' });
  await views.getByRole('tab', { name: 'Overview', selected: true }).waitFor();
  await screen(page, 'home', width, theme);
  await views.getByRole('tab', { name: 'Abilities' }).click();
  await page.getByRole('heading', { name: 'When it asks first' }).waitFor();
  await screen(page, 'abilities', width, theme);

  // Setting it up, full screen. The sample assistant is set up already, so the demo looks through it.
  await gotoReady(page, '/setup/assistant');
  await page.getByRole('heading', { name: 'Sage is set up' }).waitFor();
  await page.getByRole('button', { name: 'Look through setup' }).click();
  await page.getByRole('heading', { name: 'Name your assistant' }).waitFor();
  await screen(page, 'setup-name', width, theme);
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await page.getByRole('heading', { name: 'What should Sage help with?' }).waitFor();
  await screen(page, 'setup-help', width, theme);
  console.log(`Passed assistant onboarding, ${width}px ${theme}`);
}

async function main() {
  const url = new URL(process.env.E2E_BASE_URL || 'about:blank');
  assert(url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname) && url.port &&
    !url.username && !url.password && url.pathname === '/' && !url.search && !url.hash,
  'Set E2E_BASE_URL to the isolated local demo origin with its port');
  const found = findBrowser();
  assert(found.path, 'A local browser is required for the demo regression');
  const session = await launch(found.path, url.origin);
  try {
    await session.context.route('**/*', route => {
      const request = route.request();
      return new URL(request.url()).origin === url.origin && ['GET', 'HEAD'].includes(request.method())
        ? route.continue() : route.abort();
    });
    for (const width of [1920, 390]) {
      for (const theme of ['light', 'dark'] as const) await demo(session.page, width, theme);
    }
  } finally {
    await session.close();
  }
}

void main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
