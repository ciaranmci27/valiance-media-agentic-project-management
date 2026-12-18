'use client';

import { useState } from 'react';
import { AgentAvatar } from '@/components/agent/AgentAvatar';
import { Card } from '@/components/ui/Card';
import { Pill } from '@/components/ui/Pill';
import { sortingFor } from './assistant/inbox-status';
import { PERSON_STATE_WORDS } from '@/lib/assistant';
import { openAsk } from '@/lib/chat/app-chat-client';
import { useApp } from '@/lib/store';
import { AssistantChatCard } from '@/components/assistant/AssistantChatCard';
import { AssistantHome, AssistantSections, type AssistantNavigation } from './assistant/AssistantHome';
import { AssistantRequestCard } from './assistant/AssistantRequestCard';
import { assistantRequestRead } from './assistant/assistant-setup-client';
import { assistantRequestHint } from '@/lib/assistant-setup';
import { Bone, Skeleton } from '@/components/projects/TabLayout';
import { Button } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import { ICONS } from '@/lib/icons';
import { ApiKeysSection } from '@/components/settings/ApiKeysSection';
import { ConnectAiSection } from '@/components/settings/ConnectAiSection';
import { SectionsAsCards } from '@/components/settings/SettingsSectionHeader';
import { useAuth } from '@/lib/auth-context';
import { useDemo } from '@/lib/demo-context';
import { useRead } from '@/lib/query-cache';
import { myAssistantRead } from '@/lib/reads';
import type { AiHub } from '@/lib/use-ai-hub';

type AssistantProps = {
  hub: AiHub;
  onOpenSetup?: () => void;
};

