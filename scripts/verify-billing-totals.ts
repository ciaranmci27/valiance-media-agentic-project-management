/**
 * Every screen, portal answer and client email says the same about money.
 *
 * - Synthetic projects, one per way to bill and one per edge, against figures
 *   worked out by hand: a project's own totals, its Finances row, its Billing
 *   and contact page totals and its portal agree, and the company is their sum.
 * - A session is paid when the invoice that names it is, never by its age.
 * - The demo's numbers add up.
 * - On the real schema: the portal's answer holds nothing its settings hide,
 *   and approving time in Team pay sends a client's budget alert once.
 *
 *   npx tsx --tsconfig tsconfig.mcp-test.json scripts/verify-billing-totals.ts
 */
import { createRequire } from 'node:module';
import { NextRequest } from 'next/server';
import type { Project, ProjectInvoice, TimeEntry } from '../src/lib/types';
import { billingTotalsAcross } from '../src/components/invoices/invoice-rules';
import { companyBalances, computeFinanceData } from '../src/lib/finance/summary';
import { invoiceTotal } from '../src/lib/invoice-payments';
import { portalBilling, portalInvoicePdf } from '../src/lib/portal-billing';
import { projectBillingTotals } from '../src/lib/project-billing';
import { sessionBilling } from '../src/lib/session-billing';
import { createFullSchemaDatabase } from './full-schema-db';
import { startFakePostgrest } from './fake-postgrest';

let passed = 0;
const failures: string[] = [];
function check(label: string, ok: boolean, detail?: unknown) {
  if (ok) passed++;
  else failures.push(detail === undefined ? label : `${label}: ${JSON.stringify(detail)?.slice(0, 900)}`);
}
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- answers and rows are untyped, read field by field
type Loose = any;

// ---------------------------------------------------------------------------
// Synthetic projects
// ---------------------------------------------------------------------------

interface Expected { unpaid: number; overdue: number; notInvoiced: number; received: number }
interface Case { project: Project; invoices: ProjectInvoice[]; entries: TimeEntry[]; expected: Expected; hoursLeft?: number }

let seq = 0;
const at = (day: number, hour = 9) => new Date(Date.UTC(2026, 8, day, hour)).toISOString();

function session(project: string, day: number, hours: number, rest: Partial<TimeEntry> = {}): TimeEntry {
  const start = at(day), end = new Date(Date.parse(start) + hours * 3_600_000).toISOString();
  return {
    id: `t${++seq}`, project_id: project, member_id: 'm1', start_time: start, end_time: end, segments: [{ start, end }],
    description: '', work_type: 'client', approval_status: 'approved', created_at: start, updated_at: end, ...rest,
  } as TimeEntry;
}

type Line = { type: 'hourly' | 'fixed' | 'recurring' | 'reimbursement'; amount: number; names?: Array<[TimeEntry, number, number]> };
const names = (...entries: TimeEntry[]): Line['names'] =>
  entries.map((entry) => [entry, 0, (Date.parse(entry.end_time!) - Date.parse(entry.start_time)) / 3_600_000]);

function invoice(project: string, status: ProjectInvoice['status'], lines: Line[], rest: Partial<ProjectInvoice> & { paid?: number } = {}): ProjectInvoice {
  const id = `i${++seq}`;
  const { paid, ...fields } = rest;
  return {
    id, project_id: project, invoice_number: id, status, amount: lines.reduce((sum, line) => sum + line.amount, 0),
    invoice_type: lines[0].type, date: '2026-09-15', due_date: '2026-10-01', paid_date: null, currency: 'USD', description: '',
    line_items: lines.map((line, position) => ({ id: `${id}-${position}`, position, item_type: line.type, amount: line.amount, description: '', service_start_date: null, service_end_date: null, recurrence_frequency: null })),
    time_allocations: lines.flatMap((line, position) => (line.names ?? []).map(([entry, start, hours]) => ({
      line_item_id: `${id}-${position}`, time_entry_id: entry.id, start_offset_hours: start, allocated_hours: hours, allocated_amount: line.amount,
    }))),
    payments: paid ? [{ id: `${id}-p`, invoice_id: id, amount: paid, paid_date: '2026-09-20', method: null }] : [],
    created_at: at(15), updated_at: at(15), ...fields,
  } as unknown as ProjectInvoice;
}

const project = (id: string, rest: Partial<Project>): Project => ({
  id, name: id, status: 'active', bills_client: true, client_time_billing: 'included', hourly_rate: null, fixed_price: null, tax_rate: null, is_home: false, ...rest,
} as Project);
const HOURLY: Partial<Project> = { client_time_billing: 'hourly', hourly_rate: 100 };

