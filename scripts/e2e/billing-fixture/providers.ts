/** Browser-only stand-ins for the store, the session and the database. Never imported by the app. */
import { useSyncExternalStore } from 'react';
import { MODULE_IDS } from '@/lib/modules/registry';
import type { Project, ProjectBillingPlan, ProjectInvoice, ProjectRetainer, Task, TimeEntry } from '@/lib/types';

const params = new URLSearchParams(location.search);
const has = (key: string) => params.has(key);
const rights = has('reader') ? ['projects.read', 'invoices.read', 'finance.company.read'] : has('invoicer') ? ['projects.read', 'invoices.read', 'invoices.manage'] : has('viewer') ? ['projects.read'] : has('one-timer') ? ['projects.read', 'time.manage_own'] : ['*'];
const access = {
  member_id: 'owner', role: 'owner', status: 'active', project_ids: ['sample'], app_permissions: rights, api_permissions: rights,
  modules: MODULE_IDS.filter((id) => id !== 'billing' || !has('module-off')),
};

let project = {
  id: 'sample', name: 'Harbor website', status: has('closed') ? 'completed' : 'active', color: '#4f827b', member_ids: ['owner'], is_home: has('home'),
  bills_client: !has('off') && !has('new'), client_time_billing: has('hours') || has('mix') || has('off') ? 'hourly' : 'included',
  hourly_rate: has('new') || has('warn') ? null : 150, fixed_price: has('mix') ? 12000 : null,
  hourly_tracking: !has('new'), time_tracking_enabled: !has('new'), budget_type: has('budget') ? 'amount' : null, budget_value: has('budget') ? 20000 : null, billing_email: has('warn') || has('new') ? null : 'accounts@example.test',
  billing_address: null, tax_rate: null, default_work_type: has('unbilled-first') ? 'internal' : 'client',
} as unknown as Project;
let plan = {
  project_id: 'sample', payment_terms_days: 15, hours_trigger: has('new') ? 'manual' : 'days_of_month', days_of_month: [1, 16], every_weeks: 2, weeks_anchor: null,
  trigger_amount: null, cap_mode: 'none', cap_value: null, min_amount: 0, combine_with_retainer: true, paused: has('warn'), starts_on: '2026-10-01', ends_on: null, currency: 'USD',
} as ProjectBillingPlan;
let fees = (has('mix') || has('fee') ? [{ id: 'fee', project_id: 'sample', name: 'Care plan', billing_timing: 'advance', start_date: '2026-10-01', end_date: null, status: 'active', lead_days: 1, currency: 'USD' }] : []) as ProjectRetainer[];

/** Every write, in order, for the scenario to read. */
export const writes: Array<{ what: string; body: unknown }> = [];
Object.assign(window, { writes });
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((listener) => listener());
const wait = (ms = 60) => new Promise((resolve) => setTimeout(resolve, ms));
/** Refused until the scenario says otherwise. */
const refused = (part: string) => params.get('refuse') === part && !performance.getEntriesByName('allow').length;

const invoice = {
  id: 'one', project_id: 'sample', invoice_number: 'INV-101', status: 'sent', currency: 'USD', date: '2026-11-01', due_date: '2026-11-16', amount: 8000, payments: [], invoice_type: 'fixed',
  line_items: [{ id: 'l', position: 0, item_type: 'fixed', description: 'First part', amount: 8000, service_start_date: null, service_end_date: null, recurrence_frequency: null }],
};

