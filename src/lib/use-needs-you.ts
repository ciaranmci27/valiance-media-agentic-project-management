'use client';

import { useEffect, useMemo, useState } from 'react';
import { useApp } from '@/lib/store';
import { useAuth } from '@/lib/auth-context';
import { useDemo } from '@/lib/demo-context';
import { hasPermission, isModuleEnabled } from '@/lib/access-control';
import { useRead, warmRead } from '@/lib/query-cache';
import { aiBudgetUsedUpRead, aiServerRead, blockedCommentsRead, mySnoozesRead, useBlockedRuns, useOpenQuestions } from '@/lib/reads';
import type { AiBudgetUsage } from '@/lib/ai-budgets';
import { computeNeedsYou, type BlockedCommentSignal, type NeedsYouItem } from '@/lib/autonomy';
import { buildAgentNeedsYou, type AgentNeedsYou } from '@/lib/agents-tab';
import { blockedCommentSignals } from '@/lib/ai-home';
import { activeSnoozes, agentNeedsYouWithoutSnoozed, needsYouWithoutSnoozed, nextSnoozeWake, type Snooze } from '@/lib/notifications';

export interface NeedsYou {
  /** What waits on the signed-in person (computeNeedsYou), without what they snoozed. */
  items: NeedsYouItem[];
  /** items.length: the count every badge shows for it. */
  count: number;
  /** The agents' slice of the same answer, as the Agents home lists it (questions, blocks, reviews, suggestions). */
  agents: AgentNeedsYou;
  /** The person's snoozes still in force. */
  snoozes: Snooze[];
}

const NO_SNOOZES: Snooze[] = [];
const NO_BLOCKED: BlockedCommentSignal[] = [];
const NO_BUDGETS: AiBudgetUsage[] = [];
/** setTimeout's ceiling; a later wake re-arms when this one fires. */
const MAX_TIMER_MS = 2 ** 31 - 1;

/**
 * Needs you for the signed-in person: the one hook the sidebar badges, My
 * Tasks, the Agents home and the notifications page read, so every count of
 * the same thing is the same number. computeNeedsYou stays the one
 * definition; this adds only the person's snoozes, applied at read time,
 * with a timer to the next one's end so a snoozed item comes back on its
 * own (no polling, no job).
 */
export function useNeedsYou(): NeedsYou {
  const { tasks, taskSuggestions, projects, team, agentActivity, loading, loadErrors } = useApp();
  const { teamMemberId, access } = useAuth();
  const { isDemoMode } = useDemo();
  const questions = useOpenQuestions();
  const blockedRuns = useBlockedRuns();
  const snoozes = useRead(teamMemberId ? mySnoozesRead(isDemoMode) : null).data ?? NO_SNOOZES;
  // Agents' blocked comments: the database says which wait on this person;
  // the demo works them out from its own tasks.
  const blockedRead = useRead(teamMemberId && !isDemoMode ? blockedCommentsRead() : null).data ?? NO_BLOCKED;
  const blockedComments = useMemo(() => (isDemoMode ? blockedCommentSignals(tasks, team) : blockedRead), [isDemoMode, tasks, team, blockedRead]);
  const oversight = hasPermission(access, 'agents.manage');
  // The AI server, for an Owner (the one who can open AI > Setup): whether
  // it stopped responding. Read again when the window regains focus.
  const watchServer = !isDemoMode && access?.role === 'owner' && isModuleEnabled(access, 'agents');
  const aiServerDownSince = useRead(watchServer ? aiServerRead : null).data?.heartbeat?.down_since ?? null;
  useEffect(() => {
    if (!watchServer) return;
    const onFocus = () => void warmRead(aiServerRead);
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [watchServer]);
  // Budgets used up this month, for whoever manages AI budgets (part of the agents module).
  const manageBudgets = !!teamMemberId && isModuleEnabled(access, 'agents') && hasPermission(access, 'agents.budgets');
  const usedUpBudgets = useRead(manageBudgets ? aiBudgetUsedUpRead(isDemoMode) : null).data ?? NO_BUDGETS;

  // The moment snoozes are judged at; moved on when the next one wakes.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const wake = nextSnoozeWake(snoozes, now);
    if (wake === null) return;
    const timer = window.setTimeout(() => setNow(Date.now()), Math.min(MAX_TIMER_MS, Math.max(0, wake - Date.now()) + 50));
    return () => window.clearTimeout(timer);
  }, [snoozes, now]);

  const all = useMemo(() => computeNeedsYou({
    tasks,
    suggestions: taskSuggestions,
    projects,
    teamMemberId: teamMemberId || null,
    includeSuggestions: false,
    oversight,
    agentActivity,
    questions,
    blockedRuns,
    blockedComments,
    // Once the workspace has loaded, a question whose task or project is no
    // longer in it went to Trash: it leaves every count at once.
    // A failed tasks or projects read is not proof anything went to Trash.
    placesLoaded: !loading && !loadErrors.includes('tasks') && !loadErrors.includes('projects'),
    aiServer: watchServer ? { down_since: aiServerDownSince } : null,
    manageBudgets,
    usedUpBudgets,
  }), [tasks, taskSuggestions, projects, teamMemberId, oversight, agentActivity, questions, blockedRuns, blockedComments, loading, loadErrors, watchServer, aiServerDownSince, manageBudgets, usedUpBudgets]);

  return useMemo(() => {
    const hidden = activeSnoozes(snoozes, now);
    const items = needsYouWithoutSnoozed(all, hidden);
    const agents = agentNeedsYouWithoutSnoozed(
      buildAgentNeedsYou({ needsYou: all, tasks, team, suggestions: taskSuggestions, projects }),
      hidden,
    );
    return { items, count: items.length, agents, snoozes };
  }, [all, snoozes, now, tasks, team, taskSuggestions, projects]);
}
