import type { AppChatMessageView as Message } from './app-chat';
import type { OutboxItem } from './app-chat-client';

type Pending = Pick<OutboxItem, 'clientId' | 'state'>;
type Request = { key: string; interrupt?: string };
type Decision = { kind: 'wait' | 'missing' } | { kind: 'pause'; reason: string } | { kind: 'send'; after: string };

const request = (m: Message) => m.from === 'me' && m.provider === 'app';
const matches = (m: Message, key: string) => request(m) && (m.client_id === key || m.id === key);
const answers = (m: Message, id: string) => m.from === 'agent' && m.provider === 'app' && m.reply_to === id;

/** Follow only the latest in-app request in this topic. A typing signal
 * can belong to another channel, so it can never identify a stop target. */
export function activeRequest(messages: readonly Message[], pending: readonly Pending[]): Request | null {
  for (let i = pending.length - 1; i >= 0; i--) {
    const item = pending[i];
    if (item.state === 'sending' && !messages.some(m => matches(m, item.clientId))) return { key: item.clientId };
  }
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.topic) break;
    if (!request(m)) continue;
    if (m.status !== 'waiting' || messages.some(row => answers(row, m.id))) break;
    return { key: m.client_id ?? m.id, ...(m.hold ? {} : { interrupt: m.id }) };
  }
  return null;
}

/** Never infer completion from a timer, disappearance of a stream or the
 * delivery receipt. The server checks the same request again at insertion. */
export function queueDecision(key: string, messages: readonly Message[], pending: readonly Pending[]): Decision {
  const index = messages.findIndex(m => matches(m, key));
  if (index === -1) {
    const local = pending.find(item => item.clientId === key);
    if (!local) return { kind: 'missing' };
    return local.state === 'sending' ? { kind: 'wait' } : { kind: 'pause', reason: 'Previous message failed' };
  }
  const previous = messages[index];
  if (messages.some((m, i) => i > index && (m.topic || request(m)))) {
    return { kind: 'pause', reason: 'Conversation changed' };
  }
  const reply = messages.find(m => answers(m, previous.id));
  if (reply?.stopped || previous.status === 'handled') return { kind: 'pause', reason: 'Reply stopped' };
  if (previous.status === 'not_sent' || previous.status === 'unanswered') return { kind: 'pause', reason: 'Previous message went unanswered' };
  if (!reply || previous.status !== 'answered') return { kind: 'wait' };
  return { kind: 'send', after: previous.id };
}
