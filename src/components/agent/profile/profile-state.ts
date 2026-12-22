import { aiHomeHref } from '@/lib/ai-home';
import { AGENT_LABELS, assistantSection } from '@/lib/agent-sections';
import type { Project } from '@/lib/types';
import type { AgentDetail } from '@/lib/agent-workspace';
import { profileTabOf, type ProfileTab } from '@/lib/agent-profile';
import { splitOwnerPicker } from '@/lib/agents-ui';
import { unavailableWords } from '@/components/chat/chat-ui';
import type { AppChatAgent } from '@/lib/chat/app-chat';

export const TAB_LABELS: Record<ProfileTab, string> = {
  ...AGENT_LABELS, rules: AGENT_LABELS.settings,
};
export const TAB_SUBTITLES: Record<ProfileTab | 'runs', string> = {
  overview: 'See what this agent does and who it works for.',
  profile: 'Review the instructions that shape how this agent works.',
  activity: 'Follow recent changes and actions by this agent.',
  runs: 'Inspect individual runs and see how each one ended.',
  projects: 'See which projects this agent works on and how.',
  rules: 'Review how this agent picks up work and asks for help.',
  connections: 'See where you can chat with this agent.',
  access: 'Manage agent permissions, keys and server settings.',
  billing: 'Review how this agent’s work is billed.',
};

export function profileSubtitles(tabs: ProfileTab[]) {
  return tabs.flatMap(key => key === 'activity' ? [TAB_SUBTITLES.activity, TAB_SUBTITLES.runs] : [TAB_SUBTITLES[key]]);
}

// Resolve legacy anchors and permission fallbacks before mounting a view or starting its reads.
export function profileDestination(requested: string | null, hash: string, tabs: ProfileTab[]) {
  const { tab, anchor } = profileTabOf(requested, hash);
  if (!tabs.includes(tab)) return { active: 'overview', view: 'overview', anchor: null } as const;
  const view = tab === 'activity' && requested === 'runs' && !anchor ? 'runs' : tab;
  return { active: tab, view, anchor } as const;
}

export function personalProfileHref(tab: string | null, hash: string, task: string | null) {
  const target = profileTabOf(tab, hash);
  const view = tab === 'runs' && !target.anchor ? 'agent-runs' : assistantSection(target.tab);
  const anchor = target.anchor === 'rp-identity' ? 'assistant-profile' : target.anchor;
  return aiHomeHref('assistant', { view: view === 'overview' ? null : view, task }, anchor ?? undefined);
}

/** A later edit belongs to the next save, even when it clears the field. */
export function draftAfterSave<T>(current: T | null, submitted: T | null): T | null {
  return current === submitted ? null : current;
}

type Chat = { agent: Pick<AppChatAgent, 'id' | 'name' | 'kind' | 'state_words' | 'unavailable'> };

export function profileChat(demo: boolean, failed: boolean, chats: Chat[] | undefined, id: string) {
  if (demo) return { status: 'demo', words: 'Chat is unavailable in the demo.' } as const;
  if (failed) return { status: 'failed', words: 'Could not check chat access.' } as const;
  if (!chats) return { status: 'loading', words: 'Checking chat access' } as const;
  const agent = chats.find(chat => chat.agent.id === id)?.agent;
  if (!agent) return { status: 'missing', words: 'Ask an agent manager for chat access.' } as const;
  const down = unavailableWords(agent);
  if (down) return { status: 'unavailable', words: `${down.title}. ${down.description}`, repair: !!down.action } as const;
  return { status: 'ready', words: agent.state_words || 'Available' } as const;
}

type OwnerGroup = { id: string; name: string };

export function ownerGroupState(saved: OwnerGroup[], groups: (OwnerGroup & { is_member: boolean })[] | undefined, selected: string[]) {
  // A name from the profile keeps the chip in the right position. Only the
  // group list can confirm membership, including a newly selected group.
  const known = new Set(groups?.filter(g => typeof g.is_member === 'boolean').map(g => g.id));
  const choices = new Map<string, OwnerGroup>(saved.map(group => [group.id, group]));
  for (const group of groups ?? []) choices.set(group.id, group);
  const canEdit = saved.every(group => known.has(group.id));
  return {
    canEdit,
    ready: canEdit && splitOwnerPicker(selected).groupIds.every(id => known.has(id)),
    choices: [...choices.values()],
  };
}

/** Older answers omit access or its total. Never supplement a server-filtered list with local rows. */
export function profileProjects(agentId: string, access: AgentDetail['project_access'],
  projects: Pick<Project, 'id' | 'name' | 'status' | 'member_ids'>[]) {
  const visible = access?.projects ?? projects.filter(p => p.status !== 'archived' && (p.member_ids ?? []).includes(agentId))
    .map(({ id, name, status }) => ({ id, name, status }));
  const hiddenCount = access?.hidden_count ?? 0;
  return { visible, hiddenCount, total: access?.total ?? visible.length + hiddenCount };
}
