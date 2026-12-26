import { useState } from 'react';
import { toLocalDateString } from '@/lib/date-utils';
import { fixtureShell as shell } from '../assistant-fixture/providers';

const tasks = ['in_review', 'in_progress', 'todo', 'todo'].map((status, index) => ({
  id: String(index), title: 'Task ' + index, project_id: 'sample', assignee_ids: ['owner'],
  priority: 'medium', status, updated_at: '2026-01-01T00:00:00Z',
}));
const busy = location.search.includes('busy');
const due = toLocalDateString();
const params = new URLSearchParams(location.search);
const sampleInvoices = params.has('empty') ? [] : [{
  id: 'first', invoice_number: 'INV-101', project_id: 'sample', status: 'sent', currency: 'USD',
  date: '2026-01-01', issue_date: '2026-01-01', due_date: '2099-02-01', amount: 50, payments: [],
  invoice_type: 'fixed', line_items: [{ id: 'line', position: 0, item_type: 'fixed', description: 'Office supplies', amount: 50,
    service_start_date: null, service_end_date: null, recurrence_frequency: null }],
}];
const fixtureProject = { id: 'sample', name: 'Testing', color: '#4f827b', hourly_tracking: false, member_ids: ['owner'] };
const invoiceState = {
  reminders: [],
  getProject: () => fixtureProject,
  getTimeEntriesByProject: () => [],
  getInvoicesByProject: () => sampleInvoices,
  projectInvoices: sampleInvoices, projects: [fixtureProject], projectContacts: [],
};
const invoiceClient = {
  from(table: string) {
    if (!['project_retainers', 'project_billing_plans', 'project_billing_runs', 'activities'].includes(table)) throw Error('Unexpected table ' + table);
    performance.mark('read-' + table);
    return { select() { return this; }, eq() { return this; }, is() { return this; },
      order() {
        if (table !== 'project_retainers') return this;
        return params.has('failed-retainers') && !performance.getEntriesByName('recover').length
          ? { error: new Error('Unavailable') } : { data: [] };
      },
      limit: async () => ({ data: [] }), maybeSingle: async () => ({ data: null }) };
  },
  async rpc(name: string, range: { p_until: string }) {
    if (name === 'retainer_due_periods') return { data: [] };
    if (name !== 'billing_forecast') throw Error('Unexpected query');
    if (Date.parse(range.p_until) > Date.now() + 100 * 86400000) {
      performance.mark('modal-forecast');
      return params.has('failed-modal') && !performance.getEntriesByName('recover').length
        ? { error: new Error('Unavailable') } : { data: [] };
    }
    performance.mark('panel-forecast');
    const attempt = performance.getEntriesByName('panel-forecast').length;
    if ((params.has('failed-forecast') && attempt === 1) || (params.has('stale-forecast') && attempt === 2)) {
      return { error: new Error('Unavailable') };
    }
    return { data: params.has('stale-forecast') && attempt === 1 ? [{
      date: range.p_until, status: 'upcoming', exact: 321, estimated: 0,
      currency: 'USD', lines: [{ label: 'Service plan', amount: 321 }],
    }] : [] };
  },
};

