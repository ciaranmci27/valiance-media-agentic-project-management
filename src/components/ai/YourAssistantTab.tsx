'use client';

import type { ReactNode } from 'react';
import { useFillHeight } from '@/lib/use-fill-height';
import { useFormSnapshot } from '@/lib/use-form-snapshot';
import { AgentAvatar } from '@/components/agent/AgentAvatar';
import { Card, CardActions, CardRow } from '@/components/ui/Card';
import { Pill } from '@/components/ui/Pill';
import { assistantPanel, managementView } from '@/lib/agent-sections';
import { ManagementSkeleton } from '@/components/agent/profile/ManagementSkeleton';
import { connectionBlock } from './assistant/assistant-view';
import { sortingFor } from './assistant/inbox-status';
import { PERSON_STATE_WORDS } from '@/lib/assistant';
import { openAsk } from '@/lib/chat/app-chat-client';
import { useApp } from '@/lib/store';
import { ASSISTANT_VIEW_LABELS, type AssistantView } from '@/lib/ai-home';
import { ProfileSkeleton } from './AgentProfilePanel';
import { ActivitySkeleton } from '@/components/assistant/AssistantActivityBand';
import { AssistantSettingsSkeleton } from '@/components/assistant/AssistantSettingsCard';
import { MemorySkeleton } from './assistant/AssistantMemoryCard';
import { AssistantChatCard, ChatAccountsSkeleton } from '@/components/assistant/AssistantChatCard';
import { AssistantHome, AssistantOverviewCard, AssistantSections, type AssistantNavigation } from './assistant/AssistantHome';
import { AssistantRequestCard } from './assistant/AssistantRequestCard';
import { assistantRequestRead } from './assistant/assistant-setup-client';
import { assistantRequestHint } from '@/lib/assistant-setup';
import { Bone, Skeleton } from '@/components/ui/Skeleton';
import { Button } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import { ICONS } from '@/lib/icons';
import { ApiKeysSection, PersonalKeysSkeleton } from '@/components/settings/ApiKeysSection';
import { ConnectAiSection, ConnectAiSkeleton } from '@/components/settings/ConnectAiSection';
import { SectionsAsCards } from '@/components/settings/SettingsSectionHeader';
import { connectScopesFor } from '@/lib/connect-ai';
import { useAuth } from '@/lib/auth-context';
import { useDemo } from '@/lib/demo-context';
import { useRead, warmRead } from '@/lib/query-cache';
import { myAiBudgetRead, myAssistantRead, myConnectionsRead, useIntent } from '@/lib/reads';
import type { AiHub } from '@/lib/use-ai-hub';

type AssistantProps = {
  hub: AiHub;
  onOpenSetup?: () => void;
};

function useGuestTools(check: boolean, demo: boolean) {
  const { access } = useAuth();
  const eligible = check && connectScopesFor(access).length > 0;
  const read = useRead(eligible ? myConnectionsRead(demo) : null);
  const usable = eligible && !!read.data && !connectionBlock(read.data);
  const notice = read.loading ? (
    <Skeleton label="Checking AI connections"><Bone className="h-4 w-48 max-w-full" /></Skeleton>
  ) : read.failed ? (
    <EmptyState compact variant="error" title="Could not check AI connections" onRetry={read.reload} />
  ) : null;
  return { usable, notice };
}

