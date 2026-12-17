import type { Locator, Page } from 'playwright-core';
import type { SpeechInput } from '../../src/lib/chat/dictation';
import { check, equal, step, waitFor } from './harness';

type SpeechFixture = {
  active?: SpeechInput;
  starts: number;
  late?: () => void;
};

type SpeechWindow = typeof window & { speechFixture: SpeechFixture };

/** Simulate browser events without opening a microphone or contacting a speech service. */
export async function installSpeech(page: Page) {
  await page.addInitScript(() => {
    const state: SpeechFixture = { starts: 0 };
    (window as SpeechWindow).speechFixture = state;
    Object.defineProperty(window, 'SpeechRecognition', { configurable: true, value: undefined });
    Reflect.set(window, 'webkitSpeechRecognition', class {
      start(this: SpeechInput) {
        state.starts++;
        state.active = this;
        const result = this.onresult;
        state.late = () => result?.({ results: [[{ transcript: 'Late words' }]] });
        this.onstart?.();
      }
      stop() { /* A final result can still arrive before end. */ }
      abort() { state.active = undefined; }
    });
  });
}

export const say = (page: Page, ...parts: string[]) => page.evaluate(words => {
  const input = (window as SpeechWindow).speechFixture.active;
  if (!input?.interimResults || !input.continuous || input.lang !== navigator.language) throw new Error('Speech input is not ready');
  input.onresult?.({ results: words.map(transcript => [{ transcript }]) });
}, parts);

export const lateWords = (page: Page) => page.evaluate(() => {
  const state = (window as SpeechWindow).speechFixture;
  if (state.active) throw new Error('The microphone is still listening');
  state.late?.();
});

/** Keep the mic beside Stop when typing or editing a follow-up. */
export async function checkActiveControls(form: Locator, action: 'Queue' | 'Save') {
  const [submit, mic, stop] = await Promise.all([
    form.getByRole('button', { name: action, exact: true }).boundingBox(),
    form.getByRole('button', { name: /^(Dictate message|Finish dictation)$/ }).boundingBox(),
    form.getByRole('button', { name: /^Stop .*answer$/ }).boundingBox(),
  ]);
  check(submit && mic && stop && submit.x + submit.width <= mic.x && mic.x + mic.width <= stop.x &&
    Math.abs(submit.y - mic.y) < 5 && Math.abs(mic.y - stop.y) < 5,
    action + ', microphone and Stop share a row in that order', { submit, mic, stop });
}

export async function checkDictation(page: Page, dock: Locator, box: Locator) {
  const mic = dock.getByRole('button', { name: 'Dictate message' });
  const finish = dock.getByRole('button', { name: 'Finish dictation' });
  const draftIs = (value: string) => waitFor('the dictated draft', async () => await box.inputValue() === value);
  await box.fill('Meet today, please');
  await box.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(5, 10));
  await mic.click({ timeout: 5000 });
  const start = dock.getByRole('button', { name: 'Start dictation' });
  await start.waitFor();
  equal(await page.evaluate(() => (window as SpeechWindow).speechFixture.starts), 0, 'First use explains speech processing before listening');
  await start.click();
  await say(page, 'next');
  await draftIs('Meet next, please');
  await say(page);
  await waitFor('a retracted interim result restores the selection', () => box.evaluate((el: HTMLTextAreaElement) =>
    el.value === 'Meet today, please' && el.selectionStart === 5 && el.selectionEnd === 10), 2500);
  await say(page, 'next week');
  await draftIs('Meet next week, please');
  await finish.click();
  await say(page, 'next', 'Monday');
  await page.evaluate(() => (window as SpeechWindow).speechFixture.active?.onend?.());
  await draftIs('Meet next Monday, please');
  await mic.click();
  await say(page, 'at nine');
  await draftIs('Meet next Monday at nine, please');
  await box.press('Escape');
  await draftIs('Meet next Monday, please');
  await lateWords(page);
  await mic.click();
  await say(page, 'at ten');
  await box.fill('Corrected by typing');
  await lateWords(page);
  equal(await box.inputValue(), 'Corrected by typing', 'Typing wins over a late speech event');
  await mic.click();
  await page.evaluate(() => (window as SpeechWindow).speechFixture.active?.onerror?.({ error: 'not-allowed' }));
  await dock.getByText(/Allow microphone access/).waitFor();
  equal(await box.inputValue(), 'Corrected by typing', 'Permission denial preserves the draft');
  await mic.click();
  await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
  await lateWords(page);
  await waitFor('the idle mic to return after leaving the page', () => mic.isVisible(), 2500);
  await box.fill('');
  step('Browser: interim words, final corrections, cancel, typing, microphone denial and leaving the page');
}
