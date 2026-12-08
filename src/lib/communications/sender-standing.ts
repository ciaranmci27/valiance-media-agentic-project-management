/**
 * Who sent an email, as the Inbox and the agents read it. Two answers, kept
 * apart on purpose:
 *
 * - trust (auth.trust): what the email check proved, unchanged for the API:
 *   trusted, untrusted or unknown.
 * - standing (auth.standing, with auth.signals): what that means for a
 *   person deciding whether to act on it:
 *   verified: the sender's domain vouched for it (today's trusted);
 *   known: not proved, but a mapped contact with history (we replied to
 *     them, this answers our email, three or more verified emails from the
 *     address before) or an address a person confirmed, even when its
 *     signature or DMARC check failed (the failure stays among its signals).
 *     Never by name alone;
 *   unverified: nothing proved or disproved it. Absence of proof is not
 *     evidence of faking: mail signed by Microsoft 365 or a CRM, SPF only,
 *     or forwarded on the way lands here, and shows no warning;
 *   suspicious: something positively points at a fake (a failed signature,
 *     a failed check on a domain that asks for rejection, our own domain
 *     without proof, a known person's name on a new address, replies going
 *     to another domain, a domain that looks like a client's, or a person
 *     reported it). The only red state.
 *
 * Computed when the email arrives (email/standing.ts); an email from before
 * then reads its standing from its stored check (standingOf), lazily.
 * Client-safe: no server imports.
 */

export const SENDER_STANDINGS = ['verified', 'known', 'unverified', 'suspicious'] as const;
export type SenderStanding = typeof SENDER_STANDINGS[number];

/** What points at a fake: any one makes the email suspicious. */
export const WARNING_SIGNALS = [
  'dkim_failed', 'dmarc_failed', 'own_domain_unproven', 'name_on_new_address', 'reply_to_elsewhere', 'lookalike_domain', 'reported_fake',
] as const;
/** Why it stands where it does otherwise. */
export const NOTE_SIGNALS = ['verified', 'confirmed_by_person', 'known_history', 'no_proof', 'forwarded_signature_broke'] as const;
export type SignalCode = typeof WARNING_SIGNALS[number] | typeof NOTE_SIGNALS[number];

export interface SenderSignal {
  code: SignalCode;
  /** Plain words for a person ("The name matches Dana Lee but the address is new"). */
  text: string;
}

/** A person's word on an email's sender: "This is really them" (real) or "Report as fake" (fake). */
export interface SenderCheck {
  verdict: 'real' | 'fake';
  by: string;
  at: string;
  /** The standing before it, for Undo, and the trust (left out by a word from before trust was kept). */
  previous: { standing: SenderStanding; signals: SenderSignal[]; trust?: string | null };
}

export interface StandingAnswer {
  standing: SenderStanding;
  signals: SenderSignal[];
}

const WARNINGS: ReadonlySet<string> = new Set(WARNING_SIGNALS);

export function isWarning(signal: Pick<SenderSignal, 'code'>): boolean {
  return WARNINGS.has(signal.code);
}

function isStanding(value: unknown): value is SenderStanding {
  return typeof value === 'string' && (SENDER_STANDINGS as readonly string[]).includes(value);
}

function storedSignals(value: unknown): SenderSignal[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((item): item is SenderSignal => !!item && typeof item === 'object' && typeof (item as SenderSignal).code === 'string' && typeof (item as SenderSignal).text === 'string')
    .map((item) => ({ code: item.code, text: item.text }));
}

/**
 * The standing stored on an email's auth json, or for an email from before
 * standings, read from its stored check: trusted is verified, a failed
 * signature is suspicious, anything else unverified. Meeting packages carry
 * trust trusted, so they read as verified.
 */
