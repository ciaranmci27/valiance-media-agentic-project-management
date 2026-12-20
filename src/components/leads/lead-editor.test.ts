import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Lead } from '@/lib/types';
import { saveLeadEdit } from './lead-editor';

const original: Lead = {
  id: 'synthetic', name: 'Original', status: 'qualified', source: 'referral', notes: '',
  email: '', phone: '', company: '', assigned_to: null, contact_id: null,
  member_ids: [], created_at: '', updated_at: '',
};

test('Won keeps the original stage until the save succeeds and conversion takes over', async () => {
  const events: string[] = [];
  let finish!: (saved: boolean) => void;
  const deferred = new Promise<boolean>(resolve => { finish = resolve; });
  const editing = saveLeadEdit(original, { name: 'Changed', status: 'won' }, async (id, updates) => {
    assert.equal(id, original.id);
    assert.deepEqual(updates, { name: 'Changed', status: original.status });
    return deferred;
  }, () => events.push('closed'), lead => events.push(lead.name));
  assert.deepEqual(events, []);
  finish(true);
  assert.equal(await editing, true);
  assert.deepEqual(events, ['closed', 'Changed']);
});

test('a rejected edit leaves the draft open and never starts conversion', async () => {
  for (const status of ['won', 'lost'] as const) {
    const saved = await saveLeadEdit(original, { status }, async () => false,
      () => assert.fail('editor closed'), () => assert.fail('conversion opened'));
    assert.equal(saved, false);
  }
});

test('an ordinary stage change saves the requested stage without conversion', async () => {
  let closed = false;
  await saveLeadEdit(original, { status: 'proposal' }, async (_, updates) => updates.status === 'proposal',
    () => { closed = true; }, () => assert.fail('unexpected conversion'));
  assert.equal(closed, true);
});