function cases(): Record<string, Case> {
  const h1 = session('hourly', 1, 10), h2 = session('hourly', 2, 4), h3 = session('hourly', 3, 3);
  const mixed = session('mixed', 1, 2);
  const held = session('draftHours', 1, 3);
  const late = session('late', 1, 2), named = session('late', 10, 10);
  const euro = session('currencies', 1, 5);
  const none = { unpaid: 0, overdue: 0, notInvoiced: 0, received: 0 };
  return {
    hourly: {
      project: project('hourly', HOURLY), entries: [h1, h2, h3], hoursLeft: 3,
      invoices: [invoice('hourly', 'paid', [{ type: 'hourly', amount: 1000, names: names(h1) }], { paid: 1000 }), invoice('hourly', 'sent', [{ type: 'hourly', amount: 400, names: names(h2) }])],
      expected: { unpaid: 400, overdue: 0, notInvoiced: 300, received: 1000 },
    },
    fixed: {
      project: project('fixed', { fixed_price: 9000 }), entries: [session('fixed', 1, 6)],
      invoices: [invoice('fixed', 'paid', [{ type: 'fixed', amount: 3000 }], { paid: 3000 }), invoice('fixed', 'sent', [{ type: 'fixed', amount: 3000 }])],
      expected: { unpaid: 3000, overdue: 0, notInvoiced: 3000, received: 3000 },
    },
    retainer: {
      project: project('retainer', { hourly_tracking: true, hourly_rate: 90 }), entries: [session('retainer', 1, 8)],
      invoices: [invoice('retainer', 'sent', [{ type: 'recurring', amount: 500 }]), invoice('retainer', 'draft', [{ type: 'recurring', amount: 500 }])],
      expected: { unpaid: 500, overdue: 0, notInvoiced: 500, received: 0 },
    },
    mixed: {
      project: project('mixed', { ...HOURLY, fixed_price: 2000 }), entries: [mixed, session('mixed', 2, 1)], hoursLeft: 1,
      invoices: [invoice('mixed', 'sent', [{ type: 'fixed', amount: 500 }, { type: 'recurring', amount: 300 }, { type: 'hourly', amount: 200, names: names(mixed) }])],
      expected: { unpaid: 1000, overdue: 0, notInvoiced: 1600, received: 0 },
    },
    notBilled: { project: project('notBilled', { ...HOURLY, bills_client: false, fixed_price: 800 }), entries: [session('notBilled', 1, 5)], invoices: [], expected: none },
    home: { project: project('home', { ...HOURLY, is_home: true, fixed_price: 800 }), entries: [session('home', 1, 5)], invoices: [], expected: none },
    // The project's rate went from 10 to 20: the sent invoice keeps its own, the draft follows.
    tax: {
      project: project('tax', { tax_rate: 20 }), entries: [],
      invoices: [invoice('tax', 'sent', [{ type: 'recurring', amount: 1000 }], { tax_rate: 10 }), invoice('tax', 'draft', [{ type: 'recurring', amount: 100 }])],
      expected: { unpaid: 1100, overdue: 0, notInvoiced: 120, received: 0 },
    },
    partPaid: {
      project: project('partPaid', { tax_rate: 10 }), entries: [],
      invoices: [invoice('partPaid', 'overdue', [{ type: 'recurring', amount: 1000 }], { tax_rate: 10, paid: 600 })],
      expected: { unpaid: 500, overdue: 500, notInvoiced: 0, received: 600 },
    },
    // Paid too much: nothing is owed, and it does not hide what another invoice is owed.
    overpaid: {
      project: project('overpaid', {}), entries: [],
      invoices: [invoice('overpaid', 'sent', [{ type: 'recurring', amount: 100 }], { paid: 150 }), invoice('overpaid', 'sent', [{ type: 'recurring', amount: 80 }])],
      expected: { unpaid: 80, overdue: 0, notInvoiced: 0, received: 150 },
    },
    cancelled: (() => {
      const entry = session('cancelled', 1, 2);
      return {
        project: project('cancelled', HOURLY), entries: [entry], hoursLeft: 2,
        invoices: [invoice('cancelled', 'cancelled', [{ type: 'hourly', amount: 200, names: names(entry) }, { type: 'fixed', amount: 500 }])],
        expected: { unpaid: 0, overdue: 0, notInvoiced: 200, received: 0 },
      };
    })(),
    draftHours: {
      project: project('draftHours', HOURLY), entries: [held, session('draftHours', 2, 1)], hoursLeft: 4,
      invoices: [invoice('draftHours', 'draft', [{ type: 'hourly', amount: 300, names: names(held) }])],
      expected: { unpaid: 0, overdue: 0, notInvoiced: 400, received: 0 },
    },
    overdue: {
      project: project('overdue', {}), entries: [],
      invoices: [invoice('overdue', 'overdue', [{ type: 'recurring', amount: 250 }]), invoice('overdue', 'sent', [{ type: 'recurring', amount: 50 }])],
      expected: { unpaid: 300, overdue: 250, notInvoiced: 0, received: 0 },
    },
    // Two hours from the 1st approved after the invoice for the 10th was paid.
    late: {
      project: project('late', HOURLY), entries: [late, named], hoursLeft: 2,
      invoices: [invoice('late', 'paid', [{ type: 'hourly', amount: 1000, names: names(named) }], { paid: 1000 })],
      expected: { unpaid: 0, overdue: 0, notInvoiced: 200, received: 1000 },
    },
    internalPending: {
      project: project('internalPending', HOURLY), invoices: [], hoursLeft: 1,
      entries: [
        session('internalPending', 1, 5, { work_type: 'internal' }), session('internalPending', 2, 4, { approval_status: 'pending' }),
        session('internalPending', 3, 3, { approval_status: 'rejected' }), session('internalPending', 4, 2, { end_time: null, approval_status: 'draft' }), session('internalPending', 5, 1),
      ],
      expected: { unpaid: 0, overdue: 0, notInvoiced: 100, received: 0 },
    },
    // Money in euros stays out; the hours it billed still count as billed.
    currencies: {
      project: project('currencies', HOURLY), entries: [euro, session('currencies', 2, 2)], hoursLeft: 2,
      invoices: [invoice('currencies', 'sent', [{ type: 'hourly', amount: 500, names: names(euro) }], { currency: 'EUR' }), invoice('currencies', 'sent', [{ type: 'recurring', amount: 100 }])],
      expected: { unpaid: 100, overdue: 0, notInvoiced: 200, received: 0 },
    },
    // Finished and archived, still owed.
    archived: {
      project: project('archived', { status: 'archived' }), entries: [], invoices: [invoice('archived', 'overdue', [{ type: 'fixed', amount: 75.1 }]), invoice('archived', 'overdue', [{ type: 'fixed', amount: 0.2 }])],
      expected: { unpaid: 75.3, overdue: 75.3, notInvoiced: 0, received: 0 },
    },
  };
}

