/**
 * The invoice list, its status moves and Send.
 *
 * - The rules the project's Billing tab and Finances, Invoices share
 *   (components/invoices/invoice-rules.ts): filters, search, status moves,
 *   due dates, copies and the totals across projects.
 * - Who sees the Invoices tab.
 * - Sending an invoice, over the real schema on a local PostgREST with
 *   synthetic data and a recording mail transport: who it goes to, what it
 *   says, and that a draft is sent only once the mail provider took it.
 *
 *   npx tsx --tsconfig tsconfig.mcp-test.json scripts/verify-invoice-screens.ts
 */
import { randomUUID } from 'node:crypto';
import * as nodeModule from 'node:module';
import { Readable } from 'node:stream';
import nodemailer, { type SendMailOptions } from 'nodemailer';
import {
  billingTotalsAcross, dueDateFor, duplicateLines, filterCounts, inStatus, searchInvoices, sendAction, sentStatus, statusAfterPayments, statusMove,
} from '../src/components/invoices/invoice-rules';
import type { AccessContext, PermissionKey } from '../src/lib/access-control';
import { financeViews } from '../src/lib/finance/finance-views';
import { projectBillingTotals } from '../src/lib/project-billing';
import type { InvoicePayment, Project, ProjectInvoice, TimeEntry } from '../src/lib/types';
import { recipientAddress } from '../src/lib/email/recipient-address';
import { startFakePostgrest } from './fake-postgrest';
import { createFullSchemaDatabase } from './full-schema-db';
import { cpuMs } from './lib/steady';

let passed = 0;
const failures: string[] = [];
function check(label: string, got: unknown, want: unknown = true) {
  if (JSON.stringify(got) === JSON.stringify(want)) passed++;
  else failures.push(`${label}\n    got  ${JSON.stringify(got)}\n    want ${JSON.stringify(want)}`);
}

const TODAY = '2026-06-15';
let serial = 0;
const payment = (amount: number, paid_date = '2026-06-01', recorded_via: 'app' | 'api' = 'app') =>
  ({ id: `pay-${++serial}`, amount, paid_date, recorded_via, method: null, reference: null }) as InvoicePayment;
const invoice = (fields: Partial<ProjectInvoice>): ProjectInvoice => ({
  id: `inv-${++serial}`, project_id: 'a', invoice_number: `INV-${serial}`, amount: 1000, status: 'draft', invoice_type: 'fixed',
  line_items: [{ id: `line-${serial}`, position: 0, item_type: 'fixed', amount: fields.amount ?? 1000, description: '', service_start_date: null, service_end_date: null, recurrence_frequency: null }],
  date: '2026-06-01', due_date: null, paid_date: null, description: '', file_url: null, file_name: null, file_size: null, mime_type: null,
  currency: 'USD', created_by: null, created_at: '2026-06-01T00:00:00Z', updated_at: '2026-06-01T00:00:00Z', ...fields,
});
const project = (fields: Partial<Project>) =>
  ({ id: 'a', name: 'Project', bills_client: true, client_time_billing: 'fixed', fixed_price: null, tax_rate: null, hourly_rate: null, ...fields }) as Project;

