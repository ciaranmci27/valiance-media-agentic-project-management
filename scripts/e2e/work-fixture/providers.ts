import { useState } from 'react';
import { toLocalDateString } from '@/lib/date-utils';
import { useApp as shell } from '../assistant-fixture/providers';

const tasks = ['in_review', 'in_progress', 'todo', 'todo'].map((status, index) => ({
  id: String(index), title: 'Task ' + index, project_id: 'sample', assignee_ids: ['owner'],
  priority: 'medium', status, updated_at: '2026-01-01T00:00:00Z',
}));
const busy = location.search.includes('busy');
const due = toLocalDateString();
const store = {
  ...shell(), loadErrors: location.search.includes('offline') ? ['leads', 'projects'] : [],
  tasks: busy ? Array.from({ length: 31 }, (_, i) => ({ ...tasks[2], id: String(i), title: `Due ${i}`, due_date: due })) : tasks,
  visibleProjects: [], taskSuggestions: [], timeEntries: [],
  contacts: [], contactEmails: [], leads: [], leadFields: [],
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
export const createClient = () => location.pathname === '/access' ? {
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
  return { ...store, filters, setFilters };
};
export const useNeedsYou = () => ({
  items: [], count: 0, review: [{ kind: 'review', task: tasks[0] }],
  agents: { suggestions: 0, blocked: [], inReview: [] },
  dueReminders: [], laterReminders: [], doneReminders: [], failed: false, loading: false,
});
