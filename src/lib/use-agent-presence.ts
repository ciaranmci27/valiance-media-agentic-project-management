'use client';

import { useMemo } from 'react';
import { useVisibleClock } from '@/lib/use-visible-clock';
import { useApp } from '@/lib/store';
import { useDemo } from '@/lib/demo-context';
import { beginSeq, useOptimisticVersion, useRead, withOptimistic } from '@/lib/query-cache';
import { TEAM_KEY } from '@/lib/agent-optimistic';
import { agentsPauseDemoRead, agentsPauseRead } from '@/lib/reads';
import { useAgentHealth } from '@/lib/use-agent-health';
import { busyMoodForTitle, deriveStatus, emptyTrace, ingestIntoTrace, type AgentTrace } from '@/lib/agent-status';
import { agentPausedNow } from '@/lib/agents-tab';
import { presenceOf } from '@/lib/agents-ui';

/** Shared live inputs for the chart, roster and a single profile. */
export function useAgentPresence(onlyId?: string) {
  const { team: storeTeam, agentActivity } = useApp();
  // A pause or retire made here shows on its card at once, before realtime brings the row.
  const optimisticVersion = useOptimisticVersion();
  // The team is stamped when it arrives: a change whose write was in before then is already in it (the realtime row).
  // eslint-disable-next-line react-hooks/exhaustive-deps -- storeTeam: a new team array is a new arrival to stamp
  const teamSeq = useMemo(() => beginSeq(), [storeTeam]);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- optimisticVersion: a change laid on or taken off
  const team = useMemo(() => withOptimistic(TEAM_KEY, storeTeam, teamSeq), [storeTeam, teamSeq, optimisticVersion]);
  const { isDemoMode } = useDemo();
  const health = useAgentHealth();
  // Pause every agent: every card reads Paused while it is on, as the banner says.
  const workspacePausedAt = useRead(isDemoMode ? agentsPauseDemoRead : agentsPauseRead).data?.paused_at ?? null;

  // A ticking clock, so "5 min ago" and offline-by-silence stay true while the tab sits open.
  const now = useVisibleClock(30_000);

  const traces = useMemo(() => {
    const byAgent = new Map<string, AgentTrace>();
    for (const row of agentActivity) {
      if (onlyId && row.agent_id !== onlyId) continue;
      byAgent.set(row.agent_id, ingestIntoTrace(byAgent.get(row.agent_id) ?? emptyTrace(), row));
    }
    return byAgent;
  }, [agentActivity, onlyId]);

  const signals = useMemo(() => team
    .filter((m) => m.role === 'agent' && (!onlyId || m.id === onlyId))
    .map((agent) => {
      const suspended = agent.status === 'suspended';
      const paused = agentPausedNow(agent, workspacePausedAt);
      const trace = traces.get(agent.id) ?? emptyTrace();
      const agentHealth = health[agent.id];
      const status = suspended ? null : deriveStatus(trace, now, busyMoodForTitle(agent.title), agentHealth);
      const presence = presenceOf(status?.mood ?? null, suspended, paused);
      return { agent, suspended, paused, trace, agentHealth, status, presence };
    }), [team, onlyId, traces, health, now, workspacePausedAt]);

  return { signals, now };
}
