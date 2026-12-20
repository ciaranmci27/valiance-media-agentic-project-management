/** Owner choices only shape the guide. They never imply consent or a successful test. */
import assert from 'node:assert/strict';
import { availableAssistantView, connectionBlock, finalSetupStep } from '../src/components/ai/assistant/assistant-view';
import type { AccessContext } from '../src/lib/access-control';
import type { AssistantCapabilities } from '../src/lib/assistant';
import type { FeatureOption, PersonalOptions } from '../src/lib/assistant-management';
import { personalGoals } from '../src/lib/setup/personal-goals';
import { accessImpact, opensAccess } from '../src/lib/setup/delegation-preview';
import { guideFor, parseGoals, recipients, sameAssignments } from '../src/lib/setup/assistant-onboarding';

assert.deepEqual(parseGoals('mine,mine,unknown,team'), ['mine', 'team']);
assert.deepEqual(parseGoals(null), []);
assert.deepEqual(parseGoals('company'), ['company']);

const fresh = {
  goals: parseGoals('team'), assistantsOn: true, existingTeam: false, serverReady: false,
  pilotReady: false, skipPilot: false,
};
assert.equal(guideFor(fresh).next, 'server');
assert.equal(guideFor(fresh).showTeam, false);
const connected = { ...fresh, serverReady: true };
assert.equal(guideFor(connected).next, 'pilot');
assert.equal(guideFor(connected).showTeam, false);
assert.equal(guideFor({ ...connected, pilotReady: true }).next, 'team');
assert.equal(guideFor({ ...connected, skipPilot: true }).showTeam, true);
assert.equal(guideFor({ ...fresh, existingTeam: true, goals: [] }).showTeam, true);
assert.equal(guideFor({ ...connected, assistantsOn: false, existingTeam: true }).showTeam, false);
assert.equal(guideFor({ ...connected, assistantsOn: false }).next, 'enable');
const solo = { ...connected, goals: parseGoals('mine'), pilotReady: true };
assert.equal(guideFor(solo).showTeam, false);
assert.equal(guideFor(solo).next, 'personal');
assert.equal(guideFor({ ...solo, goals: parseGoals('company'), assistantsOn: false }).next, 'company');
assert.equal(guideFor({ ...fresh, goals: parseGoals('company'), assistantsOn: false }).next, 'server');
assert.equal(guideFor({ ...connected, goals: parseGoals('team,company'), existingTeam: true }).showCompany, true);
console.log('Assistant onboarding: owner choices, pilot, skip, existing rollout and separate company path passed.');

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
const narrow: AssistantCapabilities = { configurable: [], enabled: [], actions: [], inboxSetup: false, revocable: ['read_reports'] };
const request: FeatureOption = { setting: 'read_work', actions: ['projects.read'], includes: [], action: 'request', reason: 'request' };
const offers: PersonalOptions = {
  agent_id: 'mine', version: 'one', adoption: false, adopted: false,
  options: [
    request,
    { ...request, setting: 'read_clients', actions: ['contacts.read'], action: 'enable', reason: 'choice' },
    { ...request, setting: 'read_reports', actions: ['reports.read'] },
    { ...request, setting: 'draft_invoices', actions: ['invoices.draft'] },
    { ...request, setting: 'sort_inbox', actions: ['inbox.triage'], action: 'connect', reason: 'mailbox' },
  ],
};
const goals = (access = person, options: PersonalOptions | undefined = offers) => personalGoals(access, 'mine', narrow, options);
assert.deepEqual(personalGoals(person, 'mine', narrow, undefined), []);
assert.deepEqual(goals(person, { ...offers, agent_id: 'old' }), []);
assert.deepEqual(goals({ ...person, role: 'guest' }), []);
assert.deepEqual(goals({ ...person, status: 'suspended' }), []);
assert.deepEqual(goals({ ...person, modules: ['agents', 'billing'] }).map(g => g.value), ['projects.read']);
assert.deepEqual(goals({ ...person, modules: [] }), []);
assert.deepEqual(goals({ ...person, app_permissions: ['projects.read'], api_permissions: [] }), []);
assert.deepEqual(goals({ ...person, app_permissions: ['invoices.read'], api_permissions: ['invoices.read'] }).map(g => g.value), ['reports.read']);
assert.deepEqual(goals({ ...person, app_permissions: ['inbound_email.personal'], api_permissions: [] }).map(g => g.value), ['inbox.triage']);
const available = goals();
assert.equal(available.length, 5);
assert.equal(available.find(g => g.value === 'projects.read')?.href, '/ai?tab=assistant&view=settings&action=projects.read');
assert.equal(available.find(g => g.value === 'projects.read')?.action, 'request');
assert.equal(available.find(g => g.value === 'contacts.read')?.action, 'enable');
assert.ok(!available.some(g => g.value === 'tasks.read'));
assert.deepEqual(goals(person, { ...offers, options: [
  { ...request, action: 'repair', reason: 'restricted' }, { ...request, action: 'pending', reason: 'waiting' },
  { ...request, action: 'connect', reason: 'manual' }, { ...request, actions: ['tasks.create'] },
] }), []);
const controls = personalGoals(person, 'mine', { ...narrow, configurable: ['create_tasks', 'remind_me', 'read_work'] }, undefined);
assert.ok(controls.some(g => g.href.endsWith('#assistant-switch-create_tasks')));
assert.ok(controls.some(g => g.href.endsWith('#assistant-switch-remind_me')));
assert.ok(!controls.some(g => g.value === 'projects.read' || g.value === 'tasks.read'));
const taskRead = { ...narrow, configurable: ['read_work'], enabled: ['read_work'], actions: ['tasks.read'] } satisfies AssistantCapabilities;
const mixed = personalGoals(person, 'mine', taskRead, { ...offers, options: [{ ...request, actions: ['tasks.read', 'projects.read'] }] });
assert.deepEqual(mixed.map(g => [g.value, g.action]), [['tasks.read', 'review'], ['projects.read', 'request']]);
const directory = personalGoals(person, 'mine', taskRead, { ...offers, options: [
  { ...request, setting: 'read_team', actions: ['team.read'] },
] });
assert.deepEqual(directory.map(g => [g.value, g.action]), [['tasks.read', 'review'], ['team.read', 'request']]);
assert.equal(personalGoals(person, 'mine', { ...narrow, inboxSetup: true })[0]?.href, '/ai?tab=assistant&view=settings#sort-inbox');
assert.deepEqual(personalGoals({ ...person, modules: ['agents'] }, 'mine', { ...narrow, inboxSetup: true }), []);
console.log('Personal goals: direct controls and exact requests only, including when no chat prompts are enabled.');