function rules() {
  // ── Filters and search ──
  const list = [
    invoice({ invoice_number: 'INV-001', status: 'paid', date: '2026-05-01' }),
    invoice({ invoice_number: 'INV-002', status: 'sent', date: '2026-06-02', project_id: 'b' }),
    invoice({ invoice_number: 'INV-003', status: 'overdue', date: '2026-04-01', description: 'Launch week' }),
    invoice({ invoice_number: 'INV-004', status: 'draft', date: '2026-06-03' }),
    invoice({ invoice_number: 'INV-005', status: 'cancelled', date: '2026-06-01' }),
  ];
  const names = new Map([['a', { project: 'Website', client: 'Acme' }], ['b', { project: 'Shop', client: 'Bloom' }]]);
  const numbers = (rows: ProjectInvoice[]) => rows.map((row) => row.invoice_number.slice(-1)).join('');
  check('list: newest first', numbers(searchInvoices(list, {})), '42513');
  check('list: search by client', numbers(searchInvoices(list, { query: ' bloom ', names })), '2');
  check('list: search by project', numbers(searchInvoices(list, { query: 'website', names })), '4513');
  check('list: search by number', numbers(searchInvoices(list, { query: 'inv-003' })), '3');
  check('list: search by notes', numbers(searchInvoices(list, { query: 'launch' })), '3');
  check('list: one project', numbers(searchInvoices(list, { projectIds: new Set(['b']) })), '2');
  check('list: no project picked is every project', searchInvoices(list, { projectIds: new Set() }).length, 5);
  check('list: Unpaid is sent and overdue', numbers(inStatus(list, 'open')), '23');
  check('list: counts', filterCounts(list), { all: 5, open: 2, draft: 1, paid: 1 });

  // ── Status moves ──
  const move = (row: ProjectInvoice, to: Parameters<typeof statusMove>[1], projectTaxRate: number | null = null) => statusMove(row, to, { today: TODAY, projectTaxRate });
  check('status: the same status does nothing', move(invoice({ status: 'sent' }), 'sent').kind, 'none');
  check('status: overdue is sent already', move(invoice({ status: 'overdue' }), 'sent').kind, 'none');
  check('status: draft to sent acts at once, with the way back',
    move(invoice({ due_date: '2026-07-01' }), 'sent'),
    { kind: 'apply', updates: { status: 'sent', paid_date: null }, undo: { status: 'draft', paid_date: null } });
  check('status: sent past its due date is overdue', (move(invoice({ due_date: '2026-06-14' }), 'sent') as { updates: { status: string } }).updates.status, 'overdue');
  check('status: due today is not overdue', sentStatus(TODAY, TODAY), 'sent');
  check('status: paid asks for what is left, tax in', move(invoice({ status: 'sent' }), 'paid', 10), { kind: 'pay', amount: 1100 });
  check('status: paid asks at the rate it was sent with', move(invoice({ status: 'sent', tax_rate: 5 }), 'paid', 10), { kind: 'pay', amount: 1050 });
  check('status: paid asks for the rest of a part payment', move(invoice({ status: 'sent', payments: [payment(400)] }), 'paid'), { kind: 'pay', amount: 600 });
  check('status: nothing to pay is paid at once', move(invoice({ status: 'sent', amount: 0 }), 'paid').kind, 'apply');
  const paid = invoice({ status: 'paid', paid_date: '2026-06-01', due_date: '2026-05-01', payments: [payment(1000)] });
  const leaving = move(paid, 'sent');
  check('status: leaving paid asks and names the payments',
    leaving.kind === 'confirm' && [leaving.updates, leaving.payments.map((row) => row.amount)], [{ status: 'overdue', paid_date: null }, [1000]]);
  check('status: cancelling with a part payment asks too', move(invoice({ status: 'sent', payments: [payment(10)] }), 'cancelled').kind, 'confirm');
  check('status: a payment from a connection blocks it', move(invoice({ status: 'paid', payments: [payment(1000, '2026-06-01', 'api')] }), 'draft').kind, 'blocked');
  check('demo: the last payment settles it', statusAfterPayments(invoice({ status: 'sent', payments: [payment(600, '2026-06-02'), payment(400, '2026-06-09')] }), TODAY, null), { status: 'paid', paid_date: '2026-06-09' });
  check('demo: a part payment leaves it unpaid', statusAfterPayments(invoice({ status: 'sent', payments: [payment(600)] }), TODAY, null), { status: 'sent', paid_date: null });
  check('demo: without its payment it is owed again', statusAfterPayments({ ...paid, payments: [] }, TODAY, null), { status: 'overdue', paid_date: null });
  check('send: the main action on a draft only', [sendAction({ status: 'draft' }), sendAction({ status: 'sent' }), sendAction({ status: 'paid' })], ['send', 'again', 'again']);

  // ── A new invoice ──
  check('due: 30 days', dueDateFor('2026-01-31', 30), '2026-03-02');
  check('due: on receipt', dueDateFor('2026-06-15', 0), '2026-06-15');
  const mixed = invoice({
    line_items: [
      { id: 'h', position: 0, item_type: 'hourly', amount: 500, description: 'Hours', service_start_date: null, service_end_date: null, recurrence_frequency: null },
      { id: 'r', position: 1, item_type: 'recurring', amount: 300, description: 'Care', service_start_date: '2026-06-01', service_end_date: '2026-06-30', recurrence_frequency: 'monthly', retainer_id: 'ret' },
    ],
  });
  const copy = duplicateLines(mixed);
  check('copy: hours stay behind, and it says so', [copy.hoursLeftOut, copy.lines.map((line) => line.description)], [true, ['Care']]);
  check('copy: a retainer month is not taken twice', [copy.lines[0].retainer_id, copy.lines[0].id === 'r', copy.lines[0].position], [null, false, 0]);
  check('copy: nothing left out without hours', duplicateLines(invoice({})).hoursLeftOut, false);

  // ── Totals across projects ──
  const fixed = project({ id: 'a', fixed_price: 5000, tax_rate: 10 });
  const hourly = project({ id: 'b', client_time_billing: 'hourly', hourly_tracking: true, hourly_rate: 100 });
  const hours = [{
    id: 't', project_id: 'b', member_id: 'm', start_time: '2026-06-01T09:00:00Z', end_time: '2026-06-01T11:00:00Z', work_type: 'client', approval_status: 'approved',
    segments: [{ start: '2026-06-01T09:00:00Z', end: '2026-06-01T11:00:00Z' }], hourly_rate: null, description: '',
  }] as unknown as TimeEntry[];
  const books = [
    invoice({ project_id: 'a', status: 'sent', amount: 1000 }),
    invoice({ project_id: 'a', status: 'overdue', amount: 500, tax_rate: 0, payments: [payment(200)] }),
    invoice({ project_id: 'b', status: 'draft', amount: 70.1 }),
    invoice({ project_id: 'b', status: 'paid', amount: 40.2, payments: [payment(40.2)] }),
    invoice({ project_id: 'b', status: 'sent', amount: 9999, currency: 'EUR' }),
  ];
  const across = billingTotalsAcross([fixed, hourly], books, hours, 'USD');
  check('totals: invoiced and unpaid, tax in, part payments out, one currency', across.unpaid, 1400);
  check('totals: its overdue part', across.overdue, 300);
  check('totals: not invoiced yet is drafts, hours and the rest of the fixed price', [across.drafts, across.hours, across.fixedLeft, across.notInvoiced], [70.1, { hours: 2, amount: 200 }, 3500, 3770.1]);
  check('totals: paid', across.received, 240.2);
  const each = [fixed, hourly].map((row) => projectBillingTotals(row, books.filter((b) => b.project_id === row.id), hours.filter((h) => h.project_id === row.id), 'USD'));
  check('totals: every project adds up to the strip', [across.unpaid, across.notInvoiced, across.received],
    (['unpaid', 'notInvoiced', 'received'] as const).map((key) => Math.round(each.reduce((sum, row) => sum + row[key] * 100, 0)) / 100));

  // A thousand invoices stay cheap to total and search.
  const many = Array.from({ length: 1000 }, (_, i) => invoice({ project_id: i % 2 ? 'a' : 'b', status: 'sent' }));
  const began = cpuMs();
  billingTotalsAcross([fixed, hourly], many, hours, 'USD');
  searchInvoices(many, { query: 'inv', names });
  check('totals: 1,000 invoices in under 250 ms of work', cpuMs() - began < 250);

  // ── The tab ──
  const tabs = (...app_permissions: PermissionKey[]) =>
    financeViews({ member_id: 'm', role: 'member', status: 'active', app_permissions, api_permissions: [], project_ids: [] } as AccessContext).tabs;
  check('tab: second after Overview', tabs('finance.company.read', 'invoices.read', 'time.manage_own'), ['overview', 'invoices', 'time']);
  check('tab: first without Overview', tabs('invoices.read', 'time.manage_own'), ['invoices', 'time']);
  check('tab: not without reading invoices', tabs('finance.company.read', 'time.manage_own'), ['overview', 'time']);
}

