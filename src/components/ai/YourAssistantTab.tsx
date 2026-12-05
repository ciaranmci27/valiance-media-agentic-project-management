'use client';

import { NeedsYouView } from '@/components/agent/NeedsYouView';
import { AssistantHome } from './assistant/AssistantHome';
import { AssistantRequestCard } from './assistant/AssistantRequestCard';
import { Button } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import { ICONS } from '@/lib/icons';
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
 * on Company AI instead for people who manage agents), your assistant while
 * assistants are on (set up step by step, then How to use it, what it did
 * and what it knows about you; without one, an Owner makes theirs here and
 * anyone else asks an Owner for one), the
 * AI tools you connect yourself (Claude, ChatGPT and others) and the chat
 * accounts your assistant knows you by, and your own API keys. With assistants off, nothing here
 * mentions an assistant but, for an Owner, where to turn them on: it is your asks and your AI tools. A guest gets one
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
  const view = hub.access.assistantContent ? hub.assistant : null;
  const showAssistant = !!view?.assistant;
  const AiIcon = ICONS.ai;
  // Assistants off: only an Owner hears of it here, with the way to turn them on.
  const offForOwner = !hub.access.assistantContent && access?.role === 'owner' && !!hub.assistant?.agents_on && !!onOpenSetup;
  const isGuest = access?.role === 'guest';
  const canMakeKeys = !isDemoMode && !isGuest;
  // A guest with nothing waiting: one framed empty state, not an empty card among others.
  const bareNeeds = isGuest && hub.mine.items.length === 0;

  // What agents wait on you for, and their notices to you. While your assistant is
  // being set up, or you have none yet, the page leads with that instead and these
  // show only when something is actually waiting: no empty "Needs you" before setup.
  const hasNeeds = hub.mine.items.length > 0 || (hub.mine.drafts?.length ?? 0) > 0;
  const needs = <NeedsYouView scope="mine" needs={hub.mine.needs} items={hub.mine.items} drafts={hub.mine.drafts} onOpenTask={onOpenTask} bare={bareNeeds || undefined} />;
  const updates = agentUpdatesTab(hub.access) === 'assistant' ? <AgentUpdatesCard /> : null;
  const hasUpdates = !!updates && hub.updates > 0;
  // Your own AI tools and keys: below the setup while it runs, at the end once it is done.
  const tools = (
    <SectionsAsCards>
      {/* Your own AI tools: anyone who signs in; keys are not made in the demo or by guests. */}
      <ConnectAiSection canMakeKeys={canMakeKeys} onlyWhenUsable={isGuest} />
      {/* Your own API keys, for a tool that cannot sign in with Connect AI (also in Settings > Developers, with everyone else's for key managers). */}
      {canMakeKeys && <ApiKeysSection scope="mine" />}
      {showAssistant && <LinkedAccountsSection />}
    </SectionsAsCards>
  );

  if (view?.assistant) {
    return <AssistantHome view={view} assistant={view.assistant} needs={needs} hasNeeds={hasNeeds} updates={updates} hasUpdates={hasUpdates} tools={tools} />;
  }

  return (
    <div className="space-y-6">
      {/* No assistant yet: a team member may ask an Owner for one; a guest (a client) is never offered one. */}
      {view && !isGuest ? (
        <>
          {hasNeeds && needs}
          <AssistantRequestCard label={view.label || 'Assistant'} />
        </>
      ) : needs}
      {/* Agents' own notices live in AI Agents, never in Notifications: here for someone who does not manage agents, on Company AI for someone who does. */}
      {updates}
      {offForOwner && (
        <EmptyState
          framed
          icon={<AiIcon />}
          title="Assistants are off"
          description="Turn them on in Setup to give yourself and your team an assistant of their own."
          action={<Button size="sm" variant="secondary" onClick={onOpenSetup}>Open Setup</Button>}
        />
      )}
      {tools}
    </div>
  );
}