// The Time tab: a week of sessions, some in parts, one of each kind that has something to say.
const LONG = 'Side by side answers and a new checks view. Simplified picture uploads and chat privacy, expanded what it can answer for each role, and built page links with a show me button.';
const session = (id: string, parts: Array<[string, string | null]>, more: Partial<TimeEntry> = {}): TimeEntry => ({
  id, project_id: 'sample', member_id: 'owner', start_time: parts[0][0], end_time: parts[parts.length - 1][1], segments: parts.map(([start, end]) => ({ start, end })),
  description: '', task_ids: [], work_type: 'client', approval_status: 'approved', hourly_rate: 150, created_at: parts[0][0], updated_at: parts[0][0], ...more,
});
const at = (day: number, clock: string) => `2026-12-${day}T${clock}:00-07:00`;
let timeEntries: TimeEntry[] = has('empty') ? [] : [
  session('t1', [[at(25, '06:18'), at(25, '08:02')], [at(25, '09:20'), at(25, '10:55')]]),
  session('t2', [[at(24, '10:28'), at(24, '12:26')], [at(24, '16:46'), at(24, '20:21')], [at(24, '22:27'), '2026-12-25T00:55:00-07:00']], { description: LONG, task_ids: ['chat'] }),
  session('t3', [[at(23, '11:00'), at(23, '18:00')]], { description: 'Faster lookups across all clients', task_ids: ['chat', 'done'] }),
  session('t4', [[at(22, '14:00'), at(22, '15:15')]], { description: 'Planning call for the new year', work_type: 'internal' }),
  session('t5', [[at(22, '09:28'), at(22, '12:05')]], { task_ids: ['dates'] }),
  ...(has('plain') ? [] : [
    session('t6', [[at(21, '09:00'), at(21, '11:30')]], { description: 'Access by staff permissions', approval_status: 'pending' }),
    session('t7', [[at(18, '09:00'), at(18, '13:00')]], { description: 'Webinars and contacts', held: { by: 'invoice', reason: 'On invoice INV-101' } }),
  ]),
  ...(has('people') ? [
    session('s1', [[at(24, '09:00'), at(24, '10:00')]], { member_id: 'sam', description: 'Checked the staff list', task_ids: ['dates'], approval_status: 'rejected', rejection_reason: 'This belongs on the other project.' }),
    session('s2', [[at(25, '10:12'), null]], { member_id: 'sam', description: 'Testing the reminder emails' }),
  ] : []),
  // Open timers on other projects: `timers=4` running, `rested` paused earlier today, `old` paused another day.
  ...Array.from({ length: Number(params.get('timers') ?? 0) }, (_, i) => session('open' + (i + 1), [[at(25, `0${8 - i}:12`), null]], { project_id: 'p' + (i + 1) })),
  ...(has('forgotten') ? [session('forgotten', [[at(25, '00:30'), null]], { project_id: 'p5' })] : []),
  ...(has('rested') ? [session('rested', [[at(25, '08:40'), at(25, '10:15')]], { project_id: 'p5', end_time: null })] : []),
  ...(has('old') ? [session('old', [[at(23, '09:00'), at(23, '10:00')]], { project_id: 'p6', end_time: null })] : []),
  ...(has('running') ? [session('now', [[at(25, '09:05'), at(25, '09:50')], [at(25, '10:10'), null]], { description: 'Reminder emails', task_ids: ['chat'] })] : []),
];
const task = (id: string, title: string, more: Partial<Task> = {}) => ({ id, title, project_id: 'sample', status: 'todo', assignee_ids: [], ...more }) as Task;
const tasks = has('no-tasks') ? [] : [
  ...Array.from({ length: 60 }, (_, i) => task('bulk' + i, `Tidy help article ${i + 1}`)),
  task('chat', 'Create a help chatbot that knows each role and answers with a page link'), task('dates', 'Collect the original date'),
  task('mine', 'Reminder emails for renewals', { status: 'in_progress', assignee_ids: ['owner'] }), task('done', 'Faster lookups', { status: 'done', completed_at: at(24, '09:00') }), task('old', 'Move the old help pages', { status: 'done', completed_at: '2026-03-01T17:00:00Z' }),
];
const editTime = async (what: string, id: string, change: (entry: TimeEntry) => TimeEntry | null, body?: unknown) => {
  writes.push({ what, body: { id, ...body as object } });
  timeEntries = timeEntries.flatMap((entry) => (entry.id === id ? change(entry) ?? [] : [entry]));
  store = { ...store, timeEntries };
  changed();
  return true;
};
const now = () => new Date().toISOString();
const lastPart = (entry: TimeEntry, end: string) => entry.segments.map((part) => (part.end ? part : { ...part, end }));

const OTHERS = ['Bakery ordering site', 'Clinic intake forms and appointment reminders', 'Studio rebrand', 'Warehouse labels', 'Museum tour app', 'Old archive']
  .map((name, i) => ({ id: 'p' + (i + 1), name, color: ['#c2703d', '#3d6fc2', '#a23dc2', '#3dc27a', '#c23d5e', '#888888'][i] }) as unknown as Project);

