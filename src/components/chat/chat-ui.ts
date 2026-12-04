import type { Presence } from '@/lib/agents-ui';
import type { AppChatAgent } from '@/lib/chat/app-chat';

/** The presence dot for an agent in chat, in the one agent vocabulary: working breathes, ready waits, paused greys, offline reads red. */
export function presenceOfChat(agent: Pick<AppChatAgent, 'state'>): Presence {
  switch (agent.state) {
    case 'working': return 'working';
    case 'paused':
    case 'on_hold': return 'paused';
    case 'offline': return 'offline';
    default: return 'idle';
  }
}

/** The words under an agent's name: what it is, and how it is when that is not plain ready. */
export function agentLine(agent: Pick<AppChatAgent, 'role' | 'kind' | 'state_words'>): string {
  const what = agent.role ?? (agent.kind === 'assistant' ? 'Your assistant' : 'Company AI');
  return agent.state_words ? `${what} · ${agent.state_words}` : what;
}
