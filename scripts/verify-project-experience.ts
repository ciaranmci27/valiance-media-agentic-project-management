import { riskOf } from '../src/lib/api/write-risk';
import assert from 'node:assert/strict';
import { projectDestination, openingAssignees, emptyExperience, chosenScope, experienceWriteSchema, publishExperience, resolveExperience, presets, viewSettingsSchema, type ExperienceWrite } from '../src/lib/project-experience';

const blank = emptyExperience();
const today = '2026-12-14T12:00:00Z';
const older = '2026-12-01T10:00:00Z';
assert.equal(resolveExperience(blank, older).landing, 'overview');
const publish: ExperienceWrite = { scope: 'workspace', defaults: presets.list, apply: 'new', revision: 0 };
const list = publishExperience(blank, publish, today);
assert.equal(resolveExperience(list, today).layout, 'list');
assert.equal(resolveExperience(list, older).layout, 'board');
assert.throws(() => publishExperience(list, publish, today));
const all = publishExperience(list, { ...publish, apply: 'all', revision: 1 }, today);
const project = publishExperience(all, { scope: 'project', projectId: 'a', settings: { start: { layout: 'board' } }, revision: 0 }, today);
const pinned = publishExperience(project, { scope: 'personal', projectId: 'a', settings: { start: { layout: 'calendar' } }, revision: 0 }, today);
assert.equal(resolveExperience(pinned, older).layout, 'calendar');
assert.equal(resolveExperience(pinned, older).group, 'section');
const locked = publishExperience(pinned, { ...publish, defaults: { ...presets.board, pins: false }, revision: 2, apply: 'all' }, today);
assert.equal(resolveExperience(locked, older).layout, 'board');
assert.equal(resolveExperience(pinned, older).layout, 'calendar');
assert.equal(experienceWriteSchema.safeParse({ ...publish, defaults: { ...presets.list, billing: true } }).success, false);
assert.equal(viewSettingsSchema.safeParse({ start: { pins: true } }).success, false);
assert.equal(viewSettingsSchema.safeParse({ views: [{ name: 'x', filters: { search: 'private' } }] }).success, false);

// Person, then project, then workspace. What someone last chose inside one project wins there.
const preferring = (data: typeof all, start: Record<string, unknown>, revision: number) =>
  publishExperience(data, { scope: 'member', revision, settings: { start } } as ExperienceWrite, today);
const mine = preferring(project, { layout: 'timeline', scope: 'mine' }, 0);
assert.equal(resolveExperience(mine, older).layout, 'timeline');
assert.equal(resolveExperience(mine, older).scope, 'mine');
const inside = publishExperience(mine, { scope: 'personal', projectId: 'a', settings: { start: { layout: 'calendar', group: 'status' } }, revision: 0 }, today);
assert.equal(resolveExperience(inside, older).layout, 'calendar');
// A new preference applies everywhere, so it clears the same remembered choice and nothing else.
const rescoped = preferring(inside, { layout: 'timeline', scope: 'everyone' }, 1);
assert.equal(resolveExperience(rescoped, older).layout, 'calendar');
const relaid = preferring(rescoped, { layout: 'list', group: 'section', scope: 'everyone' }, 2);
assert.deepEqual(relaid.personal.settings, {});
assert.equal(resolveExperience(relaid, older).layout, 'list');
assert.equal(resolveExperience(publishExperience(relaid, { ...publish, defaults: { ...presets.board, pins: false }, revision: 2, apply: 'all' }, today), older).layout, 'board');
assert.equal(chosenScope(emptyExperience(), older), null);
assert.equal(chosenScope(preferring(emptyExperience(), { layout: 'list' }, 0), older), null);
assert.equal(chosenScope(preferring(emptyExperience(), { scope: 'everyone' }, 0), older), 'everyone');
assert.equal(chosenScope(all, older), 'everyone');
assert.equal(experienceWriteSchema.safeParse({ scope: 'member', revision: 0, settings: { start: { assignMe: true } } }).success, false);
assert.equal(experienceWriteSchema.safeParse({ scope: 'member', revision: 0, settings: { views: [] } }).success, false);

import { homeNavTabs, projectTabLayout } from '../src/lib/project-tabs';

