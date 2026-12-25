// Pure checks for Settings > Email. No mailbox access or network requests.
import assert from 'node:assert/strict';
import { assistantIssue, wizardHandler, agentIssue, handlerIssue } from '../src/components/settings/email/handler-readiness';

const working = { state: 'working', reason: null, enabled: true } as const;
assert.equal(assistantIssue(working), null);
const member = { id: 'sorter', role: 'agent' } as const;
const unavailable = [{ agent_id: member.id, state: 'unavailable', name: 'Sorter' }] as const;
assert.equal(handlerIssue(member), null);
assert.match(handlerIssue(member, unavailable)!, /permissions/);
assert.match(handlerIssue(member, [])!, /unavailable/);
assert.match(assistantIssue(working, 'missing_access', 'unavailable')!, /permissions/);
assert.match(assistantIssue(working, undefined, 'off')!, /Sort my inbox/);
assert.match(assistantIssue({ ...working, enabled: false })!, /Sort my inbox/);
assert.match(assistantIssue({ ...working, state: 'paused' })!, /paused/i);
assert.match(assistantIssue({ ...working, state: 'broken', reason: 'offline' })!, /reporting/);
assert.match(assistantIssue({ ...working, state: 'on_hold', reason: 'budget_used_up' })!, /budget/i);
assert.match(assistantIssue({ ...working, state: 'getting_ready' })!, /still starting/i);
assert.match(assistantIssue(working, 'missing_access')!, /access/);
assert.match(assistantIssue(working, 'missing_handler')!, /handler/);
assert.match(assistantIssue(working, 'off')!, /Sort my inbox/);
assert.match(assistantIssue(working, 'unknown')!, /check/i);
assert.equal(assistantIssue(working, 'configured'), null);
assert.match(agentIssue({ role: 'agent', status: 'suspended' })!, /suspended/i);
assert.match(agentIssue({ role: 'agent', agent_paused_at: '2026-11-01' })!, /paused/i);
assert.equal(agentIssue({ role: 'agent', status: 'active' }), null);
assert.equal(agentIssue({ role: 'member', status: 'active' }), null);
// Loading, skipping or unavailable statuses never grant, remove or replace a handler.
assert.equal(wizardHandler(null, 'assistant', null, true), null);
assert.equal(wizardHandler('other', 'assistant', null, true), 'other');
assert.equal(wizardHandler('other', null, true, false), 'other');
assert.equal(wizardHandler(null, 'assistant', true, false), null);
assert.equal(wizardHandler('assistant', 'assistant', false, true), null);
assert.equal(wizardHandler('other', 'assistant', false, true), 'other');
assert.equal(wizardHandler('other', 'assistant', true, true), 'assistant');
console.log('Mail handler choice checks passed.');
