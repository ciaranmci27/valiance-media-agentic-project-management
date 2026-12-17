import type { AppChatSendInput } from '../../src/lib/chat/app-chat';
import type { Locator, Page } from 'playwright-core';
import { gotoReady } from './browser';
import { checkActiveControls, checkDictation, installSpeech, lateWords, say } from './chat-dictation';
import { check, equal, step, waitFor } from './harness';

async function checkPhoneMenu(page: Page) {
  const desktop = page.viewportSize()!;
  await page.setViewportSize({ width: 390, height: 844 });
  const edge = page.locator('.app-top-edge');
  await edge.waitFor({ timeout: 3500 });
  const pageColor = await edge.evaluate(el => {
    const style = getComputedStyle(el);
    const glow = getComputedStyle(document.body, '::before');
    // A stable scrollbar gutter can sit outside the page on desktop Chromium.
    const page = document.body.getBoundingClientRect();
    const strip = el.getBoundingClientRect();
    if (style.backgroundColor !== getComputedStyle(document.body).backgroundColor ||
      !glow.backgroundImage.includes('radial-gradient') || glow.maskImage === 'none' ||
      strip.left > page.left || strip.right < page.right || strip.top !== 0 || strip.height < 12) return null;
    return style.backgroundColor;
  });
  check(pageColor, 'A matching mobile edge blends into the page texture');
  await page.getByRole('button', { name: 'Open menu', exact: true }).first().click();
  const close = page.getByRole('button', { name: 'Close menu', exact: true }).first();
  await close.waitFor();
  await waitFor('the status bar backing matches the open drawer', () => edge.evaluate((el, previous) => {
    const fill = getComputedStyle(el).backgroundColor;
    const menu = getComputedStyle(document.querySelector('.app-sidebar')!);
    return fill !== previous && fill === getComputedStyle(document.body).backgroundColor &&
      fill === menu.backgroundColor && menu.backgroundImage === 'none';
  }, pageColor), 2500);
  await close.click();
  await waitFor('the page color returns', () => edge.evaluate((el, expected) =>
    getComputedStyle(el).backgroundColor === expected, pageColor), 2500);
  await page.setViewportSize(desktop);
  await edge.waitFor({ state: 'hidden', timeout: 2500 });
  step('Browser: phone page texture and matching menu edge in both states');
}

