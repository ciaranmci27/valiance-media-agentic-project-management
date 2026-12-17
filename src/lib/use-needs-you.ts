'use client';

import { useEffect, useMemo, useState } from 'react';
import { useApp } from '@/lib/store';
import { useAuth } from '@/lib/auth-context';
import { useDemo } from '@/lib/demo-context';
import { hasPermission, isModuleEnabled } from '@/lib/access-control';
import { useRead, warmRead } from '@/lib/query-cache';
import { aiBudgetUsedUpRead, aiServerRead, blockedCommentsRead, mySnoozesRead, blockedRunsRead, openQuestionsRead } from '@/lib/reads';
import { aiBudgetMonth } from '@/lib/ai-budgets';
import { computeNeedsYou } from '@/lib/autonomy';
import { buildAgentNeedsYou, type AgentNeedsYou } from '@/lib/agents-tab';
import { blockedCommentSignals } from '@/lib/ai-home';
import { activeSnoozes, agentNeedsYouWithoutSnoozed, nextSnoozeWake, type Snooze } from '@/lib/notifications';
import { myAttention } from '@/lib/my-attention';

export interface NeedsYou extends ReturnType<typeof myAttention> {
  /** Agent details for rendering and the separate suggestion queue. */
  agents: AgentNeedsYou;
  snoozes: Snooze[];
  loading: boolean;
  failed: boolean;
  retry: () => void;
}

const NO_SNOOZES: Snooze[] = [];

/** The sidebar and My Tasks render the same count, including due reminders. */
export function useNeedsYou(): NeedsYou {
  const { tasks, taskSuggestions, projects, team, agentActivity, reminders, loading, loadErrors, retryFailedLoads } = useApp();
  const { teamMemberId, access } = useAuth();
  const { isDemoMode } = useDemo();
  const me = teamMemberId || null;
  const agentsOn = !!me && !!access?.role && access.role !== 'agent' && isModuleEnabled(access, 'agents');
  const oversight = agentsOn && access.role !== 'guest' && hasPermission(access, 'agents.manage');
  const watchServer = agentsOn && !isDemoMode && access?.role === 'owner';
  const manageBudgets = agentsOn && access.role !== 'guest' && hasPermission(access, 'agents.budgets');
  const questions = useRead(me ? openQuestionsRead(isDemoMode) : null);
  const runs = useRead(agentsOn ? blockedRunsRead(isDemoMode) : null);
  const comments = useRead(agentsOn && !isDemoMode ? blockedCommentsRead() : null);
  const snoozeRead = useRead(me ? mySnoozesRead(isDemoMode) : null);
  const snoozes = snoozeRead.data ?? NO_SNOOZES;
  const server = useRead(watchServer ? aiServerRead : null);
  const budgets = useRead(manageBudgets ? aiBudgetUsedUpRead(isDemoMode) : null);

  useEffect(() => {
    if (!watchServer) return;
    const onFocus = () => void warmRead(aiServerRead);
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [watchServer]);

  // Recheck at the next local day, budget month (UTC), expiry or snooze.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const midnight = new Date(now);
    midnight.setHours(24, 0, 0, 0);
    let wake = Math.min(midnight.getTime(), aiBudgetMonth(new Date(now)).end.getTime(), nextSnoozeWake(snoozes, now) ?? Infinity);
    for (const question of questions.data ?? []) {
      const expiry = question.expires_at && Date.parse(question.expires_at);
      if (expiry && expiry > now) wake = Math.min(wake, expiry);
    }
    const timer = window.setTimeout(() => setNow(Date.now()), Math.max(0, wake - Date.now()) + 50);
    return () => window.clearTimeout(timer);
  }, [snoozes, questions.data, now]);

  const placesLoaded = !loading && !loadErrors.includes('tasks') && !loadErrors.includes('projects');
  const result = useMemo(() => {
    // The real RPC scopes blocks at source. Demo data comes from all visible tasks.
    const blockedComments = agentsOn && isDemoMode
      ? blockedCommentSignals(tasks.filter(t => oversight || t.created_by === me || (!!me && t.assignee_ids.includes(me))), team)
      : comments.data;
    const all = computeNeedsYou({
      tasks, suggestions: taskSuggestions, projects, teamMemberId: me, includeSuggestions: false,
      oversight, agentActivity: agentsOn ? agentActivity : [], questions: questions.data, blockedRuns: runs.data,
      blockedComments, placesLoaded, aiServer: { down_since: server.data?.heartbeat?.down_since ?? null }, manageBudgets, usedUpBudgets: budgets.data,
      now: new Date(now),
    });
    const hidden = activeSnoozes(snoozes, now);
    const agents = agentNeedsYouWithoutSnoozed(
      buildAgentNeedsYou({ needsYou: all, tasks, team, suggestions: taskSuggestions, projects }),
      hidden,
    );
    return { ...myAttention({ all, agents, me, oversight, hidden, now: new Date(now), reminders }), agents, snoozes };
  }, [agentsOn, isDemoMode, tasks, oversight, me, team, comments.data, taskSuggestions, projects, agentActivity,
    questions.data, runs.data, placesLoaded, server.data, manageBudgets, budgets.data, now, snoozes, reminders]);

  const reads = [questions, runs, comments, snoozeRead, server, budgets];
  const incomplete = loadErrors.some(key => ['tasks', 'projects', 'reminders', 'team'].includes(key)
    || (agentsOn && ['agentActivity', 'suggestions'].includes(key)));
  return {
    ...result,
    loading: loading || reads.some(read => read.loading),
    failed: incomplete || reads.some(read => read.failed),
    retry: () => {
      if (incomplete) void retryFailedLoads();
      for (const read of reads) if (read.failed) read.reload();
    },
  };
}
