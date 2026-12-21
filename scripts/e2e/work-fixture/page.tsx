import InvoicesPanel from '@/components/projects/InvoicesPanel';
import { ProjectOverview } from '@/components/projects/ProjectOverview';
import { projectOverviewReads, useProjectReadAccess } from '@/lib/reads';
import { refreshBilling } from '@/lib/reads';
import { ProjectAgentsTab } from '@/components/agent/ProjectAgentsTab';
import { QuickSearch } from '@/components/layout/QuickSearch';
import { EmployeeEarningsDashboard } from '@/components/finances/EmployeeEarningsDashboard';
import { useState, useSyncExternalStore } from 'react';
import { useSearchParams } from 'next/navigation';
import { useTaskDrafts } from '@/components/tasks/useCommentDraft';
import { useDiscardGuard } from '@/components/ui/useDiscardGuard';
import PortalFilePage from '@/app/portal/[token]/page/[fileId]/page';
import { usePortalData } from '@/components/portal/usePortalData';
import { createRoot } from 'react-dom/client';
import Notifications from '@/app/(protected)/notifications/page';
import { NotificationPreferencesSection } from '@/components/settings/NotificationPreferencesSection';
import Finances from '@/app/(protected)/finances/page';
import BillingCalendar from '@/app/(protected)/finances/billing/page';
import { CredentialsPanel } from '@/components/projects/CredentialsPanel';
import { ProjectSettings } from '@/components/projects/ProjectForm';
import type { Project } from '@/lib/types';
import Inbox from '@/app/(protected)/inbox/page';
import MyTasks from '@/app/(protected)/my-tasks/page';
import Projects from '@/app/(protected)/projects/page';
import ContactDetail from '@/app/(protected)/contacts/[id]/page';
import LeadDetail from '@/app/(protected)/leads/[id]/page';
import Contacts from '@/app/(protected)/contacts/page';
import Leads from '@/app/(protected)/leads/page';
import Team from '@/app/(protected)/team/page';
import Groups from '@/app/(protected)/team/groups/page';
import Dashboard from '@/app/(protected)/dashboard/page';
import { Header, HeaderBack } from '@/components/layout/Header';
import { Button } from '@/components/ui/Button';
import { AuthProvider, useAuth } from '../../../src/lib/auth-context';
import { isModuleEnabled } from '@/lib/access-control';
import { agentDetailRead } from '@/lib/reads';
import { useRead } from '@/lib/query-cache';

if (location.pathname === '/invoices') window.addEventListener('forecast-changed', refreshBilling);

// Exercise the real focus refresh and read subscription independently of navigation.
function AccessProbe() {
  const { access, loading } = useAuth();
  const enabled = !!access && isModuleEnabled(access, 'agents');
  const { data } = useRead(enabled ? agentDetailRead('sample') : null);
  if (loading) return <p>Checking access</p>;
  if (!access) return <p>Signed out of workspace</p>;
  if (!enabled) return <p>Agents disabled</p>;
  return <p>{!data ? 'Checking profile' : data.can_manage ? 'Manage agent' : 'View agent'}</p>;
}

const detail = <Header back={location.pathname === '/header-back' && (
  <nav className="lg:hidden"><HeaderBack href="/settings">Settings</HeaderBack></nav>
)} wrapTitle title="Lead details" subtitle="Review the contact and next steps for this lead."
  primaryAction={<Button>Convert</Button>} actions={<Button variant="secondary">Edit</Button>} />;
function watchWidth(listener: () => void) {
  window.addEventListener('resize', listener);
  return () => window.removeEventListener('resize', listener);
}

// Keep the same task hooks mounted as the shell while switching editor mounts.
function DraftProbe() {
  const task = useSearchParams().get('task');
  const dock = useSyncExternalStore(watchWidth, () => innerWidth >= 1280);
  const { reply, discardAll } = useTaskDrafts(task ?? undefined, 'owner');
  const { dialog, requestClose } = useDiscardGuard(reply.dirty, () => history.back(), undefined, { onDiscard: discardAll });
  if (!task) return <button onClick={() => history.pushState(null, '', '?task=one')}>Open task</button>;
  return (
    <div key={dock ? 'dock' : 'overlay'}>
      <textarea aria-label="Reply" value={reply.text} onChange={event => reply.change(event.target.value)} />
      <button onClick={requestClose}>Close task</button>
      {dialog}
    </div>
  );
}

function EarningsProbe() {
  const [refresh, setRefresh] = useState(false);
  const data = { entries: [], rates: [], adjustments: [], payouts: [], allocations: [] };
  return (
    <>
      <button onClick={() => setRefresh(value => !value)}>Refresh payroll</button>
      <EmployeeEarningsDashboard data={refresh ? null : data} projects={[]} fallback={<p>Loading payroll</p>} />
    </>
  );
}

function PortalProbe() {
  const portal = usePortalData('demo-portal');
  if (portal.loading) return <p>Loading portal</p>;
  if (portal.retry) return <button onClick={portal.retry}>Reload portal</button>;
  if (portal.pinRequired) return (
    <button disabled={portal.pinSubmitting} onClick={() => portal.submitPin('test-only')}>
      {portal.pinError ? 'Try again' : 'Check access'}
    </button>
  );
  return <p>{portal.data && portal.accessPin === 'test-only' ? 'Portal loaded' : 'Unavailable'}</p>;
}

function OverviewProbe() {
  const access = useProjectReadAccess();
  const reads = projectOverviewReads('sample', access);
  return <div data-forecast-warm={reads.some(read => read.key.startsWith('project-forecast:'))}>
    <ProjectOverview projectId="sample" onOpenTask={() => {}} onOpenTab={() => {}} onOpenContacts={() => {}} onEditProject={() => {}}
      can={{ manageProject: false, time: false, inbox: false, invoices: true, forecast: access.invoices, contacts: false, portal: false }} />
  </div>;
}

const pages: Record<string, React.ReactNode> = {
  '/invoices': location.search.includes('overview') ? <OverviewProbe /> : <InvoicesPanel projectId="sample" projectColor="#4f827b" />,
  '/project-agents': <ProjectAgentsTab projectId="sample" />,
  '/search': <QuickSearch open onClose={() => {}} />,
  '/earnings': <EarningsProbe />,
  '/finances': <Finances />,
  '/finances/billing': <BillingCalendar />,
  '/credentials': <CredentialsPanel projectId="one" />,
  '/project-settings': <ProjectSettings project={{ id: 'one', name: 'Sample project', status: 'active', color: '#12918a', member_ids: ['owner'] } as Project} />,
  '/notifications': <Notifications />,
  '/preferences': <div className="p-4 lg:p-6"><NotificationPreferencesSection canManageAgents={false} canSetUpEmail={new URLSearchParams(location.search).has('owner')} /></div>,
  '/access': <AuthProvider><AccessProbe /></AuthProvider>,
  '/draft-probe': <DraftProbe />,
  '/portal-probe': <PortalProbe />,
  '/portal/demo-portal/page/sample': <PortalFilePage />,
  '/header-back': detail, '/header': detail, '/dashboard': <Dashboard />, '/inbox': <Inbox />, '/projects': <Projects />,
  '/contacts/missing': <ContactDetail />, '/leads/missing': <LeadDetail />,
  '/contacts': <Contacts />, '/leads': <Leads />, '/team': <Team />, '/team/groups': <Groups />,
};
createRoot(document.querySelector('main')!).render(pages[location.pathname] ?? <MyTasks />);
