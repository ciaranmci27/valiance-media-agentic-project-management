import assert from 'node:assert/strict';
import { API_ENDPOINT_PERMISSIONS, type AccessContext } from '../src/lib/access-control';
import { MODULE_IDS, PRESETS } from '../src/lib/modules/registry';
import { DEFAULT_PREFERENCES, DEFAULT_SWITCHES, INBOX_PLAN_OPTIONS, SWITCH_GROUPS, ASSISTANT_SWITCHES, preferencesToContext, readSwitches } from '../src/lib/assistant';
import { actionRules, assistantPolicy, type AssistantPolicyInput } from '../src/lib/assistant-actions';

const person: AccessContext = {
  member_id: 'member', role: 'owner', status: 'active', api_permissions: ['*'], app_permissions: ['*'], project_ids: [], modules: [...MODULE_IDS],
};
const agent: AccessContext = { ...person, role: 'agent', member_id: 'assistant', principal_id: person.member_id };
const ids = Object.keys(actionRules);
const all = readSwitches(Object.fromEntries(ASSISTANT_SWITCHES.map(s => [s, true])));
const fixture: AssistantPolicyInput = {
  agent, person, switches: all, hasInbox: true, running: true, scopes: [...API_ENDPOINT_PERMISSIONS], supported: ids, readOnly: false,
};
const evaluate = (patch: Partial<AssistantPolicyInput> = {}) => assistantPolicy({ ...fixture, ...patch });
const tasksOnly = evaluate({ scopes: ['tasks.read'], switches: DEFAULT_SWITCHES });
assert.doesNotMatch(preferencesToContext(DEFAULT_PREFERENCES, 'Pat', true, tasksOnly).join(' '), /projects?|files?/i);
assert.ok(!evaluate({ switches: DEFAULT_SWITCHES }).actions.includes('team.read'));
assert.deepEqual(evaluate({ scopes: ['team.read'], supported: ['team.read'] }).actions, ['team.read']);
assert.ok(!evaluate({ scopes: ['team.read'], supported: ['projects.read'] }).actions.includes('team.read'));
const extras = ['comments.create', 'files.upload', 'project_context.write', 'leads.edit'];
const legacy = readSwitches({ sort_inbox: true, create_tasks: true });
for (const supported of [null, ids]) {
  const sorter = evaluate({ supported, switches: legacy });
  assert.deepEqual(new Set(sorter.inboxPlanActions), new Set(extras));
  assert.deepEqual(evaluate({ supported, switches: { ...legacy, read_work: false } }).inboxPlanActions, extras.filter(id => id !== 'files.upload'));
  assert.ok(!sorter.actions.some(id => [...extras, 'tasks.assign', 'projects.edit', 'leads.convert'].includes(id)));
  for (const patch of [{ running: false }, { readOnly: true }, { sharedInbox: false }, { scopes: ['inbound_email.triage'] },
    { switches: { ...legacy, sort_inbox: false } }, { person: { ...person, modules: MODULE_IDS.filter(id => id !== 'inbox') } }]) {
    assert.deepEqual(evaluate({ supported, switches: legacy, ...patch }).inboxPlanActions, []);
  }
}
assert.deepEqual(evaluate({ switches: { ...DEFAULT_SWITCHES, sort_inbox: true } }).inboxPlanActions, []);
assert.deepEqual(evaluate({ switches: legacy, supported: ['inbox.read', 'inbox.triage', 'comments.create', 'files.upload'] }).inboxPlanActions, ['comments.create']);
assert.deepEqual(evaluate({ switches: readSwitches({ sort_inbox: true, post_comments: false, share_files: false, edit_work: false, edit_sales: false }) }).inboxPlanActions, []);
assert.deepEqual(evaluate({ switches: { ...legacy, inbox_comments: false } }).inboxPlanActions, extras.slice(1));
assert.ok(!evaluate({ switches: legacy, person: { ...person, modules: MODULE_IDS.filter(id => id !== 'contacts') } }).inboxPlanActions?.includes('leads.edit'));
const result = evaluate();
assert.deepEqual(new Set(result.actions), new Set(ids));
assert.deepEqual(SWITCH_GROUPS.flatMap(g => g.switches).sort(), [...ASSISTANT_SWITCHES].sort());
// A direct switch subsumes its plan-only control.
const withoutDirect = evaluate({ switches: legacy });
assert.deepEqual([...new Set([...result.configurable, ...withoutDirect.configurable])].sort(), [...ASSISTANT_SWITCHES].sort());
for (const [id, narrow, broad] of INBOX_PLAN_OPTIONS) {
  assert.equal(actionRules[id].setting, broad);
  assert.ok(!result.configurable.includes(narrow) && withoutDirect.configurable.includes(narrow));
  assert.equal(readSwitches({ ...legacy, [broad]: true })[narrow], false);
}
assert.deepEqual(evaluate({ supported: [] }).actions, []);
assert.deepEqual(evaluate({ scopes: [] }).actions, []);
assert.deepEqual(evaluate({ person: { ...person, member_id: 'stranger' } }).actions, []);
assert.deepEqual(evaluate({ person: { ...person, status: 'suspended' } }).actions, []);
assert.deepEqual(evaluate({ running: false }).actions, []);
assert.deepEqual(evaluate({ running: false }).configurable, result.configurable);
for (const moduleId of MODULE_IDS) {
  const modules = MODULE_IDS.filter(m => m !== moduleId);
  const policy = evaluate({ agent: { ...agent, modules }, person: { ...person, modules } });
  if (moduleId === 'agents') assert.equal(policy.actions.length, 0);
  else assert.ok(policy.actions.includes('tasks.create'));
  if (moduleId === 'inbox') {
    assert.ok(!policy.configurable.includes('sort_inbox') && !policy.configurable.includes('draft_replies'));
    assert.ok(!policy.inboxSetup && policy.revocable.includes('sort_inbox'));
    assert.ok(!policy.actions.some(id => /^(inbox|communications)\./.test(id)));
  }
  if (moduleId === 'billing' || moduleId === 'time') assert.ok(!policy.actions.some(id => /^(invoices|retainers|reports)\./.test(id)));
  if (moduleId === 'contacts' || moduleId === 'sales') assert.ok(!policy.actions.some(id => /^(leads|proposals)\./.test(id)));
  // Client email goes to a client contact: no Contacts, nothing about clients to offer.
  if (moduleId === 'contacts') assert.ok(!policy.configurable.some(s => s === 'read_history' || s === 'send_updates'));
  if (moduleId === 'portal') assert.ok(!policy.actions.includes('portal.publish'));
}
// An internal team with an inbox (the preset for companies without clients) sees no client-facing group.
const internal = evaluate({ agent: { ...agent, modules: PRESETS.team.modules }, person: { ...person, modules: PRESETS.team.modules } });
for (const label of ['Client updates', 'Client portal', 'Contacts', 'Sales', 'Billing']) {
  assert.deepEqual(SWITCH_GROUPS.find(g => g.label === label)!.switches.filter(s => internal.configurable.includes(s)), [], label);
}
assert.ok(internal.configurable.includes('sort_inbox'));
assert.equal(evaluate({ hasInbox: false }).inboxSetup, true);
assert.ok(!evaluate({ hasInbox: false }).configurable.includes('sort_inbox'));
assert.ok(!evaluate({ supported: ['inbox.read'] }).configurable.includes('sort_inbox'));
assert.ok(!evaluate({ switches: { ...all, sort_inbox: false } }).configurable.includes('draft_replies'));
assert.ok(!evaluate({ switches: { ...all, read_billing: false } }).configurable.includes('draft_invoices'));
assert.equal(evaluate({ hasInbox: false }).actions.includes('inbox.read'), false);
assert.ok(evaluate({ switches: DEFAULT_SWITCHES }).configurable.includes('sort_inbox'));
const independent = evaluate({ sharedInbox: true, switches: DEFAULT_SWITCHES });
assert.deepEqual(independent.actions.filter(action => action.startsWith('inbox.')), ['inbox.drafts']);
assert.ok(!evaluate({ sharedInbox: false }).actions.includes('inbox.drafts'));
assert.ok(!evaluate({ switches: DEFAULT_SWITCHES }).actions.includes('inbox.drafts'));
assert.ok(evaluate({ switches: DEFAULT_SWITCHES }).actions.includes('tasks.create'));
assert.ok(!evaluate({ switches: DEFAULT_SWITCHES }).actions.includes('invoices.draft'));
assert.ok(!evaluate({ switches: DEFAULT_SWITCHES }).actions.includes('communications.send'));
assert.ok(!evaluate({ supported: null }).actions.includes('invoices.draft'));
assert.ok(!evaluate({ readOnly: true }).actions.some(id => actionRules[id].approval !== 'none'));
assert.ok(!evaluate({ scopes: ['invoices.manage', 'invoices.read'] }).actions.includes('invoices.draft'));
assert.ok(!evaluate({ person: { ...person, app_permissions: ['invoices.read'] } }).actions.includes('invoices.draft'));
assert.ok(!evaluate({ agent: { ...agent, api_permissions: ['tasks.read'] } }).actions.includes('tasks.create'));
assert.ok(!evaluate({ person: { ...person, app_permissions: [] } }).actions.includes('inbox.read'));
for (const patch of [
  { agent: { ...agent, api_permissions: ['leads.read', 'leads.manage'] as AccessContext['api_permissions'] } },
  { person: { ...person, app_permissions: ['leads.read', 'leads.manage'] as AccessContext['app_permissions'] } },
]) {
  assert.ok(!evaluate(patch).actions.some(id => /^(leads|proposals)\./.test(id)), 'no lead access without shared reach');
}
assert.ok(!evaluate({ scopes: ['projects.manage'] }).actions.includes('templates.edit'));
assert.ok(evaluate({ scopes: ['projects.manage', 'tasks.create'] }).actions.includes('templates.edit'));
for (const id of ids) {
  const rule = actionRules[id];
  assert.ok(!evaluate({ supported: ids.filter(candidate => candidate !== id) }).actions.includes(id), id);
  assert.ok(!evaluate({ switches: { ...all, [rule.setting]: false } }).actions.includes(id), id);
}
console.log('Assistant settings, action ceilings and module dependencies passed for', ids.length, 'actions');
