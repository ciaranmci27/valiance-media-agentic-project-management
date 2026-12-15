import { DEMO_MY_ASSISTANT } from '../src/lib/assistant-demo';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { DraftBody } from '../src/components/inbox/ReplyDraft';
import { readFileSync } from 'node:fs';
import { showWaitingCard, waitingForSort, sortIssue } from '../src/lib/communications/inbox-waiting';

assert.equal(DEMO_MY_ASSISTANT.assistant?.has_personal_inbox, false, 'The demo starts with an empty personal mailbox list');
assert.equal(DEMO_MY_ASSISTANT.assistant?.preferences.switches.sort_inbox, false);
assert.equal(showWaitingCard('off'), false);
assert.equal(showWaitingCard('no_assistant'), false);
assert.equal(showWaitingCard('unavailable'), false);
assert.equal(showWaitingCard(undefined), false);
assert.equal(showWaitingCard('unknown'), false);
assert.equal(showWaitingCard('configured'), true);
assert.equal(waitingForSort('off'), 'Sorting is off');
assert.equal(waitingForSort('no_handler'), 'No agent assigned');
assert.equal(waitingForSort('configured'), 'Waiting for review');
assert.equal(waitingForSort(undefined), 'Not reviewed yet');
assert.equal(sortIssue('off')?.action, 'Review Sort inbox');
assert.equal(sortIssue('configured'), null);
assert.equal(sortIssue('unknown'), null);
for (const state of ['unavailable', 'missing_access', 'missing_handler', 'no_assistant'] as const) {
  assert.ok(sortIssue(state)?.message);
  assert.doesNotMatch(waitingForSort(state), /reading|processing|working/i);
}
for (const screen of ['ReplyDraft', 'ThreadView', 'ThreadAgentCard', 'MessageCard', 'InboxView', 'agent-card']) {
  const source = readFileSync('src/components/inbox/' + screen + '.tsx', 'utf8');
  assert.doesNotMatch(source, /is writing it|shows here in a minute|Reading this email|will read it in full|Reading the notes|aria-busy=\{!!activity\}/);
}
const body = 'Just checking in. Is <Friday> still good?';
const ready = { status: 'ready', body } as const;
const reviewed = renderToStaticMarkup(createElement(DraftBody, {
  draft: { ...ready, avoided_phrases: ['just checking in', '<Friday>'] },
}));
assert.match(reviewed, /role="status"/);
assert.match(reviewed, /“just checking in”, “&lt;Friday&gt;”/);
assert.match(reviewed, /Just checking in. Is &lt;Friday&gt; still good/);
for (const avoided_phrases of [undefined, []]) {
  assert.doesNotMatch(renderToStaticMarkup(createElement(DraftBody, { draft: { ...ready, avoided_phrases } })), /role="status"/);
}
for (const status of ['requested', 'failed'] as const) {
  assert.equal(renderToStaticMarkup(createElement(DraftBody, { draft: { status, body, avoided_phrases: ['checking'] } })), '');
}
console.log('Inbox waiting, missing grants, manual handoff and unclaimed mail checks passed');
