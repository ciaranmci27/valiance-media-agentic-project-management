import assert from 'node:assert/strict';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { actAs, createFullSchemaDatabase } from './full-schema-db';
import { startFakePostgrest } from './fake-postgrest';
import { fetchInvoiceLineShares, setInvoiceLineShares } from '@/lib/supabase/queries';
import { saveSplit, splitDraft } from '@/components/projects/invoice-split-save';
import type { InvoiceLineItem } from '@/lib/types';

async function verify() {
  const change = { member_id: 'lee', percent: 25 };
  const lines: InvoiceLineItem[] = ['edited', 'retainer', 'removed', 'discount'].map((id, position) => ({
    id, position, item_type: 'fixed', amount: id === 'discount' ? -10 : 100, description: id,
    service_start_date: null, service_end_date: null, recurrence_frequency: null,
  }));
  const draft = splitDraft({ invoiceId: 'saved', projectId: 'p', memberId: 'a', number: '123' },
    lines, new Map(['edited', 'removed', 'discount'].map(id => [id, [{ member_id: 'old', percent: 10 }]])),
    { edited: [change], removed: [], discount: [change] });
  change.percent = 50;
  const invoice = { project_id: 'p', line_items: lines };
  const existing = ['removed', 'retainer', 'edited', 'discount'].map(line_item_id =>
    ({ line_item_id, member_id: 'old', percent: 10 }));
  const later = existing.map(row => row.line_item_id === 'retainer' ? { ...row, percent: 20 } : row);
  const expected = [
    { line_item_id: 'retainer', member_id: 'old', percent: 20 },
    { line_item_id: 'edited', member_id: 'lee', percent: 25 },
  ];
  const ids: string[] = [];
  const writes: typeof existing[] = [];
  const io = {
    invoice: async (id: string) => { ids.push(id); return invoice; },
    read: async (id: string) => { ids.push(id); return later; },
    write: async (id: string, shares: typeof existing) => { ids.push(id); writes.push(shares); },
  };
  const stale = existing.map(row => row.line_item_id === 'edited' ? { ...row, percent: 40 } : row);
  assert.equal((await saveSplit(draft, { ...io, read: async () => stale }))?.reason, 'changed',
    'Another editor saved the same line since this form opened');
  assert.equal((await saveSplit(draft, { ...io, write: async () => { throw { message: 'INVOICE_SPLIT_CHANGED' }; } }))?.reason,
    'changed', 'A database conflict requires a fresh review, not a retry');
  const unread = await saveSplit(draft, { ...io, read: async () => { throw Error(); } });
  assert(unread?.reason === 'retry');
  assert.equal((await saveSplit(unread, io))?.reason, 'changed', 'No blind overwrite after a failed first read');
  const pending = await saveSplit(draft, {
    ...io, read: async () => existing, write: async () => { throw Error(); },
  });
  assert(pending?.reason === 'retry');
  const added = { line_item_id: 'new-line', member_id: 'sam', percent: 40 };
  for (const rows of [[...later, added], [...later, { ...added, line_item_id: 'edited' }]]) {
    assert.equal((await saveSplit(pending, { ...io, read: async () => rows }))?.reason, 'changed');
  }
  for (const current of [null, { ...invoice, project_id: 'other' }, { ...invoice, line_items: lines.slice(1) },
    { ...invoice, line_items: lines.map(row => ({ ...row, amount: 120 })) }]) {
    assert.equal((await saveSplit(pending, { ...io, invoice: async () => current }))?.reason, 'changed');
  }
  assert.equal((await saveSplit(pending, { ...io, invoice: async () => { throw Error(); } }))?.reason, 'retry');
  assert.equal(await saveSplit(pending, { ...io, read: async () => expected }), null, 'Lost acknowledgement reconciles');
  assert.deepEqual(writes, []);
  assert.equal(await saveSplit(pending, {
    ...io,
    write: async (id, shares, snapshot) => {
      assert.deepEqual(snapshot, { ...invoice, shares: later }, 'The database checks the rows just read and the saved invoice lines');
      await io.write(id, shares);
    },
  }), null);
  assert.deepEqual(writes, [expected], 'A retry preserves untouched shares and excludes discounts');
  assert(ids.every(id => id === 'saved'));
  await verifyStoredSplit();
  console.log('Invoice split retry and conflict checks passed');
}