/** The PDF engine is slow and ESM only: stand in for it, and keep the data each PDF was made from. */
const pdfs: { status: string; invoiceNumber: string }[] = [];
Object.assign(globalThis, {
  pdfStandIn: async (element: { props: { data: (typeof pdfs)[number] } }) => {
    pdfs.push(element.props.data);
    return Readable.from([Buffer.from('%PDF-')]);
  },
});
const standIns: [RegExp, string][] = [
  [/^@react-pdf\/renderer$/, 'export const renderToStream = (element) => globalThis.pdfStandIn(element);'],
  [/invoice-pdf\/InvoiceDocument$/, 'export const InvoiceDocument = () => null;'],
];
type Resolve = (specifier: string, context: unknown) => unknown;
/** In Node since 22.15; the installed types are older. */
const { registerHooks } = nodeModule as unknown as {
  registerHooks(hooks: { resolve(specifier: string, context: unknown, next: Resolve): unknown }): void;
};
registerHooks({
  resolve(specifier, context, next) {
    const source = standIns.find(([name]) => name.test(specifier))?.[1];
    return source ? { url: `data:text/javascript,${encodeURIComponent(source)}`, format: 'module', shortCircuit: true } : next(specifier, context);
  },
});

async function sending() {
  const db = await createFullSchemaDatabase();
  const server = await startFakePostgrest(db, { keepAliveTimeout: 0 });
  const mail: SendMailOptions[] = [];
  const original = nodemailer.createTransport;
  let refuse = false;
  let statusWhenSent = '';
  let current = '';
  const q = async <T = Record<string, unknown>>(sql: string, args: unknown[] = []) => (await db.query<T>(sql, args)).rows;
  const statusOf = async (id: string) => (await q<{ status: string }>('SELECT status FROM pm.project_invoices WHERE id = $1', [id]))[0].status;
  nodemailer.createTransport = (() => ({
    async sendMail(options: SendMailOptions) {
      statusWhenSent = await statusOf(current);
      if (refuse) throw new Error('Mailbox unavailable');
      mail.push(options);
      return { messageId: 'synthetic' };
    },
  })) as unknown as typeof original;
  Object.assign(process.env, {
    NEXT_PUBLIC_SUPABASE_URL: server.url, SUPABASE_SERVICE_ROLE_KEY: 'fake-service-key', NEXT_PUBLIC_APP_URL: 'http://localhost', APP_ENCRYPTION_KEY: 'e'.repeat(64),
  });
  try {
    const { encrypt } = await import('../src/lib/email/crypto');
    const { previewCommunication, sendCommunication } = await import('../src/lib/email/client-notifications');
    const owner = randomUUID(), site = randomUUID(), contact = randomUUID();
    await q("SELECT set_config('request.jwt.claim.role', 'service_role', false)");
    await q("INSERT INTO pm.business_settings(business_name) SELECT 'Example' WHERE NOT EXISTS (SELECT 1 FROM pm.business_settings)");
    await q("UPDATE pm.workspace_modules SET enabled = true WHERE module_id IN ('contacts', 'billing')");
    await q("INSERT INTO pm.team_members(id, name, email, role) VALUES ($1, 'Owner', 'owner@example.test', 'owner')", [owner]);
    await q("INSERT INTO pm.projects(id, name, tax_rate) VALUES ($1, 'Website', 10)", [site]);
    await q(`INSERT INTO pm.smtp_accounts(label, host, username, encrypted_password, from_name, from_email, is_default)
      VALUES ('Fixture', 'localhost', 'test', $1, 'Fixture', 'pm@example.test', true)`, [encrypt('fixture')]);
    let next = 0;
    const add = async (status: string, due = '2099-07-01') => {
      const id = randomUUID();
      await q(`INSERT INTO pm.project_invoices(id, project_id, invoice_number, amount, status, invoice_type, date, due_date, line_items)
        VALUES ($1, $2, $3, 1000, $4, 'fixed', '2099-06-01', $5, '[{"id":"l","position":0,"item_type":"fixed","amount":1000,"description":"Design"}]')`,
      [id, site, `INV-10${next++}`, status, due]);
      current = id;
      return id;
    };
    const send = (id: string, options: { to?: string[]; cc?: string[] } = {}) => {
      current = id;
      return sendCommunication(site, 'invoice', { context: { invoiceId: id }, triggeredBy: owner, recipients: options });
    };

    // ── Who it goes to ──
    const draft = await add('draft');
    const nobody = await send(draft);
    check('send: no client is named as the reason', [nobody.success, nobody.code, await statusOf(draft)], [false, 'NO_CLIENT', 'draft']);
    await q("INSERT INTO pm.contacts(id, name, email) VALUES ($1, 'Buyer', '')", [contact]);
    await q('INSERT INTO pm.project_contacts(project_id, contact_id, is_primary_client) VALUES ($1, $2, true)', [site, contact]);
    const noEmail = await send(draft);
    check('send: no client email is named as the reason', [noEmail.success, noEmail.code, mail.length], [false, 'NO_CLIENT_EMAIL', 0]);
    await q("UPDATE pm.projects SET billing_email = 'accounts@example.test' WHERE id = $1", [site]);
    const toBilling = await previewCommunication(site, 'invoice', {}, { invoiceId: draft });
    check('send: goes to the bill to email, even when the client has none', 'to' in toBilling && toBilling.to, ['accounts@example.test']);
    await q("UPDATE pm.contacts SET email = 'buyer@example.test' WHERE id = $1", [contact]);
    const stillBilling = await previewCommunication(site, 'invoice', {}, { invoiceId: draft });
    check('send: the bill to email comes before the client’s', 'to' in stillBilling && stillBilling.to, ['accounts@example.test']);

    // ── What it says ──
    check('email: a draft reads as the sent invoice it becomes', 'text' in stillBilling && [
      /due Jul 1, 2099/.test(stillBilling.text), /\$1,100\.00/.test(stillBilling.text), /draft|no payment is due/i.test(stillBilling.text + stillBilling.subject + stillBilling.html),
    ], [true, true, false]);
    check('email: previewing sends nothing and marks nothing', [mail.length, await statusOf(draft)], [0, 'draft']);

    // ── Both or neither ──
    refuse = true;
    const refused = await send(draft);
    check('send: a refused email leaves a draft', [refused.success, await statusOf(draft), statusWhenSent], [false, 'draft', 'draft']);
    refuse = false;
    const sent = await send(draft);
    check('send: marked sent once the provider took it', [sent.success, sent.markedSent, statusWhenSent, await statusOf(draft)], [true, true, 'draft', 'sent']);
    check('send: one email, to the bill to email, with the PDF', [mail.length, mail[0]?.to, (mail[0]?.attachments as { filename: string }[] | undefined)?.map((file) => file.filename)], [1, 'accounts@example.test', ['INV-100.pdf']]);
    check('send: the PDF reads as sent too', pdfs.at(-1)?.status, 'sent');
    check('send: it keeps the tax rate it was sent with', Number((await q<{ tax_rate: string }>('SELECT tax_rate FROM pm.project_invoices WHERE id = $1', [draft]))[0].tax_rate), 10);
    check('send: the history says who sent it', await q('SELECT status, triggered_by FROM pm.client_communications WHERE sent_at IS NOT NULL'), [{ status: 'sent', triggered_by: owner }]);

    // ── Again ──
    await q("UPDATE pm.projects SET billing_email = NULL WHERE id = $1", [site]);
    const again = await send(draft);
    check('send: a sent invoice stays sent, and goes to the client without a bill to email', [again.success, await statusOf(draft), mail[1]?.to], [true, 'sent', 'buyer@example.test']);
    const late = await add('overdue', '2020-01-01');
    await send(late);
    check('send: an overdue invoice stays overdue', [await statusOf(late), /past due/i.test(String(mail[2]?.text))], ['overdue', true]);
    const settled = await add('paid');
    await send(settled);
    check('send: a paid invoice stays paid', [await statusOf(settled), /Amount paid: \$1,100\.00/.test(String(mail[3]?.text))], ['paid', true]);

    // ── Addresses typed with marks around them ──
    await send(settled, { to: ['"ann@example.test"', '<ben@example.test>'], cc: ['cy@example.test;', 'dee"s@example.test', 'eve@'] });
    check('send: stray marks come off an address, and one that still is none never reaches the mail library', [mail[4]?.to, mail[4]?.cc], ['ann@example.test, ben@example.test', 'cy@example.test']);

    const plain = 'ann@example.test';
    check('send: every usual way to write one address is that address', [plain, ` ${plain} `, `"${plain}"`, `'${plain}'`, `“${plain}”`, `<${plain}>`, `(${plain})`, `[${plain}]`, `${plain}.`, `>${plain}<`, `${plain};`, `mailto:${plain}`, `<mailto:${plain}>`]
      .filter((typed) => recipientAddress(typed) !== plain), []);
    check('send: an address keeps what belongs to it', ["o'neil@example.test", 'ann+bills@example.test', 'Ann@Mail.example.test', 'józef@przykład.test'].filter((typed) => recipientAddress(typed) !== typed), []);
    check('send: what is no address is none', ['', 'ann', 'ann@', 'ann@example', 'ann@example..test', 'ann@example.test, ben@example.test', `${'a'.repeat(50_000)}@example.test`].filter((typed) => recipientAddress(typed)), []);

    // ── Part paid ──
    await q("SELECT pm.record_invoice_payment($1, '{\"amount\": 400, \"paid_date\": \"2099-06-05\", \"recorded_via\": \"app\"}')", [draft]);
    const part = await previewCommunication(site, 'invoice', {}, { invoiceId: draft });
    check('email: a part payment leaves the rest to pay', 'text' in part && [/Amount due: \$700\.00/.test(part.text), /Invoice total: \$1,100\.00/.test(part.text), /Paid so far: \$400\.00/.test(part.text)], [true, true, true]);
  } finally {
    nodemailer.createTransport = original;
    await server.close();
    await db.close();
  }
}

async function main() {
  rules();
  await sending();
  if (failures.length) {
    console.error(`invoice screens: ${passed} passed, ${failures.length} failed`);
    for (const failure of failures) console.error(`FAIL ${failure}`);
    process.exit(1);
  }
  console.log(`invoice screens: all ${passed} checks passed`);
}

main().catch((error) => { console.error(error); process.exit(1); });
