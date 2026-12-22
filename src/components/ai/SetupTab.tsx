'use client';

import { useState } from 'react';
import { Bot, Mail, Wallet } from 'lucide-react';
import { AssistantsSwitchSection } from '@/components/settings/assistants/AssistantsSwitchSection';
import { AssistantSetupsSection } from '@/components/settings/assistants/AssistantSetupsSection';
import { AssistantStatusSection } from '@/components/settings/assistants/AssistantStatusSection';
import { ChatConnectionsSection } from '@/components/settings/assistants/ChatConnectionsSection';
import { ASSISTANTS_DEMO_NOTE } from '@/components/settings/assistants/demo';
import { SectionsAsCards } from '@/components/settings/SettingsSectionHeader';
import { EMAIL_PAGES } from '@/components/settings/settings-groups';
import { Button } from '@/components/ui/Button';
import { Card, CardActions, CardRow } from '@/components/ui/Card';
import { Bone, Skeleton } from '@/components/ui/Skeleton';
import { useAuth } from '@/lib/auth-context';
import { useDemo } from '@/lib/demo-context';
import { hasPermission, isModuleEnabled } from '@/lib/access-control';
import { useRead } from '@/lib/query-cache';
import { aiServerReadFor, assistantSettingsReadFor, assistantSetupsReadFor, assistantStatusReadFor } from '@/lib/reads';
import { aiHomeHref, HIRE_HREF } from '@/lib/ai-home';
import { assistantSetupState } from '@/lib/setup/assistant-onboarding';
import { companyHireAllowed } from '@/components/agent/hire/hire-access';
import { AiServerCard } from './AiServerCard';
import { aiServerHealth } from './AiServerSetup';
import { AssistantPilot } from './assistant/AssistantPilot';
import { DelegationDefaults } from './assistant/DelegationDefaults';
import { ServerHandoff } from './assistant/ServerHandoff';

/** Keep drafts, the one-time key and the pilot result scoped to one owner. */
export function SetupTab({ active = true }: { active?: boolean }) {
  const { access, teamMemberId } = useAuth();
  const { isDemoMode } = useDemo();
  if (access?.role !== 'owner' || access.status !== 'active') return null;
  if (!isModuleEnabled(access, 'agents')) return <AssistantsSwitchSection agentsOn={false} />;
  return <OwnerSetup key={isDemoMode ? 'demo' : teamMemberId} active={active} />;
}

function OwnerSetup({ active }: { active: boolean }) {
  const { access } = useAuth();
  const { isDemoMode } = useDemo();
  const settings = useRead(assistantSettingsReadFor(isDemoMode));
  const assistantsOn = settings.data?.enabled === true;
  const server = useRead(aiServerReadFor(isDemoMode));
  const setups = useRead(assistantsOn ? assistantSetupsReadFor(isDemoMode) : null);
  const status = useRead(assistantsOn ? assistantStatusReadFor(isDemoMode) : null);
  const [testOpen, setTestOpen] = useState<boolean | null>(null);
  const serverReady = server.data ? aiServerHealth(server.data).status === 'connected' : null;
  const state = assistantSetupState(assistantsOn, setups.data?.length, status.data?.length);
  const teamFailed = state === 'checking' && (setups.failed || status.failed);
  const showTest = state === 'first' || testOpen === true;
  const needsAttention = status.data?.some(row => row.state === 'broken' || row.host_down);
  const email = !isDemoMode && isModuleEnabled(access, 'inbox') && hasPermission(access, 'inbound_email.setup');

  const actions = state === 'checking' && !teamFailed ? (
    <Skeleton label="Checking the next step"><Bone className="h-7 w-32 rounded-lg" /></Skeleton>
  ) : state === 'existing' ? (
    <CardActions>
      <Button variant="secondary" size="sm" aria-label={needsAttention ? 'Check assistants' : 'Review recipients'} href={needsAttention ? '#assistant-status' : '#assistant-setups'}>
        {needsAttention ? 'View issues' : 'Recipients'}
      </Button>
      <Button variant="secondary" size="sm" aria-label={showTest ? 'Hide test' : 'Try your assistant'} aria-expanded={showTest} aria-controls="assistant-pilot" onClick={() => setTestOpen(!testOpen)}>
        {showTest ? 'Hide test' : 'Try assistant'}
      </Button>
    </CardActions>
  ) : null;

  return (
    <SectionsAsCards>
      <div className="@container space-y-6">
        {isDemoMode && <p role="note" className="rounded-lg bg-white/[0.04] px-3.5 py-3 text-sm text-zinc-300">{ASSISTANTS_DEMO_NOTE}</p>}
        <div id="ai-server" className="scroll-mt-6">
          <AiServerCard active={active} />
        </div>
        {!isDemoMode && <ServerHandoff connected={serverReady} />}
        <CardRow className="@3xl:grid-cols-2">
          <div id="assistants" className="scroll-mt-6">
            <AssistantsSwitchSection agentsOn action={actions} />
          </div>
          <Card fill mobileActionRow id="setup-company-agents" title="Company agents" icon={<Bot />}
            action={<CardActions>
              <Button variant="secondary" size="sm" href={aiHomeHref('agents')}>View agents</Button>
              {companyHireAllowed(access, isDemoMode) && <Button href={HIRE_HREF} aria-label="New agent" size="sm">New</Button>}
            </CardActions>}>
            <p className="text-sm text-zinc-300">Give a shared agent a job, choose what it can access and assign someone to manage it.</p>
            <p className="mt-2 text-xs text-zinc-400">Company agents can run while personal assistants are off.</p>
          </Card>
        </CardRow>
        {assistantsOn && (
          <>
            <div id="assistant-pilot" className="scroll-mt-6" hidden={!showTest}>
              {(showTest || testOpen !== null) && <AssistantPilot onStart={() => setTestOpen(true)} />}
            </div>
            <CardRow className="@4xl:grid-cols-2">
              <div id="assistant-setups" className="scroll-mt-6">
                <AssistantSetupsSection />
              </div>
              <div id="assistant-status" className="scroll-mt-6"><AssistantStatusSection /></div>
            </CardRow>
          </>
        )}
        <div className="grid min-w-0 items-start gap-6 @4xl:grid-cols-2">
          <div id="chat-connections" className="min-w-0 scroll-mt-6">
            <ChatConnectionsSection />
          </div>
          <div className="min-w-0 space-y-6">
            {assistantsOn && !isDemoMode && <DelegationDefaults />}
            {email && (
              <Card title="Incoming email" icon={<Mail />}
                action={<Button size="sm" variant="secondary" href={EMAIL_PAGES.receiving}>Set up receiving</Button>}>
                <p className="text-sm text-zinc-300">Set up mail delivery so people can share inboxes with their assistants. Each person chooses what to share.</p>
              </Card>
            )}
            <Card title="AI costs" icon={<Wallet />}
              action={hasPermission(access, 'agents.budgets') && <Button href={aiHomeHref('budgets')} variant="secondary" size="sm">Review budgets</Button>}>
              <p className="text-sm text-zinc-300">The provider account on your server pays for usage. API providers charge per use. A ChatGPT login uses that account’s plan.</p>
              <p className="mt-2 text-xs text-zinc-400">PM estimates spending. Check your provider for the final bill.</p>
            </Card>
          </div>
        </div>
      </div>
    </SectionsAsCards>
  );
}
