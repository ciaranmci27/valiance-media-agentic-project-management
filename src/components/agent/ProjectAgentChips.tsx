'use client';

import Link from 'next/link';
import { useApp } from '@/lib/store';
import { useAuth } from '@/lib/auth-context';
import { useDemo } from '@/lib/demo-context';
import { hasPermission, isModuleEnabled } from '@/lib/access-control';
import { useRead } from '@/lib/query-cache';
import { projectAgentsRead, useAgentWarmer } from '@/lib/reads';
import { demoProjectAgentAccess, demoProjectAgentsRead } from '@/lib/demo-project-agents';
import { Avatar } from '@/components/ui/Avatar';
import type { TeamMember } from '@/lib/types';

export const PERSON_CHIP = 'inline-flex items-center gap-1.5 max-w-full pl-1 pr-2.5 py-1 rounded-full bg-white/[0.04] border border-white/[0.06] text-sm text-zinc-200';

/** The agents working on a project (its members); none while the AI agents module is off. */
export function useProjectAgents(projectId: string): TeamMember[] {
  const { getProject, getTeamMember } = useApp();
  const { access } = useAuth();
  const { isDemoMode } = useDemo();
  if (!isModuleEnabled(access, 'agents')) return [];
  return [...new Set([...(getProject(projectId)?.member_ids ?? []), ...(isDemoMode ? demoProjectAgentAccess(projectId) : [])])]
    .map((id) => getTeamMember(id))
    .filter((member): member is TeamMember => member?.role === 'agent');
}

/**
 * A project's agents by name. Each opens its own setup for this project
 * (settings, instructions, pause) on its Connections tab, for who may open
 * an agent's page. One paused here says so.
 */
export function ProjectAgentChips({ projectId, agents }: { projectId: string; agents: TeamMember[] }) {
  const { access } = useAuth();
  const { isDemoMode } = useDemo();
  const canOpen = hasPermission(access, 'agents.manage');
  const warm = useAgentWarmer();
  const setups = useRead(agents.length ? (isDemoMode ? demoProjectAgentsRead(projectId) : projectAgentsRead(projectId)) : null);
  const paused = new Set((setups.data ?? []).filter((setup) => setup.status === 'paused').map((setup) => setup.agent_id));
  return (
    <ul className="flex flex-wrap gap-1.5" aria-label="Agents on this project">
      {agents.map((agent) => {
        const body = (
          <>
            <Avatar name={agent.name} src={agent.avatar || undefined} size="xs" />
            <span className="truncate">{agent.name}</span>
            {paused.has(agent.id) && <span className="text-xs text-zinc-500">Paused</span>}
          </>
        );
        return (
          <li key={agent.id} className="max-w-full">
            {canOpen ? (
              <Link
                {...warm(agent.id)}
                href={`/ai/agents/${agent.id}?tab=projects&project=${projectId}`}
                className={`${PERSON_CHIP} transition-colors hover:bg-white/[0.08] focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500`}
              >
                {body}
              </Link>
            ) : <span className={PERSON_CHIP}>{body}</span>}
          </li>
        );
      })}
    </ul>
  );
}