const store = {
  ...shell(), loadErrors: location.search.includes('offline') ? ['leads', 'projects'] : [],
  tasks: busy ? Array.from({ length: 31 }, (_, i) => ({ ...tasks[2], id: String(i), title: `Due ${i}`, due_date: due })) : tasks,
  visibleProjects: [], taskSuggestions: [], timeEntries: [],
  contacts: [], contactEmails: [], leadFields: [],
  leads: params.has('with-leads') ? [{
    id: 'sample', name: 'Taylor', company: 'Workshop', email: 'taylor@example.test',
    status: 'new', source: 'referral', updated_at: '2026-02-12T00:00:00Z',
  }] : [],
  getContact: () => null, getLead: () => null,
  getProject: () => null, getCredentialsByProject: () => [], getPrimaryClient: () => null,
  invoicesLoading: location.search.includes('pending'),
  activities: busy ? Array.from({ length: 15 }, (_, i) => ({
    id: String(i), description: 'Updated item ' + i, user_id: 'owner', created_at: new Date().toISOString(),
  })) : [],
  projectInvoices: [], employeeEarnings: [],
  getTeamMember: (id: string) => shell().team.find(member => member.id === id),
  getTasksByProject: (id: string) => tasks.filter(task => task.project_id === id),
  loading: false, getSubtasks: () => [], taskUnread: () => null,
};
export const defaultFilters = store.filters;
const user = { id: 'fixture-user' };
// The contact dialog constructs its client on mount. This fixture never permits database work.
export const createClient = () => location.pathname === '/invoices' ? invoiceClient : location.pathname === '/access' ? {
  auth: {
    getUser: async () => {
      await new Promise(resolve => window.addEventListener('confirm-user', resolve, { once: true }));
      return { data: { user } };
    },
    onAuthStateChange(callback: (event: string, session: { user: typeof user }) => void) {
      const signIn = () => callback('SIGNED_IN', { user });
      window.addEventListener('sign-in', signIn);
      return { data: { subscription: { unsubscribe() { window.removeEventListener('sign-in', signIn); } } } };
    },
  },
  channel: () => ({ on: (_event: string, _filter: unknown, refresh: () => void) => ({
    subscribe() {
      window.addEventListener('module-change', refresh);
      return () => window.removeEventListener('module-change', refresh);
    },
  }) }),
  removeChannel: (unsubscribe: () => void) => unsubscribe(),
} : location.pathname === '/finances/billing' ? {
  async rpc(name: string, range: { p_from: string; p_until: string }) {
    if (name !== 'billing_forecast') throw new Error('Unexpected query');
    performance.mark('forecast');
    const days = (+new Date(range.p_until) - +new Date(range.p_from)) / 86400000;
    if (days > 300 && performance.getEntriesByName('forecast').length === 3) return { error: new Error('Try again') };
    if (days > 120 && days < 300) await new Promise(resolve => window.addEventListener('calendar-release', resolve, { once: true }));
    const names = days > 300 ? ['Summit'] : days > 120 ? ['Harbor'] : ['Orchard', 'Hill', 'Pond'];
    return { data: names.map(project => {
      const paused = project === 'Pond' || project === 'Harbor';
      const exact = paused ? 0 : project === 'Hill' ? 200.25 : 100.5;
      const estimated = paused ? 900 : project === 'Hill' ? 50 : 0;
      return {
        project_id: project, project_name: project, date: range.p_from, status: paused ? 'paused' : 'upcoming',
        currency: project === 'Hill' ? 'EUR' : 'USD', exact, estimated,
        sources: paused ? 'hours' : estimated ? 'retainer,hours' : 'retainer',
        lines: [
          ...(exact ? [{ kind: 'retainer', label: 'Monthly service', amount: exact, estimated: false }] : []),
          ...(estimated ? [{ kind: 'hours', label: 'Hours so far', amount: estimated, estimated: true }] : []),
        ],
      };
    }) };
  },
} : new Proxy({}, { get() { throw new Error('Unexpected database access'); } });
export const useApp = () => {
  const [filters, setFilters] = useState(defaultFilters);
  const [loadErrors, setErrors] = useState(() => location.search.includes('read-error')
    ? [location.pathname.split('/')[1]] : store.loadErrors);
  const refreshData = async (keys: string[]) => {
    performance.mark('retry-' + keys.join(','));
    await new Promise<void>(resolve => window.addEventListener('retry-done', () => resolve(), { once: true }));
    setErrors(errors => errors.filter(key => !keys.includes(key)));
  };
  return { ...store, ...(location.pathname === '/invoices' ? invoiceState : {}), filters, setFilters, loadErrors, refreshData };
};
export const useNeedsYou = () => ({
  items: [], count: 0, review: [{ kind: 'review', task: tasks[0] }],
  agents: { suggestions: 0, blocked: [], inReview: [] },
  dueReminders: [], laterReminders: [], doneReminders: [], failed: false, loading: false,
});
