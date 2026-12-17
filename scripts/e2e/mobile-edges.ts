import type { Page } from 'playwright-core';
import { check, equal, step } from './harness';

// iOS can keep a color sampled while the menu was open. Checking only the
// final DOM misses that. Check the same fixed surface in both states.
async function edgeColor(page: Page) {
  return page.locator('.app-top-edge').evaluate(el => {
    const body = document.body;
    const style = getComputedStyle(el);
    const rect = el.getBoundingClientRect();
    const workspace = body.getBoundingClientRect();
    if (style.position !== 'fixed' || rect.top !== 0 || rect.height < 12 || Number(style.zIndex) < 0 ||
      rect.left > workspace.left || rect.right < workspace.right ||
      style.backgroundColor !== getComputedStyle(body).backgroundColor) return null;
    return style.backgroundColor;
  });
}

// A matching CSS color alone missed the seam where the grain began. Read
// a small band on each side, averaging out individual grain and dither pixels.
async function checkBackgroundJoin(page: Page, y: number) {
  const png = await page.screenshot({
    clip: { x: 16, y: y - 3, width: 320, height: 6 }, scale: 'css',
    style: 'main.app-main { visibility: hidden !important }', // exclude banners and text
  });
  const differences = await page.evaluate(async bytes => {
    const image = await createImageBitmap(new Blob([new Uint8Array(bytes)], { type: 'image/png' }));
    const canvas = document.createElement('canvas');
    canvas.width = image.width;
    canvas.height = image.height;
    const context = canvas.getContext('2d')!;
    context.drawImage(image, 0, 0);
    image.close();
    const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
    const half = data.length / 2;
    return [0, 1, 2].map(channel => {
      let delta = 0;
      for (let i = channel; i < half; i += 4) delta += data[i] - data[i + half];
      return Math.abs(delta) / (half / 4);
    });
  }, [...png]);
  check(Math.max(...differences) <= 1, 'No visible color step between the edge and the page', differences);
}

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
      // A Home Screen viewport can already exclude the status bar.
      { width: 440, height: 894, top: 0, bottom: 34, side: 0 },
      { width: 390, height: 844, top: 59, bottom: 34, side: 0 },
      { width: 844, height: 390, top: 0, bottom: 21, side: 59 },
      { width: 390, height: 720, top: 0, bottom: 0, side: 0 },
    ]) {
      await page.setViewportSize({ width, height });
      await cdp.send('Emulation.setSafeAreaInsetsOverride', {
        insets: { top, bottom, left: side, right: side },
      });
      const initial = await edgeColor(page);
      check(initial, 'The page and its top edge share a color');
      await menu.click();
      await close.waitFor();
      equal(await edgeColor(page), initial, 'Opening the drawer keeps the page color at the status bar');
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
          glow: glow.position === 'fixed' && glow.top === '0px' && glow.bottom === '0px' && glow.backgroundImage.includes('radial-gradient'),
        };
      });
      check(box.glow, 'Ambient light reaches both edges');
      check(box.menuTop >= top && box.menuLeft >= side && box.rightPadding >= side, 'Page clears cutout', box);
      equal(box.left, 0, 'Drawer starts at the left edge');
      equal(box.top, top + 12, 'Drawer begins below the status bar surface');
      equal(box.bottom, height, 'Drawer reaches the bottom edge');
      check(box.logoTop >= top, 'Drawer header clears the cutout', box);
      equal(box.navLeft, side, 'Navigation follows the landscape inset');
      equal(box.accountBottom, height - bottom, 'Drawer footer follows the bottom inset');
      if (bottom === 0) await close.click();
      else if (side) await page.keyboard.press('Escape');
      else await page.mouse.click(width - 40, 2);
      await close.waitFor({ state: 'hidden' });
      equal(await edgeColor(page), initial, 'Closing the drawer leaves the page color unchanged');
      await checkBackgroundJoin(page, box.top);
    }
  } finally {
    await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: {} });
    await cdp.detach();
    if (original) await page.setViewportSize(original);
  }
  if (original && original.width >= 1024) await page.locator('.app-top-edge').waitFor({ state: 'hidden' });
  step('The mobile menu keeps a stable page color at the top while controls clear the cutout');
}
