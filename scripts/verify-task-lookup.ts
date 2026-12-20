import assert from 'node:assert/strict';
import { checkTaskLink } from '../src/components/tasks/task-link';

async function verify() {
  let refreshed = 0;
  const refresh = async () => { refreshed++; };
  assert.equal(await checkTaskLink(async () => ({ data: null, error: null }), refresh), 'missing');
  assert.equal(await checkTaskLink(async () => ({ data: null, error: new Error('offline') }), refresh), 'failed');
  assert.equal(await checkTaskLink(async () => { throw new Error('offline'); }, refresh), 'failed');
  assert.equal(refreshed, 0);
  const found = async () => ({ data: { id: 'task' }, error: null });
  assert.equal(await checkTaskLink(found, async () => { throw new Error('offline'); }), 'failed');
  // A resolved refresh can still leave the store without this task.
  assert.equal(await checkTaskLink(found, refresh), 'refreshed');
  assert.equal(refreshed, 1);
  console.log('Task link checks passed');
}
void verify();