export function standingOf(auth: unknown): StandingAnswer {
  const value = (auth && typeof auth === 'object' ? auth : {}) as Record<string, unknown>;
  if (isStanding(value.standing)) return { standing: value.standing, signals: storedSignals(value.signals) };
  if (value.trust === 'trusted') return { standing: 'verified', signals: [{ code: 'verified', text: 'The sender\'s domain vouched for this email.' }] };
  const domain = typeof value.from_domain === 'string' ? value.from_domain : 'the sender\'s domain';
  if (String(value.dkim ?? '').toLowerCase() === 'fail') {
    return { standing: 'suspicious', signals: [{ code: 'dkim_failed', text: `The signature from ${domain} did not check out, so the email may have been changed or faked.` }] };
  }
  return { standing: 'unverified', signals: [{ code: 'no_proof', text: 'Nothing proved or disproved who sent it.' }] };
}

/** The person's word on it, if any. */
export function senderCheckOf(auth: unknown): SenderCheck | null {
  const check = (auth && typeof auth === 'object' ? (auth as Record<string, unknown>).sender_check : null) as SenderCheck | null | undefined;
  return check && (check.verdict === 'real' || check.verdict === 'fake') && typeof check.at === 'string' ? check : null;
}

/** The first warning in plain words, for the red line. */
export function warningText(signals: readonly SenderSignal[]): string | null {
  return signals.find(isWarning)?.text ?? null;
}

/** Worst first: a thread shows its worst standing. */
const RANK: Record<SenderStanding, number> = { suspicious: 0, unverified: 1, known: 2, verified: 3 };

export function worstStanding(standings: readonly SenderStanding[]): SenderStanding {
  return standings.reduce<SenderStanding>((worst, next) => (RANK[next] < RANK[worst] ? next : worst), 'verified');
}

/** The pill: "May not be from Dana Lee", by the name the email shows, else its address. */
export function suspiciousLabel(sender: { name?: string | null; address?: string | null } | null | undefined): string {
  const who = sender?.name?.trim() || sender?.address?.trim() || 'the sender shown';
  return `May not be from ${who}`;
}

/** The quiet line on an unverified email. */
export const UNVERIFIED_LINE = 'We could not check this address. Common with forwarded mail.';

type Party = { name?: string | null; address?: string | null };

/**
 * Whom a sender warning is about. The check is on the outer sender (From):
 * on a teammate's forward that is the forwarder, so the words say so and
 * name who wrote the original (notAbout), whom it is not about. `original`
 * is the original sender only when the email reached the inbox as a
 * teammate's forward; `forwarder` the teammate's name when known. The
 * thread's shield and the list row's pill both say it this way.
 */
export function warningSubject(from: Party | null | undefined, original: Party | null | undefined, forwarder?: string | null): {
  about: 'sender' | 'forwarder';
  /** The forwarder's name, for a forward. */
  forwarderName: string | null;
  /** One line: "May not be from Dana Lee", "About the forwarder, Sarah Chen". */
  headline: string;
  notAbout: string | null;
} {
  const forwarded = !!original?.address && original.address.toLowerCase() !== (from?.address ?? '').toLowerCase();
  if (!forwarded) return { about: 'sender', forwarderName: null, headline: suspiciousLabel(from), notAbout: null };
  const name = forwarder?.trim() || from?.name?.trim() || from?.address?.trim() || 'the teammate who forwarded it';
  return { about: 'forwarder', forwarderName: name, headline: `About the forwarder, ${name}`, notAbout: original!.name?.trim() || original!.address! };
}

/** A suspicious thread's red pill and why: the newest suspicious message's, named by warningSubject, or null. */
export function senderWarning(messages: readonly {
  /** The outer From: what the check was on. */
  sender: Party | null;
  /** The original sender, only on a teammate's forward. */
  original?: Party | null;
  /** The teammate who forwarded it, when known. */
  forwarder?: string | null;
  standing: SenderStanding;
  signals: readonly SenderSignal[];
}[]): { label: string; reason: string } | null {
  const flagged = [...messages].reverse().find((message) => message.standing === 'suspicious');
  if (!flagged) return null;
  return {
    label: warningSubject(flagged.sender, flagged.original, flagged.forwarder).headline,
    reason: warningText(flagged.signals) ?? 'Something about this email does not add up.',
  };
}