let store = {
  timeEntries, tasks, visibleProjects: [] as Project[], projectInvoices: (has('invoiced') ? [{ ...invoice, time_allocations: [{ time_entry_id: 't7', start_offset_hours: 0, allocated_hours: 4 }] }] : []) as unknown as ProjectInvoice[],
  businessSettings: { auto_approve_human_hours: false },
  unsavedTime: new Map(has('unsaved') ? [['t4', { reason: 'The rate is locked' }]] : []),
  startTimer: (_project: string, input: { description?: string; taskIds?: string[] }) => {
    writes.push({ what: 'start', body: input });
    timeEntries = [...timeEntries, session('now', [[now(), null]], { description: input.description ?? '', task_ids: input.taskIds })];
    store = { ...store, timeEntries };
    changed();
  },
  pauseTimer: (id: string) => editTime('pause', id, (entry) => ({ ...entry, segments: lastPart(entry, now()) })),
  resumeTimer: (id: string) => editTime('resume', id, (entry) => ({ ...entry, segments: [...entry.segments, { start: now(), end: null }] })),
  resumeStoppedTimer: (id: string) => editTime('resume-stopped', id, (entry) => ({ ...entry, end_time: null, segments: [...entry.segments, { start: now(), end: null }] })),
  stopTimerAt: (id: string, end: string) => editTime('stop-at', id, (entry) => ({ ...entry, end_time: end, segments: lastPart(entry, end) })),
  stopTimer: (id: string) => editTime('stop', id, (entry) => ({ ...entry, end_time: now(), segments: lastPart(entry, now()) })),
  updateTimeEntry: (id: string, body: Partial<TimeEntry>) => editTime('time', id, (entry) => ({ ...entry, ...body }), body),
  // As in the app: the entry goes once the server has answered; one that was never saved goes at once.
  deleteTimeEntry: async (id: string) => { await wait(); return editTime('trash', id, () => null); },
  discardTimeEntry: (id: string) => { void editTime('discard', id, () => null); },
  addTimeEntry: (body: Partial<TimeEntry>) => { writes.push({ what: 'add', body }); },
  restoreRecord: async () => true, retryTimeEntry: () => {},
  team: [{ id: 'owner', name: 'Casey', role: 'owner', status: 'active' }, { id: 'sam', name: 'Sam', role: 'member', status: 'active' }],
  invoicesLoading: false, loadErrors: [] as string[],
  projects: [] as Project[],
  addProject: async (body: { name: string }) => {
    writes.push({ what: 'create', body });
    return { ...body, id: 'made-' + body.name };
  },
  getProject: (id: string) => OTHERS.find((other) => other.id === id) ?? project,
  getInvoicesByProject: () => (has('mix') || has('history') ? [invoice] : []),
  getPrimaryClient: () => undefined,
  refreshData: async () => {},
  updateProject: async (_id: string, patch: Partial<Project>) => {
    writes.push({ what: 'project', body: patch });
    const before = project;
    project = { ...project, ...patch };
    changed();
    await wait(300);
    if (!refused('project')) return true;
    project = before;
    changed();
    return false;
  },
};
const subscribe = (listener: () => void) => { listeners.add(listener); return () => listeners.delete(listener); };
export const useApp = () => { useSyncExternalStore(subscribe, () => project); useSyncExternalStore(subscribe, () => store); return store; };
export const useAuth = () => ({ user: { id: 'u' }, teamMemberId: 'owner', access });
export const useDemo = () => ({ isDemoMode: has('demo') });

window.fetch = async (url, init) => {
  if (String(url).endsWith('/budget-history')) {
    const row = (id: string, from: number | null, to: number, on: string) => ({ id, old_type: from && 'amount', old_value: from, new_type: 'amount', new_value: to, changed_by: 'owner', created_at: on });
    return Response.json({ entries: has('budget') ? [row('b2', 15000, 20000, '2026-11-20T17:00:00Z'), row('b1', null, 15000, '2026-10-01T17:00:00Z')] : [] });
  }
  const body = JSON.parse(String(init?.body ?? '{}'));
  writes.push({ what: String(url), body });
  await wait();
  return refused('rate') ? Response.json({ error: { message: 'The rate is locked' } }, { status: 403 }) : Response.json({ data: { id: 'r', ...body } }, { status: 201 });
};

