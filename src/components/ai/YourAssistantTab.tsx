'use client';

import { NeedsYouView } from '@/components/agent/NeedsYouView';
import { AssistantSection } from '@/components/assistant/MyAssistantPage';
import { AgentUpdatesCard } from './AgentUpdatesCard';
import { agentUpdatesTab } from '@/lib/ai-home';
import { ApiKeysSection } from '@/components/settings/ApiKeysSection';
import { ConnectAiSection } from '@/components/settings/ConnectAiSection';
import { LinkedAccountsSection } from '@/components/settings/LinkedAccountsSection';
import { SectionsAsCards } from '@/components/settings/SettingsSectionHeader';
import { useAuth } from '@/lib/auth-context';
import { useDemo } from '@/lib/demo-context';
import type { AiHub } from '@/lib/use-ai-hub';

/**
 * AI > Your assistant, for every person: what agents wait on you for (your
 * own asks, answered in place) and agents' notices to you (Agent updates,
 * on Company AI instead for people who manage agents), your assistant while assistants are on, the
 * AI tools you connect yourself (Claude, ChatGPT and others) and the chat
 * accounts your assistant knows you by, and your own API keys. With assistants off, nothing here
 * mentions an assistant: it is your asks and your AI tools. A guest gets one
 * clear empty state while nothing waits on them, and Connect AI only when
 * they can use it (never a key path).
 */
export function YourAssistantTab({ hub, onOpenTask, onOpenSetup }: {
  hub: AiHub;
  onOpenTask: (taskId: string) => void;
  onOpenSetup?: () => void;
}) {
  const { access } = useAuth();
  const { isDemoMode } = useDemo();
  const showAssistant = hub.access.assistantContent && !!hub.assistant;
  const isGuest = access?.role === 'guest';
  const canMakeKeys = !isDemoMode && !isGuest;
  // A guest with nothing waiting: one framed empty state, not an empty card among others.
  const bareNeeds = isGuest && hub.mine.items.length === 0;

  return (
    <div className="space-y-6">
      <NeedsYouView scope="mine" needs={hub.mine.needs} items={hub.mine.items} drafts={hub.mine.drafts} onOpenTask={onOpenTask} bare={bareNeeds || undefined} />
      {/* Agents' own notices live in AI Agents, never in Notifications: here for someone who does not manage agents, on Company AI for someone who does. */}
      {agentUpdatesTab(hub.access) === 'assistant' && <AgentUpdatesCard />}
      {showAssistant && <AssistantSection view={hub.assistant!} onOpenSetup={onOpenSetup} />}
      {/* Settings sections shown here take the calm card header, like the cards beside them (Rule 2). */}
      <SectionsAsCards>
        {/* Your own AI tools: anyone who signs in; keys are not made in the demo or by guests. */}
        <ConnectAiSection canMakeKeys={canMakeKeys} onlyWhenUsable={isGuest} />
        {/* Your own API keys, for a tool that cannot sign in with Connect AI (also in Settings > Developers, with everyone else's for key managers). */}
        {canMakeKeys && <ApiKeysSection scope="mine" />}
        {showAssistant && <LinkedAccountsSection />}
      </SectionsAsCards>
    </div>
  );
}
