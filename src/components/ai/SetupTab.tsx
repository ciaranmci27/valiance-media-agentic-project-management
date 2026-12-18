'use client';

import { useEffect, useState } from 'react';
import { Bot, ListChecks, Mail, UsersRound, Wallet } from 'lucide-react';
import { AssistantsSwitchSection } from '@/components/settings/assistants/AssistantsSwitchSection';
import { AssistantSetupsSection } from '@/components/settings/assistants/AssistantSetupsSection';
import { AssistantStatusSection } from '@/components/settings/assistants/AssistantStatusSection';
import { ChatConnectionsSection } from '@/components/settings/assistants/ChatConnectionsSection';
import { ASSISTANTS_DEMO_NOTE } from '@/components/settings/assistants/demo';
import { SectionsAsCards } from '@/components/settings/SettingsSectionHeader';
import { EMAIL_PAGES } from '@/components/settings/settings-groups';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { useAuth } from '@/lib/auth-context';
import { useDemo } from '@/lib/demo-context';
import { hasPermission, isModuleEnabled } from '@/lib/access-control';
import { useRead } from '@/lib/query-cache';
import { aiServerReadFor, assistantSettingsReadFor, assistantSetupsReadFor, assistantStatusReadFor } from '@/lib/reads';
import { aiHomeHref, HIRE_HREF } from '@/lib/ai-home';
import { guideFor, readGoals, saveGoals, type AiGoal } from '@/lib/setup/assistant-onboarding';
import { AiServerCard } from './AiServerCard';
import { aiServerHealth } from './AiServerSetup';
import { AssistantGoals } from './AssistantGoals';
import { AssistantPilot } from './assistant/AssistantPilot';
import { DelegationDefaults } from './assistant/DelegationDefaults';
import { ServerHandoff } from './assistant/ServerHandoff';

const NEXT = {
  server: ['Connect your server', '#ai-server'],
  enable: ['Turn on assistants', '#assistants'],
  pilot: ['Try your assistant', '#assistant-pilot'],
  team: ['Review recipients', '#assistant-setups'],
  company: ['Set up company agents', '#setup-company-agents'],
  personal: ['Open your assistant', aiHomeHref('assistant')],
};

/** Keep drafts, the one-time key and the pilot result scoped to one owner. */
export function SetupTab() {
  const { access, teamMemberId } = useAuth();
  const { isDemoMode } = useDemo();
  if (access?.role !== 'owner' || access.status !== 'active') return null;
  if (!isModuleEnabled(access, 'agents')) return <AssistantsSwitchSection agentsOn={false} />;
  return <OwnerSetup key={isDemoMode ? 'demo' : teamMemberId} />;
}