const params = (value: string) => new URLSearchParams(value);
assert.equal(projectDestination(params(''), 'tasks'), 'tasks');
assert.equal(projectDestination(params('tab=overview&layout=list'), 'tasks'), 'overview');
assert.equal(projectDestination(params('tab=initiatives&saved=x'), 'overview'), 'initiatives');
assert.equal(projectDestination(params('saved=x'), 'overview'), 'tasks');
assert.equal(projectDestination(params('assignee=all'), 'overview'), 'tasks');
assert.equal(projectDestination(params('layout=calendar'), 'overview'), 'tasks');
assert.equal(homeNavTabs('home', projectTabLayout(() => true), true)[0].href, '/projects/home?tab=overview');
assert.deepEqual(openingAssignees('me', null, 'mine', []), ['me']);
assert.deepEqual(openingAssignees('alex', null, 'mine', []), ['alex']);
assert.deepEqual(openingAssignees('me', 'all', 'mine', ['other']), []);
assert.deepEqual(openingAssignees('me', null, 'everyone', ['other']), ['other']);
assert.deepEqual(openingAssignees('me', 'sue', 'everyone', []), ['sue']);

const writeRisk = (scope?: string) => riskOf('PUT', '/api/v1/project-experience', { scope }).class;
assert.equal(writeRisk(), 5);
assert.equal(writeRisk('workspace'), 5);
assert.equal(writeRisk('project'), 5);
assert.equal(writeRisk('personal'), 2);
assert.equal(writeRisk('member'), 2);
console.log('Project experience inheritance, scope, revisions, locks, links and write classes passed');

import { legacyScope, rememberScope } from '../src/lib/board-default';
const choices = new Map<string, string>();
const getChoice = (key: string) => choices.get(key);
const saveChoice = (key: string, value: string) => { choices.set(key, value); };
rememberScope('me', 'alpha', [], saveChoice);
assert.equal(legacyScope('me', 'beta', getChoice), 'everyone');
rememberScope('me', 'beta', ['me'], saveChoice);
assert.equal(legacyScope('me', 'beta', getChoice), 'mine');
assert.equal(legacyScope('me', 'alpha', getChoice), 'everyone');
rememberScope('me', 'alpha', ['other'], saveChoice);
assert.equal(legacyScope('me', 'alpha', getChoice), 'everyone');
assert.equal(legacyScope('someone', 'alpha', getChoice), null);

import { audienceBreakdown, changeLayout, describeStart, optionChanges, workspaceEdit } from '../src/components/settings/workspace/project-defaults';

const custom = { ...presets.board, pins: false, assignMe: true };
assert.deepEqual(changeLayout(custom, presets.list), { ...presets.list, pins: false, assignMe: true });
assert.equal(describeStart(custom), 'Tasks first · Board by status · Everyone, including unassigned · Personal choices off');
assert.equal(describeStart({ ...presets.list, landing: 'overview', scope: 'mine' }), 'Overview first · List by section · My tasks · Personal choices allowed');
assert.match(describeStart({ ...presets.list, group: 'status' }), /List by status/);
assert.match(describeStart(presets.calendar), /Calendar/);
assert.deepEqual(optionChanges(presets.list, presets.list), []);
assert.deepEqual(optionChanges(custom, { ...custom, pins: true, updated: false }), ['Updated column off', 'Personal choices allowed']);
const visible = [{ id: 'a', name: 'Catalog' }, { id: 'b', name: 'Roadmap' }];
assert.deepEqual(audienceBreakdown(visible, ['b', 'c', 'c']), { inherited: 1, exceptions: [visible[1]], unavailable: 1 });
assert.deepEqual(audienceBreakdown(visible, []), { inherited: 2, exceptions: [], unavailable: 0 });
console.log('Workspace defaults, changed options, preserved policy and project exceptions passed');

// Choosing the audience alone cannot roll a future-only version out to existing projects.
assert.equal(workspaceEdit(list.workspace, presets.list, 'all'), null);
assert.equal(workspaceEdit(all.workspace, presets.list, 'new'), null);
const edit = workspaceEdit(all.workspace, custom, 'new');
assert.ok(edit);
assert.deepEqual(edit, { scope: 'workspace', revision: 2, apply: 'new', defaults: custom });
const future = publishExperience(pinned, edit, today);
assert.deepEqual(resolveExperience(future, older), resolveExperience(pinned, older));
assert.throws(() => publishExperience(future, edit, today));
const rollout = workspaceEdit(list.workspace, custom, 'all');
assert.ok(rollout);
assert.equal(rollout.apply, 'all');
assert.equal(resolveExperience(publishExperience(list, rollout, today), older).pins, false);
console.log('Workspace edits keep the selected audience and revision, and audience selection alone never writes');