const figures = (totals: Expected): Expected => ({ unpaid: totals.unpaid, overdue: totals.overdue, notInvoiced: totals.notInvoiced, received: totals.received });
const finance = (projects: Project[], invoices: ProjectInvoice[], entries: TimeEntry[], startKey: string, endKey: string) => computeFinanceData({
  projects, invoices, timeEntries: entries, team: [], currency: 'USD', now: Date.parse('2026-12-01T12:00:00Z'), timezone: 'UTC', range: { startKey, endKey },
  rateByProject: new Map(projects.map((one) => [one.id, one.hourly_rate ?? 0])),
});

/** Changing how a project bills never rewrites what logged hours earned. An entry with no rate follows its project. */
function earnedAfterSwitch() {
  const own = { ...session('once', 1, 4), hourly_rate: 100 }, bare = { ...session('once', 2, 3), hourly_rate: null } as unknown as TimeEntry;
  const earned = (rest: Partial<Project>) => finance([project('once', { hourly_rate: 150, ...rest })], [], [own, bare], '2026-01-01', '2026-12-31').projectBreakdown[0]?.earned;
  const [on, included, off] = [earned({ client_time_billing: 'hourly' }), earned({}), earned({ client_time_billing: 'hourly', bills_client: false })];
  check('earned stays as logged when a project stops billing by the hour', on === 850 && included === 400 && off === 400, { on, included, off });
}