function forecast(input: { p_plan: (Partial<ProjectBillingPlan> & Partial<Project>) | null }) {
  const billed = input.p_plan?.bills_client ?? project.bills_client;
  const hourly = (input.p_plan?.client_time_billing ?? project.client_time_billing) === 'hourly';
  const schedule = { ...plan, ...input.p_plan };
  if (!billed || project.status !== 'active') return [];
  const active = fees.filter((fee) => fee.status === 'active');
  return ['2027-01', '2027-02', '2027-03'].flatMap((month) => [
    ...(active.length || (hourly && schedule.days_of_month.includes(1)) ? [{
      date: `${month}-01`, status: schedule.paused && !active.length ? 'paused' : 'upcoming', currency: 'USD', invoice_id: null, invoice_number: null,
      sources: active.length ? 'retainer,hours' : 'hours', exact: active.length ? 2000 : 0, estimated: hourly ? 900 : 0,
      lines: [...active.map((fee) => ({ kind: 'retainer', label: fee.name, amount: 2000, estimated: false })),
        ...(hourly ? [{ kind: 'hours', label: 'Hours so far', amount: 900, estimated: true }] : [])],
    }] : []),
    ...(hourly ? schedule.days_of_month.filter((day) => day !== 1).map((day) => ({
      date: `${month}-${String(day).padStart(2, '0')}`, status: schedule.paused ? 'paused' : 'upcoming', currency: 'USD', invoice_id: null, invoice_number: null, sources: 'hours', exact: 0, estimated: 1200,
      lines: [{ kind: 'hours', label: 'Hours (est.)', amount: 1200, estimated: true }],
    })) : []),
  ]);
}

/** Five months of the fee: four billed, one skipped. */
const months = ['06-30', '07-31', '08-31', '09-30', '10-31'].map((end, index) => ({ id: 'm' + end, retainer_id: 'fee', period_start: `2026-${end.slice(0, 2)}-01`, period_end: `2026-${end}`,
  status: index === 2 ? 'skipped' : 'invoiced', invoice_id: index === 2 ? null : 'one' }));
async function answer(table: string) {
  await wait();
  if (has('loading')) await new Promise(() => {});
  if (has('failed') && !performance.getEntriesByName('recover').length && ['project_billing_plans', 'project_retainers'].includes(table)) return { data: null, error: new Error('Unavailable') };
  const rows: Record<string, unknown> = {
    project_billing_plans: plan, project_retainers: fees, project_retainer_shares: [], project_retainer_periods: has('history') ? months : [],
    project_retainer_amounts: fees.map((fee) => ({ id: 'a-' + fee.id, retainer_id: fee.id, amount: 2000, effective_date: fee.start_date })),
    project_billing_runs: has('warn') ? [] : has('run-failed') ? [{ id: 'run', project_id: 'sample', run_date: '2026-12-16', outcome: 'failed', hours: null, amount: null, pending_hours: 0, pending_amount: 0, invoice_id: null }] : [],
    project_hourly_rates: has('new') || has('warn') ? [] : [{ id: 'rate', project_id: 'sample', hourly_rate: 150, effective_at: '2026-10-01T07:00:00Z' }],
  };
  if (!(table in rows)) throw new Error('Unexpected table ' + table);
  return { data: rows[table], error: null };
}
export const createClient = () => ({
  from(table: string) {
    const query = { select: () => query, eq: () => query, is: () => query, in: () => query, order: () => query, limit: () => query, maybeSingle: () => query,
      then: (resolve: (value: unknown) => unknown, reject: (reason: unknown) => unknown) => answer(table).then(resolve, reject) };
    return query;
  },
  rpc(name: string, input: Record<string, unknown>) {
    const run = async () => {
      if (name !== 'billing_forecast' && name !== 'retainer_due_periods') writes.push({ what: name, body: input });
      await wait(name === 'save_project_billing_plan' ? 300 : 60);
      if (name === 'billing_forecast') return { data: forecast(input as never), error: null };
      if (name === 'retainer_due_periods') return { data: has('history') ? [{ retainer_id: 'fee', period_start: '2026-11-01', period_end: '2026-11-30', amount: 2000, prorated: false, skipped: false }] : [], error: null };
      if (name === 'save_project_billing_plan') {
        if (refused('plan')) return { data: null, error: { message: 'Not allowed to change billing on this project' } };
        plan = { ...plan, ...input.p_plan as object };
        return { data: plan, error: null };
      }
      if (name === 'save_project_retainer') {
        const id = input.p_retainer_id as string | null;
        fees = id ? fees.map((fee) => (fee.id === id ? { ...fee, ...input.p_retainer as object } : fee))
          : [...fees, { id: 'new', status: 'active', currency: 'USD', ...input.p_retainer as object } as ProjectRetainer];
        return { data: fees[0], error: null };
      }
      throw new Error('Unexpected call ' + name);
    };
    const query = { single: () => query, then: (resolve: (value: unknown) => unknown, reject: (reason: unknown) => unknown) => run().then(resolve, reject) };
    return query;
  },
});
export const useAppTimeZone = () => 'America/Phoenix';
export const useRouter = () => ({ push() {}, replace() {}, prefetch() {}, refresh() {} });
export const useSearchParams = () => params;
export const usePathname = () => location.pathname;
export const useParams = () => ({ id: 'sample' });
