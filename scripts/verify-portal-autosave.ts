import assert from 'node:assert/strict';
import { createPortalAutosave } from '../src/components/projects/portal-autosave';

async function main() {
  const saves: unknown[] = [];
  let release!: () => void;
  const first = new Promise<void>(resolve => { release = resolve; });
  const portal = createPortalAutosave(async patch => {
    saves.push(patch);
    if (saves.length === 1) await first;
  });

  portal.edit('accent_color', '#112233');
  portal.edit('welcome_message', 'Hello');
  portal.edit('accent_color', '#123456');
  portal.flush();
  assert.deepEqual(saves, [{ accent_color: '#123456', welcome_message: 'Hello' }]);

  // The next edit is still a draft while an older save is in flight.
  portal.edit('welcome_message', '');
  portal.flush();
  assert.equal(portal.pending('welcome_message'), true);
  assert.equal(portal.pending('accent_color'), false);
  assert.equal(saves.length, 1);
  release();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(saves[1], { welcome_message: '' });
  assert.equal(portal.pending('welcome_message'), false);
  portal.flush();
  assert.equal(saves.length, 2);
  console.log('Portal autosave: mixed edits, clearing a field, ordered saves and clean exit passed.');
}

void main();