function reconcile(label: string, rows: Array<{ name: string; project: Project; invoices: ProjectInvoice[]; entries: TimeEntry[]; expected?: Expected }>) {
  const projects = rows.map((row) => row.project);
  const invoices = rows.flatMap((row) => row.invoices);
  const entries = rows.flatMap((row) => row.entries);
  const company = companyBalances(projects, invoices, entries, 'USD');
  // Two periods, one with nothing in it: a balance does not depend on the period.
  const periods = [finance(projects, invoices, entries, '2026-09-01', '2026-09-30'), finance(projects, invoices, entries, '2020-01-01', '2020-01-31')];
  const sum = { unpaid: 0, overdue: 0, notInvoiced: 0, received: 0 };
  for (const row of rows) {
    const own = figures(projectBillingTotals(row.project, row.invoices, row.entries, 'USD'));
    if (row.expected) check(`${label} ${row.name}: the figures worked out by hand`, same(own, row.expected), { own, expected: row.expected });
    check(`${label} ${row.name}: Finances and the contact page`, same(figures(company.byProject.get(row.project.id)!), own));
    check(`${label} ${row.name}: the Billing tab`, same(figures(billingTotalsAcross([row.project], row.invoices, row.entries, 'USD')), own));
    for (const period of periods) {
      const found = period.projectBreakdown.find((one) => one.id === row.project.id);
      const shown = { unpaid: found?.unpaid ?? 0, overdue: found?.overdue ?? 0, notInvoiced: found?.notInvoiced ?? 0 };
      check(`${label} ${row.name}: its row by project`, same(shown, { unpaid: own.unpaid, overdue: own.overdue, notInvoiced: own.notInvoiced }), { shown, own });
    }
    const portal = portalBilling({ project: row.project, invoices: row.invoices, entries: row.entries, currency: 'USD', showInvoices: true, showHours: true });
    check(`${label} ${row.name}: the portal`, portal.balance?.unpaid === own.unpaid && portal.balance.overdue === own.overdue, portal);
    for (const key of ['unpaid', 'overdue', 'notInvoiced', 'received'] as const) sum[key] += Math.round(own[key] * 100);
  }
  const total = { unpaid: sum.unpaid / 100, overdue: sum.overdue / 100, notInvoiced: sum.notInvoiced / 100, received: sum.received / 100 };
  check(`${label}: the company is the sum of its projects`, same(figures(company), total), { company: figures(company), total });
  check(`${label}: the Invoices tab says the same`, same(figures(billingTotalsAcross(projects, invoices, entries, 'USD')), total));
  for (const period of periods) {
    check(`${label}: Finances says the same`, period.unpaid === total.unpaid && period.overdue === total.overdue && period.notInvoiced === total.notInvoiced, period.unpaid);
  }
  return total;
}

function pureChecks() {
  const all = cases();
  const total = reconcile('synthetic', Object.entries(all).map(([name, one]) => ({ name, ...one })));
  check('synthetic: the company total by hand', same(total, { unpaid: 7055.3, overdue: 825.3, notInvoiced: 6620, received: 5750 }), total);

  // Hours a client is told about: a draft is not mentioned, so its hours are still to invoice.
  for (const [name, one] of Object.entries(all)) {
    const seen = (showInvoices: boolean, showHours: boolean) => portalBilling({ project: one.project, invoices: one.invoices, entries: one.entries, currency: 'USD', showInvoices, showHours });
    check(`portal ${name}: hours not invoiced yet`, (seen(true, true).notInvoiced?.hours ?? null) === (one.hoursLeft ?? null), seen(true, true));
    check(`portal ${name}: nothing it hides`, seen(false, true).balance === null && (seen(false, true).notInvoiced?.amount ?? null) === null && seen(true, false).notInvoiced === null);
  }
  check('portal: an invoice in another currency is counted out, not in', portalBilling({ ...all.currencies, currency: 'USD', showInvoices: true, showHours: true }).balance?.excluded === 1);

  // Sessions.
  const marks = (one: Case) => {
    const byEntry = sessionBilling(one.project, one.invoices, one.entries);
    return one.entries.map((entry) => byEntry.get(entry.id)?.status ?? null);
  };
  check('sessions: paid, invoiced and not invoiced', same(marks(all.hourly), ['paid', 'invoiced', 'not_invoiced']), marks(all.hourly));
  check('sessions: an older one approved late is not paid by an invoice for another', same(marks(all.late), ['not_invoiced', 'paid']), marks(all.late));
  check('sessions: on a cancelled or draft invoice is not invoiced', same([marks(all.cancelled), marks(all.draftHours)], [['not_invoiced'], ['not_invoiced', 'not_invoiced']]));
  check('sessions: internal and unapproved time has no mark', same(marks(all.internalPending), [null, null, null, null, 'not_invoiced']), marks(all.internalPending));
  // An invoice that names no session pays for the oldest hours no invoice holds, part of one too.
  const a = session('typed', 1, 2), b = session('typed', 2, 2), c = session('typed', 3, 4), d = session('typed', 4, 1);
  const typed: Case = {
    project: project('typed', HOURLY), entries: [a, b, c, d], expected: { unpaid: 200, overdue: 0, notInvoiced: 300, received: 400 },
    invoices: [invoice('typed', 'sent', [{ type: 'hourly', amount: 200, names: names(a) }]), invoice('typed', 'paid', [{ type: 'hourly', amount: 400 }], { paid: 400 })],
  };
  check('sessions: a typed amount goes to the oldest hours nobody holds', same(marks(typed), ['invoiced', 'paid', 'partial', 'not_invoiced']), marks(typed));
  const split = [...sessionBilling(typed.project, typed.invoices, typed.entries).values()];
  check('sessions: what is left matches Not invoiced yet', split.reduce((sum, one) => sum + one.open, 0) === 300
    && projectBillingTotals(typed.project, typed.invoices, typed.entries, 'USD').notInvoiced === 300, split);
  for (const [name, one] of Object.entries(all)) {
    if (one.hoursLeft == null) continue;
    const open = [...sessionBilling(one.project, one.invoices, one.entries).values()].reduce((sum, row) => sum + row.open, 0);
    check(`sessions ${name}: what is left is what the portal says is left`, open === portalBilling({ ...one, currency: 'USD', showInvoices: true, showHours: true }).notInvoiced?.amount, open);
  }

  // Stored offsets are rounded: what that leaves of a held session is billed with it.
  const dusty = session('dust', 1, 2), short = session('dust', 2, 2);
  const dust = (left: number, entry: TimeEntry, status: 'paid' | 'sent') => [...sessionBilling(project('dust', HOURLY),
    [invoice('dust', status, [{ type: 'hourly', amount: 200, names: [[entry, 0, 2 - left]] }])], [entry]).values()].map((row) => [row.status, row.open]);
  check('sessions: rounding left on a paid or sent one is not left to invoice', same([dust(0.0009, dusty, 'paid'), dust(0.0009, dusty, 'sent')], [[['paid', 0]], [['invoiced', 0]]]), [dust(0.0009, dusty, 'paid'), dust(0.0009, dusty, 'sent')]);
  check('sessions: a real leftover still is', dust(0.25, short, 'paid')[0][0] === 'partial' && Number(dust(0.25, short, 'paid')[0][1]) > 0, dust(0.25, short, 'paid'));

  // A document sends its session rows only when it prints them.
  const rows = { timeLogEntries: [{ id: 'x' }], taskLines: [{ id: 'y' }], notes: 'Thank you' };
  const printed = (on: boolean) => portalInvoicePdf({ ...rows, options: { showTimeLogs: on, showTaskLines: on, showNotes: on } } as Loose);
  check('document: session rows and notes only when printed', same([printed(false), printed(true)].map((doc) => [doc.timeLogEntries.length, doc.taskLines.length, doc.notes]), [[0, 0, ''], [1, 1, 'Thank you']]));
}