/** When only two columns fit, keep the personal list beside both connection cards. */
function Connections({ chat, apps, keys }: { chat?: ReactNode; apps?: ReactNode; keys?: ReactNode }) {
  const { ref, style } = useFillHeight<HTMLDivElement>({ min: 400 });
  const count = [chat, apps, keys].filter(Boolean).length;
  const columns = count === 3 ? '@[44rem]:grid-cols-2 @[68rem]:grid-cols-3' : count === 2 ? '@[44rem]:grid-cols-2' : '';
  return (
    <div ref={ref} style={style} className="@container">
      <SectionsAsCards>
        {/* A minimum lets expanded setup instructions grow the row on short screens. */}
        <CardRow className={`${columns} lg:@[44rem]:min-h-[var(--fill-h)]`}>
          {chat}
          {apps}
          {keys && <div className={count === 3 ? '@[44rem]:col-start-2 @[44rem]:row-start-1 @[44rem]:row-span-2 @[68rem]:col-start-3 @[68rem]:row-span-1' : ''}>{keys}</div>}
        </CardRow>
      </SectionsAsCards>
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
        {ASSISTANT_VIEW_LABELS[panel]}
      </div>
      {managed && <ManagementSkeleton view={managed} />}
      {section === 'profile' && <ProfileSkeleton personal isDemo={isDemo} />}
      {panel === 'activity' && <ActivitySkeleton />}
      {management && section === 'activity' && <ManagementSkeleton view="history" />}
      {section === 'memory' && <MemorySkeleton isDemo={isDemo} />}
      {section === 'connections' && (
        <Connections chat={<ChatAccountsSkeleton />}
          apps={(!guest || connectScopesFor(access).length > 0) && <ConnectAiSkeleton />}
          keys={!guest && !isDemo && <PersonalKeysSkeleton />} />
      )}
      {panel === 'settings' && <AssistantSettingsSkeleton />}
      {management && section === 'settings' && <ManagementSkeleton view="rules" />}
      {section === 'overview' && (
        <Skeleton label="Loading overview">
          <AssistantOverviewCard
            identity={(
              <>
                <Bone className="h-14 w-14 shrink-0 rounded-full!" />
                <div className="space-y-2">
                  <Bone className="h-4 w-24" />
                  <Bone className="h-5 w-16 rounded-full!" />
                </div>
              </>
            )}
            actions={[0, 1].map(i => <Bone key={i} className="h-9 rounded-lg" />)}
            prompts={(
              <div className="space-y-2">
                <Bone className="h-4 w-20" />
                {[0, 1, 2].map(i => <Bone key={i} className="h-10 rounded-lg" />)}
              </div>
            )}
          />
        </Skeleton>
      )}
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
  const isGuest = access?.role === 'guest';
  const guestTools = useGuestTools(isGuest && !!hub.assistant && !assistant, isDemoMode);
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
      <Card title="Your assistant" icon={<AiIcon />} mobileActionRow action={(!isGuest || guestTools.usable) && (
        <CardActions>
          {guide}
          <Button size="sm" variant="secondary" onClick={() => onManage('connections')}>Connections</Button>
        </CardActions>
      )}>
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
        {guestTools.notice}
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
              <Pill tone={working ? 'good' : assistant.state === 'broken' ? 'problem' : 'waiting'} dot>
                {PERSON_STATE_WORDS[assistant.state]}
              </Pill>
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

export function YourAssistantTab({ hub, anchor, onOpenSetup, ...navigation }: AssistantNavigation & AssistantProps & {
  anchor: string;
}) {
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
  const canMakeKeys = !!teamMemberId && access?.status === 'active' && !isDemoMode && !isGuest;
  const guestTools = useGuestTools(navigation.visible !== false && isGuest && !!hub.assistant && (!view?.assistant || navigation.section === 'connections'), isDemoMode);
  const tools = (
    <Connections key={identity}
      chat={view?.assistant && <AssistantChatCard connections={view.connections} assistantName={view.assistant.name} isDemo={isDemoMode} />}
      apps={guestTools.notice ? <Card title="Connect AI" icon={<AiIcon />}>{guestTools.notice}</Card> : (!isGuest || guestTools.usable) && (
        <ConnectAiSection canMakeKeys={canMakeKeys} onlyWhenUsable={isGuest} anchor={anchor} />
      )}
      keys={canMakeKeys && <ApiKeysSection scope="mine" />}
    />
  );

  if (session?.assistant) {
    return <>
      <AssistantHome key={identity + '/' + session.assistant.id} {...navigation} view={session} assistant={session.assistant}
        management={management} checking={checking} tools={tools} />
      {checking && (read.failed ? (
        <EmptyState framed variant="error" title="Could not check assistant access" description="Try again to reopen this section." onRetry={read.reload} />
      ) : <AssistantDetailSkeleton section={navigation.section} isDemo={isDemoMode} management={management} />)}
    </>;
  }
  if (!hub.assistant && !read.failed) return <AssistantDetailSkeleton section={navigation.section} isDemo={isDemoMode} management={management} />;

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
          description={!isGuest || guestTools.usable ? 'You can still manage your own AI connections.' : 'Ask an owner about getting an assistant.'} />
      )}
      {isGuest && tools}
    </div>
  );
  // Guest tools can be unavailable. Never send a guest to an empty Connections view.
  return isGuest ? overview : <AssistantSections {...navigation} overview={overview} connections={tools} />;
}
