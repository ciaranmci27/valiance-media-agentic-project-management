/** Browser-only substitutes for the surrounding shell. Never imported by the app. */
import { createContext, useContext, useSyncExternalStore, type ComponentProps } from 'react';
import { DEMO_ATLAS, DEMO_SCOUT } from '@/lib/demo-agents-home';
import { DEFAULT_BRAND } from '@/lib/brand';
import { MODULE_IDS } from '@/lib/modules/registry';
const url = new URL(location.href);
const guest = url.searchParams.has('guest-assistant');
const member = url.searchParams.has('member') || (url.searchParams.get('tab') === 'assistant' && !url.searchParams.has('manager'));
const modules = MODULE_IDS.filter(id => (id !== 'inbox' || url.searchParams.has('mail'))
  && (id !== 'agents' || (url.pathname !== '/invoices' && !url.searchParams.has('no-agents'))));
const teamMemberId = guest ? 'guest' : member ? 'member' : 'owner';
const rights = guest ? ['projects.read'] : member ? ['projects.read', 'inbound_email.personal'] : ['*'];
if (member && url.searchParams.has('assign')) rights.push('project_members.manage');
if (member && url.pathname === '/invoices') {
  if (url.searchParams.has('read')) rights.push('invoices.read');
  if (url.searchParams.has('manage')) rights.push('invoices.manage');
  if (url.searchParams.has('record')) rights.push('invoices.record_payments');
}
const access = { member_id: teamMemberId, project_ids: ['sample'], role: teamMemberId, status: 'active', modules, app_permissions: rights, api_permissions: rights };
export const useAuth = () => ({ user: { id: 'fixture-' + teamMemberId }, teamMemberId, access, refreshAccess: async () => {} });
export const useDemo = () => ({ isDemoMode: url.searchParams.has('demo') });
const store = {
  rotateApiKey: async () => ({ secret: 'example-only' }),
  team: [{ id: 'owner', name: 'Casey', role: 'owner', status: 'active', ...(url.pathname === '/setup/assistant' ? { email: 'casey@example.test' } : {}) }],
  apiKeys: member || !url.searchParams.has('directory') ? [] : [
    ...url.searchParams.has('manager') ? [{ id: 'mine', name: 'My automation', key_prefix: 'example_personal', created_by: 'owner',
      created_at: '2026-01-01T00:00:00Z', team_member_id: 'owner', scopes: ['projects.read'] }] : [],
    ...url.searchParams.has('many-keys') ? Array.from({ length: 15 }, (_, i) => ({
      id: 'personal-' + i, name: 'Automation ' + (i + 2), key_prefix: 'example_' + i, created_by: 'owner',
      team_member_id: 'owner', scopes: ['projects.read'], created_at: '2026-01-01T12:00:00Z',
    })) : [],
    { id: 'fixture-key', name: 'Test server', key_prefix: 'example', created_by: 'owner', created_at: '2026-01-01T00:00:00Z', team_member_id: 'owner', scopes: ['agents.host'], last_used_at: new Date().toISOString() }],
  projects: [], visibleProjects: [], tasks: [], agentActivity: [], businessSettings: {}, loadErrors: [],
  projectGoals: [], taskSuggestions: [], timeEntries: [], allTasks: [],
  filters: { status: [], priority: [], assigneeIds: [], tags: [], search: '' },
};
const editStore = {
  ...store,
  team: [...store.team, { id: 'dev', name: 'Builder', title: 'Developer', role: 'agent', status: 'active' }],
  projects: [{ id: 'site', name: 'Site' }, { id: 'web', name: 'Web' }],
  get taskSuggestions() { return JSON.parse(localStorage.getItem('fixture-edits') ?? '[]'); },
  updateSuggestion: async (_id: string, updates: object) => {
    const response = await fetch('/api/workspace/fixture-edit', {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(updates),
    });
    if (!response.ok) return false;
    localStorage.setItem('fixture-edits', JSON.stringify([await response.json()]));
    return true;
  },
};
const analyticsStore = {
  ...store,
  agentActivity: url.searchParams.has('usage-only') ? [{
    id: 'usage-1', agent_id: 'a1a1a1a1-0088-4000-8000-000000000088', activity_type: 'usage.recorded',
    created_at: new Date(Date.now() - 86_400_000).toISOString(), metadata: { input_tokens: 11, output_tokens: 4 },
  }] : [],
  team: [...store.team,
    { id: 'a1a1a1a1-0088-4000-8000-000000000088', name: 'Sky', role: 'agent', status: 'active' },
    { id: DEMO_ATLAS, name: 'Atlas P.', role: 'agent', status: 'active', delegate_of: 'owner' },
    { id: 'a1a1a1a1-0099-4000-8000-000000000099', name: 'Atlas', role: 'agent', status: 'suspended' },
    { id: DEMO_SCOUT, name: 'Scout', role: 'agent', status: 'active' },
  ],
};
// The account and invoice editors use the store. Expose their patches to
// the isolated request interceptor without loading the production store.
const settingStore = {
  ...store,
  businessSettings: { id: 'workspace', business_name: 'Studio', business_email: 'pay@example.test', payment_terms: 'Net 10' },
  updateBusinessSettings: async (patch: object) => {
    const response = await fetch('/api/workspace/fixture-invoice', { method: 'PATCH', body: JSON.stringify(patch) });
    if (response.ok) Object.assign(settingStore.businessSettings, patch);
    return response.ok;
  },
  updateTeamMember: async (id: string, patch: object) => {
    const response = await fetch('/api/workspace/fixture-profile', { method: 'PATCH', body: JSON.stringify({ id, ...patch }) });
    if (response.ok) Object.assign(settingStore.team[0], patch);
    return response.ok;
  },
};
export const defaultFilters = store.filters;
export const ProjectTasksContext = createContext<Record<string, unknown> | null>(null);
export const fixtureShell = () => url.searchParams.has('autosave') ? settingStore
  : url.searchParams.has('edit') ? editStore
  : url.searchParams.has('with-runs') ? analyticsStore : store;
