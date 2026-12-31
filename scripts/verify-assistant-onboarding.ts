/** Welcome choices never imply consent, an assignment or a successful test. */
import assert from 'node:assert/strict';
import { availableAssistantView } from '../src/components/ai/assistant/assistant-view';
import { connectionBlock } from '../src/lib/connect-ai';
import type { AccessContext } from '../src/lib/access-control';
import { DEFAULT_PREFERENCES, DEFAULT_SWITCHES, type AssistantCapabilities, type AssistantState, type MyAssistantView } from '../src/lib/assistant';
import type { FeatureOption, PersonalOptions } from '../src/lib/assistant-management';
import { helpItems, type HelpItem } from '../src/lib/setup/personal-goals';
import { awayWords } from '../src/components/setup/assistant/AssistantAway';
import { EMPTY_SETUP } from '../src/lib/assistant-setup';
import { DEMO_MY_ASSISTANT } from '../src/lib/assistant-demo';
import { accessImpact, opensAccess } from '../src/lib/setup/delegation-preview';
import { recipients, sameAssignments } from '../src/lib/setup/assistant-onboarding';

const one = { person: { id: '1', name: 'Avery' }, setup_id: 'a', template_key: 'personal-assistant', agent_id: null };
const two = { ...one, person: { id: '2', name: 'Avery' } };
const overlap = { ...one, setup_id: 'b' };
assert.deepEqual(recipients([one, overlap, two]), [
  { ...one.person, assignments: [one, overlap] },
  { ...two.person, assignments: [two] },
]);
assert.equal(sameAssignments([one, overlap], [one, two]), false);
assert.equal(sameAssignments([one], [overlap]), false);
assert.equal(sameAssignments([one], [{ ...one, template_key: 'other' }]), false);
assert.equal(sameAssignments([one, two], [one, two]), true);
console.log('Recipient preview: one person per id, each assignment compared before confirming.');

assert.equal(opensAccess('off', 'ask'), true);
assert.equal(opensAccess('ask', 'allow'), true);
assert.equal(opensAccess('allow', 'off'), false);
assert.equal(opensAccess('ask', 'ask'), false);
const impact = accessImpact('draft_invoices', ['read_billing', 'draft_invoices']);
assert.match(impact, /unsent draft/);
assert.match(impact, /Read billing details/);
assert.equal(impact.split('Prepare invoice drafts').length, 2);
console.log('Delegation: wider limits prompt and related access appears once.');

const person: AccessContext = {
  role: 'member', member_id: 'me', status: 'active', project_ids: [], app_permissions: ['*'], api_permissions: ['*'],
};
const none: AssistantCapabilities = { configurable: [], enabled: [], actions: [], inboxSetup: false, revocable: ['read_reports'] };
const viewOf = (capabilities: AssistantCapabilities, change: Partial<NonNullable<MyAssistantView['assistant']>> = {}) => ({
  capabilities, assistant: { ...DEMO_MY_ASSISTANT.assistant!, id: 'mine', setup: EMPTY_SETUP, preferences: DEFAULT_PREFERENCES, ...change },
});
const offer: FeatureOption = { setting: 'read_work', actions: ['projects.read'], includes: [], action: 'request', reason: 'request' };
const offered = (...options: FeatureOption[]): PersonalOptions => ({ agent_id: 'mine', version: 'one', adoption: false, adopted: false, options });
const states = (items: HelpItem[]) => items.map(item => item.key + ':' + item.state).join(' ');
const some: AssistantCapabilities = { ...none, configurable: ['read_work', 'create_tasks', 'remember'], enabled: ['read_work', 'create_tasks'] };

assert.equal(states(helpItems(person, viewOf(some))), 'read_work:on create_tasks:on remember:off', 'Real switches, as they are set. Nothing the server did not offer.');
assert.equal(states(helpItems(person, viewOf(none))), '', 'A saved leftover is not something to turn on.');
for (const access of [null, { ...person, role: 'guest' }, { ...person, status: 'suspended' }, { ...person, modules: [] }] as (AccessContext | null)[]) {
  assert.deepEqual(helpItems(access, viewOf(some)), []);
}

// What an Owner must allow says so. What leads nowhere from here stays away.
const offers = offered(
  { ...offer, setting: 'track_time', actions: ['time.edit'], action: 'enable', reason: 'choice', includes: ['read_time'] },
  { ...offer, setting: 'read_clients', actions: ['contacts.read'] },
  { ...offer, setting: 'draft_invoices', actions: ['invoices.draft'], action: 'pending', reason: 'waiting' },
  { ...offer, setting: 'remind_me', actions: ['reminders.create'], action: 'repair', reason: 'restricted' },
);
assert.equal(states(helpItems(person, viewOf(some), offers)), 'read_work:on create_tasks:on remember:off track_time:grant read_clients:ask draft_invoices:waiting');
assert.equal(helpItems(person, viewOf(some), offered({ ...offer, setting: 'read_clients', reason: 'declined' })).at(-1)?.declined, true);
assert.equal(states(helpItems(person, viewOf(some), { ...offers, agent_id: 'old' })), states(helpItems(person, viewOf(some))), 'Another assistant\'s offers never show.');
assert.equal(states(helpItems({ ...person, modules: ['agents', 'time', 'billing'] }, viewOf(some), offers)), 'read_work:on create_tasks:on remember:off track_time:grant draft_invoices:waiting', 'No clients here, so nothing about clients.');
assert.equal(states(helpItems({ ...person, app_permissions: ['tasks.read'], api_permissions: ['tasks.read'] }, viewOf(some), offers)), 'read_work:on remember:off');
const billing = { ...some, configurable: [...some.configurable, 'read_billing' as const], enabled: ['read_billing' as const] };
assert.equal(states(helpItems(person, viewOf(billing))).includes('read_billing:on'), true);
assert.equal(states(helpItems(person, viewOf(billing), offers)).includes('read_billing'), false, 'One row about invoices, the fuller one first.');

