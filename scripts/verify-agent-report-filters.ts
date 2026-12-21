import assert from 'node:assert/strict';
import { matchingOptions, reportFilterAgents, reportFilterGroups, sectionSelected, toggleSection } from '@/lib/agent-report-filters';

const agent = { role: 'agent', name: 'Alex', avatar: '' } as const;
const team = [
  { ...agent, id: 'old', status: 'suspended' as const },
  { ...agent, id: 'shared' },
  { ...agent, id: 'mine' }, // A directory reader receives no delegate_of.
  { ...agent, id: 'peer', name: 'Private', delegate_of: 'someone' },
  { ...agent, id: 'human', role: 'member' as const },
];
const shared = { personal: false, ownerName: null };
const roster = [
  { ...shared, agentId: 'old' },
  { ...shared, agentId: 'shared', ownerName: 'Unexpected' },
  { ...shared, agentId: 'human' },
  { ...shared, agentId: 'absent' },
  { agentId: 'mine', personal: true, ownerName: 'Mira' },
];
const options = reportFilterAgents(team, roster);
const groups = reportFilterGroups(options);
assert.deepEqual(groups.map(group => group.label), ['Personal assistants', 'Company agents']);
const [personal, company] = groups;
assert.deepEqual(personal.options.map(o => o.id), ['mine']);
assert.equal(personal.options[0].avatarName, 'Alex');
assert.equal(personal.options[0].breakdownName, 'Alex · Mira');
const unlabeled = reportFilterAgents(team, [{ agentId: 'mine', personal: true, ownerName: null }])[0];
assert.equal(unlabeled.name, 'Alex');
assert.equal(unlabeled.breakdownName, 'Alex (Personal)');
assert.deepEqual(company.options.map(o => o.name).sort(), ['Alex', 'Alex (Suspended)']);
assert.deepEqual(matchingOptions(options, ' MIra ').map(o => o.id), ['mine']);
assert.deepEqual(matchingOptions(options, 'Private'), []);
assert.deepEqual(reportFilterAgents(team, []), []);
const owner = reportFilterAgents(team, [...roster, { agentId: 'peer', personal: true, ownerName: 'Lee' }]);
assert.equal(reportFilterGroups(owner)[0].options.length, 2);
assert.deepEqual(reportFilterGroups(reportFilterAgents(team, undefined)).map(group => group.label), ['Agents']);

const saved = new Set(['old', 'peer']);
assert.equal(sectionSelected(company.options, saved), false);
assert.deepEqual([...saved], ['old', 'peer']);
const companies = toggleSection(company.options, saved);
assert.deepEqual(companies, new Set(['old', 'shared']));
assert.equal(sectionSelected(company.options, companies), true);
assert.deepEqual(toggleSection(personal.options, companies), new Set(['mine']));
assert.deepEqual(toggleSection(company.options, companies), new Set());
assert.deepEqual(toggleSection([], saved), saved);
