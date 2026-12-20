/** Browser-only substitutes for the surrounding shell. Never imported by the app. */
import { useSyncExternalStore, type ComponentProps } from 'react';
import { DEMO_ATLAS, DEMO_SCOUT } from '@/lib/demo-agents-home';
import { DEFAULT_BRAND } from '@/lib/brand';
import { MODULE_IDS } from '@/lib/modules/registry';
const url = new URL(location.href);
const guest = url.searchParams.has('guest-assistant');
const member = url.searchParams.has('member') || url.searchParams.get('tab') === 'assistant';
const modules = MODULE_IDS.filter(id => id !== 'inbox' || url.searchParams.has('mail'));
const teamMemberId = guest ? 'guest' : member ? 'member' : 'owner';
const rights = guest ? ['projects.read'] : member ? ['projects.read', 'inbound_email.personal'] : ['*'];
const access = { member_id: teamMemberId, role: teamMemberId, status: 'active', modules, app_permissions: rights, api_permissions: rights };
export const useAuth = () => ({ user: { id: 'fixture-' + teamMemberId }, teamMemberId, access, refreshAccess: async () => {} });
export const useDemo = () => ({ isDemoMode: url.searchParams.has('demo') });
const store = {
  rotateApiKey: async () => ({ secret: 'example-only' }),
  team: [{ id: 'owner', name: 'Casey', role: 'owner', status: 'active' }],
  apiKeys: member || !url.searchParams.has('directory') ? [] : [{ name: 'Test server', team_member_id: 'owner', scopes: ['agents.host'], last_used_at: new Date().toISOString() }],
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
  team: [...store.team,
    { id: DEMO_ATLAS, name: 'Atlas', role: 'agent', status: 'active' },
    { id: DEMO_SCOUT, name: 'Scout', role: 'agent', status: 'active' },
  ],
};
export const useApp = () => url.searchParams.has('edit') ? editStore
  : url.searchParams.has('with-runs') ? analyticsStore : store;
export const useBrand = () => DEFAULT_BRAND;
export const useAppTimeZone = () => 'America/Phoenix';
export const useRouter = () => ({
  replace: (s: string) => location.replace(s), push: (s: string) => location.assign(s),
  prefetch: (s: string) => window.dispatchEvent(new CustomEvent('route-prefetch', { detail: s })),
});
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
  return { slug: parts.at(-1) };
}
export function notFound(): never { throw new Error('Unexpected missing guide'); }
export default function Link({ href, children, className, onFocus, 'aria-label': label }: ComponentProps<'a'>) {
  return <a href={href} className={className} aria-label={label} onFocus={onFocus}>{children}</a>;
}