async function demoChecks() {
  const { demoProjects, demoProjectInvoices, demoTimeEntries } = await import('../src/lib/demo-data');
  const group = (id: string) => ({ invoices: demoProjectInvoices.filter((one) => one.project_id === id), entries: demoTimeEntries.filter((one) => one.project_id === id) });
  reconcile('demo', demoProjects.map((one) => ({ name: one.name, project: one, ...group(one.id) })));
  const figuresOf = demoProjects.map((one) => figures(projectBillingTotals(one, group(one.id).invoices, group(one.id).entries, 'USD')));
  check('demo: every figure by hand', same(figuresOf, [
    { unpaid: 2000, overdue: 0, notInvoiced: 1875, received: 6100 },
    { unpaid: 7650, overdue: 4200, notInvoiced: 3412.5, received: 7000 },
    { unpaid: 6000, overdue: 0, notInvoiced: 6000, received: 6000 },
    { unpaid: 0, overdue: 0, notInvoiced: 1500, received: 1500 },
    { unpaid: 0, overdue: 0, notInvoiced: 0, received: 24000 },
    { unpaid: 0, overdue: 0, notInvoiced: 0, received: 0 },
  ]), figuresOf);
  check('demo: invoice numbers are one of a kind', new Set(demoProjectInvoices.map((one) => one.invoice_number)).size === demoProjectInvoices.length);
  check('demo: session ids are one of a kind', new Set(demoTimeEntries.map((one) => one.id)).size === demoTimeEntries.length);
  for (const one of demoProjectInvoices) {
    const billed = (one.time_allocations ?? []).reduce((sum, row) => sum + row.allocated_amount, 0);
    const hourly = one.line_items.filter((line) => line.item_type === 'hourly').reduce((sum, line) => sum + line.amount, 0);
    check(`demo ${one.invoice_number}: its hours are the sessions it names`, billed === hourly, { billed, hourly });
    if (one.status === 'paid') check(`demo ${one.invoice_number}: paid by its payments`, one.payments?.reduce((sum, row) => sum + row.amount, 0) === invoiceTotal(one, null));
    if (one.status === 'overdue') check(`demo ${one.invoice_number}: past its due date`, Date.parse(one.due_date!) < Date.now());
    if (one.status === 'sent') check(`demo ${one.invoice_number}: not due yet`, Date.parse(one.due_date!) > Date.now());
  }
}

// ---------------------------------------------------------------------------
// Real routes on the real schema
// ---------------------------------------------------------------------------

const OWNER_LOGIN = { id: '00000000-0000-4000-8000-000000000901', email: 'olivia@example.test' };

