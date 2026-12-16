import type { Page } from 'playwright-core';
import { gotoReady } from './browser';
import { check, equal, step } from './harness';

/** Exercise the real dock and thread without sending mail, chat messages or model requests. */
export async function chatScroll(page: Page) {
  const path = '**/api/workspace/app-chat/**';
  const agent = { id: '55a94361-33b0-4ead-b26b-6d4c164dc55e', name: 'Atlas', kind: 'assistant', state: 'ready' };
  const messages = Array.from({ length: 48 }, (_, i) => ({
    id: crypto.randomUUID(), from: i % 2 ? 'agent' : 'me', text: `Project update ${i}`,
    at: new Date(Date.now() - (50 - i) * 60000).toISOString(), provider: 'app',
    refs: [], quotes: [], attachments: [], status: i % 2 ? null : 'answered',
  }));
  const read_at = new Date().toISOString();
  await page.route(path, route => route.fulfill({ json: { data: {
    chats: [{ agent, unread: 0, read_at, last_message: messages.at(-1) }],
    agent, read_at, messages, statuses: [], examples: [], ref_items: {}, has_more: false,
  } } }));
  try {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await gotoReady(page, '/dashboard');
    // Make the page scroll even on a fresh install.
    await page.getByRole('main').evaluate(el => { el.style.minHeight = '350vh'; });
    await page.evaluate(agentId => {
      window.scrollTo(0, 360);
      window.dispatchEvent(new CustomEvent('pm:open-ask', { detail: { agentId } }));
    }, agent.id);
    const log = page.getByRole('log', { name: /Conversation with Atlas/ });
    await log.getByText('Project update 47', { exact: true }).waitFor();
    const frame = page.locator('[data-ask-dock]');
    const box = frame.locator('textarea').first();
    const top = await box.evaluate(el => el.getBoundingClientRect().top);
    check(await log.evaluate(el => el.scrollHeight > el.clientHeight), 'Long conversation overflows');
    // In the regression, absolutely positioned message labels escaped the log
    // and made a second, scrollable area the height of the entire conversation.
    const extra = await log.evaluate(el => {
      for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
        if (p.clientHeight && p.scrollHeight > p.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(p).overflowY)) return true;
      }
      return false;
    });
    check(!extra, 'Only the message list scrolls inside the dock');
    equal(await page.evaluate(() => window.scrollY), 360, 'Opening keeps the page in the viewport');
    const bar = page.locator('[data-page-scrollbar]');
    check(await bar.evaluate(el => el.clientWidth > 0 && el.scrollHeight === document.documentElement.scrollHeight),
      'The page scrollbar can travel the full height of the page');
    check(await frame.evaluate(el => {
      const rect = document.querySelector('[data-page-scrollbar]')!.getBoundingClientRect();
      return Math.abs(el.getBoundingClientRect().left - rect.right) < 1 && rect.width > 0
        && document.elementFromPoint(rect.right - 2, 120)?.closest('[data-page-scrollbar]');
    }), 'The page scrollbar is clickable just left of the resize handle');
    await log.evaluate(el => { el.scrollTop = 0; });
    await page.evaluate(() => window.scrollBy(0, 240));
    await page.waitForFunction(() => document.querySelector('[data-page-scrollbar]')?.scrollTop === 600);
    equal(await log.evaluate(el => el.scrollTop), 0, 'Page scrolling keeps the message position');
    equal(await box.evaluate(el => el.getBoundingClientRect().top), top, 'The composer stays put');
    // Follow a fragment and let the browser restore this history entry.
    await page.evaluate(() => {
      const target = document.createElement('div');
      target.id = 'chat-scroll-target';
      target.style.cssText = 'position:absolute;top:1800px;width:1px;height:1px';
      document.querySelector('main')!.appendChild(target);
      location.hash = target.id;
    });
    await page.waitForFunction(() => window.scrollY >= 1700);
    await page.goBack();
    await page.waitForFunction(() => window.scrollY === 600 && document.querySelector('[data-page-scrollbar]')?.scrollTop === 600);
    // The invoice preview locks the page and releases it again. The body
    // must remain content-sized for Settings hash links during late loads.
    await page.evaluate(() => { document.body.style.overflow = 'hidden'; });
    await bar.waitFor({ state: 'hidden' });
    await page.evaluate(() => {
      document.body.style.overflow = 'unset';
      document.querySelector('main')!.style.minHeight = '400vh';
    });
    await bar.waitFor({ state: 'visible' });
    await page.waitForFunction(() => document.querySelector('[data-page-scrollbar]')?.scrollHeight === 4 * innerHeight);
    check(await page.evaluate(() => document.body.clientHeight >= innerHeight * 4), 'Page growth resizes the body');
    await bar.evaluate(el => { el.scrollTop = 780; });
    await page.waitForFunction(() => window.scrollY === 780);
    // The next drag movement can precede the viewport's last scroll event.
    await bar.evaluate(el => {
      el.scrollTop = 820;
      window.dispatchEvent(new Event('scroll'));
    });
    await page.waitForFunction(() => window.scrollY === 820);
    await box.press('Escape');
    await frame.waitFor({ state: 'detached' });
    equal(await page.evaluate(() => window.scrollY), 820, 'Closing keeps the page position');
    step('Browser: the dock and the page scroll independently');
  } finally {
    await page.unroute(path);
    await page.emulateMedia({ reducedMotion: null });
  }
}
