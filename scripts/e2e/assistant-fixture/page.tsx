/** Exercise the actual assistant setup, owner setup, and personal controls in isolation.
 * The outer shell, navigation and synthetic API responses belong to the test. */
import { ProjectTasksFixture } from './project-tasks';
import { QuestionCard } from '@/components/questions/QuestionCard';
import { startOutbox } from '@/lib/action-outbox';
import { photoQuestion } from './photo';
import HireAgentPage from '@/app/(protected)/ai/agents/new/page';
import { ChatsPage } from '@/components/chat/ChatsPage';
import { PanelRoot } from '@/components/ui/panel-stack';
import { createPortal } from 'react-dom';
import { AiEntryReads } from '@/lib/ai-entry';
import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import ConnectSettingsPage from '@/app/(protected)/settings/(sections)/connect/page';
import YourInboxPage from '@/app/(protected)/settings/(sections)/email/inbox/page';
import { MyInboxSetup } from '@/components/settings/email/MyInboxSetup';
import { WelcomeWizard } from '@/components/welcome/WelcomeWizard';
import { SetupTab } from '@/components/ai/SetupTab';
import { AssistantSetup } from '@/components/setup/assistant/AssistantSetup';
import { AssistantAccessCard } from '@/components/ai/assistant/AssistantAccessCard';
import { AssistantInboxes } from '@/components/ai/assistant/AssistantInboxes';
import { AssistantRoutines } from '@/components/ai/assistant/AssistantRoutines';
import { DEMO_MY_ASSISTANT } from '@/lib/assistant-demo';
import { EMPTY_SETUP } from '@/lib/assistant-setup';
import { AgentProfilePanel } from '@/components/ai/AgentProfilePanel';
import { ProjectExperienceSection } from '@/components/settings/workspace/ProjectExperienceSection';
import { BrandSection } from '@/components/settings/workspace/BrandSection';
import { RegionSection } from '@/components/settings/workspace/RegionSection';
import { InvoiceDetailsSection } from '@/components/settings/billing/InvoiceDetailsSection';
import { ProfileSection } from '@/components/settings/ProfileSection';
import { DataRetentionSection } from '@/components/settings/security/DataRetentionSection';
import { AuditSettingsSection } from '@/components/settings/security/AuditSettingsSection';
import { KeyLifetimeSection } from '@/components/settings/KeyLifetimeSection';
import { UpdatesSection } from '@/components/settings/updates/UpdatesSection';
import AgentProfilePage from '@/app/(protected)/ai/agents/[id]/page';
import AgentLayout from '@/app/(protected)/ai/agents/layout';
import { AgentProfile } from '@/components/agent/profile/AgentProfile';
import { ActivityTimeline } from '@/components/agent/ActivityTimeline';
import { ServerPreparation } from '@/components/ai/assistant/ServerHandoff';
import { AiHomePage } from '@/components/ai/AiHomePage';
import { WorkspaceNotices } from '@/components/layout/WorkspaceNotices';
import GuideRoute from '@/app/(protected)/guides/[slug]/page';
import { invalidateAllReads, invalidateTables, readSettled, setReadData, warmRead } from '@/lib/query-cache';
import { NO_RUN_FILTERS } from '@/lib/agents-tab';
import { demoRunFeedPage, DEMO_ATLAS } from '@/lib/demo-agents-home';
import { demoAgentActivityFor } from '@/lib/demo-agent-profile';
import { agentActivityRead, agentRunFeedRead, aiBudgetUsageRead, aiBudgetsRead, aiServerRead, agentTreeRead, myAssistantRead } from '@/lib/reads';

