import { canAccessProject, type AccessContext } from '@/lib/access-control';
import type { RangePreset } from '@/lib/agent-range';
import type { Project, TeamMember } from '@/lib/types';

/** The report's remembered view in this browser: its range and its project and agent filters. */
export interface AnalyticsPrefs {
  preset: RangePreset;
  customStart: string;
  customEnd: string;
  projects: string[];
  agents: string[];
}

// Storage is local to this install's origin. A demo member can represent
// different signed-in people. The old browser-wide key has no known owner.
export function analyticsScope(userId: string | undefined, access: AccessContext | null, demo: boolean,
  projects: readonly Pick<Project, 'id' | 'status'>[], team: readonly Pick<TeamMember, 'id' | 'role'>[]) {
  if (!userId || access?.status !== 'active' || !access.member_id) return null;
  const key = `pm:agent-analytics:${demo ? 'demo' : 'live'}:${userId}:${access.member_id}`;
  return { key, access, projects, team };
}

export type AnalyticsScope = NonNullable<ReturnType<typeof analyticsScope>>;

/** Match the picker and recheck project access even while its list refreshes. */
export function allowedPrefs(prefs: AnalyticsPrefs, scope: AnalyticsScope): AnalyticsPrefs {
  const projects = prefs.projects.filter(id => canAccessProject(scope.access, id)
    && scope.projects.some(p => p.id === id && p.status !== 'archived'));
  const agents = prefs.agents.filter(id => scope.team.some(m => m.id === id && m.role === 'agent'));
  return { ...prefs, projects, agents };
}