/** Session routes read the signed-in user from cookies: always the owner here. */
function installSession(supabaseUrl: string) {
  const part = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const exp = Math.floor(Date.now() / 1000) + 3600;
  const session = {
    access_token: `${part({ alg: 'HS256', typ: 'JWT' })}.${part({ sub: OWNER_LOGIN.id, email: OWNER_LOGIN.email, role: 'authenticated', aud: 'authenticated', exp })}.sig`,
    refresh_token: 'fake', token_type: 'bearer', expires_in: 3600, expires_at: exp, user: { ...OWNER_LOGIN, aud: 'authenticated', role: 'authenticated', app_metadata: {}, user_metadata: {} },
  };
  const cookie = { name: `sb-${new URL(supabaseUrl).hostname.split('.')[0]}-auth-token`, value: `base64-${part(session)}` };
  const store = { getAll: () => [cookie], get: (name: string) => (name === cookie.name ? cookie : undefined), set: () => undefined };
  (createRequire(__filename)('next/headers') as { cookies: () => Promise<typeof store> }).cookies = async () => store;
}

async function routeChecks() {
  const db = await createFullSchemaDatabase();
  const later: Array<() => unknown> = [];
  (createRequire(__filename)('next/server') as { after: (work: () => unknown) => void }).after = (work) => { if (String(work).includes('evaluateBudgetAlerts')) later.push(work); };
  // A call made with the session's token runs as that person, as PostgREST reads it.
  const plainFetch = globalThis.fetch;
  globalThis.fetch = (input, init) => {
    const headers = new Headers(init?.headers);
    if (headers.get('authorization')?.endsWith('.sig')) headers.set('x-test-user', OWNER_LOGIN.id);
    return plainFetch(input, { ...init, headers });
  };
  const server = await startFakePostgrest(db, {
    keepAliveTimeout: 0,
    userHeader: 'x-test-user',
    handle: async (_request, response, url) => {
      if (url.pathname !== '/auth/v1/user') return false;
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify({ ...OWNER_LOGIN, aud: 'authenticated', role: 'authenticated', user_metadata: {}, app_metadata: {} }));
      return true;
    },
  });
  Object.assign(process.env, {
    NEXT_PUBLIC_SUPABASE_URL: server.url, SUPABASE_SERVICE_ROLE_KEY: 'fake-service-key', NEXT_PUBLIC_SUPABASE_ANON_KEY: 'fake-anon-key', NEXT_PUBLIC_APP_URL: 'http://localhost',
  });
  installSession(server.url);
  try {
    const q = async (sql: string, args: unknown[] = []) => { await db.exec('RESET ROLE'); return (await db.query<Loose>(sql, args)).rows; };
    const id = async (sql: string, args: unknown[] = []) => (await q(`${sql} RETURNING id`, args))[0].id as string;
    await q("SELECT set_config('request.jwt.claim.role', 'service_role', false)");
    await db.exec('DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users');
    await q("INSERT INTO pm.business_settings(business_name) SELECT 'Example' WHERE NOT EXISTS (SELECT 1 FROM pm.business_settings)");
    await q('UPDATE pm.business_settings SET auto_approve_human_hours = false');
    await q('UPDATE pm.workspace_modules SET enabled = true');
    await q('INSERT INTO auth.users(id, email) VALUES ($1, $2)', [OWNER_LOGIN.id, OWNER_LOGIN.email]);
    const olivia = await id("INSERT INTO pm.team_members(name, email, role) VALUES ('Olivia', $1, 'owner')", [OWNER_LOGIN.email]);
    await q('UPDATE pm.team_members SET auth_user_id = $1 WHERE id = $2', [OWNER_LOGIN.id, olivia]);
    const sam = await id("INSERT INTO pm.team_members(name, email, role) VALUES ('Sam', 'sam@example.test', 'member')");
    await q("INSERT INTO pm.team_member_hourly_rates(member_id, hourly_rate, effective_at) VALUES ($1, 40, '2020-01-01')", [sam]);
    const casey = await id("INSERT INTO pm.contacts(name, email) VALUES ('Casey', 'casey@example.test')");
    const makeProject = async (name: string, token: string) => {
      const made = await id(`INSERT INTO pm.projects(name, time_tracking_enabled, hourly_tracking, bills_client, client_time_billing, hourly_rate, tax_rate)
        VALUES ($1, true, true, true, 'hourly', 137, 10)`, [name]);
      await q('INSERT INTO pm.project_contacts(project_id, contact_id, is_primary_client) VALUES ($1, $2, true)', [made, casey]);
      await q("INSERT INTO pm.portal_settings(project_id, token, enabled, show_hours, show_invoices, alert_mode, notification_thresholds, require_alert_approval) VALUES ($1, $2, true, true, true, 'percentage', '{50}', true)", [made, token]);
      return made;
    };
    const entry = async (projectId: string, day: number, hours: number, note: string, status = 'approved', work = 'client') => {
      const start = at(day), end = new Date(Date.parse(start) + hours * 3_600_000).toISOString();
      const made = await id(`INSERT INTO pm.project_time_entries(project_id, member_id, start_time, end_time, segments, description, hourly_rate, work_type)
        VALUES ($1, $2, $3, $4, $5::jsonb, $6, 137, $7)`, [projectId, sam, start, end, JSON.stringify([{ start, end }]), note, work]);
      await q('UPDATE pm.project_time_entries SET approval_status = $2 WHERE id = $1', [made, status]);
      return made;
    };
    const main = await makeProject('Acme site', 'acme-portal');

    // 2h from the 1st approved late, 10h on a paid invoice, 4h on a sent one.
    await entry(main, 1, 2, 'Early sketches');
    const paidWork = await entry(main, 10, 10, 'Build week'), sentWork = await entry(main, 11, 4, 'Testing');
    const draftWork = await entry(main, 12, 1, 'Fixes'), cancelledWork = await entry(main, 13, 1, 'Copy pass');
    await entry(main, 14, 7, 'SECRET internal', 'approved', 'internal');
    await entry(main, 15, 9, 'SECRET pending', 'pending');
    const bill = async (number: string, status: string, hours: number, work: string) => {
      const amount = hours * 137;
      const made = await id(`INSERT INTO pm.project_invoices(project_id, invoice_number, amount, status, invoice_type, date, due_date, tax_rate, line_items, description)
        VALUES ($1, $2, $3, 'draft', 'hourly', '2026-09-20', '2999-01-01', 10, $4::jsonb, 'Thank you')`,
      [main, number, amount, JSON.stringify([{ id: 'hours', position: 0, item_type: 'hourly', amount, description: 'Work done' }])]);
      await q(`INSERT INTO pm.invoice_time_entry_allocations(invoice_id, line_item_id, time_entry_id, start_offset_hours, allocated_hours, allocated_amount) VALUES ($1, 'hours', $2, 0, $3, $4)`, [made, work, hours, amount]);
      if (status !== 'draft') await q('UPDATE pm.project_invoices SET status = $2 WHERE id = $1', [made, status]);
      return made;
    };
    await bill('A-1', 'paid', 10, paidWork);
    const sent = await bill('A-2', 'sent', 4, sentWork);
    await bill('SECRET-DRAFT', 'draft', 1, draftWork);
    await bill('SECRET-VOID', 'cancelled', 1, cancelledWork);
    await q(`SELECT pm.record_invoice_payment($1, '{"amount": 102.8, "paid_date": "2026-09-25"}'::jsonb)`, [sent]);

    const portalRoute = await import('../src/app/api/portal/[token]/route');
    const open = async (settings: { hours: boolean; invoices: boolean }) => {
      await q('UPDATE pm.portal_settings SET show_hours = $2, show_invoices = $3 WHERE project_id = $1', [main, settings.hours, settings.invoices]);
      const response = await portalRoute.GET(new NextRequest('http://localhost/api/portal/acme-portal'), { params: Promise.resolve({ token: 'acme-portal' }) });
      const body = await response.json() as Loose;
      const { invoice_pdfs: documents, ...answer } = body;
      return { status: response.status, body, answer: JSON.stringify(answer), documents: JSON.stringify(documents ?? {}) };
    };

    // The digits of an id or a time are no amount.
    const figures = (answer: string) => answer.replace(/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/g, '').replace(/\d{4}-\d\d-\d\dT[\d:.]+/g, '');
    const both = await open({ hours: true, invoices: true });
    check('portal: owes the sent invoice with tax, less the part payment', both.status === 200 && same(both.body.balance, { unpaid: 500, overdue: 0, excluded: 0 }), both.body.balance);
    check('portal: hours not invoiced yet, a draft unsaid', same(both.body.hours?.not_invoiced, { hours: 4, amount: 548 }), both.body.hours?.not_invoiced);
    check('portal: a session is what its invoice is, not its age', same(both.body.hours?.entries.map((one: Loose) => [one.description, one.payment_status]).sort(), [
      ['Build week', 'paid'], ['Copy pass', 'not_invoiced'], ['Early sketches', 'not_invoiced'], ['Fixes', 'not_invoiced'], ['Testing', 'invoiced'],
    ]), both.body.hours?.entries);
    check('portal: two invoices and their documents', both.body.invoices?.length === 2 && Object.keys(both.body.invoice_pdfs ?? {}).length === 2, both.body.invoices);
    check('portal: a row says its total and what is left', same(both.body.invoices?.map((one: Loose) => [one.invoice_number, one.total, one.owed]).sort(), [['A-1', 1507, 0], ['A-2', 602.8, 500]]), both.body.invoices);

    const hoursHidden = await open({ hours: false, invoices: true });
    check('portal, hours hidden: no session, hour count, rate or billable amount', same(hoursHidden.body.hours, { total_hours: 0, not_invoiced: null, entries: [] })
      && !/137|548|hourly_rate|total_hours":[1-9]|billable/.test(figures(hoursHidden.answer)) && !/Build week|Testing|Early sketches/.test(hoursHidden.answer + hoursHidden.documents), hoursHidden.answer);
    const invoicesHidden = await open({ hours: true, invoices: false });
    check('portal, invoices hidden: no money, no invoice and no paid mark', invoicesHidden.body.balance === null && same(invoicesHidden.body.hours?.not_invoiced, { hours: 4, amount: null })
      && invoicesHidden.body.invoices?.length === 0 && Object.keys(invoicesHidden.body.invoice_pdfs ?? {}).length === 0
      && invoicesHidden.body.hours.entries.every((one: Loose) => one.payment_status === null) && !/137|548|A-1|A-2|hourly_rate/.test(figures(invoicesHidden.answer)), invoicesHidden.answer);
    for (const [name, one] of Object.entries({ both, hoursHidden, invoicesHidden })) {
      check(`portal, ${name}: no draft, cancelled invoice, internal or waiting time anywhere`, !/SECRET/.test(one.answer + one.documents), one.answer);
    }
    await q("UPDATE pm.workspace_modules SET enabled = false WHERE module_id = 'billing'");
    const billingOff = await open({ hours: true, invoices: true });
    check('portal, Client invoicing off: hours, and no money at all', billingOff.body.balance === null && billingOff.body.hours?.not_invoiced === null && billingOff.body.hours.entries.length === 5
      && billingOff.body.invoices?.length === 0 && !/137|548/.test(figures(billingOff.answer)), billingOff.answer);
    await q('UPDATE pm.workspace_modules SET enabled = true');
    await open({ hours: true, invoices: true });

    // The summary email says what the portal says.
    const { renderCommunication } = await import('../src/lib/email/client-notifications');
    const email = await renderCommunication(main, 'project_summary') as Loose;
    const words = String(email.html ?? '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
    check('email: the summary has the portal\'s figures', !email.error && /Invoiced, unpaid.{0,40}\$500/.test(words) && /Not invoiced yet.{0,40}4/.test(words), email.error ?? words.slice(0, 1500));
    check('email: no draft, internal or waiting time', !/SECRET/.test(String(email.html)));

    // Approving in Team pay moves a client's budget: one alert, once.
    const budget = await makeProject('Budgeted', 'budget-portal');
    await q("UPDATE pm.projects SET budget_type = 'hours', budget_value = 10 WHERE id = $1", [budget]);
    const quiet = await makeProject('Quiet', 'quiet-portal');
    const alerts = async () => (await q("SELECT id FROM pm.client_communications WHERE notification_type = 'budget_threshold'")).length;
    const payroll = await import('../src/app/api/workspace/payroll/route');
    const review = async (entryIds: string[], decision: string) => {
      const response = await payroll.POST(new Request('http://localhost/api/workspace/payroll', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'review', entry_ids: entryIds, decision, reason: 'x' }),
      }));
      return { status: response.status, body: await response.json() as Loose };
    };
    const flush = async () => { const work = later.splice(0); for (const one of work) await one(); return work.length; };
    const waiting = [await entry(budget, 1, 3, 'One', 'pending'), await entry(budget, 2, 3, 'Two', 'pending'), await entry(quiet, 1, 1, 'Three', 'pending')];
    const rejected = await review([await entry(budget, 3, 3, 'Four', 'pending')], 'rejected');
    check('approval: rejecting checks no budget', rejected.status === 200 && later.length === 0, rejected);
    const approved = await review(waiting, 'approved');
    check('approval: one check a project, after the answer', approved.status === 200 && later.length === 2 && await alerts() === 0, { approved, later: later.length });
    await flush();
    check('approval: the alert is made once', await alerts() === 1, await alerts());
    await review([await entry(budget, 4, 1, 'Five', 'pending')], 'approved');
    check('approval: another approval checks again and does not resend it', await flush() === 1 && await alerts() === 1, await alerts());
    await q("UPDATE pm.workspace_modules SET enabled = false WHERE module_id = 'portal'");
    const off = await review([await entry(budget, 5, 3, 'Six', 'pending')], 'approved');
    check('approval: no client portal, no check', off.status === 200 && later.length === 0, off);
  } finally {
    globalThis.fetch = plainFetch;
    await server.close();
    await db.close();
  }
}

async function main() {
  pureChecks();
  earnedAfterSwitch();
  await demoChecks();
  if (!process.argv.includes('--quick')) await routeChecks();
  if (failures.length) {
    console.error(`billing totals: ${passed} passed, ${failures.length} failed`);
    for (const failure of failures) console.error(`FAIL ${failure}`);
    process.exit(1);
  }
  console.log(`billing totals: all ${passed} checks passed`);
  process.exit(0);
}

main().catch((error) => { console.error(error); process.exit(1); });