const url = new URL(location.href);
const mail = url.searchParams.has('mail');
const assistant = { ...DEMO_MY_ASSISTANT.assistant!, setup: EMPTY_SETUP, has_personal_inbox: mail };
function Boot() {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const open = () => setReady(true);
    window.addEventListener('workspace-ready', open);
    const check = () => {
      if (readSettled(myAssistantRead(false)) && readSettled(agentTreeRead(false))) {
        document.body.dataset.prefetched = 'true';
      }
    };
    const observer = new MutationObserver(() => {
      // Activity can finish a request before the click or stay mounted offscreen.
      // Only count skeletons a person sees while opening the directory.
      const tab = document.querySelector('[role="tab"][aria-selected="true"]');
      if (tab && tab.textContent?.trim() !== 'Agents') return;
      const states = document.querySelectorAll('section [aria-busy="true"], [aria-busy="true"] section');
      if (Array.from(states).some(state => state.checkVisibility())) document.body.dataset.loaders = 'visible';
    });
    observer.observe(document.body, { childList: true, subtree: true });
    const timer = window.setInterval(check, 10);
    document.body.dataset.boot = 'waiting';
    return () => {
      window.removeEventListener('workspace-ready', open);
      observer.disconnect();
      window.clearInterval(timer);
    };
  }, []);
  if (ready) return <AiHomePage />;
  // The control holds the same reads until the workspace is available.
  return url.searchParams.has('serial') ? null : <AiEntryReads />;
}

function ActivityRetry() {
  const [failed, setFailed] = useState(true);
  return <ActivityTimeline frame="none" agentEntries={[]} failed={failed} onRetry={() => setFailed(false)} />;
}

