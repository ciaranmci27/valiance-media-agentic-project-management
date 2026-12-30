'use client';

import { Activity, lazy, Suspense, useEffect, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { AlertTriangle, ChevronRight, Mail, Loader2, PauseCircle } from 'lucide-react';
import { AgentNav } from '@/components/agent/AgentPage';
import { AgentTroubleNotice, ChatBotNotices } from '@/components/agent/AgentTroubleNotice';
import { AssistantActivityBand } from '@/components/assistant/AssistantActivityBand';
import { AssistantAbilities } from '@/components/assistant/AssistantSettingsCard';
import { saveMyAssistant } from '@/components/assistant/assistant-api';
import { ShowMore } from '@/components/ui/ShowMore';
import { Button } from '@/components/ui/Button';
import { Pill } from '@/components/ui/Pill';
import { toast } from '@/components/ui/Toast';
import { Card, CardRow } from '@/components/ui/Card';
import { SkeletonRows } from '@/components/ui/Skeleton';
import { agentTabOf, assistantPanel, pairedManagement, type ManagementView } from '@/lib/agent-sections';
import { ManagementSkeleton } from '@/components/agent/profile/ManagementSkeleton';
import { tabId, tabPanelId } from '@/components/ui/Tabs';
import { useDiscardGuard } from '@/components/ui/useDiscardGuard';
import { AgentProfilePanel } from '@/components/ai/AgentProfilePanel';
import { profileDraftOf, type ProfileView } from '@/lib/agent-personalization';
import { isAccountTrouble } from '@/lib/agent-trouble';
import { ICONS } from '@/lib/icons';
import { useAgentTroubles } from '@/lib/use-agent-troubles';
import { useApp } from '@/lib/store';
import { ExamplePrompts } from '@/components/ai/HowToUseMe';
import { hasPermission } from '@/lib/access-control';
import { ASSISTANT_VIEWS, type AssistantView } from '@/lib/ai-home';
import { useAuth } from '@/lib/auth-context';
import { useDemo } from '@/lib/demo-context';
import { peekRead, useRead, warmReads } from '@/lib/query-cache';
import { agentAutonomyRead, myAssistantRead, personalizationRead, myAiBudgetRead, myAssistantActivityRead, myIdentitiesRead } from '@/lib/reads';
import { extendStepOf, myBudgetLine, myBudgetPill } from '@/lib/ai-budgets-ui';
import { ExtendBudget } from '@/components/ai/budgets/ExtendBudget';
import {
  BROKEN_WORDS, fixerWords, HOLD_WORDS, HOST_DOWN_WORDS, type AssistantDraft, type BrokenReason, type HoldReason, type MyAssistantView,
} from '@/lib/assistant';
import { assistantExamples, assistantSetupStatus } from '@/lib/assistant-setup';
import { ASSISTANT_SETUP_PATH, COMPANY_AI_SETUP_PATH } from '@/lib/setup/gate';
import { assistantMemoryRead } from './assistant-setup-client';
import { assistantAccessRead } from './AssistantAccessCard';
import { AssistantMemoryCard } from './AssistantMemoryCard';
import { sortingFor } from './inbox-status';

const ManagedAssistant = lazy(() => import('@/components/agent/profile/ManagedAssistant'));

type Assistant = NonNullable<MyAssistantView['assistant']>;

export type AssistantNavigation = {
  section: AssistantView;
  visible?: boolean;
  onChange: (view: AssistantView) => void;
};

/** Settings edits and setup steps survive a switch. Unopened views do no work. */
export function AssistantSections({ section: active, visible = true, checking, onChange, warm, keepProfileActive, agentId, ...panels }: AssistantNavigation & {
  agentId?: string;
  warm?: (section: AssistantView) => void;
  keepProfileActive?: boolean;
  checking?: boolean;
  overview: ReactNode;
  profile?: ReactNode;
  settings?: ReactNode;
  connections: ReactNode;
}) {
  const parent = assistantPanel(active);
  // Share the page, never the permission check. Personal controls and feeds
  // remain available while management access is being verified.
  const managed = agentId ? pairedManagement(active) : undefined;
  const [lastManaged, setLastManaged] = useState<ManagementView>();
  if (managed && managed !== lastManaged) setLastManaged(managed);
  // A link to memory opens Profile, then scrolls down to it.
  useEffect(() => {
    if (active === 'memory' && visible && !checking) document.getElementById('assistant-memory')?.scrollIntoView({ block: 'start' });
  }, [active, visible, checking]);
  const [visited, setVisited] = useState<AssistantView[]>([]);
  if (!visited.includes(parent)) setVisited([...visited, parent]);
  const local = { ...panels, limits: null };
  // Settings are its limits and server: a manager's own assistant only.
  const available = ASSISTANT_VIEWS.filter(key => local[key] != null || (!!agentId && key === 'limits'));
  const sectionOf = (key: typeof ASSISTANT_VIEWS[number]) => key;
  const tabOf = agentTabOf(parent);
  const renderLocal = (key: typeof ASSISTANT_VIEWS[number]) => {
    if (!local[key] || (checking && key !== 'profile') || !visited.includes(key)) return null;
    return (
      <Activity key={key} mode={(visible && key === parent) || (key === 'profile' && keepProfileActive) ? 'visible' : 'hidden'}>
        {local[key]}
      </Activity>
    );
  };
  const management = agentId && lastManaged && (
    <Suspense key="managed" fallback={<ManagementSkeleton view={lastManaged} />}>
      <ManagedAssistant agentId={agentId} view={lastManaged} visible={visible && !!managed} checkingAssignment={checking} onChange={onChange} />
    </Suspense>
  );
  return (
    <div className="space-y-6" hidden={checking}>
      <AgentNav name="Assistant" idPrefix="assistant" parts={available} sectionOf={sectionOf} active={parent} onChange={onChange} warm={warm} />
      {available.map(key => agentId && pairedManagement(key) ? null : (
        <div key={key} hidden={key !== parent}
          {...(key === parent && { role: 'tabpanel', id: tabPanelId('assistant', tabOf), 'aria-labelledby': tabId('assistant', tabOf) })}>
          {renderLocal(key)}
        </div>
      ))}
      {agentId && lastManaged && (
        <div hidden={!managed}
          {...(managed && { role: 'tabpanel', id: tabPanelId('assistant', tabOf), 'aria-labelledby': tabId('assistant', tabOf) })}>
          <div className="grid grid-cols-1 gap-6">
            {parent !== active && parent !== 'overview' && management}
            {renderLocal('overview')}
            {renderLocal('settings')}
            {renderLocal('connections')}
            {(parent === active || parent === 'overview') && management}
          </div>
        </div>
      )}
    </div>
  );
}

/** The top of Overview: how it is doing, with things to ask it beside that. */
export function AssistantOverviewCard({ status, prompts }: { status: ReactNode; prompts?: ReactNode }) {
  return (
    <Card>
      <div className="grid gap-6 md:grid-cols-2 md:items-start">
        <div className={`min-w-0 space-y-4 ${prompts ? '' : 'md:col-span-2'}`}>{status}</div>
        {prompts && <div className="min-w-0">{prompts}</div>}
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
  const { capabilities } = view;
  const sorting = !!capabilities?.configurable.includes('sort_inbox');
  const remembers = !!capabilities?.configurable.includes('remember');
  const examples = assistantExamples(capabilities);
  // A hover can outlive the tab or an access change. Never warm from an old answer.
  const warm = (key: AssistantView) => {
    if (isDemoMode || navigation.visible === false || !teamMemberId || access?.status !== 'active'
      || access.member_id !== teamMemberId || peekRead(myAssistantRead(false)) !== view) return;
    if (guest && key === 'settings') return;
    switch (key) {
      case 'overview': return warmReads([myAiBudgetRead(false), myAssistantActivityRead(false)]);
      case 'profile': return warmReads([
        ...(guest ? [] : [personalizationRead(assistant.id, teamMemberId + '/' + access.role)]),
        ...(remembers ? [assistantMemoryRead(false, teamMemberId)] : []),
      ]);
      case 'connections': return warmReads([myIdentitiesRead(false)]);
      case 'settings': return warmReads([
        agentAutonomyRead(assistant.id),
        assistantAccessRead(teamMemberId, assistant.id),
      ]);
    }
  };
  const [dirty, setDirty] = useState(false);
  const [profileKey, setProfileKey] = useState(0);
  // History and the outer AI tabs keep visited panels mounted. Explicit
  // discard also replaces the hidden editor so a return starts clean.
  const guard = useDiscardGuard(dirty, () => {
    setDirty(false);
    setProfileKey((key) => key + 1);
  }, 'Your profile edits have not been saved. Leaving discards them.', { links: true, autoSave: true });
  // The profile stays mounted while editing, so moving between tabs is safe.
  const change = navigation.onChange;

  const working = assistant.state === 'working';
  const trouble = useAgentTroubles()(assistant.id);
  const overview = (
    <div className="space-y-6">
      {!isDemoMode && assistantSetupStatus(view, access)?.needed && (
        <Card title="Finish setting up" icon={<ICONS.ai />}
          action={<Button size="sm" href={ASSISTANT_SETUP_PATH}>Continue setup</Button>}>
          <p className="text-sm text-zinc-300">Choose what {assistant.name} helps with. What you have chosen so far is saved.</p>
        </Card>
      )}
      <AssistantOverviewCard
        status={<>
          {working && !isAccountTrouble(trouble) && <p className="text-base font-medium text-white wrap-anywhere">{assistant.name} is ready. Message it any time.</p>}
          {working && trouble && <AgentTroubleNotice trouble={trouble} name={assistant.name} canFix={isOwner} />}
          {working && <ChatBotNotices agentId={assistant.id} owner={isOwner} />}
          {working && sorting && <p className="text-sm text-zinc-300">{sortingFor(assistant).summary}</p>}
          <StatusLines assistant={assistant} isOwner={isOwner} manageBudgets={manageBudgets} />
        </>}
        prompts={working && !isAccountTrouble(trouble) && examples.length > 0 && (
          <ExamplePrompts agentId={assistant.id} examples={examples} chatWorks={!isDemoMode} />
        )}
      />
      <PersonalActivity showInbox={sorting} assistantName={assistant.name} isDemo={isDemoMode}
        canDraft={!!capabilities?.configurable.includes('draft_replies')} />
    </div>
  );

  const demo: ProfileView | undefined = isDemoMode ? {
    agent_id: assistant.id, personal: true, revision: 'demo', avatar_url: avatar,
    can_edit: true, can_edit_style: true, can_edit_timezone: false,
    draft: profileDraftOf({
      name: assistant.name, title: member?.title, timezone: team.find((person) => person.id === teamMemberId)?.timezone,
    }, { ...assistant.preferences, avatar_tone: assistant.avatar_tone }, true),
    preview: { available: false, reason: null, delivery: '' },
  } : undefined;
  const settings = <AssistantAbilities assistant={assistant} capabilities={capabilities} isDemo={isDemoMode} management={management} />;
  return (
    <>
      <AssistantSections agentId={management ? assistant.id : undefined} checking={checking} section={navigation.section} visible={navigation.visible} onChange={change} warm={warm} keepProfileActive={dirty}
        overview={overview} settings={settings} connections={tools}
        profile={guest && !remembers ? null : <div className="space-y-6">
          {!guest && <div id="assistant-profile" className="scroll-mt-24">
            <AgentProfilePanel personal checking={checking} key={profileKey} agentId={assistant.id} allowEmail={capabilities?.configurable.includes('draft_replies')} onDirtyChange={setDirty} demo={demo} />
          </div>}
          {remembers && capabilities && (
            <AssistantMemoryCard assistantName={assistant.name} canWrite={capabilities.actions.includes('memory.write')}
              isDemo={isDemoMode} onOpenSettings={() => change('settings')} />
          )}
        </div>} />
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
      <CardRow className={paired ? '@[52rem]:grid-cols-2' : ''}>
        <AssistantActivityBand showInbox={showInbox} assistantName={assistantName} isDemo={isDemo} paired={paired} />
        {paired && <DraftReviews drafts={drafts} />}
      </CardRow>
    </div>
  );
}

function DraftReviews({ drafts }: { drafts?: readonly AssistantDraft[] | null }) {
  const [shown, setShown] = useState(10);
  const header = { title: 'Reply drafts', description: 'Review replies before sending them from your inbox.', icon: <Mail /> };
  if (!drafts) return <Card {...header} bodyClassName="">
    <SkeletonRows label="Loading reply drafts" action className="border-t border-white/[0.06]" />
  </Card>;
  return (
    <Card id="assistant-reply-drafts" {...header} scrollBody bodyClassName="@[52rem]:max-h-[clamp(20rem,55dvh,40rem)] @[52rem]:overflow-y-auto">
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

// What holds it back, each with who can fix it.
function StatusLines({ assistant, isOwner, manageBudgets }: { assistant: Assistant; isOwner: boolean; manageBudgets: boolean }) {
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
      {broken && assistant.reason && (
        <div role="status" className="flex flex-wrap items-start gap-3 rounded-xl bg-amber-500/[0.14] px-4 py-3">
          <AlertTriangle size={16} className="mt-0.5 flex-shrink-0 text-amber-300" aria-hidden="true" />
          <div className="min-w-0 flex-1 space-y-0.5">
            <p className="text-sm font-medium text-amber-300">{assistant.name} is not working.</p>
            <p className="text-sm text-zinc-200">{assistant.reason === 'key_lapsed' ? 'Its connection expired or was removed.' : BROKEN_WORDS[assistant.reason as BrokenReason]} {fixer}</p>
          </div>
          {assistant.fixer === 'settings' && isOwner && <Button size="sm" variant="secondary" href={COMPANY_AI_SETUP_PATH}>Check connection</Button>}
        </div>
      )}
      {assistant.state === 'on_hold' && assistant.reason && (
        <div role="status" className="flex flex-wrap items-start gap-3 rounded-xl bg-white/[0.04] px-4 py-3">
          <PauseCircle size={16} className="mt-0.5 flex-shrink-0 text-zinc-400" aria-hidden="true" />
          <p className="min-w-0 flex-1 text-sm text-zinc-300">
            {HOLD_WORDS[assistant.reason as HoldReason].person}
            {assistant.host_down && ` ${HOST_DOWN_WORDS} ${fixer}`}
          </p>
          {assistant.host_down && isOwner && <Button size="sm" variant="secondary" href={COMPANY_AI_SETUP_PATH}>Check connection</Button>}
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
          <p className="text-sm text-zinc-300">{assistant.name} is starting. This takes a few minutes.</p>
        </div>
      )}
    </>
  );
}
