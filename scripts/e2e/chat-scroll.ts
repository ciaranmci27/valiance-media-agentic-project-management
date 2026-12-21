import type { Page, Request } from 'playwright-core';
import { gotoReady } from './browser';
import { check, equal, step, waitFor } from './harness';

/** Exercise the real dock and thread without sending mail, chat messages or model requests. */
export async function chatScroll(page: Page) {
  const path = '**/api/workspace/app-chat/**';
  const agent = { id: '55a94361-33b0-4ead-b26b-6d4c164dc55e', name: 'Atlas', kind: 'assistant', state: 'ready' };
  const messages = Array.from({ length: 48 }, (_, i) => ({
    id: crypto.randomUUID(), from: i % 2 ? 'agent' : 'me', text: `Project update ${i}`,
    at: new Date(Date.now() - (50 - i) * 60000).toISOString(), provider: 'app',
    refs: [], quotes: [], attachments: [], status: i % 2 ? null : 'answered',
  }));
  const read_at = messages[0].at;
  const marksRead = (request: Request) => request.method() === 'POST' && request.url().endsWith('/read') && !request.postDataJSON()?.seen_only;
  let read = false;
  await page.route(path, route => {
    if (marksRead(route.request())) read = true;
    if (new URL(route.request().url()).pathname.endsWith('/unread')) {
      return route.fulfill({ json: { data: { unread: read ? 0 : 24, agents: read ? [] : [agent.id], available: true } } });
    }
    return route.fulfill({ json: { data: {
      chats: [{ agent, unread: 24, read_at, last_message: messages.at(-1) }],
      agent, read_at, messages, statuses: [], examples: [], ref_items: {}, has_more: false,
    } } });
  });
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
    const composer = frame.locator('.chat-composer');
    // Stop with the newest answer behind the rounded input. Only scrolling
    // past the fade should acknowledge the unread conversation.
    await log.evaluate(async el => {
      const latest = [...el.querySelectorAll('[data-message-id]')].at(-1)!;
      // Approach like a real scroll. Skipped groups acquire their actual
      // height as they come on screen, changing the bottom of a long log.
      await document.fonts.ready;
      const edge = el.getBoundingClientRect().bottom;
      for (let i = 0; i < 40; i++) {
        const remaining = latest.getBoundingClientRect().top - edge;
        if (remaining <= 160) break;
        el.scrollTop += Math.min(remaining - 140, el.clientHeight / 2);
        await new Promise(requestAnimationFrame);
        await new Promise(requestAnimationFrame);
      }
      el.scrollTop += latest.getBoundingClientRect().top - edge + 4;
      await new Promise(requestAnimationFrame);
      await new Promise(requestAnimationFrame);
      if (Math.abs(latest.getBoundingClientRect().top - edge + 4) > 2) throw Error('The newest reply did not reach the covered edge');
    });
    // Give a premature read the same opportunity to reach the route as a real one.
    const premature = !read && await page.waitForRequest(marksRead, { timeout: 500 })
      .catch(error => { if (error.name !== 'TimeoutError') throw error; return null; });
    check(!premature && !read, 'A reply behind the composer remains unread');
    await log.evaluate(el => { el.scrollTop = el.scrollHeight; });
    await waitFor('the visible reply is marked read', async () => read);
    const layout = await composer.evaluate(el => {
      const style = getComputedStyle(el);
      const thread = el.closest('[data-chat-thread]')!;
      const log = thread.querySelector('[role="log"]')!;
      const input = el.querySelector('form')!.getBoundingClientRect();
      const last = log.querySelector('[aria-label="Messages"]')!.getBoundingClientRect();
      return { line: style.borderTopWidth, backdrop: style.backgroundColor, fill: style.backgroundImage,
        overlap: log.getBoundingClientRect().bottom - input.top, gap: input.top - last.bottom };
    });
    check(layout.line === '0px' && layout.backdrop === 'rgba(0, 0, 0, 0)' && layout.fill === 'none',
      'The composer has no full-width divider or backdrop', layout);
    check(layout.overlap > 0 && layout.gap >= 12, 'History scrolls under the rounded edge, with room for the latest answer', layout);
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
    await waitFor('the bar to follow page scrolling', () => bar.evaluate(el => el.scrollTop === 600));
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
    await waitFor('the fragment target', () => page.evaluate(() => window.scrollY >= 1700));
    await page.goBack();
    // Poll from the runner. The production page blocks string evaluation after Back.
    await waitFor('Back to restore the page and bar', () => bar.evaluate(el => window.scrollY === 600 && el.scrollTop === 600));
    // The invoice preview locks the page and releases it again. The body
    // must remain content-sized for Settings hash links during late loads.
    await page.evaluate(() => { document.body.style.overflow = 'hidden'; });
    await bar.waitFor({ state: 'hidden' });
    await page.evaluate(() => {
      document.body.style.overflow = 'unset';
      document.querySelector('main')!.style.minHeight = '400vh';
    });
    await bar.waitFor({ state: 'visible' });
    await waitFor('the bar to track page growth', () => bar.evaluate(el => el.scrollHeight === 4 * innerHeight));
    check(await page.evaluate(() => document.body.clientHeight >= innerHeight * 4), 'Page growth resizes the body');
    await bar.evaluate(el => { el.scrollTop = 780; });
    await waitFor('the page to follow the bar', () => page.evaluate(() => window.scrollY === 780));
    // The next drag movement can precede the viewport's last scroll event.
    await bar.evaluate(el => {
      el.scrollTop = 820;
      window.dispatchEvent(new Event('scroll'));
    });
    await waitFor('the newest scroll position', () => page.evaluate(() => window.scrollY === 820));
    await box.press('Escape');
    await frame.waitFor({ state: 'detached' });
    equal(await page.evaluate(() => window.scrollY), 820, 'Closing keeps the page position');
    step('Browser: the dock and the page scroll independently');
  } finally {
    await page.unroute(path);
    await page.emulateMedia({ reducedMotion: null });
  }
}
