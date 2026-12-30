/** Browser-only stand-ins for the project page and an agent's page, over the demo's own data. Never imported by the app. */
import { useSyncExternalStore } from 'react';
import { MODULE_IDS } from '@/lib/modules/registry';
import { DEMO_ADMIN_TEAM_MEMBER_ID, demoProjects, demoProjectSections, demoTasks as savedTasks, demoTeam } from '@/lib/demo-data';
import { DEMO_IDS } from '@/lib/demo-project-agents';
import type { Project, Task } from '@/lib/types';

const query = () => new URLSearchParams(location.search);
const rights = query().get('keys') === 'shared' ? ['projects.read', 'credentials.reveal_shared'] : query().has('viewer') ? ['projects.read', 'communications.read', 'time.manage_own', 'files.read'] : ['*'];
const access = {
  member_id: DEMO_ADMIN_TEAM_MEMBER_ID, role: query().has('viewer') ? 'member' : 'owner', status: 'active', project_ids: demoProjects.map((p) => p.id),
  app_permissions: rights, api_permissions: rights, modules: MODULE_IDS.filter((id) => id !== 'agents' || !query().has('agents-off')),
};

// ?repeats: sections made from one template, so their steps share a name; one with a very long name, one step in no section, one under another task.
const section = (id: string, name: string) => ({ ...demoProjectSections[0], id, project_id: DEMO_IDS.BLOOMWELL, name });
if (query().has('repeats')) demoProjectSections.push(section('north', 'North clinic'), section('south', 'South clinic'), section('long', 'Riverside rehabilitation and long-term physiotherapy clinic with Donaudampfschifffahrtsgesellschaftskapitaensmuetze ward'));
const step = (id: string, more: Partial<Task>) => ({
  ...savedTasks[0], id, title: 'Collect the opening hours', project_id: DEMO_IDS.BLOOMWELL, parent_task_id: null, initiative_id: null, assignee_ids: [], blocked_by_ids: [], reviewer_id: null, ...more,
}) as Task;
const demoTasks = !query().has('repeats') ? savedTasks : [
  ...['north', 'south', 'long'].flatMap((initiative_id, i) => [
    step(`${initiative_id}-late`, { initiative_id, status: 'todo', due_date: `2026-12-0${i + 1}` }),
    step(`${initiative_id}-now`, { initiative_id, status: 'in_progress', title: 'Write the welcome page', due_date: `2027-01-0${i + 1}` }),
  ]),
  step('plain-late', { status: 'todo', due_date: '2026-12-04' }),
  step('plain-now', { status: 'in_progress', title: 'Write the welcome page', due_date: '2027-01-04' }),
  step('under-late', { status: 'todo', due_date: '2026-12-05', initiative_id: 'north', parent_task_id: 'north-now' }),
];

const agents = demoTeam.filter((member) => member.role === 'agent').map((member) => member.id);
/** Every project write, in order, for the scenario to read. */
export const writes: unknown[] = [];
Object.assign(window, { writes });
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => { listeners.add(listener); return () => listeners.delete(listener); };
const changed = () => listeners.forEach((listener) => listener());

export const defaultFilters = { status: [], priority: [], assigneeIds: [], tags: [], search: '' };
let projects = demoProjects.map((project) => ({
  ...project, autonomous_enabled: true, repo_path: 'bloomwell/app', integration_branch: 'dev', production_branch: query().has('one-branch') ? 'dev' : 'main',
  suggestion_queue_cap: 10, suggestions_per_cycle: 3, audit_interval_hours: 4,
  // The demo keeps agents' access apart; without them here, a project without agents is just its people.
  member_ids: project.member_ids.filter((id) => !agents.includes(id)),
})) as Project[];
// Keys: a few saved ones over an in-memory server (?keys), none (?keys=none), or read by someone they are shared with (?keys=shared).
const people = demoTeam.filter((member) => member.role !== 'agent' && member.role !== 'owner' && member.id !== DEMO_ADMIN_TEAM_MEMBER_ID
  && demoProjects.find((project) => project.id === DEMO_IDS.BLOOMWELL)?.member_ids.includes(member.id));
