/** The project fixture's stand-ins, with the template page's own server (scripts/e2e/template-editor.ts) in place of the demo. ?reader opens it as someone who may use templates and not change them. */
import { useMemo } from 'react';
import { DEMO_ADMIN_TEAM_MEMBER_ID } from '@/lib/demo-data';
import { MODULE_IDS } from '@/lib/modules/registry';

import { useApp as useProjectApp, writes } from '../project-fixture/providers';

export * from '../project-fixture/providers';
const runTaskTemplate = async (id: string) => { writes.push({ ran: id }); return { run: {}, tasks: [{}], notes: [], initiative: null }; };
export const useApp = () => {
  const app = useProjectApp();
  return useMemo(() => new Proxy(app, { get: (target, key) => (key === 'runTaskTemplate' ? runTaskTemplate : Reflect.get(target, key)) }), [app]);
};

const rights = new URLSearchParams(location.search).has('reader') ? ['tasks.create', 'tasks.read', 'projects.read'] : ['*'];
const access = {
  member_id: DEMO_ADMIN_TEAM_MEMBER_ID, role: rights[0] === '*' ? 'owner' : 'member', status: 'active', project_ids: [], app_permissions: rights, api_permissions: rights, modules: MODULE_IDS,
};
export const useAuth = () => ({ user: { id: 'u' }, teamMemberId: DEMO_ADMIN_TEAM_MEMBER_ID, access, loading: false });
export const useDemo = () => ({ isDemoMode: false });
export const createClient = () => { throw new Error('The template page reads through the app’s routes'); };
const go = (url: string) => { (window as unknown as { went: string[] }).went.push(url); };
Object.assign(window, { went: [] });
export const useRouter = () => ({ push: go, replace: go, prefetch() {}, refresh() {} });
