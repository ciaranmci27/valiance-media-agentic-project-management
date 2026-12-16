import type { Page } from 'playwright-core';
import { check, equal, step } from './harness';

/** On the signed-in dashboard. Override the browser's env() values, leaving app CSS intact. */
export async function mobileEdges(page: Page) {
  const viewport = await page.locator('meta[name="viewport"]').getAttribute('content');
  check(viewport?.includes('viewport-fit=cover'), 'The app requests the full viewport', viewport);
  const original = page.viewportSize();
  // The installed playwright-core types predate this experimental CDP command.
  type SafeArea = { send(method: 'Emulation.setSafeAreaInsetsOverride', params: {
    insets: Partial<Record<'top' | 'bottom' | 'left' | 'right', number>>;
  }): Promise<unknown> };
  const session = await page.context().newCDPSession(page);
  const cdp = session as typeof session & SafeArea;
  const menu = page.getByRole('button', { name: 'Open menu', exact: true });
  const close = page.getByRole('button', { name: 'Close menu', exact: true });
  try {
    for (const { width, height, top, bottom, side } of [
      { width: 390, height: 844, top: 59, bottom: 34, side: 0 },
      { width: 844, height: 390, top: 0, bottom: 21, side: 59 },
      { width: 390, height: 720, top: 0, bottom: 0, side: 0 },
    ]) {
      await page.setViewportSize({ width, height });
      await cdp.send('Emulation.setSafeAreaInsetsOverride', {
        insets: { top, bottom, left: side, right: side },
      });
      await menu.click();
      await close.waitFor();
      const box = await page.evaluate(async () => {
        const drawer = document.querySelector('aside[data-theme="dark"]')!;
        await Promise.all(drawer.getAnimations().map(animation => animation.finished));
        const rect = drawer.getBoundingClientRect();
        const trigger = document.querySelector('[aria-label="Open menu"]')!.getBoundingClientRect();
        const logo = drawer.querySelector('a')!.getBoundingClientRect();
        const account = drawer.lastElementChild!.getBoundingClientRect();
        const glow = getComputedStyle(document.body, '::before');
        const main = getComputedStyle(document.querySelector('main')!);
        return {
          left: rect.left, top: rect.top, bottom: rect.bottom, logoTop: logo.top, accountBottom: account.bottom,
          menuTop: trigger.top, menuLeft: trigger.left, rightPadding: parseFloat(main.paddingRight),
          navLeft: drawer.querySelector('nav')!.getBoundingClientRect().left,
          glow: glow.position === 'fixed' && glow.top === '0px' && glow.bottom === '0px' && glow.backgroundImage.includes('gradient'),
        };
      });
      check(box.glow, 'Ambient light reaches both edges');
      check(box.menuTop >= top && box.menuLeft >= side && box.rightPadding >= side, 'Page clears cutout', box);
      equal(box.left, 0, 'Drawer starts at the left edge');
      equal(box.top, 0, 'Drawer starts at the top edge');
      equal(box.bottom, height, 'Drawer reaches the bottom edge');
      check(box.logoTop >= top, 'Drawer header clears the cutout', box);
      equal(box.navLeft, side, 'Navigation follows the landscape inset');
      equal(box.accountBottom, height - bottom, 'Drawer footer follows the bottom inset');
      await page.mouse.click(width - 40, 2);
      await close.waitFor({ state: 'hidden' });
    }
  } finally {
    await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: {} });
    await cdp.detach();
    if (original) await page.setViewportSize(original);
  }
  step('The page and drawer paint to the edges while controls clear the cutout');
}
