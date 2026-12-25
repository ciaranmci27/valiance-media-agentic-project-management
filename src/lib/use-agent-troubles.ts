'use client';

import { isModuleEnabled } from '@/lib/access-control';
import { troubleHolds, type AgentTrouble } from '@/lib/agent-trouble';
import { useAuth } from '@/lib/auth-context';
import { useDemo } from '@/lib/demo-context';
import { useRead } from '@/lib/query-cache';
import { agentTroublesRead } from '@/lib/reads';

/** What is wrong with the agents this person sees. Every status asks here; one shared read, never a wait. */
export function useAgentTroubles(): (agentId: string | null | undefined) => AgentTrouble | null {
  const { access, teamMemberId } = useAuth();
  const { isDemoMode } = useDemo();
  const on = !isDemoMode && !!teamMemberId && access?.status === 'active' && isModuleEnabled(access, 'agents');
  const { data } = useRead(on ? agentTroublesRead : null);
  return (agentId) => {
    const trouble = agentId ? data?.agents[agentId] : null;
    return trouble && troubleHolds(trouble) ? trouble : null;
  };
}