// Email is one row. It can be chosen before the assistant is ready, since the inbox is the person's own.
const email = (capabilities: AssistantCapabilities, change = {}, options?: PersonalOptions, access = person) =>
  helpItems(access, viewOf(capabilities, change), options).find(item => item.key === 'email')?.state;
assert.equal(email(some), undefined);
assert.equal(email({ ...some, inboxSetup: true }), 'off');
assert.equal(email({ ...some, inboxSetup: true }, { setup: { ...EMPTY_SETUP, email: true } }), 'on');
assert.equal(email({ ...some, configurable: ['sort_inbox'] }, { preferences: { ...DEFAULT_PREFERENCES, switches: { ...DEFAULT_SWITCHES, sort_inbox: true } } }), 'on');
assert.equal(email({ ...some, inboxSetup: true }, {}, undefined, { ...person, modules: ['agents'] }), undefined);
const sorting = { ...offer, setting: 'sort_inbox' as const, actions: ['inbox.triage'] };
assert.equal(email(some, {}, offered(sorting)), 'ask');
assert.equal(email(some, {}, offered({ ...sorting, action: 'enable', reason: 'choice' })), 'grant');
assert.equal(email(some, {}, offered({ ...sorting, action: 'connect', reason: 'mailbox' })), 'off');

// Still starting: the server lists nothing yet, which must not read as "it can do nothing".
const starting = helpItems(person, viewOf(none, { state: 'getting_ready' }));
assert.ok(starting.length > 5 && starting.every(item => item.state === (item.key === 'email' ? 'off' : 'later')), states(starting));
assert.ok(!helpItems({ ...person, modules: ['agents'] }, viewOf(none, { state: 'getting_ready' })).some(item => ['email', 'read_clients', 'draft_invoices', 'read_billing', 'track_time'].includes(item.key)));
console.log('What it helps with: real switches and exact requests only, fitted to the workspace, also while it starts.');

const away = (state: AssistantState, change: Partial<Parameters<typeof awayWords>[0]> = {}, owner = false) => awayWords({ name: 'Sage', state, reason: null, fixer: 'admin', ...change }, owner);
assert.match(away('getting_ready'), /moves on by itself/);
assert.match(away('paused'), /Resume/);
assert.match(away('broken', { reason: 'offline' }), /admin has been told/);
assert.match(away('broken', { reason: 'no_key', fixer: 'settings' }), /Ask an Owner/);
assert.doesNotMatch(away('broken', { reason: 'no_key', fixer: 'settings' }, true), /Ask an Owner|told/);
assert.match(away('on_hold', { reason: 'budget_used_up' }), /budget is used up/);
assert.match(away('on_hold', { reason: 'paused_by_admin', host_down: true }), /admin paused.*not responding.*told/);
console.log('Why it cannot answer: each state says what is happening and who can fix it.');

// The header, tabs and content must agree even on an inaccessible bookmark.
const noAssignment = { access: { assistantContent: true }, assistant: { assistant: null } };
const assigned = { ...noAssignment, assistant: { assistant: { id: 'mine' } } };
assert.equal(availableAssistantView('profile', noAssignment, false), 'overview');
assert.equal(availableAssistantView('connections', noAssignment, true), 'overview');
assert.equal(availableAssistantView('connections', noAssignment, false), 'overview');
assert.equal(availableAssistantView('profile', assigned, false), 'profile');
assert.equal(availableAssistantView('profile', assigned, true), 'overview');
assert.equal(availableAssistantView('profile', { ...noAssignment, assistant: null }, true, { pending: true }), 'overview');
assert.equal(availableAssistantView('settings', assigned, true), 'settings');
assert.equal(availableAssistantView('memory', assigned, false), 'profile');
const remembering = { ...assigned, assistant: { ...assigned.assistant, capabilities: { configurable: ['remember'] } } };
assert.equal(availableAssistantView('memory', remembering, false), 'memory');
assert.equal(availableAssistantView('memory', { ...remembering, access: { assistantContent: false } }, false), 'overview');

const tools = { ready: true, enabled: true, api_enabled: true, scopes: ['tasks.read'] };
assert.equal(connectionBlock(tools), null);
assert.equal(connectionBlock({ ...tools, ready: false }), 'not_ready');
assert.equal(connectionBlock({ ...tools, enabled: false }), 'off');
assert.equal(connectionBlock({ ...tools, api_enabled: false }), 'api_off');
assert.equal(connectionBlock({ ...tools, scopes: [] }), 'no_access');
console.log('Personal setup, bookmarked views and guest connection checks passed.');
