import type { Page } from 'playwright-core';
import { check, equal, step } from './harness';

// Safari tints its top bar with the full-width fixed element at the edge, and
// keeps that color until the element stops being rendered. So exactly one of
// the page's edge and an open drawer's may be rendered at a time, and the
// closed menu may not be. A phone's menu is the whole screen in the page's
// colors, so the page's edge stays. Browsers that read theme-color get the same color.
async function edgeColor(page: Page, state: 'page' | 'menu') {
  return page.evaluate(async state => {
    const drawer = document.querySelector('.app-sidebar')!;
    const beside = state === 'menu' && innerWidth >= 640;
    await Promise.all(drawer.getAnimations().map(animation => animation.finished.catch(() => null)));
    const rendered = [...document.querySelectorAll('.app-top-edge, .app-menu-edge')].filter(el => el.getClientRects().length);
    const el = rendered[0];
    if (rendered.length !== 1 || !el.classList.contains(beside ? 'app-menu-edge' : 'app-top-edge')) return null;
    if ((drawer.getClientRects().length > 0) !== (state === 'menu')) return null;
    const style = getComputedStyle(el);
    const rect = el.getBoundingClientRect();
    const workspace = document.body.getBoundingClientRect();
    if (style.position !== 'fixed' || rect.top !== 0 || rect.height < 12 || Number(style.zIndex) < 0 ||
      rect.left > workspace.left || rect.right < workspace.right ||
      style.backgroundColor !== getComputedStyle(beside ? drawer : document.body).backgroundColor) return null;
    const channels = (color: string) => {
      const context = Object.assign(document.createElement('canvas'), { width: 1, height: 1 }).getContext('2d')!;
      context.fillStyle = color;
      context.fillRect(0, 0, 1, 1);
      return [...context.getImageData(0, 0, 1, 1).data].slice(0, 3);
    };
    const bar = channels(document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')?.content ?? 'red');
    const own = channels(style.backgroundColor);
    return bar.every((value, i) => Math.abs(value - own[i]) <= 1) ? style.backgroundColor : null;
  }, state);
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
      const initial = await edgeColor(page, 'page');
      check(initial, 'The page and its top edge share a color');
      await menu.click();
      await close.waitFor();
      const opened = await edgeColor(page, 'menu');
      const full = width < 640;
      check(opened && (opened === initial) === full, 'A full-screen menu leaves the status bar alone, a drawer puts its color there', { initial, opened });
      const box = await page.evaluate(async () => {
        const drawer = document.querySelector('.app-sidebar')!;
        await Promise.all(drawer.getAnimations().map(animation => animation.finished));
        const rect = drawer.getBoundingClientRect();
        const trigger = document.querySelector('[aria-label="Open menu"]')!.getBoundingClientRect();
        const logo = drawer.querySelector('a')!.getBoundingClientRect();
        const account = drawer.lastElementChild!.getBoundingClientRect();
        const glow = getComputedStyle(document.body, '::before');
        const main = getComputedStyle(document.querySelector('main')!);
        return {
          left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom,
          shadeBottom: document.querySelector('.app-sidebar-shade')?.getBoundingClientRect().bottom ?? null,
          ownTheme: drawer.getAttribute('data-theme'), covered: document.querySelector('main')!.hasAttribute('inert') && document.body.style.overflow === 'hidden', logoTop: logo.top, accountBottom: account.bottom,
          menuTop: trigger.top, menuLeft: trigger.left, rightPadding: parseFloat(main.paddingRight),
          navLeft: drawer.querySelector('nav')!.getBoundingClientRect().left,
          glow: glow.position === 'fixed' && glow.top === '0px' && parseFloat(glow.bottom) <= 0 && glow.backgroundImage.includes('radial-gradient'),
        };
      });
      check(box.glow, 'Ambient light reaches both edges');
      check(box.menuTop >= top && box.menuLeft >= side && box.rightPadding >= side, 'Page clears cutout', box);
      equal(box.left, 0, 'Drawer starts at the left edge');
      equal(box.top, 0, 'Drawer starts at the top edge');
      check(box.bottom > height && (full ? box.shadeBottom === null : box.shadeBottom! > height), 'The menu and a drawer\'s shade run on behind the bottom toolbar', box);
      check(full ? box.right > width - 8 /* a desktop browser keeps a gutter for its scrollbar */ && box.ownTheme === null && box.covered : box.right < width / 2 && box.ownTheme === 'dark' && !box.covered,
        'A phone\'s menu covers the page in its theme, a wider screen\'s drawer sits beside it', box);
      check(box.logoTop >= top, 'Drawer header clears the cutout', box);
      equal(box.navLeft, side, 'Navigation follows the landscape inset');
      equal(box.accountBottom, height - bottom, 'Drawer footer follows the bottom inset');
      if (bottom === 0) await close.click();
      else if (side) await page.mouse.click(width - 40, 2);
      else await page.keyboard.press('Escape');
      await close.waitFor({ state: 'hidden' });
      equal(await edgeColor(page, 'page'), initial, 'Closing the menu leaves the page color at the status bar');
      check(await page.evaluate(() => !document.querySelector('[inert]') && document.body.style.overflow !== 'hidden'), 'Closing the menu frees the page');
      check(await menu.evaluate(button => button === document.activeElement), 'Closing the menu puts focus back on its button');
      await checkBackgroundJoin(page, top + 12);
    }
  } finally {
    await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: {} });
    await cdp.detach();
    if (original) await page.setViewportSize(original);
  }
  if (original && original.width >= 1024) await page.locator('.app-top-edge').waitFor({ state: 'hidden' });
  step('A phone\'s menu is the whole screen, a drawer\'s color reaches the status bar and leaves it, and controls clear the cutout');
}
