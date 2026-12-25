import { AGENT_STATE } from '@/lib/agent-state';
import { troubleLine } from '@/lib/agent-trouble';
import type { Presence } from '@/lib/agents-ui';
import type { AppChatAgent, AppChatSettingsView } from '@/lib/chat/app-chat';

// Delivery chooses a verified account at send time. Keep Off available if the link disappears.
export function awayMenuItem({ away_channel, away_forward }: AppChatSettingsView) {
  if (!away_channel && !away_forward) return {
    label: 'Link a chat app',
    description: 'Link an account, then return here to turn on forwarding.',
    checked: undefined,
  };
  return {
    label: 'Forward replies across chats',
    description: away_channel
      ? 'PM automatically picks a linked app for private replies after a minute away or when you switch chats. Setup tests stay here.'
      : 'Forwarding is on. Turn it off to prevent replies going to a chat app when it reconnects.',
    checked: away_forward,
  };
}

/** Only unnamed links may resume a chat. A URL or remembered choice still needs list membership. */
export function openChatId(named: string | null, chats: readonly { agent: { id: string } }[] | undefined, wide: boolean, last: string | null, preferred: string | null) {
  const find = (id: string | null) => chats?.find(chat => chat.agent.id === id)?.agent.id;
  if (named !== null) return find(named) ?? null;
  if (!wide) return null;
  return find(last) ?? find(preferred) ?? chats?.[0]?.agent.id ?? null;
}

/** A superseded search cannot report results or errors. Null means the read failed. */
export function watchChatSearch<T>(request: Promise<T>, report: (result: T | null) => void) {
  let current = true;
  void request.then(result => { if (current) report(result); }, () => { if (current) report(null); });
  return () => { current = false; };
}

/** The dock belongs to the open conversation. Keep the return path from Ask. */
export function chatSelectionHref(href: string, open: string | null, next: string | null): string {
  const url = new URL(href, 'http://x');
  if (next !== open) {
    url.searchParams.delete('task');
    url.searchParams.delete('initiative');
  }
  if (next) url.searchParams.set('agent', next);
  else url.searchParams.delete('agent');
  return url.pathname + url.search + url.hash;
}

/** What an agent is, under its name in a conversation's header (how it is shows on its avatar's dot and above the message box). */
export function agentRole(agent: Pick<AppChatAgent, 'role' | 'kind'>): string {
  return agent.role ?? (agent.kind === 'assistant' ? 'Your assistant' : 'Company AI');
}

/** The words under an agent's name in a list: what it is, and how it is when that is not plain ready. */
export function agentLine(agent: Pick<AppChatAgent, 'role' | 'kind' | 'state_words'>): string {
  const what = agentRole(agent);
  return agent.state_words ? `${what} · ${agent.state_words}` : what;
}

/** The dot in chat, in the words every agent screen uses (lib/agent-state). */
export function chatPresence(agent: Pick<AppChatAgent, 'state' | 'state_words'>): { presence: Presence; label: string } {
  switch (agent.state) {
    case 'working': return { presence: 'working', label: AGENT_STATE.working.label };
    case 'paused': return { presence: 'paused', label: AGENT_STATE.paused.label };
    case 'on_hold': return { presence: 'paused', label: agent.state_words ?? AGENT_STATE.paused.label };
    case 'offline': return agent.state_words === AGENT_STATE.starting.label
      ? { presence: 'paused', label: AGENT_STATE.starting.label } : { presence: 'offline', label: AGENT_STATE.offline.label };
    case 'not_responding': return { presence: 'offline', label: AGENT_STATE.offline.label };
    default: return { presence: 'idle', label: AGENT_STATE.online.label };
  }
}

/**
 * The one line above the message box while an agent cannot answer, naming
 * how it is in the words its dot and the agent lists use (chatPresence). A
 * used-up AI budget uses the server's line (who was told), so the row under
 * your message shows only Extend.
 */
export function awayLine(agent: Pick<AppChatAgent, 'name' | 'state' | 'state_words' | 'trouble'> & { budget?: { line: string } | null }): string {
  // It still tries each message, so the line never promises to hold it.
  if (agent.trouble && agent.state === 'not_responding') return `${agent.name} can't answer right now. ${troubleLine(agent.trouble)}`;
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
