import assert from 'node:assert/strict';
import { remainingProjectDraft } from '../src/components/projects/project-edit';

const sent = { name: 'Launch', clientId: 'a', memberIds: ['one'] };
assert.equal(remainingProjectDraft(sent, {}, true), null);
assert.equal(remainingProjectDraft(sent, { memberIds: ['one'] }, true), null);
assert.deepEqual(remainingProjectDraft(sent, { name: 'Launch later' }, true), { name: 'Launch later' });
assert.deepEqual(remainingProjectDraft(sent, {}, false), { clientId: 'a' });
assert.deepEqual(remainingProjectDraft(sent, { clientId: 'b', memberIds: [] }, false), { clientId: 'b', memberIds: [] });
assert.deepEqual(remainingProjectDraft(sent, { name: 'Original' }, false), { name: 'Original', clientId: 'a' });
