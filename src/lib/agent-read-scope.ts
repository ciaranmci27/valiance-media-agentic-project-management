import type { SetStateAction } from 'react';
import { hasPermission, isModuleEnabled, type AccessContext } from '@/lib/access-control';

// Answers whose contents or available actions depend on the current viewer.
// Ordinary data changes refresh in place. A changed access boundary withdraws them.
export const permissionTables = ['team_member_permissions', 'role_permissions'];
export const projectAccessTables = ['project_members', 'group_members', ...permissionTables];
export const agentReportTables = ['team_members', ...projectAccessTables];
export const agentAccessTables = ['agent_owners', 'agent_owner_groups', ...projectAccessTables];

export type AgentReadScope = { viewer: string; coverage: 'own' | 'all' | readonly string[] } | null;

/** The store's three agent reads have independent row policies. A null scope skips the read. */
export function agentReadScopes(access: AccessContext | null, demo: boolean) {
  if (access?.status !== 'active' || !isModuleEnabled(access, 'agents')) {
    return { goals: null, suggestions: null, agentActivity: null };
  }
  const viewer = `${demo ? 'demo' : 'live'}:${access.member_id}`;
  // Both project policies require a read grant. Membership can change before
  // /me refreshes, so leave the row filter to the database even for an empty list.
  const projects: AgentReadScope = hasPermission(access, 'projects.read_all') ? { viewer, coverage: 'all' }
    : hasPermission(access, 'projects.read') ? { viewer, coverage: [...new Set(access.project_ids)].sort() } : null;
  const agentActivity: AgentReadScope = hasPermission(access, 'agents.manage') ? { viewer, coverage: 'all' }
    : access.role === 'agent' ? { viewer, coverage: 'own' } : null;
  return {
    goals: hasPermission(access, 'goals.read') ? projects : null,
    suggestions: hasPermission(access, 'suggestions.manage') ? projects : null,
    // Only agents log activity. They can read their own rows without managing the team.
    agentActivity,
  };
}

type Rows<T> = { scope: AgentReadScope; generation: number; rows: T[] };
type Change<T> = { scope: AgentReadScope } | { generation: number; value: SetStateAction<T[]> };

/** Keep a visible row (and its open editor) while refreshing. A late
 * response cannot restore withdrawn rows, even after a subsequent grant. */
export function reduceAgentRows<T extends { project_id: string | null }>(state: Rows<T>, change: Change<T>): Rows<T> {
  if ('scope' in change) {
    const { scope } = change;
    const next = { scope, generation: state.generation + 1, rows: [] as T[] };
    if (!scope || state.scope?.viewer !== scope.viewer) return next;
    const before = state.scope.coverage;
    const after = scope.coverage;
    if (before === after || (typeof before !== 'string' && typeof after !== 'string'
      && before.length === after.length && before.every((id, i) => id === after[i]))) return { ...state, scope };
    if (after === 'all') return { ...next, rows: state.rows };
    if (after === 'own') return next;
    const allowed = new Set(after);
    return { ...next, rows: state.rows.filter(row => row.project_id !== null && allowed.has(row.project_id)) };
  }
  if (!state.scope || change.generation !== state.generation) return state;
  const rows = typeof change.value === 'function' ? change.value(state.rows) : change.value;
  return rows === state.rows ? state : { ...state, rows };
}
