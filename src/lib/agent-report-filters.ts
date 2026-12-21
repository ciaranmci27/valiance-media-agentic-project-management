import { reportAgentName } from '@/lib/agents-tab';
import type { TeamMember } from '@/lib/types';

type DirectoryAgent = Pick<TeamMember, 'id' | 'name' | 'avatar' | 'role' | 'status' | 'delegate_of' | 'agent_paused_at'>;
type RosterEntry = { agentId: string; personal: boolean; ownerName: string | null };
export type ReportFilterAgent = {
  id: string;
  name: string;
  avatar: string | null;
  avatarName: string;
  breakdownName: string;
  personal: boolean | null;
};

/** The server grants report access. Directory readers can have delegate_of redacted. */
export function reportFilterAgents(team: readonly DirectoryAgent[], roster: readonly RosterEntry[] | undefined): ReportFilterAgent[] {
  const allowed = roster && new Map(roster.map(entry => [entry.agentId, entry]));
  const options: ReportFilterAgent[] = [];
  for (const member of team) {
    if (member.role !== 'agent') continue;
    const entry = allowed?.get(member.id);
    if (allowed && !entry) continue;
    // A grouped option already says which kind it is. Preserve the historical status.
    const base = reportAgentName(member, entry ? false : undefined);
    const name = entry?.personal && entry.ownerName ? `${base} · ${entry.ownerName}` : base;
    options.push({
      id: member.id, avatar: member.avatar || null, personal: entry?.personal ?? null,
      name, avatarName: member.name,
      breakdownName: entry?.personal && !entry.ownerName ? reportAgentName(member, true) : name,
    });
  }
  return options.sort((a, b) => a.name.localeCompare(b.name));
}

export function reportFilterGroups(agents: ReportFilterAgent[]) {
  if (!agents.length || agents.some(a => a.personal === null)) return [{ label: 'Agents', noun: 'agents', options: agents }];
  return [
    { label: 'Personal assistants', noun: 'personal assistants', options: agents.filter(a => a.personal) },
    { label: 'Company agents', noun: 'company agents', options: agents.filter(a => !a.personal) },
  ].filter(group => group.options.length);
}

export function matchingOptions<T extends { name: string }>(options: T[], query: string): T[] {
  const term = query.trim().toLowerCase();
  return term ? options.filter(o => o.name.toLowerCase().includes(term)) : options;
}

export function sectionSelected(options: readonly { id: string }[], selected: Set<string>) {
  return options.length > 0 && selected.size === options.length && options.every(o => selected.has(o.id));
}

/** Only an explicit group action replaces a saved selection. Empty means no filter. */
export function toggleSection(options: readonly { id: string }[], selected: Set<string>) {
  if (!options.length) return selected;
  return sectionSelected(options, selected) ? new Set<string>() : new Set(options.map(o => o.id));
}