const key = (id: string, label: string, category: string, updated_at: string, more = {}) => ({
  id, project_id: DEMO_IDS.BLOOMWELL, label, category, submitted_by_client: false, submitted_by_name: '', created_by: DEMO_ADMIN_TEAM_MEMBER_ID,
  created_at: updated_at, updated_at, shared_member_ids: [] as string[], ...more,
});
let keys = query().get('keys') === 'none' ? [] : [
  key('k1', 'Website admin', 'login', '2026-12-25T15:30:00Z', { shared_member_ids: people.slice(0, 2).map((member) => member.id) }),
  key('k2', 'Stripe live key', 'api_key', '2026-12-24T18:00:00Z'),
  key('k3', 'Domain registrar', 'login', '2026-12-20T18:00:00Z', { submitted_by_client: true, submitted_by_name: 'Maya Chen', created_by: null }),
  key('k4', 'Web server', 'ssh_key', '2026-11-02T18:00:00Z'),
  key('k5', 'Company card for the photo shoot in Portland with a long name', 'credit_card', '2026-10-12T18:00:00Z'),
  key('k6', 'Old mailbox', 'email', '2025-03-12T18:00:00Z'),
];
const secrets: Record<string, Record<string, string>> = {
  k1: { username: 'admin@bloomwell.example', password: 'fixture-only', url: 'https://bloomwell.example/admin', notes: 'Ask Maya for the code.' },
  k4: { host: 'web.bloomwell.example', username: 'deploy', private_key: '-----BEGIN FIXTURE-----\nnot a real key\n-----END FIXTURE-----' },
  k6: {},
};
let failReveal = query().has('locked');
const keyed = (next: typeof keys) => { keys = next; store = makeStore(); changed(); };
const makeStore = () => new Proxy({
  projects, visibleProjects: projects, homeOnly: null, team: demoTeam, tasks: demoTasks, loading: false, loadErrors: [] as string[],
  taskSuggestions: [{ id: 's', project_id: DEMO_IDS.BLOOMWELL, status: 'pending', metadata: { question_id: 'slow-screens' }, created_at: '2026-12-24T10:00:00Z' }],
  agentActivity: [{ id: 'a', project_id: DEMO_IDS.BLOOMWELL, activity_type: 'research_started', title: 'Audit started', created_at: '2026-12-25T15:30:00Z' }],
  getProject: (id: string) => projects.find((project) => project.id === id),
  getTeamMember: (id: string) => demoTeam.find((member) => member.id === id),
  getTasksByProject: (id: string) => demoTasks.filter((task) => task.project_id === id),
  getCredentialsByProject: () => keys,
  revealCredential: async (id: string) => { if (failReveal) { failReveal = false; return null; } return secrets[id] ?? { api_key: 'fixture-only' }; },
  addCredential: async (_project: string, data: { label: string; category: string; fields: Record<string, string> }) => {
    writes.push({ add: data });
    const made = key('new-key', data.label, data.category, new Date().toISOString());
    secrets[made.id] = data.fields;
    keyed([made, ...keys]);
    return made;
  },
  updateCredential: async (id: string, patch: { fields?: Record<string, string> }) => {
    writes.push({ update: patch });
    secrets[id] = { ...secrets[id], ...patch.fields };
    keyed(keys.map((k) => (k.id === id ? { ...k, ...patch } : k)));
    return true;
  },
  shareCredential: async (id: string, members: string[]) => {
    writes.push({ share: members });
    keyed(keys.map((k) => (k.id === id ? { ...k, shared_member_ids: members } : k)));
    return true;
  },
  deleteCredential: async (id: string) => { writes.push({ trash: id }); keyed(keys.filter((k) => k.id !== id)); return true; },
  filters: defaultFilters, setFilters() {}, taskUnread: () => null,
  updateProject: async (id: string, patch: Partial<Project>) => {
    writes.push(patch);
    projects = projects.map((project) => (project.id === id ? { ...project, ...patch } : project));
    store = makeStore();
    changed();
    return true;
  },
} as Record<string, unknown>, {
  // Lists the scenarios do not look at are empty; single records are missing.
  get: (target, key: string) => (key in target ? target[key]
    : /^get(Portal(Settings)|Primary|Contact$|Lead$)/.test(key) ? () => undefined
      : /^get/.test(key) ? () => [] : /^(add|update|delete|refresh|restore|start|stop|pause|resume)/.test(key) ? async () => true : []),
});
let store = makeStore();
export const useApp = () => useSyncExternalStore(subscribe, () => store);
export const useAuth = () => ({ user: { id: 'u' }, teamMemberId: DEMO_ADMIN_TEAM_MEMBER_ID, access, loading: false });
export const useDemo = () => ({ isDemoMode: !query().has('keys') });
// The demo has no answer for an install's own reads; everything else here must never reach a database.
export const createClient = () => ({
  from(table: string) {
    if (table !== 'project_context') throw new Error('Unexpected table ' + table);
    const rows = [{ content: 'AUDIT_QUESTIONS: slow-screens, missing-tests, unclear-errors, sign-in-gaps, unused-features. Broad first look.', created_at: '2026-12-20T10:00:00Z' }];
    const result = { select: () => result, eq: () => result, order: () => result,
      then: (done: (value: unknown) => unknown) => Promise.resolve(query().has('failed') ? { data: null, error: new Error('Unavailable') } : { data: rows, error: null }).then(done) };
    return result;
  },
});
export const useAppTimeZone = () => 'America/Phoenix';

const push = history.pushState.bind(history);
history.pushState = (...args) => { push(...args); changed(); };
window.addEventListener('popstate', changed);
let last = { search: location.search, params: query() };
const current = () => (last.search === location.search ? last : (last = { search: location.search, params: query() })).params;
export const useSearchParams = () => useSyncExternalStore(subscribe, current);
export const usePathname = () => location.pathname;
export const useParams = () => ({ id: location.pathname.split('/').at(-1) });
export const useRouter = () => ({ push() {}, replace() {}, prefetch() {}, refresh() {} });
export const redirect = () => {};
export const notFound = () => {};
