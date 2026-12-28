/** tsx --tsconfig tsconfig.mcp-test.json scripts/e2e/payroll-payment.ts [--static=dir] [--screenshots] [--only=390-dark]
 * Recording a team payment in the real pay panel with made-up people: what is posted, and what must never be. No account, no writes. */
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { readFile, readdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { build } from 'esbuild';
import type { Page } from 'playwright-core';
import { findBrowser, launch } from './browser';

const origin = 'http://payroll.test';
const built = process.argv.find((arg) => arg.startsWith('--static='))?.slice(9) || '.next/static';
const only = process.argv.find((arg) => arg.startsWith('--only='))?.slice(7);
const shots = process.argv.includes('--screenshots');
let theme = 'light';

async function assets() {
  const files = (await readdir(built, { recursive: true })).filter((path) => path.endsWith('.css'));
  const css = (await Promise.all(files.map((file) => readFile(resolve(built, file), 'utf8')))).join('\n');
  assert(css.includes('.glass-card'), 'Build PM first, or pass --static with its built CSS');
  const providers = resolve(__dirname, 'payroll-fixture/providers.ts');
  const alias = Object.fromEntries(['@/lib/auth-context', '@/lib/demo-context', '@/lib/store'].map((name) => [name, providers]));
  for (const name of ['react', 'react-dom']) alias[name] = resolve(require.resolve(name + '/package.json'), '..');
  const js = await build({ entryPoints: [resolve(__dirname, 'payroll-fixture/page.tsx')], tsconfig: 'tsconfig.json', bundle: true, write: false,
    alias, define: { 'process.env': JSON.stringify({ NODE_ENV: 'production' }) } });
  return { css, js: js.outputFiles[0].text };
}

const dialog = (page: Page) => page.getByRole('dialog', { name: 'Record team payment' });
const record = (page: Page) => dialog(page).getByRole('button', { name: 'Record payment' });
const amount = (page: Page) => dialog(page).getByRole('spinbutton', { name: 'Amount' });
const says = (page: Page, message: string) => page.getByRole('status').getByText(message, { exact: true }).waitFor();
const writes = (page: Page) => page.evaluate(() => (window as unknown as { writes: unknown[] }).writes);

async function openPay(page: Page, person: string, query = '') {
  await page.goto('/?' + query, { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: 'Pay actions for ' + person }).click();
  await page.getByRole('menuitem', { name: 'Record payment' }).click();
  await dialog(page).waitFor();
}
async function capture(page: Page, name: string) {
  if (shots) await page.screenshot({ path: `.playwright/payroll/${name}-${page.viewportSize()!.width}-${theme}.png` });
}
async function refusedHere(page: Page, message: string) {
  await says(page, message);
  await page.waitForTimeout(200);
  assert.deepEqual(await writes(page), [], 'Nothing is posted');
  assert(await dialog(page).isVisible(), 'The dialog stays open');
}

const payout = (total: number, allocations: unknown[], more = {}) => ({
  action: 'payout', member_id: 'nadia', payment_date: '2026-12-25', amount: total, payment_method: '', reference: '', allocations, ...more,
});
// The deduction first, then the oldest claim first. Each list sums to its payment.
const inFull = [
  { adjustment_id: 'laptop', allocated_amount: -40 }, { time_entry_id: 'time', allocated_amount: 100 },
  { share_earning_id: 'share', allocated_amount: 60 }, { adjustment_id: 'bonus', allocated_amount: 80 },
];
const inPart = [
  { adjustment_id: 'laptop', allocated_amount: -40 }, { time_entry_id: 'time', allocated_amount: 100 }, { share_earning_id: 'share', allocated_amount: 30 },
];

async function paid(page: Page) {
  await openPay(page, 'Nadia Brook');
  assert.equal(await amount(page).inputValue(), '200', 'The dialog starts at what is owed');
  await dialog(page).getByRole('button', { name: 'Advanced' }).click();
  await dialog(page).getByLabel('Payment method').fill('ACH');
  await dialog(page).getByLabel('Reference').fill('TR-1024');
  await capture(page, 'dialog');
  await record(page).click();
  await says(page, 'Payment recorded');
  await dialog(page).waitFor({ state: 'hidden' });
  await capture(page, 'paid');
  assert.deepEqual(await writes(page), [payout(200, inFull, { payment_method: 'ACH', reference: 'TR-1024' })]);

  await openPay(page, 'Nadia Brook');
  await amount(page).fill('90');
  await record(page).click();
  await says(page, 'Payment recorded');
  assert.deepEqual(await writes(page), [payout(90, inPart)]);
}

async function notPaid(page: Page) {
  // Owed counts a deduction taken twice, but a payment can only go to earnings.
  await openPay(page, 'Owen Pike');
  assert.equal(await amount(page).inputValue(), '130');
  await record(page).click();
  await refusedHere(page, 'The payment could not be allocated to approved earnings');
  await capture(page, 'not-allocated');

  const outOfRange = 'Payment must be positive and no more than the current balance';
  for (const value of ['', '0', '200.01']) {
    await openPay(page, 'Nadia Brook');
    await amount(page).fill(value);
    await record(page).click();
    await refusedHere(page, outOfRange);
  }
}

async function again(page: Page) {
  await openPay(page, 'Nadia Brook', 'refuse');
  await record(page).click();
  await says(page, 'These earnings were just paid');
  assert(await dialog(page).isVisible(), 'A refused payment keeps the dialog open');
  await capture(page, 'refused');
  await record(page).click();
  await says(page, 'Payment recorded');
  assert.deepEqual(await writes(page), [payout(200, inFull), payout(200, inFull)]);

  await openPay(page, 'Nadia Brook');
  await record(page).evaluate((button: HTMLButtonElement) => { button.click(); button.click(); });
  await says(page, 'Payment recorded');
  await page.waitForTimeout(200);
  assert.deepEqual(await writes(page), [payout(200, inFull)], 'A fast double press pays once');
}

async function main() {
  const found = findBrowser();
  assert(found.path, 'No browser');
  const files = await assets();
  if (shots) mkdirSync('.playwright/payroll', { recursive: true });
  const session = await launch(found.path, origin);
  const { page } = session;
  const errors: string[] = [];
  page.setDefaultTimeout(10_000);
  page.on('pageerror', (error) => errors.push(error.stack ?? error.message));
  try {
    await page.route('**/*', async (route) => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      if (url.pathname === '/style.css') return route.fulfill({ contentType: 'text/css', body: files.css });
      if (url.pathname === '/app.js') return route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: files.js });
      const font = url.pathname.match(/media\/([\w.-]+\.woff2)$/)?.[1];
      if (font) return route.fulfill({ contentType: 'font/woff2', path: resolve(built, 'media', font) });
      if (!route.request().isNavigationRequest()) return route.abort();
      return route.fulfill({ contentType: 'text/html', body:
        `<!doctype html><html style="--font-dm-sans: 'DM Sans'; --font-dm-mono: 'DM Mono'" data-theme="${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><link rel="stylesheet" href="/style.css"></head>
          <body class="font-sans antialiased bg-surface"><main></main><script src="/app.js"></script></body></html>` });
    });
    await page.clock.setFixedTime(new Date('2026-12-25T18:00:00Z'));
    await page.emulateMedia({ reducedMotion: 'reduce' });
    for (theme of ['light', 'dark']) for (const width of [1440, 390]) {
      if (only && only !== `${width}-${theme}`) continue;
      await page.setViewportSize({ width, height: 900 });
      for (const [name, scenario] of Object.entries({ paid, notPaid, again })) {
        await scenario(page);
        assert.deepEqual(errors, []);
        console.log('ok', name, width, theme);
      }
    }
  } catch (error) {
    console.error(errors.join('\n'));
    throw error;
  } finally {
    await session.close();
  }
}

main().catch((error) => { console.error(error); process.exit(1); });
