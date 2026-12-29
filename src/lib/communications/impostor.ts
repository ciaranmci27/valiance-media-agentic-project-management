/**
 * The one warning the Inbox shows about a sender: "This may not be Crest". It
 * takes both an impostor sign on whoever wrote the email and a risky ask
 * (money, bank or card details, a password or a code, gift cards), from the
 * agent's plan or the word check stored as it arrived (risky-ask.ts). Either
 * one alone is everyday mail. A failed DKIM or DMARC check is never a sign
 * here: forwarding breaks them on honest mail.
 *
 * Everything it reads is on the message (messages.auth), so the list needs no
 * query of its own. Pure and client-safe.
 */
import type { SenderWarning } from './inbox-types';
import { RISKY_ASK_WORDS, riskyAskOf } from './risky-ask';
import { senderCheckOf, standingOf, type SenderSignal } from './sender-standing';

/** The sender signals that point at somebody posing as someone else, the most telling first. */
export const IMPOSTOR_SIGNS = ['reported_fake', 'lookalike_domain', 'name_on_new_address', 'own_domain_unproven', 'reply_to_elsewhere'] as const;
export type ImpostorSign = typeof IMPOSTOR_SIGNS[number];

export function isImpostorSign(signal: Pick<SenderSignal, 'code'>): signal is SenderSignal & { code: ImpostorSign } {
  return (IMPOSTOR_SIGNS as readonly string[]).includes(signal.code);
}

/**
 * What the email check worked out about the person it claims to be from,
 * stored beside the signals (messages.auth.impostor) when there is a sign.
 */
export interface ImpostorFacts {
  /** Who it claims to be, when we know them: a contact, a teammate, or the client whose domain it imitates. */
  who: string | null;
  /** Where they really write from, and where this came from: two domains, or two addresses when a domain would not tell them apart. */
  writes_from: string | null;
  came_from: string | null;
  /**
   * The signs on the original sender of an email a teammate forwarded. Kept
   * here and never among auth.signals, which are about the teammate: passing
   * a fake on does not make them suspicious.
   */
  original_signals?: SenderSignal[];
}

type Party = { name?: string | null; address?: string | null };

export interface ImpostorInput {
  /** messages.auth, as stored. */
  auth: unknown;
  /** Who wrote it, as people read it: the original sender of a teammate's forward, else its From. */
  sender: Party | null | undefined;
  /** The message's live plan says it asks for something risky (plans.risky_ask). */
  plan_risky_ask?: boolean | null;
}

function storedFacts(auth: unknown): ImpostorFacts | null {
  const value = auth && typeof auth === 'object' ? (auth as Record<string, unknown>).impostor : null;
  if (!value || typeof value !== 'object') return null;
  const facts = value as Record<string, unknown>;
  const text = (key: string) => (typeof facts[key] === 'string' && facts[key] ? facts[key] as string : null);
  // Read as signals are everywhere else, so a malformed row says nothing.
  const original = Array.isArray(facts.original_signals) ? standingOf({ standing: 'suspicious', signals: facts.original_signals }).signals : [];
  return { who: text('who'), writes_from: text('writes_from'), came_from: text('came_from'), original_signals: original };
}

/** The warning on one email, or null (see the module comment). */
export function impostorOf(message: ImpostorInput): SenderWarning | null {
  // A person said this is really them: their word ends it, however the email reads.
  if (senderCheckOf(message.auth)?.verdict === 'real') return null;
  const asked = riskyAskOf(message.auth);
  if (!asked && !message.plan_risky_ask) return null;
  const facts = storedFacts(message.auth);
  const signs = [...standingOf(message.auth).signals, ...(facts?.original_signals ?? [])];
  const sign = IMPOSTOR_SIGNS.map((code) => signs.find((signal) => signal.code === code)).find(Boolean);
  if (!sign) return null;

  const who = facts?.who ?? (message.sender?.name?.trim() || message.sender?.address?.trim() || null);
  const label = who ? `This may not be ${who}` : 'This may not be who it says';
  const asks = asked ? `asks you to ${RISKY_ASK_WORDS[asked.kind]}` : 'asks for money or private details';
  // Two addresses side by side say it best; without them, the sign's own words do.
  if (facts?.writes_from && facts.came_from && (sign.code === 'lookalike_domain' || sign.code === 'name_on_new_address')) {
    const real = facts.who ? `${facts.who} writes from ${facts.writes_from}.` : `You know ${facts.writes_from}.`;
    return { label, reason: `${real} This came from ${facts.came_from} and ${asks}.` };
  }
  return { label, reason: `${sign.text} It ${asks}.` };
}

/** A conversation's warning: its newest email that has one. */
export function threadImpostor(messages: readonly ImpostorInput[]): SenderWarning | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    const warning = impostorOf(messages[i]);
    if (warning) return warning;
  }
  return null;
}
