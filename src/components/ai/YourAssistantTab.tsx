'use client';

import type { ReactNode } from 'react';
import Link from 'next/link';
import { useFormSnapshot } from '@/lib/use-form-snapshot';
import { AgentAvatar, AgentStatePill } from '@/components/agent/AgentAvatar';
import { ASSISTANT_STATE } from '@/lib/agent-state';
import { stateWithTrouble } from '@/lib/agent-trouble';
import { useAgentTroubles } from '@/lib/use-agent-troubles';
import { Card, CardActions } from '@/components/ui/Card';
import { AGENT_TAB_LABELS, agentTabOf, assistantPanel, managementView } from '@/lib/agent-sections';
import { ManagementSkeleton } from '@/components/agent/profile/ManagementSkeleton';
import { sortingFor } from './assistant/inbox-status';
import { openAsk } from '@/lib/chat/app-chat-client';
import { useApp } from '@/lib/store';
import { CONNECT_HREF, type AssistantView } from '@/lib/ai-home';
import { ProfileSkeleton } from './AgentProfilePanel';
import { ActivitySkeleton } from '@/components/assistant/AssistantActivityBand';
import { AssistantAbilitiesSkeleton } from '@/components/assistant/AssistantSettingsCard';
import { MemorySkeleton } from './assistant/AssistantMemoryCard';
import { AssistantChatCard, ChatAccountsSkeleton } from '@/components/assistant/AssistantChatCard';
import { AssistantHome, AssistantOverviewCard, type AssistantNavigation } from './assistant/AssistantHome';
import { AssistantRequestCard } from './assistant/AssistantRequestCard';
import { assistantRequestRead } from './assistant/assistant-setup-client';
import { assistantRequestHint } from '@/lib/assistant-setup';
import { Bone, Skeleton } from '@/components/ui/Skeleton';
import { Button } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import { ICONS } from '@/lib/icons';
import { canConnectTools } from '@/lib/connect-ai';
import { useAuth } from '@/lib/auth-context';
import { useDemo } from '@/lib/demo-context';
import { useRead, warmRead } from '@/lib/query-cache';
import { myAiBudgetRead, myAssistantRead, useIntent } from '@/lib/reads';
import type { AiHub } from '@/lib/use-ai-hub';

type AssistantProps = {
  hub: AiHub;
  onOpenSetup?: () => void;
};

/** Chat accounts, and the way to the page where people connect their own AI tools. */
function Connections({ chat }: { chat: ReactNode }) {
  const { access } = useAuth();
  return (
    <div className="space-y-4">
      {chat}
      {canConnectTools(access) && (
        <p className="px-1 text-sm text-zinc-400">
          Want to use Claude or ChatGPT with your own work? <Link href={CONNECT_HREF} className="rounded font-medium text-brand-300 underline underline-offset-2 hover:decoration-2 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500">Open Connect</Link> in Settings.
        </p>
      )}
    </div>
  );
}

function AssistantDetailSkeleton({ section, isDemo, management }: { section: AssistantView; isDemo: boolean; management: boolean }) {
  const { access } = useAuth();
  const guest = access?.role === 'guest';
  const managed = management && managementView(section);
  const panel = assistantPanel(section);
  // Only the requested destination is known until the assistant answers.
  return (
    <div className="space-y-6">
      <div aria-hidden="true" className="border-b border-white/[0.08] px-3 pt-2 pb-2.5 text-sm font-medium text-zinc-400">
        {AGENT_TAB_LABELS[agentTabOf(panel)]}
      </div>
      {managed && panel !== 'overview' && <ManagementSkeleton view={managed} />}
      {panel === 'profile' && !guest && <ProfileSkeleton personal isDemo={isDemo} />}
      {section === 'memory' && <MemorySkeleton isDemo={isDemo} />}
      {panel === 'connections' && <Connections chat={<ChatAccountsSkeleton />} />}
      {panel === 'settings' && <AssistantAbilitiesSkeleton />}
      {management && section === 'settings' && <ManagementSkeleton view="rules" />}
      {panel === 'overview' && <>
        <Skeleton label="Loading overview">
          <AssistantOverviewCard
            status={<div className="space-y-2"><Bone className="h-6 w-2/3" /><Bone className="h-4 w-1/2" /></div>}
            prompts={(
              <div className="space-y-2">
                <Bone className="h-4 w-20" />
                {[0, 1, 2].map(i => <Bone key={i} className="h-10 rounded-lg" />)}
              </div>
            )}
          />
        </Skeleton>
        <ActivitySkeleton />
        {management && <ManagementSkeleton view="history" />}
      </>}
    </div>
  );
}

