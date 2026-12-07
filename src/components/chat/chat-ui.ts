import type { Presence } from '@/lib/agents-ui';
import type { AppChatAgent } from '@/lib/chat/app-chat';

/** What an agent is, under its name in a conversation's header (how it is shows on its avatar's dot and above the message box). */
export function agentRole(agent: Pick<AppChatAgent, 'role' | 'kind'>): string {
  return agent.role ?? (agent.kind === 'assistant' ? 'Your assistant' : 'Company AI');
}

/** The words under an agent's name in a list: what it is, and how it is when that is not plain ready. */
export function agentLine(agent: Pick<AppChatAgent, 'role' | 'kind' | 'state_words'>): string {
  const what = agentRole(agent);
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

/**
 * The one line above the message box while an agent cannot answer, naming
 * how it is in the words its dot and the agent lists use (chatPresence). A
 * used-up AI budget uses the server's line (who was told), so the row under
 * your message shows only Extend.
 */
export function awayLine(agent: Pick<AppChatAgent, 'name' | 'state' | 'state_words'> & { budget?: { line: string } | null }): string {
  const { label } = chatPresence(agent);
  const how = agent.state === 'on_hold' && agent.budget?.line ? agent.budget.line
    : label === 'AI budget used up' ? `${agent.name}'s AI budget is used up.`
    : label === "Can't answer right now" ? `${agent.name} can't answer right now.`
      : `${agent.name} is ${label.toLowerCase()}.`;
  return `${how} It gets your message when it's back.`;
}

/**
 * The words for an agent that cannot answer until it is reconnected
 * (agent.unavailable): a heading for why, one line on who fixes it, the
 * button to fix it when the reader can (fix_href). The thread shows them in
 * one place only: centered (UnavailableState) or, with past messages open,
 * folded to one row (UnavailableBar). Null while it can answer or messages
 * would only wait.
 */
export function unavailableWords(agent: Pick<AppChatAgent, 'name' | 'kind' | 'unavailable'>): { title: string; description: string; action: { label: string; href: string } | null } | null {
  const down = agent.unavailable;
  if (!down) return null;
  const name = agent.name;
  const title = down.reason === 'not_connected' ? `${name} isn't connected`
    : down.reason === 'key_lapsed' ? `${name}'s key expired`
      : `${name} stopped responding`;
  if (down.fixer === 'you' && down.fix_href) {
    const where = agent.kind === 'assistant' ? 'in AI > Setup' : 'on its page';
    const description = down.reason === 'not_connected' ? `Connect it ${where} and it can start answering.`
      : down.reason === 'key_lapsed' ? `Give it a new key ${where} and it can answer again.`
        : `The service that runs it stopped reporting. Check it ${where}.`;
    return { title, description, action: { label: agent.kind === 'assistant' ? 'Open AI setup' : `Open ${name}`, href: down.fix_href } };
  }
  // An admin of the reader's own assistant hears about it (the server tells them); a company agent's managers see it on its page.
  const who = agent.kind === 'assistant' ? 'Your admin has been told.' : 'Ask an admin to reconnect it.';
  return { title, description: `${who} You can chat again once it's back.`, action: null };
}