// The header, tabs and content must agree even on an inaccessible bookmark.
const noAssignment = { access: { assistantContent: true }, assistant: { assistant: null } };
const assigned = { ...noAssignment, assistant: { assistant: { id: 'mine' } } };
assert.equal(availableAssistantView('profile', noAssignment, false), 'overview');
assert.equal(availableAssistantView('connections', noAssignment, true), 'overview');
assert.equal(availableAssistantView('connections', noAssignment, false), 'connections');
assert.equal(availableAssistantView('profile', assigned, false), 'profile');
assert.equal(availableAssistantView('profile', assigned, true), 'overview');
assert.equal(availableAssistantView('profile', { ...noAssignment, assistant: null }, true, true), 'overview');
assert.equal(availableAssistantView('settings', assigned, true), 'settings');
assert.equal(availableAssistantView('memory', assigned, false), 'overview');
const remembering = { ...assigned, assistant: { ...assigned.assistant, capabilities: { configurable: ['remember'] } } };
assert.equal(availableAssistantView('memory', remembering, false), 'memory');
assert.equal(availableAssistantView('memory', { ...remembering, access: { assistantContent: false } }, false), 'overview');

const tools = { ready: true, enabled: true, api_enabled: true, scopes: ['tasks.read'] };
assert.equal(connectionBlock(tools), null);
assert.equal(connectionBlock({ ...tools, ready: false }), 'not_ready');
assert.equal(connectionBlock({ ...tools, enabled: false }), 'off');
assert.equal(connectionBlock({ ...tools, api_enabled: false }), 'api_off');
assert.equal(connectionBlock({ ...tools, scopes: [] }), 'no_access');
for (const state of ['paused', 'on_hold', 'broken', 'getting_ready'] as const) {
  assert.notEqual(finalSetupStep(state).title, 'Ask in PM');
  assert.match(finalSetupStep(state).description, /Chat/);
}
assert.equal(finalSetupStep('working').title, 'Ask in PM');
assert.match(finalSetupStep('working').description, /Profile/);
assert.doesNotMatch(finalSetupStep('working', true).description, /Profile/);
assert.match(finalSetupStep('working', true).description, /Settings/);
console.log('Personal setup, bookmarked views and guest connection checks passed.');