async function verifyStoredSplit() {
  const db = await createFullSchemaDatabase();
  const server = await startFakePostgrest(db, { userHeader: 'x-user' });
  try {
    const owner = '00000000-0000-4000-8000-000000000011';
    const app = createClient(server.url, 'synthetic', {
      auth: { persistSession: false }, db: { schema: 'pm' }, global: { headers: { 'x-user': owner } },
    }) as unknown as SupabaseClient;
    await db.exec('RESET ROLE');
    await db.query("INSERT INTO auth.users(id, email) VALUES ($1, 'owner@split.example')", [owner]);
    await db.query("UPDATE pm.team_members SET role = 'owner', status = 'active' WHERE auth_user_id = $1", [owner]);
    const project_id = (await db.query<{ id: string }>(
      "INSERT INTO pm.projects(name) VALUES ('Split fixture') RETURNING id")).rows[0].id;
    const member_id = (await db.query<{ id: string }>(
      "INSERT INTO pm.team_members(name, email) VALUES ('Sam', 'sam@split.example') RETURNING id")).rows[0].id;
    const line_items: InvoiceLineItem[] = [{
      id: 'service', item_type: 'fixed', amount: 200, description: 'Service', position: 0,
      service_start_date: null, service_end_date: null, recurrence_frequency: null,
    }];
    const id = (await db.query<{ id: string }>(`
      INSERT INTO pm.project_invoices(project_id, invoice_number, date, amount, status, invoice_type, line_items)
      VALUES ($1, 'INV-TEST', '2026-12-01', 200, 'draft', 'fixed', $2::jsonb) RETURNING id`,
    [project_id, JSON.stringify(line_items)])).rows[0].id;
    const shares = (percent: number) => [{ line_item_id: 'service', member_id, percent }];
    const update = (payload: unknown) => db.query('SELECT * FROM pm.set_invoice_line_shares($1, $2::jsonb)', [id, JSON.stringify(payload)]);
    const read = async () => (await fetchInvoiceLineShares(app, id)).map(row => row.percent);
    await actAs(db, null);
    await update(shares(10));
    const expected = { project_id, line_items, shares: shares(10) };
    const draft = splitDraft({ projectId: project_id, invoiceId: id, memberId: owner, number: 'INV-TEST' },
      line_items, new Map([['service', shares(10)]]), { service: shares(20) });
    assert.equal(await saveSplit(draft, {
      invoice: async () => ({ project_id, line_items }),
      read: key => fetchInvoiceLineShares(app, key),
      write: (key, rows, snapshot) => setInvoiceLineShares(app, key, rows, snapshot),
    }), null);
    await actAs(db, null);
    await assert.rejects(update({ expected, shares: shares(30) }), /INVOICE_SPLIT_CHANGED/);
    await assert.rejects(update({ expected, shares: [] }), /INVOICE_SPLIT_CHANGED/);
    assert.deepEqual(await read(), [20]);
    await actAs(db, null);
    const current = { ...expected, shares: shares(20) };
    for (const stale of [{ ...current, project_id: null }, { ...current, line_items: [] }, { ...current, shares: [] }]) {
      await assert.rejects(update({ expected: stale, shares: [] }), /INVOICE_SPLIT_CHANGED/);
    }
    await assert.rejects(update({ expected: current, shares: shares(110) }), /between 0 and 100/);
    await actAs(db, '00000000-0000-4000-8000-000000000010');
    await assert.rejects(update({ expected: current, shares: [] }), /Missing permission/);
    assert.deepEqual(await read(), [20]);
    await actAs(db, null);
    await update({ expected: current, shares: [] });
    assert.deepEqual(await read(), [], 'Clearing an unchanged split still works');
  } finally {
    await server.close();
    await db.close();
  }
}

verify().catch(error => { console.error(error); process.exitCode = 1; });
