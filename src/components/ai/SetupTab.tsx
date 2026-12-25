'use client';

import { AssistantsSwitchSection } from '@/components/settings/assistants/AssistantsSwitchSection';
import { AssistantSetupsSection } from '@/components/settings/assistants/AssistantSetupsSection';
import { ChatConnectionsSection } from '@/components/settings/assistants/ChatConnectionsSection';
import { ASSISTANTS_DEMO_NOTE } from '@/components/settings/assistants/demo';
import { SectionsAsCards } from '@/components/settings/SettingsSectionHeader';
import { Button } from '@/components/ui/Button';
import { CardRow } from '@/components/ui/Card';
import { useAuth } from '@/lib/auth-context';
import { useDemo } from '@/lib/demo-context';
import { isModuleEnabled } from '@/lib/access-control';
import { useRead } from '@/lib/query-cache';
import { assistantSettingsReadFor, assistantStatusReadFor } from '@/lib/reads';
import { aiHomeHref } from '@/lib/ai-home';
import { COMPANY_AI_SETUP_PATH } from '@/lib/setup/gate';
import { AiServerCard } from './AiServerCard';
import { DelegationDefaults } from './assistant/DelegationDefaults';

/**
 * AI Agents > Setup (Owners): the server, who gets an assistant, the chat
 * apps and what assistants may turn on. Connecting the server is the
 * full-screen setup (/setup/ai); how each assistant is doing is the Agents tab.
 */
export function SetupTab({ active = true }: { active?: boolean }) {
  const { access, teamMemberId } = useAuth();
  const { isDemoMode } = useDemo();
  if (access?.role !== 'owner' || access.status !== 'active') return null;
  if (!isModuleEnabled(access, 'agents')) return <AssistantsSwitchSection agentsOn={false} />;
  return <OwnerSetup key={isDemoMode ? 'demo' : teamMemberId} active={active} />;
}

function OwnerSetup({ active }: { active: boolean }) {
  const { isDemoMode } = useDemo();
  const assistantsOn = useRead(assistantSettingsReadFor(isDemoMode)).data?.enabled === true;

  return (
    <SectionsAsCards>
      <div className="@container space-y-6">
        {isDemoMode && <p role="note" className="rounded-lg bg-white/[0.04] px-3.5 py-3 text-sm text-zinc-300">{ASSISTANTS_DEMO_NOTE}</p>}
        {/* Older links to the test land on the card that opens it. */}
        <div id="assistant-pilot" className="scroll-mt-6">
          <div id="ai-server" className="scroll-mt-6">
            <AiServerCard active={active} />
          </div>
        </div>
        <CardRow className={assistantsOn ? '@4xl:grid-cols-2' : ''}>
          <div id="assistants" className="scroll-mt-6">
            <AssistantsSwitchSection agentsOn footer={assistantsOn && <AssistantsAtWork />} />
          </div>
          {assistantsOn && (
            <div id="assistant-setups" className="scroll-mt-6">
              <AssistantSetupsSection />
            </div>
          )}
        </CardRow>
        <div id="chat-connections" className="min-w-0 scroll-mt-6">
          <ChatConnectionsSection />
        </div>
        {assistantsOn && !isDemoMode && <DelegationDefaults />}
      </div>
    </SectionsAsCards>
  );
}

/** How many assistants there are and whether any needs help. The Agents tab lists them with their status. */
function AssistantsAtWork() {
  const { isDemoMode } = useDemo();
  const { data } = useRead(assistantStatusReadFor(isDemoMode));
  const stuck = data?.filter((row) => row.state === 'broken' || row.host_down).length ?? 0;
  const total = data?.length ?? 0;
  return (
    <div id="assistant-status" className="flex scroll-mt-6 flex-wrap items-center justify-between gap-3 border-t border-white/[0.06] pt-3">
      <p className={`min-w-0 flex-1 basis-40 text-xs ${stuck ? 'text-amber-300' : 'text-zinc-400'}`}>
        {!data ? 'Everyone with an assistant is in Agents.'
          : stuck ? `${stuck} of ${total} assistants ${stuck === 1 ? 'is' : 'are'} not working.`
            : total ? `${total} ${total === 1 ? 'person has' : 'people have'} an assistant.` : 'Nobody has an assistant yet.'}
      </p>
      {total > 0
        ? <Button size="sm" variant="secondary" href={aiHomeHref('agents')}>{stuck ? 'See which' : 'View them'}</Button>
        : data && !isDemoMode && <Button size="sm" variant="secondary" href={COMPANY_AI_SETUP_PATH}>Try it yourself</Button>}
    </div>
  );
}