/** Isolate the synthetic chat and its progress socket from other browser flows. */
export async function chatReply(parent: Page) {
  const page = await parent.context().newPage();
  const agent = { id: crypto.randomUUID(), name: 'Alex A.', kind: 'assistant', state: 'ready' };
  const id = crypto.randomUUID();
  const now = Date.now();
  const at = (offset: number) => new Date(now + offset).toISOString();
  const common = { provider: 'app', quotes: [], refs: [], attachments: [], hold: null };
  const messages: (typeof common & { id: string; from: string; at: string; text: string; status?: string; worked_ms?: number; steps?: object[]; reply_to?: string; client_id?: string; interrupt_of?: string })[] = [
    { ...common, id: crypto.randomUUID(), from: 'me', text: 'Check the plan', status: 'answered', at: at(-180000) },
    { ...common, id: crypto.randomUUID(), from: 'agent', text: 'The plan is ready.', at: at(-90000), worked_ms: 80000,
      steps: [{ id: 'one', tool: 'list_tasks', status: 'done', ms: 20000, started_at: at(-170000) }] },
    { ...common, id, from: 'me', text: 'When is the review?', status: 'waiting', at: at(-10000) },
  ];
  let progress: ((event: object) => void) | undefined;
  let stops = 0;
  const posts: string[] = [];
  const sends: AppChatSendInput[] = [];
  let acknowledge: (() => void) | undefined;
  let acknowledgeSecond: (() => void) | undefined;
  let otherTab: Page | undefined;
  let otherSends = 0;
  let draftUpload: (() => void) | undefined;
  let uploads = 0;
  let closed = false;
  let race = false;
  const send = (text: string) => page.getByRole('combobox', { name: 'Message Alex A.' }).fill(text)
    .then(() => page.getByRole('combobox', { name: 'Message Alex A.' }).press('Enter'));
  function answer(requestId: string, text: string) {
    const request = messages.find(m => m.id === requestId)!;
    request.status = 'answered';
    const reply = { ...common, id: crypto.randomUUID(), from: 'agent', text, at: new Date().toISOString(), reply_to: request.id };
    messages.push(reply);
    progress!({ message_id: requestId, kind: 'final', seq: 5, outcome: 'answered', reply_id: reply.id });
  }
  try {
    await installSpeech(page);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    // Supabase's Realtime v2 frames. Only the chat channel receives progress.
    await page.routeWebSocket(/\/realtime\/v1\/websocket/, socket => {
      socket.onMessage(raw => {
        if (typeof raw !== 'string') return;
        const [join, ref, topic, event] = JSON.parse(raw);
        if (event !== 'phx_join') return;
        socket.send(JSON.stringify([join, ref, topic, 'phx_reply', { status: 'ok', response: {} }]));
        if (topic.endsWith(':' + agent.id)) progress = payload => socket.send(JSON.stringify([
          join, null, topic, 'broadcast', { type: 'broadcast', event: 'progress', payload: { message_id: id, attempt: 1, ...payload } },
        ]));
      });
    });
    await page.route('**/api/workspace/app-chat/**', async route => {
      const path = new URL(route.request().url()).pathname;
      if (path.endsWith('/uploads')) return route.fulfill({ json: { data: {
        upload_id: crypto.randomUUID(), upload_url: new URL('/api/workspace/app-chat/fixture-upload', route.request().url()).href,
      } } });
      if (path.endsWith('/fixture-upload')) {
        // Hold the normal draft's file until after the queued edit is on screen.
        if (++uploads === 2) await new Promise<void>(resolve => { draftUpload = resolve; });
        return route.fulfill({ status: 200, body: '' });
      }
      if (path.endsWith('/refs')) return route.fulfill({ json: { data: { results: [
        { kind: 'project', id, name: 'Launch plan', path: '/projects/' + id, agent_can_open: true },
      ] } } });
      if (path.endsWith('/messages')) {
        const body = route.request().postDataJSON() as AppChatSendInput;
        sends.push(body);
        if (sends.length === 1) await new Promise<void>(resolve => { acknowledge = resolve; });
        if (sends.length === 2) await new Promise<void>(resolve => { acknowledgeSecond = resolve; });
        if (body.interrupt_of) {
          if (race) return route.fulfill({ status: 409, json: { error: 'The reply already finished' } });
          messages.find(m => m.id === body.interrupt_of)!.status = 'handled';
        }
        const message = { ...common, client_id: body.client_id, id: crypto.randomUUID(), from: 'me', text: body.text ?? '',
          status: 'waiting', at: new Date().toISOString(), interrupt_of: body.interrupt_of };
        messages.push(message);
        return route.fulfill({ json: { data: { message, delivery: 'sent' } } });
      }
      if (path.endsWith('/stop')) {
        posts.push(path);
        if (++stops === 1) return route.fulfill({ status: 503, json: { error: 'Please try stopping again' } });
        return route.fulfill({ json: { data: { stopped: true, running: true } } });
      }
      if (route.request().method() === 'POST' && !/\/(read|seen)$/.test(path)) posts.push(path);
      return route.fulfill({ json: { data: {
        chats: [{ agent, unread: 0, read_at: at(0), last_message: messages.at(-1) }],
        agent, messages, read_at: at(0), working_since: closed ? null : at(-4000), working_until: closed ? null : at(90000),
        statuses: [], examples: [], ref_items: {}, has_more: false,
      } } });
    });
    await gotoReady(page, '/dashboard');
    await page.waitForSelector('main.app-main');
    await checkPhoneMenu(page);
    await page.evaluate(agentId => window.dispatchEvent(new CustomEvent('pm:open-ask', { detail: { agentId } })), agent.id);
    const dock = page.locator('[data-ask-dock]');
    const log = dock.getByRole('log');
    const box = dock.getByRole('combobox', { name: 'Message Alex A.' });
    await waitFor('the chat progress subscription', async () => progress);
    const push = (payload: object) => progress!(payload);
    const activity = log.locator('[data-chat-activity]');
    await activity.waitFor({ timeout: 4000 });
    const hint = dock.locator('[data-chat-hint]');
    const expectHint = (message: string) => waitFor(message, async () =>
      await hint.isVisible() && await hint.textContent() === message, 2000);
    await expectHint('Enter to queue');
    const shortcuts = dock.getByRole('button', { name: 'Chat shortcuts' });
    const hintPosition = () => hint.evaluate(el => {
      const input = el.closest('.chat-composer')!.querySelector('form')!.getBoundingClientRect();
      const { left, top, height } = el.getBoundingClientRect();
      return { left: Math.round(left - input.left), below: top > input.bottom, height: Math.round(height) };
    });
    const originalHint = await hintPosition();
    check(originalHint.below && originalHint.left < 45, 'The hint sits under the left edge of the input');
    await shortcuts.hover();
    const keys = page.getByRole('tooltip').filter({ hasText: 'Send now' });
    await keys.waitFor({ timeout: 2500 });
    check((await keys.innerText()).includes('Shift + Enter'), 'The shortcuts explain new lines');
    const helpRect = await keys.boundingBox();
    const dockRect = await dock.boundingBox();
    check(!!helpRect && !!dockRect && helpRect.x >= dockRect.x, 'Shortcut help stays inside the dock');
    await page.keyboard.press('Escape');
    await keys.waitFor({ state: 'hidden' });
    const initial = await activity.elementHandle();
    const currentStep = { id: 'now', tool: 'list_tasks', label: 'Checking the plan', status: 'running', started_at: at(-2000) };
    push({ kind: 'checkpoint', seq: 1, text: '', steps: [currentStep], segment: 1 });
    await activity.getByText('Checking the plan').waitFor();
    check(await initial?.evaluate(el => el.isConnected), 'Thinking and the active step use one continuous indicator');
    await activity.getByRole('button').click();
    await log.getByRole('list', { name: 'Steps' }).waitFor();
    await log.locator('[data-live-reply]').waitFor();
    const stop = dock.locator('form').getByRole('button', { name: "Stop Alex A.'s answer" });
    check(await stop.isVisible() && !await log.getByRole('button', { name: /Stop/ }).count(), 'Only the composer offers Stop');
    await stop.hover();
    await page.getByRole('tooltip', { name: "Stop Alex A.'s answer" }).waitFor({ timeout: 3000 });
    await box.fill('My unsent draft');
    await stop.click();
    await page.getByText('Please try stopping again', { exact: true }).first().waitFor();
    await stop.click();
    await dock.locator('form').getByRole('button', { name: 'Stopping' }).waitFor();
    closed = true;
    messages[2].status = 'handled';
    push({ kind: 'final', seq: 2, outcome: 'failed' });
    await dock.locator('form').getByRole('button', { name: 'Send', exact: true }).waitFor();
    equal(await box.inputValue(), 'My unsent draft', 'Stopping preserves the draft');
    const endpoint = '/api/workspace/app-chat/messages/' + id + '/stop';
    equal(posts.join(','), [endpoint, endpoint].join(','), 'Only the two requested stops were posted');

    const reply = log.locator('[data-from="agent"]');
    const text = reply.locator('[data-bubble]');
    const topOf = (item: Locator) => item.evaluate(el => el.getBoundingClientRect().top);
    const avatar = (row: Locator) => row.getByText('AA', { exact: true });
    const top = await topOf(text);
    await text.hover();
    const summary = reply.getByRole('button', { name: 'Worked for 1m 20s · 1 step' });
    equal(await reply.getByText(agent.name, { exact: true }).count(), 0, 'Hover has no separate agent name above the answer');
    check((await text.locator('.sr-only').first().textContent())?.startsWith(agent.name + ', '), 'Screen readers still hear who replied');
    equal(await topOf(avatar(log.locator('.chat-reply'))), top, 'The avatar and saved answer start at the same height');
    equal(await topOf(text), top, 'Hover leaves the answer in place');
    equal(await text.evaluate(el => getComputedStyle(el).userSelect), 'text', 'Desktop replies can still be selected');
    check(!await reply.getByRole('button', { name: 'More message actions' }).isVisible(), 'The extra touch action stays off desktop');
    const preceding = log.locator('[data-from="me"] [data-bubble]').first();
    const gapBefore = top - await preceding.evaluate(el => el.getBoundingClientRect().bottom);
    check(gapBefore >= 20 && gapBefore <= 26, 'Only the preceding message actions need space above the answer', gapBefore);
    const bottom = await text.evaluate(el => el.getBoundingClientRect().bottom);
    for (const control of [summary, reply.getByRole('button', { name: 'Copy' }), reply.getByRole('button', { name: 'Quote' })]) {
      check(await control.evaluate(el => el.getBoundingClientRect().top) >= bottom, 'Details and actions stay below the answer');
    }
    const following = log.locator('[data-from="me"] [data-bubble]').nth(1);
    const afterWork = async () => await following.evaluate(el => el.getBoundingClientRect().top)
      - await summary.evaluate(el => el.getBoundingClientRect().bottom);
    const gapAfter = await afterWork();
    check(gapAfter >= 12 && gapAfter <= 20, 'Work details leave space before the next request', gapAfter);
    const replyTools = reply.getByRole('toolbar', { name: 'Message actions' });
    const actionsShown = (visible: boolean) => replyTools.evaluate((el, shown) => {
      const tools = getComputedStyle(el.parentElement!);
      return tools.opacity === (shown ? '1' : '0') && tools.pointerEvents === (shown ? 'auto' : 'none');
    }, visible);
    await waitFor('hover reveals the reply actions', () => actionsShown(true), 2500);
    await text.click();
    await following.hover();
    await waitFor('the actions hide when the mouse leaves a clicked reply', () => actionsShown(false), 2500);
    equal(await afterWork(), gapAfter, 'Hiding the reply actions keeps the gap steady');
    await following.click();
    await box.hover();
    await waitFor('a click never pins the sent message actions', () => following.evaluate(el =>
      getComputedStyle(el.closest('[data-message-id]')!.querySelector('time')!.parentElement!).opacity === '0'), 2500);
    await page.keyboard.press('ArrowUp');
    await waitFor('keyboard focus reveals the reply tools', () => actionsShown(true), 2500);
    await page.keyboard.press('Enter');
    check(await replyTools.evaluate(el => el.contains(document.activeElement)) && await actionsShown(true), 'Keyboard users can reach the visible message actions');
    await box.click();
    await waitFor('leaving keyboard focus hides the actions', () => actionsShown(false), 2500);
    await summary.click();
    await reply.getByRole('list', { name: 'Steps' }).getByText('20s', { exact: true }).waitFor();
    await box.hover();
    await waitFor('opening work details does not pin the hover actions', () => actionsShown(false), 2500);
    step('Browser: clicking a message does not pin its controls, keyboard focus reveals actions');
    step('Browser: Stop, retry, draft, reply labels and work details');
    await summary.click();
    const queue = dock.getByRole('region', { name: 'Queued messages' });
    await expectHint('Enter to send');
    await checkDictation(page, dock, box);
    equal(sends.length, 0, 'Speech never sends on its own');
    const elapsed = await box.evaluate(async input => {
      const field = input as HTMLTextAreaElement;
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, 'First request');
      field.dispatchEvent(new Event('input', { bubbles: true }));
      await new Promise(requestAnimationFrame);
      const started = performance.now();
      field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      for (let frame = 0; frame < 30; frame++) {
        await new Promise(requestAnimationFrame);
        if (document.querySelector('[data-chat-activity]')) return Math.round(performance.now() - started);
      }
      return -1;
    });
    check(elapsed >= 0, 'Local feedback appears while the network is stalled');
    step('Browser: first local feedback in ' + elapsed + 'ms with acknowledgement held');
    await waitFor('first request awaiting delivery', async () => acknowledge);
    const attach = (name: string) => dock.locator('form input[type=file]').setInputFiles({
      name, mimeType: 'text/plain', buffer: Buffer.from('Synthetic file'),
    });
    await attach('queued.txt');
    await dock.getByRole('listitem', { name: 'queued.txt, ready' }).waitFor();
    await dock.getByRole('button', { name: 'Dictate message' }).click();
    await say(page, 'Second request');
    await dock.getByRole('button', { name: 'Queue', exact: true }).click();
    await lateWords(page);
    equal(await box.inputValue(), '', 'Queuing dictated words leaves the new draft empty');
    await queue.getByText('Second request').waitFor();
    const disclosure = queue.getByRole('button', { name: '2 queued', exact: true });
    check(!await queue.locator('button[aria-controls]').count(), 'A single draft has no disclosure');
    check(!await log.getByText('Second request').count(), 'The second request never enters the log while waiting');
    equal(sends.length, 1, 'No second post before the first acknowledgement');
    await box.fill('Keep until ready');
    await page.keyboard.down('Control');
    await expectHint('Send now unavailable');
    await page.keyboard.up('Control');
    await box.press('Control+Enter');
    equal(await box.inputValue(), 'Keep until ready', 'Send now cannot target an unacknowledged message and leaves the draft intact');
    equal(sends.length, 1, 'No speculative interrupt or standalone send');
    acknowledge!();
    await stop.waitFor();
    const removeQueued = async (n: number) => {
      await queue.getByRole('button', { name: 'Actions for queued message ' + n }).click();
      await page.getByText('Remove', { exact: true }).last().click();
    };
    const undo = dock.getByRole('status').filter({ hasText: 'Removed from queue' }).getByRole('button', { name: 'Undo' });
    await box.fill('Third request');
    await checkActiveControls(dock.locator('form').last(), 'Queue');
    await page.keyboard.down('Control');
    await expectHint('Ctrl + Enter to send now');
    await page.keyboard.down('Shift');
    await expectHint('Shift + Enter for a new line');
    await page.keyboard.up('Shift');
    await expectHint('Ctrl + Enter to send now');
    await page.keyboard.up('Control');
    await expectHint('Enter to queue');
    await page.keyboard.down('Meta');
    await expectHint('⌘ + Enter to send now');
    await box.blur();
    await expectHint('Enter to queue');
    await page.keyboard.up('Meta');
    await dock.getByRole('button', { name: 'Queue', exact: true }).hover();
    await page.getByRole('tooltip', { name: /Enter to queue .*Enter to send now/ }).waitFor({ timeout: 3000 });
    await box.press('Shift+Enter');
    equal(await box.inputValue(), 'Third request\n', 'Shift+Enter stays in the draft');
    await box.press('Enter');
    equal(stops, 2, 'Enter in the composer never invokes Stop');
    await disclosure.waitFor();
    equal(await disclosure.getAttribute('aria-expanded'), 'false', 'Two drafts start collapsed');
    check(!await queue.getByText('Third request').isVisible(), 'The collapsed list hides the messages');
    await disclosure.press('Enter');
    await queue.getByText('Third request').waitFor();
    equal(await disclosure.getAttribute('aria-expanded'), 'true', 'Keyboard opens the queue');
    await box.fill('Do not send this draft');
    await removeQueued(1);
    await queue.getByText('Third request').waitFor();
    await undo.click({ timeout: 3000 });
    await disclosure.click();
    equal(await queue.getByRole('listitem').first().locator('p').first().innerText(), 'Second request', 'Undo restores the original order');
    await queue.getByText('queued.txt').waitFor();
    equal(await box.inputValue(), 'Do not send this draft', 'Restore leaves the unsent draft alone');
    await box.fill('');
    await disclosure.click();
    check(!await queue.getByRole('listitem').count(), 'Clicking the count hides all the actions');
    await disclosure.click();
    await waitFor('the activity clears the floating queue', async () =>
      await activity.evaluate(el => el.getBoundingClientRect().bottom) <= await queue.evaluate(el => el.getBoundingClientRect().top) - 8);
    const first = messages.at(-1)!.id;
    progress = undefined;
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('main.app-main');
    await page.evaluate(agentId => window.dispatchEvent(new CustomEvent('pm:open-ask', { detail: { agentId } })), agent.id);
    await waitFor('progress after reload', async () => progress);
    await disclosure.waitFor();
    equal(await disclosure.getAttribute('aria-expanded'), 'false', 'Reload restores the collapsed default');
    await disclosure.click();
    await queue.getByText('Second request').waitFor();
    await queue.getByText('Third request').waitFor();
    equal(sends.length, 1, 'A reload restores the queue without reposting');
    // Leave a second tab on the last thread it saw, before the first reply.
    // It sees queue changes via storage, but cannot see the first tab's outbox.
    otherTab = await parent.context().newPage();
    await otherTab.addInitScript(() => {
      Object.defineProperty(window, 'SpeechRecognition', { configurable: true, value: undefined });
      Object.defineProperty(window, 'webkitSpeechRecognition', { configurable: true, value: undefined });
    });
    const snapshot = structuredClone(messages);
    await otherTab.routeWebSocket(/\/realtime\/v1\/websocket/, () => {});
    await otherTab.route('**/api/workspace/app-chat/**', route => {
      if (new URL(route.request().url()).pathname.endsWith('/messages')) otherSends++;
      return route.fulfill({ json: { data: {
        chats: [{ agent, unread: 0, read_at: at(0), last_message: snapshot.at(-1) }],
        agent, messages: snapshot, read_at: at(0), working_since: null, working_until: null,
        statuses: [], examples: [], ref_items: {}, has_more: false,
      } } });
    });
    await gotoReady(otherTab, '/dashboard');
    await otherTab.waitForSelector('main.app-main');
    await otherTab.evaluate(agentId => window.dispatchEvent(new CustomEvent('pm:open-ask', { detail: { agentId } })), agent.id);
    const otherQueue = otherTab.getByRole('region', { name: 'Queued messages' });
    await otherTab.getByRole('log').getByText('First request').waitFor();
    equal(await otherTab.getByRole('button', { name: 'Dictate message' }).count(), 0, 'No unusable mic in a browser without speech input');
    await otherQueue.getByRole('button', { name: '2 queued', exact: true }).waitFor();
    await page.bringToFront();
    await attach('draft.txt');
    await waitFor('held draft upload', async () => draftUpload);
    await dock.getByRole('listitem', { name: 'draft.txt, uploading' }).waitFor();
    await text.hover();
    await reply.getByRole('button', { name: 'Quote', exact: true }).click();
    const note = dock.getByLabel('Reply to the quote from Alex A.');
    await note.fill('My reply to the quote');
    await box.fill('@Launch');
    await box.press('End');
    await page.getByRole('option', { name: /Launch plan/ }).waitFor();
    await expectHint('Enter to select');
    await page.getByRole('option', { name: /Launch plan/ }).click();
    await box.fill('Keep this draft too');
    await page.keyboard.down('Control');
    equal(JSON.stringify(await hintPosition()), JSON.stringify(originalHint), 'A project, file and modifier never move or wrap the hint');
    await page.keyboard.up('Control');
    await box.evaluate(el => (el as HTMLTextAreaElement).setSelectionRange(5, 9));
    const originalBox = await box.elementHandle();
    const edit = dock.getByRole('combobox', { name: 'Edit queued message' });
    const editFirst = async () => {
      await queue.getByRole('button', { name: 'Actions for queued message 1' }).click();
      await page.getByText('Edit', { exact: true }).last().click();
      await edit.waitFor();
      await expectHint('Enter to save');
      check(await originalBox?.evaluate(el => el.isConnected && el === document.activeElement), 'Edit focuses the same composer');
      equal(await edit.inputValue(), 'Second request', 'Edit starts with the queued words');
      check(await dock.getByRole('listitem', { name: 'queued.txt, ready' }).isVisible() &&
        !await dock.getByRole('listitem', { name: /draft\.txt/ }).count(), 'Edit shows only the queued attachment');
    };
    const draftRestored = async () => {
      equal(await box.inputValue(), 'Keep this draft too', 'The original text returns');
      equal(await box.evaluate(el => (el as HTMLTextAreaElement).value.substring((el as HTMLTextAreaElement).selectionStart, (el as HTMLTextAreaElement).selectionEnd)), 'this', 'The original selection returns');
      equal(await note.inputValue(), 'My reply to the quote', 'The original quote and its reply return');
      check(await dock.locator('form').getByText('Launch plan', { exact: true }).isVisible(), 'Mention chip restored');
      check(await dock.getByRole('listitem', { name: 'draft.txt, ready' }).isVisible(), 'Unsent file is still in the draft');
    };
    await editFirst();
    const uploaded = page.waitForResponse(response => response.url().endsWith('/fixture-upload'));
    draftUpload!();
    await uploaded;
    await dock.getByRole('button', { name: 'Remove queued.txt' }).click();
    await edit.fill('Discard this edit');
    await edit.press('Escape');
    await dock.getByRole('listitem', { name: 'draft.txt, ready' }).waitFor();
    await draftRestored();
    await editFirst();
    await edit.fill('Edited follow-up');
    answer(first, 'First answer');
    await log.getByText('First answer').waitFor();
    equal(sends.length, 1, 'Editing holds the queue while a reply arrives');
    await dock.locator('form').getByRole('button', { name: 'Save' }).click();
    await draftRestored();
    step('Browser: the same input restores text, selection, mention, quote and a file uploaded mid-edit on Save and Cancel');
    await waitFor('second dispatch', async () => sends.length >= 2);
    await otherQueue.getByText('Third request', { exact: true }).waitFor();
    await otherQueue.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
    check(!await otherQueue.getByRole('button', { name: 'Resume' }).isVisible(), 'A stale tab does not pause a queued message while another tab is sending');
    acknowledgeSecond!();
    equal(sends[1].text, 'Edited follow-up', 'The saved edit goes next');
    equal(sends[1].files?.[0]?.name, 'queued.txt', 'The saved edit keeps the file');
    check(!sends[1].quotes && !sends[1].refs && sends[1].files?.length === 1, 'The queued message carries no draft context');
    equal(sends[1].after_reply_to, first, 'The post is bound to the previous request');
    await log.getByText('Edited follow-up').first().waitFor();
    await queue.getByRole('button', { name: 'Send now' }).waitFor();
    const second = messages.at(-1)!.id;
    equal(sends.length, 2, 'A single answer releases only one follow-up');
    await dock.getByRole('button', { name: 'Remove draft.txt' }).click();
    await dock.getByRole('button', { name: 'Remove quote' }).click();
    await queue.getByText('Third request').waitFor();
    await send('Include Friday too');
    equal(await disclosure.getAttribute('aria-expanded'), 'false', 'A new second message starts collapsed again');
    await disclosure.click();
    push({ message_id: second, kind: 'checkpoint', seq: 1, text: 'Partial answer', segment: 0, steps: [] });
    await log.getByText('Partial answer').waitFor();
    equal(await topOf(avatar(log.locator('[data-live-reply]'))), await topOf(log.getByText('Partial answer')), 'The avatar also lines up while streaming');
    await queue.getByRole('button', { name: 'Send now' }).last().click();
    await log.getByText('Include Friday too').first().waitFor();
    await log.getByText('Partial answer').waitFor({ state: 'hidden' });
    equal(sends[2].interrupt_of, second, 'Send now targets only the active request');
    equal(sends[2].text, 'Include Friday too', 'The selected clarification is sent ahead of other drafts');
    equal(stops, 2, 'Send now never issues a separate Stop');
    await queue.getByText('Third request').waitFor();
    const combined = messages.at(-1)!.id;
    answer(combined, 'Combined answer');
    await waitFor('third request after the combined answer', async () => sends.length === 4);
    equal(sends[3].after_reply_to, combined, 'Remaining messages wait for the combined answer');
    equal(sends[3].text, 'Third request', 'Unselected drafts keep their order');
    equal(otherSends, 0, 'The stale tab never duplicates a follow-up');
    await otherTab.close();
    otherTab = undefined;
    step('Browser: a second tab with a stale thread leaves both follow-ups intact through a delayed acknowledgement');
    equal(messages.slice(3).map(m => m.from).join(','), 'me,agent,me,me,agent,me', 'Only an explicit interruption combines two messages');
    await send('Held after Stop');
    await queue.getByText('Held after Stop').waitFor();
    await stop.click();
    await queue.getByRole('button', { name: 'Resume' }).waitFor();
    answer(messages.at(-1)!.id, 'Finished while stopping');
    await log.getByText('Finished while stopping').waitFor();
    equal(sends.length, 4, 'Stop pauses the queue even if the reply wins the race');
    await queue.getByRole('button', { name: 'Resume' }).click();
    await waitFor('resumed draft', async () => sends.length === 5);
    await send('Keep me first');
    await send('Clarification');
    await disclosure.click();
    race = true;
    await queue.getByRole('button', { name: 'Send now' }).last().click();
    await queue.getByText(/reply already finished/).waitFor();
    check(await queue.getByText('Clarification').isVisible(), 'A conflicting interrupt returns the draft to a paused queue');
    equal(await queue.getByRole('listitem').first().locator('p').first().innerText(), 'Keep me first', 'An interrupted send returns to its own queue position');
    await disclosure.click();
    check(await queue.getByRole('button', { name: 'Resume' }).isVisible() && await queue.getByText(/reply already finished/).isVisible(),
      'Paused queues keep the reason and Resume visible while collapsed');
    await disclosure.click();
    await removeQueued(1);
    await removeQueued(1);
    await queue.waitFor({ state: 'hidden' });
    await undo.click({ timeout: 3000 });
    await queue.getByText('Clarification').waitFor();
    await queue.getByRole('button', { name: 'Resume' }).waitFor();
    equal(sends.length, 6, 'Restoring a paused message does not post it');
    await removeQueued(1);
    await queue.waitFor({ state: 'hidden' });
    step('Browser: serial queue, edit, combined answer, stop, resume, race recovery and undo');
    const activeId = messages.at(-1)!.id;
    race = false;
    await send('Keep this one queued');
    await box.fill('Use the December figures');
    await box.press('Control+Enter');
    await waitFor('one keyboard interruption', async () => sends.length === 7);
    equal(sends[6].interrupt_of, activeId, 'Ctrl+Enter targets the current request');
    equal(sends[6].text, 'Use the December figures', 'The shortcut sends the draft only');
    await log.getByText('Use the December figures').first().waitFor();
    await queue.getByText('Keep this one queued').waitFor();
    await removeQueued(1);
    await queue.waitFor({ state: 'hidden' });
    race = true;
    await box.fill('Another detail');
    await box.press('Meta+Enter');
    await queue.getByText(/reply already finished/).waitFor();
    await queue.getByText('Another detail').waitFor();
    equal(sends[7].interrupt_of, messages.at(-1)!.id, 'Cmd+Enter binds the draft to the new active message');
    await box.fill('Stay paused');
    await dock.getByRole('button', { name: 'Queue', exact: true }).hover();
    await page.getByRole('tooltip', { name: 'Enter to queue', exact: true }).waitFor({ timeout: 3000 });
    await box.press('Control+Enter');
    equal(await box.inputValue(), 'Stay paused', 'Send now cannot bypass a paused queue');
    await box.fill('');
    equal(stops, 3, 'Both modifiers leave Stop alone');
    await removeQueued(1);
    await queue.waitFor({ state: 'hidden' });
    step('Browser: Enter queues, Ctrl and Cmd add only this draft, late answers return it for review');
    await page.setViewportSize({ width: 390, height: 844 });
    const sheet = page.locator('[data-panel-slot="chat"] > div').first();
    const form = sheet.locator('form').last();
    await form.waitFor();
    await page.waitForFunction(() => {
      const panel = document.querySelector('[data-panel-slot="chat"] > div');
      return panel && getComputedStyle(panel).position === 'fixed';
    });
    const clearance = () => form.evaluate(el => {
      const vv = window.visualViewport!;
      return Math.round(vv.offsetTop + vv.height - el.getBoundingClientRect().bottom);
    });
    const gap = await clearance();
    check(gap >= 16, 'The composer keeps at least 16px of space at the phone edge', { gap });
    check(await sheet.locator('.chat-composer').evaluate(el => el.scrollHeight <= el.clientHeight + 1),
      'A closed mention picker leaves no scroll area below the composer after the queue shrinks');
    const touch = await page.context().newCDPSession(page);
    try {
      await touch.send('Emulation.setTouchEmulationEnabled', { enabled: true });
      await sheet.locator('[data-chat-hint]').waitFor({ state: 'hidden', timeout: 2500 });
      const lastReply = sheet.locator('.chat-reply').last();
      equal(await lastReply.getByText(agent.name, { exact: true }).count(), 0, 'Touch controls do not repeat the name');
      equal(await topOf(avatar(lastReply)), await topOf(lastReply.locator('[data-bubble]').first()), 'The avatar aligns with the first line on a phone');
      const touchGap = await clearance();
      check(touchGap >= 16, 'The touch composer clears the phone edge without a keyboard hint', { touchGap });
      const touchHelp = sheet.getByRole('button', { name: 'Chat shortcuts' });
      check(await touchHelp.evaluate(el => {
        const box = el.getBoundingClientRect();
        return el.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2));
      }), 'The recent Send now notice leaves the help button usable');
      const tapHelp = async () => {
        const rect = await touchHelp.boundingBox();
        if (!rect) throw new Error('Missing chat shortcuts');
        await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }] });
        await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      };
      await tapHelp();
      await page.getByRole('tooltip').getByText('New line').waitFor({ timeout: 2500 });
      await tapHelp();
      await page.getByRole('tooltip').getByText('New line').waitFor({ state: 'hidden', timeout: 2500 });
      const message = sheet.locator('[data-from="me"] [data-bubble]').last();
      await message.evaluate(el => el.scrollIntoView({ block: 'center' }));
      const point = await message.evaluate(el => {
        const { x, y, width, height } = el.getBoundingClientRect();
        return { x: x + width / 2, y: y + height / 2 };
      });
      const down = () => touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
      const lift = () => touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await down();
      await lift();
      await down();
      const actions = page.getByRole('dialog', { name: 'Message actions' });
      await actions.waitFor({ timeout: 3000 });
      check(await message.evaluate(el => matchMedia('(hover: none)').matches &&
        getComputedStyle(el.closest('[data-message-id]')!.querySelector('time')!.parentElement!).opacity === '0'), 'A phone tap does not toggle message actions');
      // Keep holding past the old 350ms grace period. Lifting cannot tap a menu action or the backdrop.
      await page.waitForTimeout(500);
      await lift();
      await actions.getByRole('button', { name: 'Copy', exact: true }).waitFor({ timeout: 2500 });
      await actions.getByRole('button', { name: 'Quote', exact: true }).waitFor({ timeout: 2500 });
      equal(await message.evaluate(el => getComputedStyle(el).userSelect), 'none', 'Long press does not start native text selection');
      equal(await actions.evaluate(el => getComputedStyle(el).userSelect), 'none', 'The sheet cannot become part of the selection');
      check(await page.evaluate(() => !window.getSelection()?.toString()), 'Holding the message selects no chat text');
      await actions.getByRole('button', { name: 'Cancel', exact: true }).click({ timeout: 2500 });
      await actions.waitFor({ state: 'hidden' });
      await lastReply.getByRole('button', { name: 'More message actions' }).last().click({ timeout: 2500 });
      await actions.getByRole('button', { name: 'Quote part', exact: true }).click();
      const reader = page.getByRole('dialog', { name: 'Quote part of a message' });
      const words = reader.locator('.select-text');
      equal(await words.evaluate(el => getComputedStyle(el).userSelect), 'text', 'Quote part keeps selection inside the reader');
      await words.evaluate(el => window.getSelection()?.selectAllChildren(el));
      await waitFor('the selected words can be quoted', () => reader.getByRole('button', { name: 'Quote selection' }).isEnabled(), 2500);
      await page.waitForTimeout(400); // The reader ignores the touch that opened it for 350ms.
      await reader.getByRole('button', { name: 'Cancel', exact: true }).click();
      await reader.waitFor({ state: 'hidden', timeout: 2500 });
      equal(await clearance(), touchGap, 'Bringing a message into view keeps the touch composer in place');
      step('Browser: touch menu, long press without selection and selectable partial quotes');
    } finally {
      await touch.send('Emulation.setTouchEmulationEnabled', { enabled: false });
      await touch.detach();
    }
    // The keyboard shortcut row returns asynchronously after touch emulation ends.
    await sheet.locator('[data-chat-hint]').waitFor({ state: 'visible', timeout: 2500 });
    equal(await clearance(), gap, 'The keyboard composer returns to its original position');
    // The keyboard can both shrink and pan the visible viewport. The layout
    // viewport keeps its original size. This isolated page closes afterwards.
    await page.evaluate(() => {
      const vv = window.visualViewport!;
      Object.defineProperties(vv, { height: { value: 492, configurable: true }, offsetTop: { value: 26 } });
      vv.dispatchEvent(new Event('resize'));
    });
    await waitFor('the composer follows the keyboard', async () => await clearance() === gap);
    check(await sheet.evaluate(el => {
      const vv = window.visualViewport!;
      const bottom = vv.offsetTop + vv.height;
      return el.getBoundingClientRect().bottom >= window.innerHeight - 1 &&
        document.elementFromPoint(innerWidth / 2, bottom + 20) === el;
    }), 'The chat surface covers the page behind the keyboard accessory bar');
    step('Browser: the chat footer clears the bottom of the visible phone screen');
    const phoneBox = sheet.getByRole('combobox', { name: 'Message Alex A.' });
    for (const text of ['Desk review', 'Team review']) {
      await phoneBox.fill(text);
      await checkActiveControls(form, 'Queue');
      await form.getByRole('button', { name: 'Queue', exact: true }).click();
    }
    await sheet.getByRole('button', { name: '2 queued', exact: true }).click({ timeout: 3000 });
    await page.evaluate(() => {
      Object.defineProperty(window.visualViewport!, 'height', { value: 365 });
      window.visualViewport!.dispatchEvent(new Event('resize'));
    });
    await phoneBox.fill('Review the draft.\n'.repeat(8));
    await waitFor('long draft has internal overflow', async () => phoneBox.evaluate(el => el.scrollHeight > el.clientHeight));
    await waitFor('the long draft and queue leave the controls above the keyboard', async () => await clearance() >= 16, 2500);
    step('Browser: a long phone draft scrolls without displacing the controls');
    await sheet.getByRole('button', { name: 'Actions for queued message 2' }).click();
    await page.getByText('Edit', { exact: true }).last().click();
    const phoneEdit = sheet.getByRole('combobox', { name: 'Edit queued message' });
    equal(await phoneEdit.inputValue(), 'Team review', 'The phone edits the selected follow-up');
    await form.getByRole('button', { name: 'Dictate message' }).click();
    await say(page, 'on mobile');
    await waitFor('dictation in a queued edit', async () => await phoneEdit.inputValue() === 'Team review on mobile');
    await checkActiveControls(form, 'Save');
    check(await clearance() >= 16, 'Phone dictation stays above the keyboard');
    await form.getByRole('button', { name: 'Cancel', exact: true }).click();
    await lateWords(page);
    equal(await phoneBox.inputValue(), 'Review the draft.\n'.repeat(8), 'Cancel restores a long unsent phone draft');
    await sheet.getByText('Team review', { exact: true }).waitFor();
    await waitFor('the restored draft leaves room for the keyboard', async () => await clearance() >= 16, 2500);
    step('Browser: phone Cancel restores the draft and keeps the original queue item');
    await phoneBox.fill('');
    for (let i = 0; i < 2; i++) {
      await sheet.getByRole('button', { name: 'Actions for queued message 1' }).click();
      await page.getByText('Remove', { exact: true }).last().click();
    }
  } finally {
    draftUpload?.();
    acknowledge?.();
    acknowledgeSecond?.();
    await otherTab?.close();
    await page.close();
  }
}