function OwnerSetup() {
  const { access, teamMemberId } = useAuth();
  const { isDemoMode } = useDemo();
  const settings = useRead(assistantSettingsReadFor(isDemoMode));
  const assistantsOn = settings.data?.enabled === true;
  const server = useRead(aiServerReadFor(isDemoMode));
  const setups = useRead(assistantsOn ? assistantSetupsReadFor(isDemoMode) : null);
  const status = useRead(assistantsOn ? assistantStatusReadFor(isDemoMode) : null);
  const [selected, setSelected] = useState<AiGoal[] | null>(null);
  const [pilotReady, setPilotReady] = useState(false);
  const [skipPilot, setSkipPilot] = useState(false);

  useEffect(() => {
    if (isDemoMode) return;
    const saved = readGoals(teamMemberId);
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (saved.length) setSelected(saved);
  }, [isDemoMode, teamMemberId]);

  const existingTeam = !!setups.data?.length || !!status.data?.some((row) => row.person.id !== teamMemberId);
  const goals: AiGoal[] = selected ?? (existingTeam ? ['team'] : ['mine']);
  const serverReady = !server.failed && aiServerHealth(server.data ?? null).status === 'connected';
  const guide = guideFor({ goals, assistantsOn, existingTeam, serverReady, pilotReady, skipPilot });
  const [nextLabel, nextHref] = NEXT[guide.next];
  const changeGoals = (next: AiGoal[]) => {
    setSelected(next);
    if (!next.includes('team')) setSkipPilot(false);
    if (!next.includes('mine') && !next.includes('team')) setPilotReady(false);
    if (!isDemoMode) saveGoals(teamMemberId, next);
  };

  return (
    <SectionsAsCards>
      <div className="space-y-6">
        {isDemoMode && <p role="note" className="rounded-lg bg-white/[0.04] px-3.5 py-3 text-sm text-zinc-300">{ASSISTANTS_DEMO_NOTE}</p>}
        <Card title="What would you like to set up?" icon={<ListChecks />}
          description="Choose one or more. Changing your choices only changes this guide. You can return here any time."
          action={!!goals.length && !isDemoMode && !!settings.data && !!server.data && <Button href={nextHref} size="sm">{nextLabel}</Button>}>
          <AssistantGoals value={goals} onChange={changeGoals} />
        </Card>
        <div id="ai-server" className="scroll-mt-6">
          <AiServerCard />
        </div>
        {!isDemoMode && <ServerHandoff connected={serverReady} />}
        <div id="assistants" className="scroll-mt-6">
          <AssistantsSwitchSection agentsOn />
        </div>
        {assistantsOn && !isDemoMode && <DelegationDefaults />}
        <Card title="Who pays for AI?" icon={<Wallet />}
          description="The account connected on your server pays for usage. API providers charge per use. A ChatGPT login uses that account’s plan."
          action={hasPermission(access, 'agents.budgets') && <Button href={aiHomeHref('budgets')} variant="secondary" size="sm">Review budgets</Button>}>
          <p className="text-sm text-zinc-300">Before sharing, consider monthly limits for each role or person. PM uses estimated spend. Check billing with your provider.</p>
        </Card>
        {assistantsOn && guide.wantsPersonal && (
          <div id="assistant-pilot" className="scroll-mt-6">
            <AssistantPilot onReady={setPilotReady} />
          </div>
        )}
        {assistantsOn && (
          <>
            <div id="assistant-setups" className="scroll-mt-6">
              {guide.showTeam ? <AssistantSetupsSection /> : (
                <Card title="Assistants for your team" icon={<UsersRound />}
                  description={guide.wantsTeam
                    ? 'Try your own assistant first. Skipping this test leaves replies and access unverified.'
                    : 'Optional. Choose who gets an assistant after trying your own.'}
                  action={!isDemoMode && (guide.wantsTeam
                    ? <Button size="sm" variant="secondary" onClick={() => setSkipPilot(true)}>Skip test and review</Button>
                    : <Button size="sm" variant="secondary" onClick={() => changeGoals([...goals, 'team'])}>Set up for my team</Button>)}>{null}</Card>
              )}
            </div>
            {(!!status.data?.length || status.failed || guide.showTeam) && (
              <div id="assistant-status" className="scroll-mt-6"><AssistantStatusSection /></div>
            )}
          </>
        )}
        {guide.showCompany && (
          <Card id="setup-company-agents" title="Company agents" icon={<Bot />}
            description="Give a company agent a job, its own access and a person responsible for it. Personal assistants can stay off."
            action={!isDemoMode && hasPermission(access, 'agents.hire') && hasPermission(access, 'team.manage') &&
              <Button href={HIRE_HREF} size="sm">Hire an agent</Button>}>
            <Button variant="secondary" size="sm" href={aiHomeHref('agents')}>View agents</Button>
          </Card>
        )}
        <div id="chat-connections" className="scroll-mt-6">
          <ChatConnectionsSection />
        </div>
        {!isDemoMode && isModuleEnabled(access, 'inbox') && hasPermission(access, 'inbound_email.setup') && (
          <Card title="Incoming email (optional)" icon={<Mail />}
            description="Receiving mail is separate from sending workspace invites. Set up delivery first. Each person chooses which inboxes their assistant can use."
            action={<Button size="sm" variant="secondary" href={EMAIL_PAGES.receiving}>Set up receiving</Button>}>{null}</Card>
        )}
      </div>
    </SectionsAsCards>
  );
}