function AssistantSkeleton() {
  return (
    <Skeleton label="Loading your assistant">
      <Card>
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex min-w-0 flex-1 basis-56 items-center gap-3">
            <Bone className="h-14 w-14 shrink-0 rounded-full!" />
            <div className="min-w-0 flex-1 space-y-1">
              <span className="block text-xs text-zinc-400">Your assistant</span>
              <div className="flex h-6 items-center gap-2">
                <Bone className="h-4 w-16" />
                <Bone className="h-5 w-24 rounded-full!" />
              </div>
              <div className="flex h-4 items-center"><Bone className="h-3 w-28 max-w-full" /></div>
            </div>
          </div>
          <CardActions>
            <Bone className="h-9 rounded-lg sm:w-20" />
            <Bone className="h-9 rounded-lg sm:w-24" />
            <Bone className="h-9 rounded-lg sm:w-18" />
          </CardActions>
        </div>
      </Card>
    </Skeleton>
  );
}

/** Keep private activity, settings and examples in the assistant's own views. */
export function AssistantCard({ hub, guide, onManage, onOpenSetup }: AssistantProps & { guide: ReactNode; onManage: AssistantNavigation['onChange'] }) {
  const { access } = useAuth();
  const { team } = useApp();
  const intent = useIntent();
  const { isDemoMode } = useDemo();
  const read = useRead(myAssistantRead(isDemoMode));
  const assistant = hub.access.assistantContent ? hub.assistant?.assistant : null;
  const troubleOf = useAgentTroubles();
  const isGuest = access?.role === 'guest';
  const canRequest = hub.access.assistantContent && !isGuest;
  const checkRequest = canRequest && !assistant && access?.role !== 'owner';
  const request = useRead(checkRequest ? assistantRequestRead(isDemoMode) : null);
  const Chat = ICONS.chats;
  const AiIcon = ICONS.ai;
  if (!hub.assistant) {
    if (read.failed) return <EmptyState framed variant="error" title="Could not load your assistant" onRetry={read.reload} />;
    return <AssistantSkeleton />;
  }
  if (!assistant) {
    const hint = assistantRequestHint(request.data);
    const canEnable = !hub.access.assistantContent && hub.access.setup && onOpenSetup;
    return (
      <Card title="Your assistant" icon={<AiIcon />} mobileActionRow action={guide}>
        {checkRequest && request.failed ? (
          <EmptyState compact variant="error" title="Could not check your request" onRetry={request.reload} />
        ) : checkRequest && !request.data ? (
          <Skeleton label="Checking your request" className="flex items-center justify-between gap-3">
            <Bone className="h-4 w-64 max-w-full" />
            <Bone className="h-8 w-24 shrink-0 rounded-lg" />
          </Skeleton>
        ) : (
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-sm text-zinc-400">{canRequest ? hint.summary : hub.access.assistantContent ? 'No assistant assigned.' : 'Personal assistants are off.'}</p>
            {canRequest && <Button size="sm" onClick={() => onManage('overview')}>{hint.action}</Button>}
            {canEnable && <Button size="sm" onClick={onOpenSetup}>Open Setup</Button>}
          </div>
        )}
      </Card>
    );
  }

  const working = assistant.state === 'working';
  const avatar = assistant.avatar_url === undefined ? team.find((person) => person.id === assistant.id)?.avatar : assistant.avatar_url;
  const manage = () => onManage('overview');
  const manageIntent = intent(() => void warmRead(myAiBudgetRead(isDemoMode)));
  return (
    <Card>
      <div className="flex flex-wrap items-center gap-3">
        <button type="button" {...manageIntent} onClick={manage}
          className="group flex min-w-0 flex-1 basis-56 items-center gap-3 rounded-lg text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500">
          <span className="sr-only">Manage</span>
          <AgentAvatar id={assistant.id} name={assistant.name} src={avatar} tone={assistant.avatar_tone} size="lg" />
          <span className="min-w-0 space-y-1">
            <span className="block text-xs text-zinc-400">Your assistant</span>
            <span className="flex flex-wrap items-center gap-2">
              <span className="wrap-anywhere text-base font-semibold text-white group-hover:underline">{assistant.name}</span>
              <AgentStatePill state={stateWithTrouble(ASSISTANT_STATE[assistant.state], troubleOf(assistant.id))} />
            </span>
            {hub.assistant?.capabilities?.configurable.includes('sort_inbox') && (
              <span className="block text-xs text-zinc-400">{sortingFor(assistant).summary}</span>
            )}
          </span>
        </button>
        <CardActions>
          {guide}
          <Button size="sm" variant="secondary" icon={<ICONS.settings size={15} aria-hidden="true" />} {...manageIntent} onClick={manage}>Manage</Button>
          {!isDemoMode && working && (
            <Button size="sm" icon={<Chat size={15} aria-hidden="true" />}
              onClick={() => openAsk({ agentId: assistant.id, context: null })}>Chat</Button>
          )}
        </CardActions>
      </div>
    </Card>
  );
}

