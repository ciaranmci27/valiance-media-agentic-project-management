import { aiHomeHref } from '@/lib/ai-home';
import { assistantSection } from '@/lib/agent-sections';
import type { Project } from '@/lib/types';
import type { AgentDetail } from '@/lib/agent-workspace';
import { profileTabOf, type ProfileTab } from '@/lib/agent-profile';
import { splitOwnerPicker } from '@/lib/agents-ui';
import { unavailableWords } from '@/components/chat/chat-ui';
import type { AppChatAgent } from '@/lib/chat/app-chat';
import type { AgentChatIssue, AgentChatState } from '@/lib/agent-chat';

export const TAB_SUBTITLES: Record<ProfileTab, string> = {
  overview: 'See what this agent does and how its work is going.',
  activity: 'Review this agent’s actions and see how each run ended.',
  rules: 'Choose what this agent may do and when it asks first.',
  profile: 'Review how this agent works and what it should remember.',
  projects: 'Choose who can use this agent and what it works with.',
  limits: 'Set how much this agent may run and spend, and where it runs.',
};

export function profileSubtitles(tabs: ProfileTab[]) {
  return tabs.map(key => TAB_SUBTITLES[key]);
}

// Resolve legacy anchors and permission fallbacks before mounting a view or starting its reads.
export function profileDestination(requested: string | null, hash: string, tabs: ProfileTab[]) {
  const { tab, anchor } = profileTabOf(requested, hash);
  // Activity is the end of Overview, so its links open there and scroll down to it.
  if (!tabs.includes(tab)) return { active: 'overview', anchor: tab === 'activity' ? anchor : null } as const;
  return { active: tab, anchor } as const;
}

export function personalProfileHref(tab: string | null, hash: string, task: string | null) {
  const target = profileTabOf(tab, hash);
  const view = target.anchor === 'profile-runs' ? 'agent-runs' : target.anchor === 'rp-notes' ? 'memory' : assistantSection(target.tab);
  const anchor = target.anchor === 'rp-identity' ? 'assistant-profile' : target.tab === 'activity' || target.anchor === 'rp-notes' ? null : target.anchor;
  return aiHomeHref('assistant', { view: view === 'overview' ? null : view, task }, anchor ?? undefined);
}

/** A later edit belongs to the next save, even when it clears the field. */
export function draftAfterSave<T>(current: T | null, submitted: T | null): T | null {
  return current === submitted ? null : current;
}

type Chat = { agent: Pick<AppChatAgent, 'id' | 'name' | 'kind' | 'state_words' | 'unavailable'> };

/** Why chat cannot be turned on yet, and what fixes it. */
export function chatBlockedWords(issue: AgentChatIssue, canChange: boolean) {
  if (issue === 'no_listener') {
    return canChange ? 'Nothing answers chat for it yet. Run it on your AI server, or connect a host that listens for chat.' : 'Nothing answers chat for it yet. An Owner connects it.';
  }
  if (issue === 'connecting') return canChange ? 'Your AI server is still connecting it. Turn chat on once it shows as Online.' : 'Chat is off. An Owner can turn it on.';
  return canChange ? 'Its keys need a look first: one working key has to answer its chat.' : 'Chat is off. An Owner can turn it on.';
}

export function profileChat(demo: boolean, failed: boolean, chats: Chat[] | undefined, id: string, chat?: AgentChatState | null, catchingUp = false) {
  // Off is said from the agent itself: it is never in the chat list then.
  if (chat && !chat.on) {
    if (chat.issue) return { status: 'off', words: chatBlockedWords(chat.issue, chat.can_change), fix: chat.can_change ? 'settings' : null } as const;
    return chat.can_change
      ? { status: 'off', words: 'Chat is off. Once on, it works on behalf of whoever asks.', fix: 'switch' } as const
      : { status: 'off', words: 'Chat is off. An Owner can turn it on.', fix: null } as const;
  }
  if (demo) return { status: 'demo', words: 'Chat is unavailable in the demo.' } as const;
  if (failed) return { status: 'failed', words: 'Could not check chat access.' } as const;
  if (!chats) return { status: 'loading', words: 'Checking chat access' } as const;
  const agent = chats.find(chat => chat.agent.id === id)?.agent;
  if (!agent && catchingUp) return { status: 'loading', words: 'Turning chat on' } as const;
  if (!agent) return { status: 'missing', words: 'You are not one of the people who can use it.' } as const;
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
