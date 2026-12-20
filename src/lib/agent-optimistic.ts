import type { OptimisticChange } from '@/lib/query-cache';
import type { AgentDetail } from '@/lib/agent-workspace';
import type { AgentTreeNode } from '@/lib/api/agent-hierarchy';
import type { TeamMember } from '@/lib/types';

/**
 * An agent paused, resumed, retired or restored, shown everywhere the moment
 * it is clicked: its profile (agentDetailRead), the org chart
 * (agentTreeRead) and every card built from the workspace's team (the
 * roster), through the read cache's optimistic changes (query-cache.ts).
 * The team lives in the store, not the cache, so screens lay these changes
 * over it with withOptimistic(TEAM_KEY, team). Pure and idempotent: a read
 * that already shows the change is left as it is.
 */

/** The key screens lay agent changes over the store's team with. */
export const TEAM_KEY = 'store:team';

const detailKey = (agentId: string) => `agent-detail:${agentId}`;
const TREE_KEY = 'agent-tree';

export interface AgentState {
  /** Paused (by itself), and since when; undefined: unchanged. */
  pausedAt?: string | null;
  /** Retired, and since when (retiring suspends it too); undefined: unchanged. */
  retiredAt?: string | null;
}

/** The team with the agent's row changed. */
export function teamWithAgent<T extends Pick<TeamMember, 'id' | 'agent_paused_at' | 'status'>>(team: readonly T[], agentId: string, state: AgentState): T[] {
  let changed = false;
  const next = team.map((member) => {
    if (member.id !== agentId) return member;
    let row = member;
    if (state.pausedAt !== undefined && !!row.agent_paused_at !== !!state.pausedAt) row = { ...row, agent_paused_at: state.pausedAt };
    if (state.retiredAt !== undefined) {
      const status = state.retiredAt ? 'suspended' : 'active';
      if (row.status !== status) row = { ...row, status };
    }
    if (row !== member) changed = true;
    return row;
  });
  return changed ? next : (team as T[]);
}

/** The agent's profile with the change. */
export function detailWithAgent(detail: AgentDetail, state: AgentState): AgentDetail {
  let agent = detail.agent;
  if (state.pausedAt !== undefined && !!agent.paused_at !== !!state.pausedAt) agent = { ...agent, paused_at: state.pausedAt };
  if (state.retiredAt !== undefined && !!agent.retired_at !== !!state.retiredAt) {
    agent = { ...agent, retired_at: state.retiredAt, status: state.retiredAt ? 'suspended' : 'active' };
  }
  return agent === detail.agent ? detail : { ...detail, agent };
}

/** The org chart with the agent moved into or out of Retired. */
export function treeWithAgent<T extends { agents: AgentTreeNode[] }>(tree: T, agentId: string, state: AgentState): T {
  if (state.retiredAt === undefined) return tree;
  let changed = false;
  const agents = tree.agents.map((node) => {
    if (node.id !== agentId || !!node.retired_at === !!state.retiredAt) return node;
    changed = true;
    return { ...node, retired_at: state.retiredAt };
  });
  return changed ? { ...tree, agents } : tree;
}

/** Every read the change touches, for optimistic(). */
export function agentChanges(agentId: string, state: AgentState): OptimisticChange[] {
  return [
    { applies: (key) => key === TEAM_KEY, apply: (data) => teamWithAgent(data as TeamMember[], agentId, state) },
    { applies: (key) => key === detailKey(agentId), apply: (data) => data === null ? null : detailWithAgent(data as AgentDetail, state) },
    { applies: (key) => key === TREE_KEY, apply: (data) => treeWithAgent(data as { agents: AgentTreeNode[] }, agentId, state) },
  ];
}
