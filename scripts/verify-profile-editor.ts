import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ProfileEditor } from '../src/components/ai/profile/ProfileEditor';
import assert from 'node:assert/strict';
import { afterSave, hasChanges, startEditing } from '../src/components/ai/profile/editor-state';
import type { ProfileView } from '../src/lib/agent-personalization';

const original: ProfileView = {
  agent_id: 'test', revision: 'first', avatar_url: null, personal: false,
  can_edit: true, can_edit_style: true, can_edit_timezone: true,
  preview: { available: false, reason: null, delivery: '' },
  draft: {
    name: 'Robin', title: '', role: '', purpose: '', color: null, timezone: 'UTC', note: '',
    preset: 'custom', tone: 'warm', length: 'short', initiative: 'suggest', decisions: 'ask',
    emailTone: 'match', emailLength: 'match', greeting: '', signature: '', avoid: '', example: '',
  },
};
const start = startEditing(original);
assert.equal(hasChanges(start), false);
assert.equal(hasChanges({ ...start, picture: null }), false);
const picture = new Blob(['first']);
assert.equal(hasChanges({ ...start, picture }), true);
const submitted = { ...start, draft: { ...start.draft, role: 'Team Lead', name: 'Jan' }, picture };
const saved = {
  ...original, revision: 'second', avatar_url: '/picture.jpg',
  draft: { ...submitted.draft, role: 'team-lead' },
};
assert.deepEqual(afterSave(submitted, submitted, saved), startEditing(saved));
const later = { ...submitted, draft: { ...submitted.draft, name: 'Robin', note: 'Give examples' }, picture: null };
const merged = afterSave(later, submitted, saved);
assert.equal(merged.base.revision, saved.revision);
assert.equal(merged.draft.role, 'team-lead');
assert.equal(merged.draft.name, 'Robin');
assert.equal(merged.draft.note, 'Give examples');
assert.equal(merged.picture, null);
assert.equal(hasChanges(merged), true);
const replacement = new Blob(['replacement']);
assert.equal(afterSave({ ...later, picture: replacement }, submitted, saved).picture, replacement);
assert.equal(hasChanges(startEditing(merged.base)), false);
console.log('Profile editor preserves later edits, picture changes and server normalization.');

function render(view: ProfileView, isDemo = false) {
  return renderToStaticMarkup(createElement(ProfileEditor, {
    view, isDemo, allowEmail: true, onSave: async () => { throw new Error('Unexpected save'); },
    onDirtyChange: () => {}, onReload: () => {},
  }));
}
const company = render(original);
assert.match(company, /Upload photo/);
assert.match(company, />Role</);
assert.match(company, /External email/);
assert.match(company, /aria-expanded="false"[^>]*>[^<]*Advanced|Advanced chat/);
assert.doesNotMatch(company, /<textarea[^>]+placeholder="Paste a short example/);
assert.match(company, /Sign-off and writing sample/);
assert.match(company, /disabled="">Run live preview/);
assert.match(render(saved), /Remove photo/);
assert.match(render(saved), /Change photo/);
const available = { ...original, personal: true, can_edit_timezone: false, preview: { ...original.preview, available: true } };
assert.doesNotMatch(render(available), />Role<|disabled="">Run live preview/);
assert.match(render(available), /Workspace Owners can see/);
const longPurpose = render({ ...available, draft: { ...available.draft, purpose: 'work '.repeat(200).trim() } });
assert.match(longPurpose, /999\/2000/);
assert.doesNotMatch(longPurpose, /Keep the purpose|disabled="">Run live preview/);
const oversized = render({ ...available, draft: { ...available.draft, purpose: 'a'.repeat(2001) } });
assert.ok(oversized.includes('Use 2000 characters or fewer.'));
assert.match(oversized, /disabled="">Run live preview/);
assert.match(render(available, true), /disabled="">Run live preview/);
const publicOnly = render({
  ...available, can_edit: false, can_edit_style: false,
  draft: { ...available.draft, purpose: 'PRIVATE', signature: 'PRIVATE', note: 'PRIVATE' },
});
assert.doesNotMatch(publicOnly, /PRIVATE|External email|Try the voice|Upload photo|Working preferences/);
console.log('Profile editor respects visibility, role, photo and preview availability.');
