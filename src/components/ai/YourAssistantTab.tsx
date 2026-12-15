'use client';

import { useState } from 'react';
import { NeedsYouView } from '@/components/agent/NeedsYouView';
import { AssistantChatCard } from '@/components/assistant/AssistantChatCard';
import { AssistantHome, AssistantSections, type AssistantNavigation } from './assistant/AssistantHome';
import { AssistantRequestCard } from './assistant/AssistantRequestCard';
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

export function YourAssistantTab({ hub, anchor, onOpenTask, onOpenSetup, ...navigation }: AssistantNavigation & {
  hub: AiHub;
  anchor: string;
  onOpenTask: (taskId: string) => void;
  onOpenSetup?: () => void;
}) {
  const { access } = useAuth();
  const { isDemoMode } = useDemo();
  const read = useRead(myAssistantRead(isDemoMode));
  const view = hub.access.assistantContent ? hub.assistant : null;
  const AiIcon = ICONS.ai;
  const offForOwner = !hub.access.assistantContent && access?.role === 'owner' && !!hub.assistant?.agents_on && !!onOpenSetup;
  const isGuest = access?.role === 'guest';
  const canMakeKeys = !isDemoMode && !isGuest;
  const hasNeeds = hub.mine.items.length > 0;
  const needs = <NeedsYouView scope="mine" needs={hub.mine.needs} items={hub.mine.items} drafts={hub.mine.drafts}
    onOpenTask={onOpenTask} bare={isGuest && !hasNeeds} />;
  // A bookmarked section expands its instructions, even when Connections was already visited.
  const [previousAnchor, setPreviousAnchor] = useState(anchor);
  const [showGuide, setShowGuide] = useState(anchor === 'connect-ai');
  const [showKeys, setShowKeys] = useState(anchor === 'my-keys');
  if (previousAnchor !== anchor) {
    setPreviousAnchor(anchor);
    if (anchor === 'connect-ai') setShowGuide(true);
    if (anchor === 'my-keys') setShowKeys(true);
  }
  const tools = (
    <div className="space-y-6">
      <SectionsAsCards>
        {view?.assistant && <AssistantChatCard connections={view.connections} assistantName={view.assistant.name} isDemo={isDemoMode} />}
        <ConnectAiSection canMakeKeys={canMakeKeys} onlyWhenUsable={isGuest} showGuide={showGuide} onToggleGuide={() => setShowGuide(!showGuide)} />
        {canMakeKeys && <ApiKeysSection scope="mine" expanded={showKeys} onToggle={() => setShowKeys(!showKeys)} />}
      </SectionsAsCards>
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
      needs={needs} hasNeeds={hasNeeds} tools={tools} />;
  }

  // Even while assistants are off, people can answer questions and manage their own tools.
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
      {hasNeeds && needs}
      {!hasNeeds && !offForOwner && !read.failed && (!view || isGuest) && needs}
      {isGuest && tools}
    </div>
  );
  // Guest tools can be unavailable. Never send a guest to an empty Connections view.
  return isGuest ? overview : <AssistantSections {...navigation} overview={overview} connections={tools} />;
}