export const useApp = () => useContext(ProjectTasksContext) ?? fixtureShell();
export const useBrand = () => DEFAULT_BRAND;
export const useAppTimeZone = () => 'America/Phoenix';
const router = {
  refresh: () => {},
  replace: (s: string) => url.pathname === '/project-tasks' && s.startsWith('/tasks/')
    ? window.dispatchEvent(new CustomEvent('fixture-replace-task', { detail: s }))
    : location.replace(url.searchParams.has('manager') && s.startsWith('/ai?')
    ? s.replace('/ai?', '/ai?directory&manager&mail&') : s), push: (s: string) => location.assign(s),
  prefetch: (s: string) => window.dispatchEvent(new CustomEvent('route-prefetch', { detail: s })),
};
export const useRouter = () => router;
// Next publishes native history changes to useSearchParams without a reload.
const replace = history.replaceState.bind(history);
history.replaceState = (...args) => {
  replace(...args);
  window.dispatchEvent(new Event('fixture-nav'));
};
const push = history.pushState.bind(history);
history.pushState = (...args) => {
  push(...args);
  window.dispatchEvent(new Event('fixture-nav'));
};
function subscribe(listener: () => void) {
  window.addEventListener('fixture-nav', listener);
  window.addEventListener('popstate', listener);
  return () => {
    window.removeEventListener('fixture-nav', listener);
    window.removeEventListener('popstate', listener);
  };
}
export const useSearchParams = () => new URLSearchParams(useSyncExternalStore(subscribe, () => location.search));
export const usePathname = () => location.pathname;
export function useParams() {
  const parts = location.pathname.split('/');
  if (parts[1] === 'portal') return { token: parts[2], fileId: parts[4] };
  return { slug: parts.at(-1), id: parts.at(-1) };
}
export function notFound(): never { throw new Error('Unexpected missing guide'); }
export default function Link({ href, children, className, onFocus, 'aria-label': label }: ComponentProps<'a'>) {
  return <a href={href} className={className} aria-label={label} onFocus={onFocus}>{children}</a>;
}