/** Keep private activity, settings and examples in the assistant's own views. */
export function AssistantCard({ hub, onManage, onOpenSetup }: AssistantProps & { onManage: AssistantNavigation['onChange'] }) {
  const { access } = useAuth();
  const { team } = useApp();
  const { isDemoMode } = useDemo();
  const read = useRead(myAssistantRead(isDemoMode));
  const assistant = hub.access.assistantContent ? hub.assistant?.assistant : null;
  const canRequest = hub.access.assistantContent && access?.role !== 'guest';
  const checkRequest = canRequest && !assistant && access?.role !== 'owner';
  const request = useRead(checkRequest ? assistantRequestRead(isDemoMode) : null);
  const Chat = ICONS.chats;
  const AiIcon = ICONS.ai;
  if (!hub.assistant) {
    if (read.failed) return <EmptyState framed variant="error" title="Could not load your assistant" onRetry={read.reload} />;
    return <Skeleton label="Loading your assistant"><Bone className="h-24 w-full" /></Skeleton>;
  }
  if (!assistant) {
    const hint = assistantRequestHint(request.data);
    const canEnable = !hub.access.assistantContent && hub.access.setup && onOpenSetup;
    return (
      <Card title="Your assistant" icon={<AiIcon />} action={
        <Button size="sm" variant="secondary" onClick={() => onManage('connections')}>Connections</Button>
      }>
        {checkRequest && request.failed ? (
          <EmptyState compact variant="error" title="Could not check your request" onRetry={request.reload} />
        ) : checkRequest && !request.data ? (
          <Skeleton label="Checking your request"><Bone className="h-8 w-64 max-w-full" /></Skeleton>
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
  return (
    <Card>
      <div className="flex flex-wrap items-center gap-3">
        <button type="button" onClick={manage}
          className="group flex min-w-0 flex-1 basis-56 items-center gap-3 rounded-lg text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500">
          <span className="sr-only">Manage</span>
          <AgentAvatar id={assistant.id} name={assistant.name} src={avatar} tone={assistant.avatar_tone} size="lg" />
          <span className="min-w-0 space-y-1">
            <span className="block text-xs text-zinc-400">Your assistant</span>
            <span className="flex flex-wrap items-center gap-2">
              <span className="wrap-anywhere text-base font-semibold text-white group-hover:underline">{assistant.name}</span>
              <Pill tone={working ? 'good' : assistant.state === 'broken' ? 'problem' : 'waiting'} dot>
                {PERSON_STATE_WORDS[assistant.state]}
              </Pill>
            </span>
            {hub.assistant?.capabilities?.configurable.includes('sort_inbox') && (
              <span className="block text-xs text-zinc-400">{sortingFor(assistant).summary}</span>
            )}
          </span>
        </button>
        <div className="ml-auto flex items-center gap-2">
          <Button size="sm" variant="secondary" onClick={manage}>Manage</Button>
          {!isDemoMode && working && (
            <Button size="sm" icon={<Chat size={15} aria-hidden="true" />}
              onClick={() => openAsk({ agentId: assistant.id, context: null })}>Chat</Button>
          )}
        </div>
      </div>
    </Card>
  );
}

export function YourAssistantTab({ hub, anchor, onOpenSetup, ...navigation }: AssistantNavigation & AssistantProps & {
  anchor: string;
}) {
  const { access } = useAuth();
  const { isDemoMode } = useDemo();
  const read = useRead(myAssistantRead(isDemoMode));
  const view = hub.access.assistantContent ? hub.assistant : null;
  const AiIcon = ICONS.ai;
  const offForOwner = !hub.access.assistantContent && access?.role === 'owner' && !!hub.assistant?.agents_on && !!onOpenSetup;
  const isGuest = access?.role === 'guest';
  const canMakeKeys = !isDemoMode && !isGuest;
  // A bookmarked section expands its instructions, even when Connections was already visited.
  const [previousAnchor, setPreviousAnchor] = useState(anchor);
  const [showGuide, setShowGuide] = useState(anchor === 'connect-ai');
  const [showKeys, setShowKeys] = useState(anchor === 'my-keys');
  const [advanced, setAdvanced] = useState(showKeys || showGuide);
  if (previousAnchor !== anchor) {
    if (anchor === 'connect-ai' || anchor === 'my-keys') setAdvanced(true);
    setPreviousAnchor(anchor);
    if (anchor === 'connect-ai') setShowGuide(true);
    if (anchor === 'my-keys') setShowKeys(true);
  }
  const tools = (
    <div className="space-y-6">
      <SectionsAsCards>
        {view?.assistant && <AssistantChatCard connections={view.connections} assistantName={view.assistant.name} isDemo={isDemoMode} />}
      </SectionsAsCards>
      <details className="space-y-4" open={isGuest || advanced} onToggle={event => setAdvanced(event.currentTarget.open)}>
        <summary className="cursor-pointer text-sm font-medium text-zinc-300">Advanced</summary>
        <SectionsAsCards>
          <ConnectAiSection canMakeKeys={canMakeKeys} onlyWhenUsable={isGuest} showGuide={showGuide} onToggleGuide={() => setShowGuide(!showGuide)} />
          {canMakeKeys && <ApiKeysSection scope="mine" expanded={showKeys} onToggle={() => setShowKeys(!showKeys)} />}
        </SectionsAsCards>
      </details>
    </div>
  );

  if (!hub.assistant && !read.failed) {
    return (
      <Skeleton label="Loading your assistant" className="space-y-6">
        <Bone className="h-9 w-64" />
        <Bone className="h-40 w-full" />
      </Skeleton>
    );
  }
  if (view?.assistant) {
    return <AssistantHome key={view.assistant.id} {...navigation} view={view} assistant={view.assistant}
      tools={tools} />;
  }

  // Even while assistants are off, people can manage their own tools.
  const overview = (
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
          description="You can still manage your own AI connections." />
      )}
      {isGuest && tools}
    </div>
  );
  // Guest tools can be unavailable. Never send a guest to an empty Connections view.
  return isGuest ? overview : <AssistantSections {...navigation} overview={overview} connections={tools} />;
}
