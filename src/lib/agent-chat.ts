/**
 * Whether people can chat with a company agent: one switch on its page and
 * when it is hired ("People can chat with this agent"). Under it sit two
 * powers, each on the agent and on the key it works with: acting for the
 * person who asked, and receiving and answering chat. Without either the
 * agent never answers, so the switch always sets them together. Shared by
 * the screens and the server.
 */

export const CHAT_POWERS = ['agents.act_for', 'notifications.manage_own'] as const;

/** Why the switch cannot be turned on yet. */
export type AgentChatIssue =
  /** Nothing hears chat for it: not on the AI server, no webhook or host key for it, and it never answered. */
  | 'no_listener'
  /** Which of its keys answers chat is not clear (several, read-only or ended): an Owner settles it in Settings. */
  | 'keys'
  /** The AI server is making it a new key; chat waits for that one. */
  | 'connecting';

export interface AgentChatState {
  /** People can chat with it: it holds both powers, and so does the key it works with. */
  on: boolean;
  /** Something hears its chat messages. */
  answers: boolean;
  issue: AgentChatIssue | null;
  /** The viewer may turn it on and off (a workspace Owner). */
  can_change: boolean;
}

export const CHAT_SWITCH_LABEL = 'People can chat with this agent';
export const CHAT_SWITCH_HELP = 'It works on behalf of whoever asks, and never does more than that person may.';

export const hasChatPowers = (scopes: readonly string[] | null | undefined) => !!scopes && CHAT_POWERS.every((scope) => scopes.includes(scope));

/** The scopes with chat on or off. Off keeps receiving messages: other work uses it, and acting for people is what opens chat. */
export function withChatPowers(scopes: readonly string[], on: boolean): string[] {
  return on ? [...new Set([...scopes, ...CHAT_POWERS])] : scopes.filter((scope) => scope !== 'agents.act_for');
}
