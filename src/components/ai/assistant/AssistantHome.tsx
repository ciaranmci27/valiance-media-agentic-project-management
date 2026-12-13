'use client';

import { useMemo, useState, type ReactNode } from 'react';
import { AlertTriangle, Loader2, PauseCircle, RotateCcw } from 'lucide-react';
import { AgentAvatar } from '@/components/agent/AgentAvatar';
import { AssistantActivityBand } from '@/components/assistant/AssistantActivityBand';
import { AssistantChatCard, linkedFor } from '@/components/assistant/AssistantChatCard';
import { AssistantSettingsCard } from '@/components/assistant/AssistantSettingsCard';
import { saveMyAssistant } from '@/components/assistant/assistant-api';
import { Button } from '@/components/ui/Button';
import { Pill } from '@/components/ui/Pill';
import { toast } from '@/components/ui/Toast';
import { HowToUseMe, type HowToUseMeChannel } from '@/components/ai/HowToUseMe';
import { hasPermission, isModuleEnabled } from '@/lib/access-control';
import { aiHomeHref } from '@/lib/ai-home';
import { useAuth } from '@/lib/auth-context';
import { useDemo } from '@/lib/demo-context';
import { useRead } from '@/lib/query-cache';
import { myAiBudgetRead, myIdentitiesRead } from '@/lib/reads';
import { extendStepOf, myBudgetLine, myBudgetPill } from '@/lib/ai-budgets-ui';
import { ExtendBudget } from '@/components/ai/budgets/ExtendBudget';
import type { AiBudgetUsage } from '@/lib/ai-budgets';
import {
  BROKEN_WORDS, fixerWords, HOLD_WORDS, HOST_DOWN_WORDS, PERSON_STATE_WORDS, type BrokenReason, type HoldReason, type MyAssistantView,
} from '@/lib/assistant';
import { EMPTY_SETUP, assistantDoesLines, assistantExamples, setupProgress } from '@/lib/assistant-setup';
import { AssistantMemoryCard } from './AssistantMemoryCard';
import { AssistantSetupWizard } from './AssistantSetupWizard';

type Assistant = NonNullable<MyAssistantView['assistant']>;

/**
 * The person's own assistant on AI > Your assistant, by state.
 * - Being set up: the setup wizard is the page. Above it only a problem that
 *   stops the assistant working, and Needs you and agents' notices only when
 *   something waits. Your own AI tools and keys sit below it; its activity,
 *   memory and settings wait until setup is finished.
 * - Set up: its state, Needs you, notices, "How to use <name>", then what it
 *   did, what it knows about you, its settings, chat accounts and your tools.
 * No keys, scopes, templates or rules: those live in Company AI and Setup.
 */