export function YourAssistantTab({ hub, onOpenSetup, ...navigation }: AssistantNavigation & AssistantProps) {
  const { access, teamMemberId } = useAuth();
  const { isDemoMode } = useDemo();
  const read = useRead(myAssistantRead(isDemoMode));
  const view = hub.access.assistantContent ? hub.assistant : null;
  // An unanswered access check is not a removal. Keep the editor locally
  // until the same person gets a fresh answer, with all private panels concealed.
  const identity = [teamMemberId, access?.role, access?.status, isDemoMode].join('/');
  const checking = !hub.assistant && hub.access.assistant && access?.status === 'active';
  const session = useFormSnapshot(identity, checking ? undefined : view);
  const AiIcon = ICONS.ai;
  const offForOwner = !hub.access.assistantContent && access?.role === 'owner' && !!hub.assistant?.agents_on && !!onOpenSetup;
  const isGuest = access?.role === 'guest';
  const management = hub.access.companyAgents && !isGuest && !isDemoMode;

  if (session?.assistant) {
    const tools = (
      <Connections key={identity} chat={<AssistantChatCard connections={session.connections} assistantName={session.assistant.name} isDemo={isDemoMode} />} />
    );
    return <>
      <AssistantHome key={identity + '/' + session.assistant.id} {...navigation} view={session} assistant={session.assistant}
        management={management} checking={checking} tools={tools} />
      {checking && (read.failed ? (
        <EmptyState framed variant="error" title="Could not check assistant access" description="Try again to reopen this section." onRetry={read.reload} />
      ) : <AssistantDetailSkeleton section={navigation.section} isDemo={isDemoMode} management={management} />)}
    </>;
  }
  if (!hub.assistant && !read.failed) return <AssistantDetailSkeleton section={navigation.section} isDemo={isDemoMode} management={management} />;

  return (
    <div className="space-y-6">
      {!hub.assistant && read.failed ? (
        <EmptyState framed variant="error" title="Could not load your assistant" description="Check your connection and try again." onRetry={read.reload} />
      ) : view && !isGuest ? (
        <AssistantRequestCard label={view.label || 'Assistant'} />
      ) : offForOwner && (
        <EmptyState
          framed
          icon={<AiIcon />}
          title="Assistants are off"
          description="Turn them on in Setup to give yourself and your team an assistant of their own."
          action={<Button size="sm" variant="secondary" onClick={onOpenSetup}>Open Setup</Button>}
        />
      )}
      {!offForOwner && !read.failed && (!view || isGuest) && (
        <EmptyState framed icon={<AiIcon />} title={view ? 'No assistant assigned' : 'Assistants are off'}
          description="Ask an owner about getting an assistant." />
      )}
    </div>
  );
}
