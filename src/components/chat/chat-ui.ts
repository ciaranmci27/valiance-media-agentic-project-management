import type { Presence } from '@/lib/agents-ui';
import type { AppChatAgent } from '@/lib/chat/app-chat';

/** The presence for an agent in chat: working breathes, paused greys, offline reads red (colours: chatPresence). */
export function presenceOfChat(agent: Pick<AppChatAgent, 'state'>): Presence {
  switch (agent.state) {
    case 'working': return 'working';
    case 'paused':
    case 'on_hold': return 'paused';
    case 'offline':
    case 'not_responding': return 'offline';
    default: return 'idle';
  }
}

/** The words under an agent's name: what it is, and how it is when that is not plain ready. */
export function agentLine(agent: Pick<AppChatAgent, 'role' | 'kind' | 'state_words'>): string {
  const what = agent.role ?? (agent.kind === 'assistant' ? 'Your assistant' : 'Company AI');
  return agent.state_words ? `${what} · ${agent.state_words}` : what;
}

/**
 * The dot in chat, in a messaging app's terms: green available (ready or
 * working on yours), grey paused or on hold, red offline, with the words.
 * Chat's own colours: the org chart keeps the agent vocabulary.
 */
export function chatPresence(agent: Pick<AppChatAgent, 'state' | 'state_words'>): { presence: Presence; presenceColor: string; label: string } {
  switch (agent.state) {
    case 'working': return { presence: 'working', presenceColor: 'text-emerald-400', label: 'Available, working on your message' };
    case 'paused': return { presence: 'paused', presenceColor: 'text-zinc-500', label: 'Paused' };
    case 'on_hold': return { presence: 'paused', presenceColor: 'text-zinc-500', label: agent.state_words ?? 'On hold' };
    case 'offline': return { presence: 'offline', presenceColor: 'text-red-500', label: agent.state_words === 'Getting ready' ? 'Getting ready' : 'Offline' };
    case 'not_responding': return { presence: 'offline', presenceColor: 'text-red-500', label: 'Not responding' };
    default: return { presence: 'idle', presenceColor: 'text-emerald-400', label: 'Available' };
  }
}