export function AssistantHome({ view, assistant, needs, hasNeeds, updates, hasUpdates, tools }: {
  view: MyAssistantView;
  assistant: Assistant;
  /** What agents wait on you for (Needs you). */
  needs: ReactNode;
  /** Whether anything actually waits on you. */
  hasNeeds: boolean;
  /** Agents' notices to you, when this tab lists them. */
  updates: ReactNode;
  /** Whether any of them are unread (the tab's badge counts them). */
  hasUpdates: boolean;
  /** Your own AI tools, keys and chat accounts. */
  tools: ReactNode;
}) {
  const { isDemoMode } = useDemo();
  const { access } = useAuth();
  const isOwner = access?.role === 'owner';
  const manageBudgets = hasPermission(access, 'agents.budgets');
  const identities = useRead(myIdentitiesRead(isDemoMode)).data;
  // Your AI budget this month (you with your assistants): shown from 80%.
  const budget = useRead(myAiBudgetRead(isDemoMode)).data?.budget ?? null;
  const label = view.label || 'Assistant';
  const switches = assistant.preferences.switches;
  const enabledChats = useMemo(() => view.connections.filter((connection) => connection.enabled), [view.connections]);
  const progress = setupProgress(assistant.setup ?? EMPTY_SETUP, {
    hasInbox: assistant.has_personal_inbox,
    inboxAvailable: isModuleEnabled(access, 'inbox'),
    chatLinked: enabledChats.some((connection) => !!linkedFor(connection, identities ?? [])),
  });
  const channels: HowToUseMeChannel[] = enabledChats.map((connection) => ({
    provider: connection.provider,
    label: connection.provider_label,
    handle: connection.bot_handle,
    openUrl: connection.open_url,
    linked: !!linkedFor(connection, identities ?? []),
  }));
  const { does, doesNot } = assistantDoesLines(switches);
  const [restarting, setRestarting] = useState(false);

  const again = async () => {
    setRestarting(true);
    try {
      await saveMyAssistant(false, { setup: { reset: true } });
    } catch (error) {
      toast('error', error instanceof Error ? error.message : 'Could not start again. Try again.');
    } finally {
      setRestarting(false);
    }
  };

  if (!progress.finished) {
    return (
      <div className="space-y-6">
        <StatusLines assistant={assistant} isOwner={isOwner} budget={budget} manageBudgets={manageBudgets} problemsOnly />
        {hasNeeds && needs}
        {hasUpdates && updates}
        <AssistantSetupWizard view={view} assistant={assistant} progress={progress} label={label} isDemo={isDemoMode} />
        {/* Your own AI tools and keys stay reachable (and their links land), below the setup. */}
        {tools}
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {needs}
      {updates}
      <StatusLines assistant={assistant} isOwner={isOwner} budget={budget} manageBudgets={manageBudgets} />
      <HowToUseMe
        agent={{ id: assistant.id, name: assistant.name }}
        does={does}
        doesNot={doesNot}
        examples={assistantExamples(switches)}
        channels={channels}
        afterTitle={<Pill tone="good">Setup {progress.handled} of {progress.total}</Pill>}
        action={isDemoMode ? undefined : (
          <Button size="sm" variant="ghost" onClick={again} disabled={restarting} icon={<RotateCcw size={13} aria-hidden="true" />}>Run setup again</Button>
        )}
      />
      <div className="grid gap-6 lg:grid-cols-5">
        <div className="min-w-0 space-y-6 lg:col-span-3">
          <AssistantActivityBand assistantName={assistant.name} isDemo={isDemoMode} />
          <AssistantMemoryCard assistantName={assistant.name} isDemo={isDemoMode} />
        </div>
        <div className="min-w-0 space-y-6 lg:col-span-2">
          <AssistantSettingsCard assistant={assistant} isDemo={isDemoMode} />
          <AssistantChatCard connections={view.connections} assistantName={assistant.name} isDemo={isDemoMode} />
        </div>
      </div>
      {tools}
    </div>
  );
}

/**
 * One line of state, and when it is not working or on hold, why and who fixes
 * it. `problemsOnly` (during setup) leaves out the state line: the wizard
 * already names the assistant, and "Not working" before it is set up only confuses.
 * From 80% of your AI budget, a pill on the state line and one line of how
 * much is used and when it starts again (lib/ai-budgets-ui). Used up, it is
 * on hold, and someone who manages AI budgets can Extend it right there.
 */
function StatusLines({ assistant, isOwner, budget, manageBudgets, problemsOnly = false }: { assistant: Assistant; isOwner: boolean; budget: AiBudgetUsage | null; manageBudgets: boolean; problemsOnly?: boolean }) {
  const broken = assistant.state === 'broken';
  const budgetPill = budget ? myBudgetPill(budget) : null;
  return (
    <>
      {!problemsOnly && <p className="flex flex-wrap items-center gap-2 text-sm text-zinc-400">
        <AgentAvatar id={assistant.id} name={assistant.name} tone={assistant.avatar_tone} size="xs"
          presence={assistant.state === 'working' || assistant.state === 'getting_ready' ? 'idle' : 'paused'} />
        <span className="wrap-anywhere font-medium text-zinc-200">{assistant.name}</span>
        <span aria-hidden="true">·</span>
        <span>{PERSON_STATE_WORDS[assistant.state]}</span>
        {budgetPill && <Pill tone={budgetPill.tone} dot>{budgetPill.label}</Pill>}
      </p>}
      {budget && budgetPill && (
        <p role="status" className="flex flex-wrap items-center gap-2 text-sm text-zinc-400">
          {problemsOnly && <Pill tone={budgetPill.tone} dot>{budgetPill.label}</Pill>}
          <span>{myBudgetLine(budget)}</span>
        </p>
      )}
      {/* During setup a broken connection is not an alarm: the person has not met it yet and
          cannot fix it. A calm note says who is on it and that setup can go on meanwhile. */}
      {broken && assistant.reason && problemsOnly && (
        <div role="status" className="flex flex-wrap items-start gap-3 rounded-xl bg-white/[0.04] px-4 py-3">
          <PauseCircle size={16} className="mt-0.5 flex-shrink-0 text-zinc-400" aria-hidden="true" />
          <p className="min-w-0 flex-1 text-sm text-zinc-300">
            {assistant.name} can&apos;t start yet. {assistant.fixer === 'admin' ? 'Your admin has been told.' : 'Its connection needs fixing in AI > Setup.'} You can still finish setting it up.
          </p>
          {assistant.fixer === 'settings' && isOwner && <Button size="sm" variant="secondary" href={aiHomeHref('setup', {}, 'assistant-service')}>Fix it</Button>}
        </div>
      )}
      {broken && assistant.reason && !problemsOnly && (
        <div role="status" className="flex flex-wrap items-start gap-3 rounded-xl bg-amber-500/[0.14] px-4 py-3">
          <AlertTriangle size={16} className="mt-0.5 flex-shrink-0 text-amber-300" aria-hidden="true" />
          <div className="min-w-0 flex-1 space-y-0.5">
            <p className="text-sm font-medium text-amber-300">{assistant.name} is not working.</p>
            <p className="text-sm text-zinc-200">{BROKEN_WORDS[assistant.reason as BrokenReason]} {fixerWords(assistant.fixer)}</p>
          </div>
          {assistant.fixer === 'settings' && isOwner && <Button size="sm" variant="secondary" href={aiHomeHref('setup', {}, 'assistant-service')}>Fix it</Button>}
        </div>
      )}
      {assistant.state === 'on_hold' && assistant.reason && (
        <div role="status" className="flex flex-wrap items-start gap-3 rounded-xl bg-white/[0.04] px-4 py-3">
          <PauseCircle size={16} className="mt-0.5 flex-shrink-0 text-zinc-400" aria-hidden="true" />
          <p className="min-w-0 flex-1 text-sm text-zinc-300">
            {assistant.host_down ? `${HOST_DOWN_WORDS} ${fixerWords(assistant.fixer)}` : HOLD_WORDS[assistant.reason as HoldReason].person}
          </p>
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
          <p className="text-sm text-zinc-300">{assistant.name} is getting ready. This takes a few minutes; set it up meanwhile.</p>
        </div>
      )}
    </>
  );
}
