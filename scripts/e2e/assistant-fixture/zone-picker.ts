import assert from 'node:assert/strict';
import type { Page } from 'playwright-core';

/** Open without pointerdown on a phone and by keyboard on desktop. Enter must keep the saved zone. */
export async function exerciseZonePicker(page: Page) {
  const zone = page.getByRole('combobox', { name: 'Time zone' });
  const saved = await zone.innerText();
  if (page.viewportSize()!.width < 640) {
    await zone.evaluate(el => (el as HTMLButtonElement).click());
  } else {
    await zone.focus();
    assert.equal(await page.evaluate(() => Number(document.documentElement.dataset.zoneLists ?? 0)), 0,
      'Passing through the field with Tab should not format the directory');
    await zone.press('ArrowDown');
  }
  const selected = page.getByRole('option', { selected: true });
  await selected.waitFor();
  assert.equal(await zone.getAttribute('aria-activedescendant'), await selected.getAttribute('id'),
    'The saved zone is active after the directory loads');
  await zone.press('Enter');
  assert.equal(await zone.innerText(), saved, 'Enter without navigation keeps the saved zone');
}
