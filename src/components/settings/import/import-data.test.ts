import assert from 'node:assert/strict';
import test from 'node:test';
import { peopleRead, previewRead, removeAsanaToken, saveAsanaToken } from './import-data';

test('Asana project and people caches change only after a successful connection change', async (t) => {
  let success = false;
  t.mock.method(globalThis, 'fetch', async () => Response.json(
    success ? { data: { token: { saved: true } } } : { error: 'Connection rejected' },
    { status: success ? 200 : 400 },
  ));
  const keys = () => [previewRead(null).key, previewRead('workspace').key, peopleRead('workspace', ['a', 'b']).key];
  const original = keys();
  await assert.rejects(saveAsanaToken('fixture'), /Connection rejected/);
  assert.deepEqual(keys(), original);

  success = true;
  await saveAsanaToken('fixture');
  const next = keys();
  next.forEach((key, index) => assert.notEqual(key, original[index]));
  assert.equal(peopleRead('workspace', ['b', 'a']).key, next[2]);
  await removeAsanaToken();
  keys().forEach((key, index) => assert.notEqual(key, next[index]));
});
