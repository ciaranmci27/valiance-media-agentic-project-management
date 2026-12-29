/**
 * What a tap could ask the agent: about the open email, or about words
 * somebody picked in it. Pure. Each is a whole message a person could have
 * typed, so the agent needs nothing else to act on it.
 */
import type { InboxMessage, InboxThreadDetail } from '@/lib/communications/inbox-types';
import type { ConversationStatus, LivePlan } from '@/lib/communications/live-plan';

/** Everyone already in the app: contacts and teammates, by address and by name. */
export interface KnownPeople { addresses: ReadonlySet<string>; names: ReadonlySet<string> }

export function knownPeople(people: readonly { name?: string | null; email?: string | null }[]): KnownPeople {
  const tidy = (values: (string | null | undefined)[]) => new Set(values.map((value) => value?.trim().toLowerCase()).filter((value): value is string => !!value));
  return { addresses: tidy(people.map((person) => person.email)), names: tidy(people.map((person) => person.name)) };
}

const IDEA_MAX = 60;
const ADDRESS = /[^\s@<>()"',;:]+@[^\s@<>()"',;:]+\.[a-z]{2,}/gi;
/** Two or three capitalized words in a row: "Dana Lee", "Maria del Campo". */
const FULL_NAME = /(?<![\p{L}])\p{Lu}\p{Ll}[\p{L}'\u2019-]*(?:[ \u00a0](?:de|del|van|von|da|la))?(?:[ \u00a0]\p{Lu}\p{Ll}[\p{L}'\u2019-]*){1,2}/gu;
/** Capitalized, and never part of somebody's name. */
const NOT_A_NAME = /^(?:hi|hey|hello|dear|thanks|thank|best|kind|regards|the|a|an|our|your|my|we|please|let|can|could|on|by|from|for|to|in|at|and|with|monday|tuesday|wednesday|thursday|friday|saturday|sunday|january|february|march|april|may|june|july|august|september|october|november|december|google|docs?|drive)$/i;

/** Somebody named in these words who is not in the app yet. */
export function namesSomeoneNew(words: string, known: KnownPeople): boolean {
  if ([...words.matchAll(ADDRESS)].some(([address]) => !known.addresses.has(address.toLowerCase()))) return true;
  return [...words.matchAll(FULL_NAME)].some(([name]) => {
    // "Hi Dana Lee" is Dana Lee: words that only open a sentence come off.
    const parts = name.split(/[ \u00a0]/);
    while (parts.length && NOT_A_NAME.test(parts[0])) parts.shift();
    return parts.length > 1 && !parts.some((part) => NOT_A_NAME.test(part)) && !known.names.has(parts.join(' ').toLowerCase());
  });
}

/** Ideas for words picked in one of the conversation's emails. Without `known`, this person may not add contacts. */
export function quoteIdeas(words: string, message: Pick<InboxMessage, 'channel' | 'from' | 'original_sender'>, plan: LivePlan | null, known: KnownPeople | null): string[] {
  const existing = plan?.waiting.flatMap(({ item, steps }) => [item, ...steps]).find((item) => item.type !== 'create_task' && !!item.task_id && !!item.target_title);
  const sender = message.channel === 'meeting' ? null : message.original_sender ?? message.from;
  const senderNew = !!known && !!sender?.address && !known.addresses.has(sender.address.toLowerCase());
  const comment = existing && `Comment on ${existing.target_title}`;
  return [
    'Add a task',
    'Remind me',
    ...(comment ? [comment.length > IDEA_MAX ? `${comment.slice(0, IDEA_MAX - 3).trimEnd()}...` : comment] : []),
    ...(known && (senderNew || namesSomeoneNew(words, known)) ? ['Save as a contact'] : []),
  ];
}

/** Ideas for the open email itself, with no words picked. None on a finished one, a code, or one nobody read yet. */
export function emailIdeas(detail: Pick<InboxThreadDetail, 'channel' | 'impostor' | 'place'>, plan: LivePlan | null, status: ConversationStatus, settled: boolean): string[] {
  if (!plan || settled || detail.place === 'codes' || status === 'unread') return [];
  if (detail.impostor) return ['How can you tell?'];
  if (!status) return plan.triage ? ['Why is nothing needed?', 'Add a task'] : [];
  const dated = plan.waiting.flatMap(({ item, steps }) => [item, ...steps]).filter((item) => item.due_date || item.remind_on || item.changes?.some((change) => change.field === 'due_date'));
  return [
    ...(dated.length ? [dated.length > 1 ? 'Move it all a week later' : 'Move it a week later'] : []),
    detail.channel === 'meeting' ? 'What did we promise?' : 'Did I miss anything?',
  ];
}