const page = () => {
  if (url.pathname === '/setup/assistant') {
    // The guided page has no padding around it, unlike the tabs.
    document.querySelector('main')!.className = 'app-main min-h-dvh';
    startOutbox('owner');
    return <AssistantSetup />;
  }
  if (url.pathname === '/project-tasks') return <ProjectTasksFixture />;
  if (url.searchParams.has('activity-retry')) return <ActivityRetry />;
  if (url.pathname === '/ai/agents/new') return <HireAgentPage />;
  if (url.pathname === '/ai/chat') return <ChatsPage />;
  if (url.pathname === '/ai/server-preparation') return <ServerPreparation id={url.searchParams.get('id') ?? ''} />;
  if (url.searchParams.has('manager') && url.pathname.startsWith('/ai/agents/')) {
    const agentId = url.pathname.split('/').pop()!;
    setReadData(agentActivityRead(agentId), () => demoAgentActivityFor(agentId));
    setReadData(agentRunFeedRead({ ...NO_RUN_FILTERS, agentId }, null, false), () => demoRunFeedPage({ ...NO_RUN_FILTERS, agentId }, null, 8));
    return <AgentLayout><AgentProfilePage /></AgentLayout>;
  }
  if (url.pathname === '/ai/agents/dev') return <AgentLayout><AgentProfile agentId="dev" /></AgentLayout>;
  if (url.pathname === '/ai/agents/test') {
    // Join a pending cache read in place of a network call to Supabase.
    if (url.searchParams.has('hold-history')) {
      const wait = new Promise<void>(resolve => window.addEventListener('history-ready', () => resolve(), { once: true }));
      const runs = new Promise<void>(resolve => window.addEventListener('runs-ready', () => resolve(), { once: true }));
      void warmRead({
        ...agentRunFeedRead({ ...NO_RUN_FILTERS, agentId: 'test' }, null, false),
        load: async () => { await runs; return demoRunFeedPage({ ...NO_RUN_FILTERS, agentId: DEMO_ATLAS }, null, 8); },
      });
      void warmRead({
        ...agentActivityRead('test'),
        load: async () => {
          await wait;
          return demoAgentActivityFor(DEMO_ATLAS).map(item => ({ ...item, title: 'Checked the account settings' }));
        },
      });
    }
    window.addEventListener('resume-profile', invalidateAllReads);
    return <><a href="/dashboard">Leave the profile</a><AgentLayout><AgentProfile agentId="test" /></AgentLayout></>;
  }
  if (url.pathname.startsWith('/guides/')) return <GuideRoute />;
  if (url.pathname === '/settings/connect') return <ConnectSettingsPage />;
  if (url.searchParams.has('directory')) {
    if (url.searchParams.has('manager') && url.searchParams.get('tab') === 'assistant') {
      const agentId = DEMO_MY_ASSISTANT.assistant!.id;
      setReadData(agentActivityRead(agentId), () => demoAgentActivityFor(DEMO_ATLAS));
      setReadData(agentRunFeedRead({ ...NO_RUN_FILTERS, agentId }, null, false),
        () => demoRunFeedPage({ ...NO_RUN_FILTERS, agentId: DEMO_ATLAS }, null, 8));
    }
    if (url.searchParams.has('paged-activity')) {
      setReadData(agentRunFeedRead(NO_RUN_FILTERS, null, false), () => demoRunFeedPage(NO_RUN_FILTERS, null, 5));
    }
    document.querySelector('main')!.className = 'app-main lg:ml-60';
    document.documentElement.style.setProperty('--fab-clear', 'calc(var(--fab-size) + 1.25rem)');
    window.addEventListener('refresh-server', () => void warmRead(aiServerRead, { force: true }));
    window.addEventListener('permissions-changed', () => invalidateTables(['role_permissions']));
    window.addEventListener('budget-changed', () => invalidateTables(['ai_budgets']));
    window.addEventListener('health-changed', () => invalidateTables(['agent_health']));
    window.addEventListener('fill-read-cache', () => {
      for (let i = 0; i < 151; i++) setReadData({ key: `fixture:${i}`, load: async () => i }, () => i);
    });
    window.addEventListener('budget-ready', event => {
      if (readSettled(aiBudgetsRead(false)) && readSettled(aiBudgetUsageRead(false))) event.preventDefault();
    });
    if (url.searchParams.has('boot')) return <Boot />;
    return <><WorkspaceNotices /><AiHomePage />{createPortal(<PanelRoot />, document.body)}</>;
  }
  if (url.pathname === '/settings/workspace' && url.searchParams.has('experience')) {
    return <div id="project-experience"><ProjectExperienceSection /></div>;
  }
  if (url.pathname === '/settings/workspace' && url.searchParams.has('autosave')) return (
    <div className="space-y-6">
      <ProfileSection />
      <InvoiceDetailsSection />
      <a href="/settings/security?manager&autosave">Security settings</a>
      <RegionSection onDirty={() => {}} />
      <BrandSection onDirty={() => {}} />
    </div>
  );
  if (url.pathname === '/settings/security' && url.searchParams.has('autosave')) return (
    <div className="space-y-6">
      <KeyLifetimeSection agentsOn />
      <DataRetentionSection onDirty={() => {}} />
      <AuditSettingsSection onDirty={() => {}} />
    </div>
  );
  if (url.pathname === '/settings/updates') return <UpdatesSection />;
  if (url.pathname === '/settings/email/inbox') return <YourInboxPage />;
  if (url.pathname === '/welcome') {
    localStorage.setItem('welcome-step:owner', url.searchParams.get('step') ?? 'ai');
    return <WelcomeWizard />;
  }
  if (url.pathname !== '/ai') return null;
  if (url.searchParams.get('view') === 'profile-check') {
    window.addEventListener('check-profile', () => invalidateTables(['group_members']));
    const kind = url.searchParams.get('kind');
    return <AgentProfilePanel agentId="test" personal={kind === 'personal' || kind === 'manager'} canEdit={kind !== 'limited'} canEditStyle={kind !== 'limited' && kind !== 'manager'} onDirtyChange={dirty => { document.body.dataset.dirty = String(dirty); }} />;
  }
  if (url.searchParams.get('view') === 'photo') {
    startOutbox('member');
    const question = url.searchParams.has('other') ? { ...photoQuestion, asked_to: 'other' } : photoQuestion;
    return <QuestionCard question={question} />;
  }
  if (url.searchParams.get('view') === 'drafts') return <AssistantRoutines assistant={assistant} triageOnly />;
  if (url.searchParams.get('view') === 'receive') return <MyInboxSetup guided={{ onBack: () => {}, onSkip: () => {} }} />;
  if (url.searchParams.get('tab') === 'setup') return <SetupTab />;
  if (url.searchParams.get('view') === 'settings') return <>
    <AssistantAccessCard assistant={assistant} />
    <AssistantInboxes assistant={assistant} />
    <AssistantRoutines assistant={assistant} />
  </>;
  return <AssistantSetup />;
};
createRoot(document.querySelector('main')!).render(page());
