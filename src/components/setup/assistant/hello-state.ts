import type { AppChatMessageView, AppChatThread } from '@/lib/chat/app-chat';
import type { OutboxItem } from '@/lib/chat/app-chat-client';
import { isFailedReply } from '@/lib/chat/failed-reply';

/** A wait past this is slow: the screen says so, and that the reply still lands in chat. */
export const SLOW_REPLY_MS = 45_000;
/** Back within this, the last question asked is picked up again. Older chats never count as saying hello. */
export const RESUME_MS = 60 * 60_000;

export type HelloState =
  | { kind: 'idle' }
  | { kind: 'sending'; question: string }
  /** It never reached the assistant. clientId: still in this browser, so the same message can go again. */
  | { kind: 'failed'; question: string; error: string | null; clientId: string | null }
  /** It got the question and could not finish: its own words say so. */
  | { kind: 'broke'; question: string; reply: AppChatMessageView }
  | { kind: 'waiting'; question: string; slow: boolean }
  /** Kept until the assistant is back. */
  | { kind: 'held'; question: string }
  | { kind: 'unanswered'; question: string }
  | { kind: 'replied'; question: string; reply: AppChatMessageView };

/**
 * Where saying hello stands, from the real conversation only: it replied
 * when the thread holds the assistant's answer to this very message, and
 * a reply that only says it could not finish is not an answer.
 */
export function helloState({ thread, outbox, sentId, now }: {
  thread: Pick<AppChatThread, 'messages'> | undefined;
  /** This assistant's messages not saved yet, oldest first. */
  outbox: readonly Pick<OutboxItem, 'clientId' | 'text' | 'state' | 'error'>[];
  /** The message sent from this screen; null after a refresh. */
  sentId: string | null;
  now: number;
}): HelloState {
  const messages = thread?.messages ?? [];
  const mine = sentId ? messages.find(message => message.client_id === sentId)
    : messages.findLast(message => message.from === 'me' && message.provider === 'app' && now - Date.parse(message.at) < RESUME_MS);
  const pending = outbox.findLast(item => (!sentId || item.clientId === sentId) && !messages.some(message => message.client_id === item.clientId));
  if (pending) {
    return pending.state === 'failed' ? { kind: 'failed', question: pending.text, error: pending.error ?? null, clientId: pending.clientId }
      : { kind: 'sending', question: pending.text };
  }
  if (!mine) return { kind: 'idle' };
  const question = mine.text;
  const reply = messages.find(message => message.from === 'agent' && message.reply_to === mine.id && message.text.trim());
  if (reply) return { kind: isFailedReply(reply.text) ? 'broke' : 'replied', question, reply };
  if (mine.status === 'not_sent') {
    const why = messages.slice(messages.indexOf(mine) + 1).find(message => message.from === 'app' && !message.topic);
    return { kind: 'failed', question, error: why?.text ?? null, clientId: null };
  }
  if (mine.status === 'unanswered' || mine.status === 'handled') return { kind: 'unanswered', question };
  if (mine.hold) return { kind: 'held', question };
  return { kind: 'waiting', question, slow: now - Date.parse(mine.at) > SLOW_REPLY_MS };
}
