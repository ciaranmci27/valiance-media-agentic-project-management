'use client';

import { Activity, lazy, Suspense, useRef, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { AlertTriangle, ChevronRight, Mail, Loader2, PauseCircle, RotateCcw } from 'lucide-react';
import { AgentAvatar } from '@/components/agent/AgentAvatar';
import { AssistantActivityBand } from '@/components/assistant/AssistantActivityBand';
import { AssistantSettingsCard } from '@/components/assistant/AssistantSettingsCard';
import { saveMyAssistant } from '@/components/assistant/assistant-api';
import { ShowMore } from '@/components/ui/ShowMore';
import { Button } from '@/components/ui/Button';
import { Pill } from '@/components/ui/Pill';
import { toast } from '@/components/ui/Toast';
import { Card, CardRow } from '@/components/ui/Card';
import { SkeletonRows } from '@/components/ui/Skeleton';
import { assistantTab, managementView, type ManagementView } from '@/lib/agent-sections';
import { ManagementSkeleton } from '@/components/agent/profile/ManagementSkeleton';
import { Tabs, tabId, tabPanelId } from '@/components/ui/Tabs';
import { useDiscardGuard } from '@/components/ui/useDiscardGuard';
import { AgentProfilePanel } from '@/components/ai/AgentProfilePanel';
import { profileDraftOf, type ProfileView } from '@/lib/agent-personalization';
import { ICONS } from '@/lib/icons';
import { useApp } from '@/lib/store';
import { openAsk } from '@/lib/chat/app-chat-client';
import { ExamplePrompts } from '@/components/ai/HowToUseMe';
import { hasPermission } from '@/lib/access-control';
import { ASSISTANT_VIEWS, ASSISTANT_VIEW_LABELS, aiHomeHref, assistantViewFrom, type AssistantView } from '@/lib/ai-home';
import { useAuth } from '@/lib/auth-context';
import { useDemo } from '@/lib/demo-context';
import { peekRead, useRead, warmReads } from '@/lib/query-cache';
import { agentAutonomyRead, myAssistantRead, personalizationRead, myAiBudgetRead, myAssistantActivityRead, myIdentitiesRead } from '@/lib/reads';
import { extendStepOf, myBudgetLine, myBudgetPill } from '@/lib/ai-budgets-ui';
import { ExtendBudget } from '@/components/ai/budgets/ExtendBudget';
import {
  BROKEN_WORDS, fixerWords, linkedFor, HOLD_WORDS, HOST_DOWN_WORDS, PERSON_STATE_WORDS, type AssistantDraft, type BrokenReason, type HoldReason, type MyAssistantView,
} from '@/lib/assistant';
import { EMPTY_SETUP, assistantExamples, setupProgress } from '@/lib/assistant-setup';
import { assistantMemoryRead } from './assistant-setup-client';
import { assistantAccessRead } from './AssistantAccessCard';
import { AssistantMemoryCard } from './AssistantMemoryCard';
import { AssistantSetupWizard } from './AssistantSetupWizard';

const ManagedAssistant = lazy(() => import('@/components/agent/profile/ManagedAssistant'));

type Assistant = NonNullable<MyAssistantView['assistant']>;

export type AssistantNavigation = {
  section: AssistantView;
  billing?: boolean;
  visible?: boolean;
  onChange: (view: AssistantView) => void;
};

/** Settings edits and setup steps survive a switch. Unopened views do no work. */
export function AssistantSections({ section: active, visible = true, checking, onChange, warm, keepProfileActive, agentId, billing, ...panels }: AssistantNavigation & {
  agentId?: string;
  warm?: (section: AssistantView) => void;
  keepProfileActive?: boolean;
  checking?: boolean;
  overview: ReactNode;
  activity?: ReactNode;
  profile?: ReactNode;
  memory?: ReactNode;
  settings?: ReactNode;
  connections: ReactNode;
}) {
  const parent = assistantTab(active);
  const managed = managementView(active);
  const [lastManaged, setLastManaged] = useState<ManagementView>();
  if (managed && managed !== lastManaged) setLastManaged(managed);
  const [visited, setVisited] = useState<AssistantView[]>([]);
  if (!visited.includes(active)) setVisited([...visited, active]);
  const local = { ...panels, access: null, projects: null, billing: null };
  const available = ASSISTANT_VIEWS.filter(key => local[key] != null || (agentId && (key === 'projects' || key === 'access' || (key === 'billing' && billing))));
  const views = (key: AssistantView) => {
    if (!agentId) return;
    if (key === 'activity') return [
      { key, label: 'Recent activity' }, { key: 'history', label: ASSISTANT_VIEW_LABELS.history }, { key: 'agent-runs', label: 'Runs' },
    ];
    if (key === 'settings') return [{ key, label: 'Capabilities and routines' }, { key: 'rules', label: 'Rules and limits' }];
  };
  return (
    <div className="space-y-6" hidden={checking}>
      <Tabs label="Assistant views" idPrefix="assistant" scrollable
        tabs={available.map(key => ({ key, label: ASSISTANT_VIEW_LABELS[key], views: views(key), warm: warm && (() => warm(key)) }))}
        active={parent} onChange={onChange} activeView={active} onViewChange={key => onChange(assistantViewFrom(key))} />
      {available.map(key => (
        <div key={key} role="tabpanel" id={managed && key === parent ? undefined : tabPanelId('assistant', key)}
          aria-labelledby={tabId('assistant', key)} hidden={key !== active || !!managed}>
          {local[key] && (!checking || key === 'profile') && (key === active || visited.includes(key)) && (
            <Activity mode={(visible && key === active) || (key === 'profile' && keepProfileActive) ? 'visible' : 'hidden'}>
              {local[key]}
            </Activity>
          )}
        </div>
      ))}
      {agentId && lastManaged && (lastManaged !== 'billing' || billing) && (
        <div role="tabpanel" id={managed ? tabPanelId('assistant', parent) : undefined}
          aria-labelledby={tabId('assistant', assistantTab(lastManaged))} hidden={!managed}>
          <Suspense fallback={<ManagementSkeleton view={lastManaged} />}>
            <ManagedAssistant agentId={agentId} view={lastManaged} visible={visible && !!managed && !checking} onChange={onChange} />
          </Suspense>
        </div>
      )}
    </div>
  );
}

export function AssistantOverviewCard({ identity, status, actions, prompts }: {
  identity: ReactNode;
  status?: ReactNode;
  actions: ReactNode;
  prompts?: ReactNode;
}) {
  return (
    <Card>
      <div className="flex flex-col gap-6 md:flex-row md:items-start">
        <div className={`min-w-0 flex-1 space-y-4 ${prompts ? 'md:max-w-sm' : ''}`}>
          <div className="flex items-center gap-3">{identity}</div>
          {status}
          <div className="card-toolbar grid auto-rows-fr grid-cols-2 gap-2 text-center empty:hidden [&>:last-child:nth-child(odd)]:col-span-2">
            {actions}
          </div>
        </div>
        {prompts && <div className="min-w-0 flex-1">{prompts}</div>}
      </div>
    </Card>
  );
}

export function AssistantHome({ view, assistant, tools, checking, management, ...navigation }: AssistantNavigation & {
  view: MyAssistantView;
  assistant: Assistant;
  tools: ReactNode;
  management: boolean;
  checking?: boolean;
}) {
  const { isDemoMode } = useDemo();
  const { access, teamMemberId } = useAuth();
  const { team } = useApp();
  const member = team.find((person) => person.id === assistant.id);
  const avatar = assistant.avatar_url === undefined ? member?.avatar || null : assistant.avatar_url;
  const isOwner = access?.role === 'owner';
  const guest = access?.role === 'guest';
  const manageBudgets = hasPermission(access, 'agents.budgets');
  const chatAvailable = view.connections.some(connection => connection.enabled);
  const needsSetup = chatAvailable && !assistant.setup?.finished_at && !assistant.setup?.deferred;
  const checkingSetup = !checking && navigation.visible !== false && (navigation.section === 'overview' || navigation.section === 'settings');
  const identities = useRead(needsSetup && checkingSetup ? myIdentitiesRead(isDemoMode) : null).data;
  const label = view.label || 'Assistant';
  const { capabilities } = view;
  const sorting = !!capabilities?.configurable.includes('sort_inbox');
  const examples = assistantExamples(capabilities);
  const progress = setupProgress(assistant.setup ?? EMPTY_SETUP, {
    hasInbox: assistant.has_personal_inbox,
    inboxAvailable: !!capabilities?.inboxSetup || sorting || !!capabilities?.configurable.includes('draft_replies'),
    hasControls: !!capabilities?.configurable.length || !!capabilities?.revocable.length,
    chatAvailable,
    chatLinked: view.connections.some((connection) => connection.enabled && !!linkedFor(connection, identities ?? [])),
  });
  const deferred = !!assistant.setup?.deferred && !progress.finished;
  // A hover can outlive the tab or an access change. Never warm from an old answer.
  const warm = (key: AssistantView) => {
    if (isDemoMode || navigation.visible === false || !teamMemberId || access?.status !== 'active'
      || access.member_id !== teamMemberId || peekRead(myAssistantRead(false)) !== view) return;
    if (guest && (key === 'profile' || key === 'settings')) return;
    switch (key) {
      case 'overview': return warmReads([myAiBudgetRead(false), ...(needsSetup ? [myIdentitiesRead(false)] : [])]);
      case 'profile': return warmReads([personalizationRead(assistant.id, teamMemberId + '/' + access.role)]);
      case 'activity': return warmReads([myAssistantActivityRead(false)]);
      case 'memory':
        if (capabilities?.configurable.includes('remember')) warmReads([assistantMemoryRead(false, teamMemberId)]);
        return;
      case 'connections': return warmReads([myIdentitiesRead(false)]);
      case 'settings': return warmReads([
        agentAutonomyRead(assistant.id),
        assistantAccessRead(teamMemberId, assistant.id),
      ]);
    }
  };
  const [savingSort, setSavingSort] = useState(false);
  const [restarting, setRestarting] = useState(false);

  const [dirty, setDirty] = useState(false);
  const [profileKey, setProfileKey] = useState(0);
  // History and the outer AI tabs keep visited panels mounted. Explicit
  // discard also replaces the hidden editor so a return starts clean.
  const afterDiscard = useRef<() => void>(null);
  const guard = useDiscardGuard(dirty, () => {
    setDirty(false);
    setProfileKey((key) => key + 1);
    afterDiscard.current?.();
  }, 'Your profile edits have not been saved. Leaving discards them.', { links: true });
  const change = (next: AssistantView) => {
    if (next === navigation.section) return;
    if (navigation.section !== 'profile' || !dirty) return navigation.onChange(next);
    afterDiscard.current = () => navigation.onChange(next);
    guard.requestClose();
  };

  const again = async () => {
    setRestarting(true);
    try {
      await saveMyAssistant(false, { setup: deferred ? { deferred: false } : { reset: true } });
      navigation.onChange('overview');
    } catch (error) {
      toast('error', error instanceof Error ? error.message : 'Could not start again. Try again.');
    } finally {
      setRestarting(false);
    }
  };

  const restart = () => {
    if (!dirty) return void again();
    afterDiscard.current = again;
    guard.requestClose();
  };

  const setup = !progress.finished && !deferred ? (
    <div className="space-y-6">
      <StatusLines assistant={assistant} isOwner={isOwner} manageBudgets={manageBudgets} problemsOnly />
      <AssistantSetupWizard view={view} assistant={assistant} progress={progress} label={label} isDemo={isDemoMode} />
    </div>
  ) : null;

  const working = assistant.state === 'working';
  const Chat = ICONS.chats;
  const overview = (
    <AssistantOverviewCard
      identity={(
        <>
          <AgentAvatar id={assistant.id} name={assistant.name} src={avatar} tone={assistant.avatar_tone} size="lg" />
          <div className="min-w-0 space-y-1">
            <h2 className="wrap-anywhere text-base font-semibold text-white">{assistant.name}</h2>
            <Pill tone={working ? 'good' : assistant.state === 'broken' ? 'problem' : 'waiting'} dot>
              {PERSON_STATE_WORDS[assistant.state]}
            </Pill>
          </div>
        </>
      )}
      status={<StatusLines assistant={assistant} isOwner={isOwner} manageBudgets={manageBudgets} />}
      actions={(
        <>
          {sorting && <Button size="sm" variant="secondary" href={aiHomeHref('assistant', { view: 'settings' }, 'sort-inbox')}>Choose inboxes</Button>}
          {deferred && <Button size="sm" variant="secondary" disabled={restarting} onClick={restart}>Continue setup</Button>}
          {!isDemoMode && working && (
            <Button size="sm" icon={<Chat size={15} aria-hidden="true" />}
              onClick={() => openAsk({ agentId: assistant.id, context: null })}>Chat</Button>
          )}
        </>
      )}
      prompts={working && examples.length > 0 && (
        <ExamplePrompts agentId={assistant.id} examples={examples} chatWorks={!isDemoMode} />
      )}
    />
  );

  const demo: ProfileView | undefined = isDemoMode ? {
    agent_id: assistant.id, personal: true, revision: 'demo', avatar_url: avatar,
    can_edit: true, can_edit_style: true, can_edit_timezone: false,
    draft: profileDraftOf({
      name: assistant.name, title: member?.title, timezone: team.find((person) => person.id === teamMemberId)?.timezone,
    }, { ...assistant.preferences, avatar_tone: assistant.avatar_tone }, true),
    preview: { available: false, reason: null, delivery: '' },
  } : undefined;
  const settings = (
    <AssistantSettingsCard assistant={assistant} capabilities={capabilities} isDemo={isDemoMode} savingSort={savingSort} onSavingSort={setSavingSort}
        action={!isDemoMode && (deferred || progress.finished) && (
          <Button size="sm" variant="secondary" onClick={restart} disabled={restarting} icon={<RotateCcw size={13} aria-hidden="true" />}>
            {deferred ? 'Continue setup' : 'Run setup again'}
          </Button>
        )} />
  );
  return (
    <>
      <AssistantSections agentId={management ? assistant.id : undefined} billing={navigation.billing} checking={checking} section={navigation.section} visible={navigation.visible} onChange={change} warm={warm} keepProfileActive={dirty}
        overview={setup ?? overview} settings={settings} connections={tools}
        profile={guest ? null : (
          <div id="assistant-profile" className="scroll-mt-24">
            <AgentProfilePanel personal checking={checking} key={profileKey} agentId={assistant.id} allowEmail={capabilities?.configurable.includes('draft_replies')} onDirtyChange={setDirty} demo={demo} />
          </div>
        )}
        activity={<PersonalActivity showInbox={sorting} assistantName={assistant.name} isDemo={isDemoMode}
          canDraft={!!capabilities?.configurable.includes('draft_replies')} />}
        memory={capabilities?.configurable.includes('remember') ? (
          <AssistantMemoryCard assistantName={assistant.name} canWrite={capabilities.actions.includes('memory.write')}
            isDemo={isDemoMode} onOpenSettings={() => change('settings')} />
        ) : null} />
      {guard.dialog}
    </>
  );
}

// Both lists use the same cached response, including undo and refresh.
function PersonalActivity({ showInbox, assistantName, isDemo, canDraft }: {
  showInbox: boolean; assistantName: string; isDemo: boolean; canDraft: boolean;
}) {
  const read = useRead(myAssistantActivityRead(isDemo));
  const drafts = canDraft ? read.data?.drafts : null;
  const paired = !!drafts?.length || (canDraft && read.loading && !read.data);
  return (
    <div className="@container">
      <CardRow className={paired ? '@[52rem]:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]' : ''}>
        <AssistantActivityBand showInbox={showInbox} assistantName={assistantName} isDemo={isDemo} paired={paired} />
        {paired && <DraftReviews drafts={drafts} />}
      </CardRow>
    </div>
  );
}

function DraftReviews({ drafts }: { drafts?: readonly AssistantDraft[] | null }) {
  const [shown, setShown] = useState(10);
  if (!drafts) return <Card title="Reply drafts" icon={<Mail />} bodyClassName="">
    <SkeletonRows label="Loading reply drafts" action className="border-t border-white/[0.06]" />
  </Card>;
  return (
    <Card id="assistant-reply-drafts" title="Reply drafts" icon={<Mail />} scrollBody bodyClassName="@[52rem]:max-h-[clamp(20rem,55dvh,40rem)] @[52rem]:overflow-y-auto">
      <ul className="divide-y divide-white/[0.06] border-t border-white/[0.06]">
        {drafts.slice(0, shown).map((draft) => {
          const target = new URLSearchParams({ thread: draft.thread_id });
          if (draft.message_id) target.set('message', draft.message_id);
          return (
            <li key={draft.id}>
              <Link href={`/inbox?${target}`} prefetch={false}
                className="flex items-center gap-3 px-4 py-3 hover:bg-white/[0.04] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand-500 lg:px-5">
                <span className="min-w-0 flex-1 line-clamp-2 wrap-anywhere text-sm text-zinc-200">{draft.subject || 'No subject'}</span>
                <span className="inline-flex items-center gap-1 text-xs font-medium text-zinc-400">
                  Review <ChevronRight size={15} aria-hidden="true" />
                </span>
              </Link>
            </li>
          );
        })}
      </ul>
      <ShowMore shown={Math.min(shown, drafts.length)} total={drafts.length} step={10} onMore={() => setShown((count) => count + 10)}
        noun="drafts" className="border-t border-white/[0.06]" />
    </Card>
  );
}

// Setup shows a quiet recovery note. After setup, surface problems and their actions beside the assistant.
function StatusLines({ assistant, isOwner, manageBudgets, problemsOnly = false }: { assistant: Assistant; isOwner: boolean; manageBudgets: boolean; problemsOnly?: boolean }) {
  const { isDemoMode } = useDemo();
  const budget = useRead(myAiBudgetRead(isDemoMode)).data?.budget ?? null;
  const [resuming, setResuming] = useState(false);
  const resume = async () => {
    setResuming(true);
    try {
      await saveMyAssistant(false, { paused: false });
    } catch (error) {
      toast('error', error instanceof Error ? error.message : 'Could not resume. Try again.');
    } finally {
      setResuming(false);
    }
  };
  const fixer = !isOwner && assistant.fixer === 'settings' ? 'Ask an owner to check its connection.' : fixerWords(assistant.fixer);
  const broken = assistant.state === 'broken';
  const budgetPill = budget ? myBudgetPill(budget) : null;
  return (
    <>
      {assistant.state === 'paused' && (
        <div className="flex flex-wrap items-center gap-3">
          <p className="text-sm text-zinc-300">You paused {assistant.name}. Resume to let it pick up waiting chat messages.</p>
          <Button disabled={isDemoMode || resuming} size="sm" onClick={() => void resume()}>Resume assistant</Button>
        </div>
      )}
      {budget && budgetPill && (
        <p role="status" className="flex flex-wrap items-center gap-2 text-sm text-zinc-400">
          <Pill tone={budgetPill.tone} dot>{budgetPill.label}</Pill>
          <span>{myBudgetLine(budget)}</span>
        </p>
      )}
      {/* During setup a broken connection is not an alarm: the person has not met it yet and
          cannot fix it. A calm note says who is on it and that setup can go on meanwhile. */}
      {broken && assistant.reason && problemsOnly && (
        <div role="status" className="flex flex-wrap items-start gap-3 rounded-xl bg-white/[0.04] px-4 py-3">
          <PauseCircle size={16} className="mt-0.5 flex-shrink-0 text-zinc-400" aria-hidden="true" />
          <p className="min-w-0 flex-1 text-sm text-zinc-300">
            {assistant.name} can&apos;t start yet. {fixer} You can still finish setting it up.
          </p>
          {assistant.fixer === 'settings' && isOwner && <Button size="sm" variant="secondary" href={aiHomeHref('setup', {}, 'assistant-service')}>Check connection</Button>}
        </div>
      )}
      {broken && assistant.reason && !problemsOnly && (
        <div role="status" className="flex flex-wrap items-start gap-3 rounded-xl bg-amber-500/[0.14] px-4 py-3">
          <AlertTriangle size={16} className="mt-0.5 flex-shrink-0 text-amber-300" aria-hidden="true" />
          <div className="min-w-0 flex-1 space-y-0.5">
            <p className="text-sm font-medium text-amber-300">{assistant.name} is not working.</p>
            <p className="text-sm text-zinc-200">{assistant.reason === 'key_lapsed' ? 'Its connection expired or was removed.' : BROKEN_WORDS[assistant.reason as BrokenReason]} {fixer}</p>
          </div>
          {assistant.fixer === 'settings' && isOwner && <Button size="sm" variant="secondary" href={aiHomeHref('setup', {}, 'assistant-service')}>Check connection</Button>}
        </div>
      )}
      {assistant.state === 'on_hold' && assistant.reason && (
        <div role="status" className="flex flex-wrap items-start gap-3 rounded-xl bg-white/[0.04] px-4 py-3">
          <PauseCircle size={16} className="mt-0.5 flex-shrink-0 text-zinc-400" aria-hidden="true" />
          <p className="min-w-0 flex-1 text-sm text-zinc-300">
            {HOLD_WORDS[assistant.reason as HoldReason].person}
            {assistant.host_down && ` ${HOST_DOWN_WORDS} ${fixer}`}
          </p>
          {assistant.host_down && isOwner && <Button size="sm" variant="secondary" href={aiHomeHref('setup', {}, 'assistant-service')}>Check connection</Button>}
          {assistant.reason === 'budget_used_up' && manageBudgets && budget?.state === 'used_up' && (
            <ExtendBudget undo="toast" target={{
              subjectId: budget.subject.id,
              // Your own budget (you with your assistants) reads "your budget"; an assistant's own, its name.
              name: budget.subject.kind === 'person' ? 'you' : budget.subject.name,
              periodStart: budget.period_start,
              stepUsd: extendStepOf(budget),
            }} />
          )}
        </div>
      )}
      {assistant.state === 'getting_ready' && (
        <div role="status" className="flex items-start gap-3 rounded-xl bg-white/[0.04] px-4 py-3">
          <Loader2 size={16} className="mt-0.5 flex-shrink-0 animate-spin text-zinc-400 motion-reduce:animate-none" aria-hidden="true" />
          <p className="text-sm text-zinc-300">{assistant.name} is getting ready. This takes a few minutes.</p>
        </div>
      )}
    </>
  );
}
