import { resolveTxt } from 'node:dns/promises';
import type { SupabaseClient } from '@supabase/supabase-js';
import { comms } from '../db';
import { isImpostorSign, type ImpostorFacts } from '../impostor';
import { senderCheckOf, standingOf, type SenderSignal, type StandingAnswer } from '../sender-standing';
import { domainOf, organizationalDomain } from './addresses';
import { PROVIDER_RECEIVER_IDS, trustedAuthservIds } from './auth-results';
import type { ForwardedSender } from './forwarded';
import type { HeaderLine } from './headers';
import type { PreparedEmail } from './prepare';
import { isPublicEmailDomain } from './public-domains';
import { borrowedName, evaluateStanding, identitySignals, lookalikeOf, matchableName, normalizeName, parseDmarcRecord, stampedDmarcPolicy, stampedSpfMailFrom, type ClaimedSender, type DmarcPolicy, type StandingFacts } from './standing';

/**
 * Gathers what the app knows about an email's sender and works out its
 * standing (email/standing.ts). Bounded reads, all by indexed columns:
 * - earlier email from the address (the newest 300 by participant): how many
 *   passed the check, and a person's latest word on it ("This is really
 *   them" or "Report as fake": the newest one wins);
 * - whether the team wrote to it: a verified teammate's email with it in To
 *   or Cc, or a reply draft copied on a conversation it wrote in;
 * - whether this answers our email: In-Reply-To or References naming a
 *   verified teammate's email;
 * - contacts and teammates with the same display name, the client domains
 *   (for look-alikes), and the From domain's DMARC policy when the check
 *   failed and the receiver did not note it (DNS, 1.5 s at most).
 * A teammate's forward also has its original sender's name and domain
 * checked, kept apart (impostor.original_signals): the standing stays the
 * teammate's own.
 */

type Row = Record<string, unknown>;
const HISTORY_LIMIT = 300;
const DNS_TIMEOUT_MS = 1500;
const CANDIDATE_LIMIT = 50;

export type DmarcLookup = (domain: string) => Promise<DmarcPolicy | null>;

/** The From domain's DMARC policy from DNS: its own record, else its organization's sp= (or p=). Null on any failure. */
export const lookupDmarcPolicy: DmarcLookup = async (domain) => {
  const read = async (name: string, subdomain: boolean) => {
    const records = await resolveTxt(`_dmarc.${name}`).catch(() => [] as string[][]);
    for (const record of records) {
      const policy = parseDmarcRecord(record.join(''), subdomain);
      if (policy) return policy;
    }
    return null;
  };
  const org = organizationalDomain(domain);
  const lookup = (async () => (await read(domain, false)) ?? (org !== domain ? read(org, true) : null))();
  const timeout = new Promise<null>((resolve) => setTimeout(() => resolve(null), DNS_TIMEOUT_MS).unref?.());
  return Promise.race([lookup, timeout]);
};

async function rows<T extends Row>(query: PromiseLike<{ data: unknown; error: unknown }>): Promise<T[]> {
  const { data, error } = await query;
  if (error) throw error;
  return (data ?? []) as T[];
}

/** A person's newest word on these emails' sender is "This is really them". */
function lastWordIsReal(emails: readonly { auth: unknown }[]): boolean {
  const checks = emails.map((row) => senderCheckOf(row.auth)).filter((check): check is NonNullable<typeof check> => !!check)
    .sort((a, b) => (a.at < b.at ? 1 : -1));
  return checks[0]?.verdict === 'real';
}

export interface SenderHistory {
  verifiedBefore: number;
  confirmed: boolean;
  repliedBefore: boolean;
  answersOurs: boolean;
}

/** What earlier mail says about an address (see the file comment). */
export async function senderHistory(
  supabase: SupabaseClient,
  input: { address: string; messageId: string | null; receivedAt: string | null; referencedIds: readonly string[] },
): Promise<SenderHistory> {
  // Newest first, so a busy sender's latest mail is what counts.
  const [earlierRows, written, answered] = await Promise.all([
    rows<{ id: string; thread_id: string | null; received_at: string; auth: unknown }>(comms(supabase).from('messages')
      .select('id, thread_id, received_at, auth, from_participant:participants!inner(address)')
      .eq('from_participant.address', input.address).eq('from_participant.kind', 'from').neq('status', 'receiving')
      .order('received_at', { ascending: false }).limit(HISTORY_LIMIT)),
    // A verified teammate wrote to it: their email with it in To or Cc.
    rows<{ id: string }>(comms(supabase).from('messages')
      .select('id, to_participant:participants!inner(address)')
      .eq('to_participant.address', input.address).in('to_participant.kind', ['to', 'cc']).not('sender_member_id', 'is', null)
      .order('received_at', { ascending: false }).limit(1)),
    // It answers an email we really sent: one of our stored Message-IDs, from a verified teammate.
    input.referencedIds.length
      ? rows<{ id: string }>(comms(supabase).from('messages').select('id').in('internet_message_id', input.referencedIds.slice(-50)).not('sender_member_id', 'is', null).limit(1))
      : Promise.resolve([]),
  ]);
  const earlier = earlierRows.filter((row) => row.id !== input.messageId);
  const before = input.receivedAt ? earlier.filter((row) => row.received_at < input.receivedAt!) : earlier;
  const verifiedBefore = before.filter((row) => standingOf(row.auth).standing === 'verified').length;
  const confirmed = lastWordIsReal(earlier);
  let repliedBefore = written.filter((row) => row.id !== input.messageId).length > 0;
  if (!repliedBefore) {
    const threads = [...new Set(earlier.map((row) => row.thread_id).filter((id): id is string => !!id))].slice(0, 100);
    if (threads.length) {
      repliedBefore = (await rows(comms(supabase).from('reply_drafts').select('id').in('thread_id', threads).not('copied_at', 'is', null).limit(1))).length > 0;
    }
  }
  return { verifiedBefore, confirmed, repliedBefore, answersOurs: answered.length > 0 };
}

/**
 * Known people who may share this display name: live contacts and teammates
 * (people, not agents). Candidates are found loosely (the name's words in
 * order, accents, spacing and dots aside), and only an exact normalizeName match counts,
 * so "Dana  Lee", "Dana Lee." and "Dána Lee" all meet Dana Lee.
 */
async function sameNamePeople(supabase: SupabaseClient, name: string): Promise<StandingFacts['sameName']> {
  if (!matchableName(name)) return [];
  const words = normalizeName(name).split(' ').filter((word) => /^[a-z0-9-]+$/.test(word)).slice(0, 4);
  if (words.length === 0) return [];
  // The words in order, any spacing or punctuation between, and every letter
  // that has accented forms left open (_), so "Zoe Angstrom" finds "Zoë Ångström".
  const loose = `name.ilike.*${words.map((word) => word.replace(/[aceinosuyz]/g, '_')).join('*')}*`;
  const [contacts, members] = await Promise.all([
    rows<{ name: string; email: string | null; contact_emails: { email: string }[] | null }>(supabase.from('contacts')
      .select('name, email, contact_emails(email)').or(loose).is('deleted_at', null).limit(CANDIDATE_LIMIT)),
    rows<{ name: string; email: string | null }>(supabase.from('team_members').select('name, email').or(loose).neq('role', 'agent').limit(CANDIDATE_LIMIT)),
  ]);
  const wanted = normalizeName(name);
  return [
    ...contacts.map((row) => ({ name: row.name, addresses: [row.email ?? '', ...(row.contact_emails ?? []).map((e) => e.email)].filter(Boolean).map((a) => a.toLowerCase()) })),
    ...members.map((row) => ({ name: row.name, addresses: [row.email ?? ''].filter(Boolean).map((a) => a.toLowerCase()) })),
  ].filter((person) => normalizeName(person.name) === wanted);
}

/** Client domains we know, for look-alikes: client domains and the domains of client sender addresses. */
async function knownClientDomains(supabase: SupabaseClient): Promise<string[]> {
  const [domains, addresses] = await Promise.all([
    rows<{ domain: string }>(comms(supabase).from('client_domains').select('domain').limit(2000)),
    rows<{ address: string }>(comms(supabase).from('client_addresses').select('address').limit(2000)),
  ]);
  return [...new Set([...domains.map((row) => row.domain), ...addresses.map((row) => domainOf(row.address))])];
}

/**
 * A person confirmed the original sender of a forward: on their own email, or
 * on an earlier forward of one. Read only once something about them is off,
 * since nothing indexes forwards by original sender.
 */
async function originalConfirmed(supabase: SupabaseClient, address: string): Promise<boolean> {
  const checked = 'auth->sender_check->>verdict';
  const [direct, forwarded] = await Promise.all([
    rows<{ auth: unknown }>(comms(supabase).from('messages').select('auth, from_participant:participants!inner(address)')
      .eq('from_participant.address', address).eq('from_participant.kind', 'from').in(checked, ['real', 'fake'])
      .order('received_at', { ascending: false }).limit(CANDIDATE_LIMIT)),
    rows<{ auth: unknown }>(comms(supabase).from('messages').select('auth')
      .eq('original_from_address', address).in(checked, ['real', 'fake'])
      .order('received_at', { ascending: false }).limit(CANDIDATE_LIMIT)),
  ]);
  return lastWordIsReal([...direct, ...forwarded]);
}

/** The client behind a domain, as their contacts' company names it most often; null when nobody says. */
async function companyAt(supabase: SupabaseClient, domain: string): Promise<string | null> {
  const contacts = await rows<{ company: string | null; contact_emails: { email: string }[] }>(supabase.from('contacts')
    .select('company, contact_emails!inner(email)').ilike('contact_emails.email', `%@${domain}`)
    .is('deleted_at', null).not('company', 'is', null).limit(CANDIDATE_LIMIT));
  const counts = new Map<string, number>();
  for (const name of contacts.map((row) => row.company?.trim()).filter((value): value is string => !!value)) counts.set(name, (counts.get(name) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
}

/** Who the sender poses as and where that one really writes from, for the warning's words (impostor.ts). */
async function claimedIdentity(supabase: SupabaseClient, sender: ClaimedSender): Promise<Pick<ImpostorFacts, 'who' | 'writes_from' | 'came_from'>> {
  const domain = organizationalDomain(domainOf(sender.address));
  const person = borrowedName(sender);
  const imitated = lookalikeOf(domain, sender.knownDomains, sender.ownDomains);
  if (imitated) return { who: (await companyAt(supabase, imitated)) ?? person?.name ?? null, writes_from: imitated, came_from: domain };
  if (!person) return { who: null, writes_from: null, came_from: null };
  const theirs = organizationalDomain(domainOf(person.addresses[0]));
  // Two mailboxes at one service, or at the same company, differ only in the full address.
  const domainsTell = theirs !== domain && !isPublicEmailDomain(theirs) && !isPublicEmailDomain(domain);
  return { who: person.name, writes_from: domainsTell ? theirs : person.addresses[0], came_from: domainsTell ? domain : sender.address };
}

export interface StandingInput {
  messageId: string;
  receivedAt: string | null;
  prepared: PreparedEmail;
  headers: readonly HeaderLine[];
  ownDomains: readonly string[];
  verifiedTeammate: boolean;
  /** The From address is a client sender address or a contact's email (mapAddresses). */
  mapped: boolean;
  machine: boolean;
  /** The original sender of a teammate's forward. */
  original?: ForwardedSender | null;
  dmarcLookup?: DmarcLookup;
}

export interface SenderAnswer extends StandingAnswer {
  /** Set when something about whoever wrote it points at an impostor. */
  impostor: ImpostorFacts | null;
}

/** The email's standing, from its check and what the app knows of the sender, and the signs that whoever wrote it is an impostor. */
export async function senderStandingFor(supabase: SupabaseClient, input: StandingInput): Promise<SenderAnswer> {
  const { prepared } = input;
  const verdict = prepared.message.auth;
  const fromAddress = prepared.fromAddress;
  const fromName = prepared.recipients.find((row) => row.kind === 'from')?.name ?? '';
  const replyTo = prepared.recipients.filter((row) => row.kind === 'reply_to').map((row) => row.address);
  const receivers = [...trustedAuthservIds(), ...PROVIDER_RECEIVER_IDS];
  const needsPolicy = verdict.trust !== 'trusted' && String(verdict.dmarc ?? '').toLowerCase() === 'fail' && !!fromAddress;
  const stamped = needsPolicy ? stampedDmarcPolicy(input.headers, receivers) : null;
  const { original } = input;
  const [history, sameName, originalSameName, knownDomains, looked] = await Promise.all([
    fromAddress && !input.verifiedTeammate
      ? senderHistory(supabase, {
        address: fromAddress,
        messageId: input.messageId,
        receivedAt: input.receivedAt,
        referencedIds: [...prepared.message.in_reply_to, ...prepared.message.reference_ids],
      })
      : Promise.resolve({ verifiedBefore: 0, confirmed: false, repliedBefore: false, answersOurs: false }),
    fromAddress && !input.verifiedTeammate ? sameNamePeople(supabase, fromName) : Promise.resolve([]),
    original ? sameNamePeople(supabase, original.name) : Promise.resolve([]),
    fromAddress ? knownClientDomains(supabase) : Promise.resolve([]),
    needsPolicy && !stamped ? (input.dmarcLookup ?? lookupDmarcPolicy)(domainOf(fromAddress!)).catch(() => null) : Promise.resolve(null),
  ]);
  const answer = evaluateStanding({
    verdict,
    headers: input.headers,
    fromAddress,
    fromName,
    replyTo,
    verifiedTeammate: input.verifiedTeammate,
    ownDomains: input.ownDomains,
    spfMailFrom: stampedSpfMailFrom(input.headers, receivers),
    dmarcPolicy: stamped ?? looked,
    knownDomains,
    sameName,
    mapped: input.mapped,
    history,
    confirmed: history.confirmed,
    machine: input.machine,
  });

  const known = { knownDomains, ownDomains: input.ownDomains };
  if (original) {
    const sender: ClaimedSender = { ...known, address: original.address, name: original.name, sameName: originalSameName };
    const signals: SenderSignal[] = identitySignals(sender);
    const fake = signals.length > 0 && !(await originalConfirmed(supabase, original.address));
    return { ...answer, impostor: fake ? { ...(await claimedIdentity(supabase, sender)), original_signals: signals } : null };
  }
  if (!fromAddress || !answer.signals.some(isImpostorSign)) return { ...answer, impostor: null };
  return { ...answer, impostor: await claimedIdentity(supabase, { ...known, address: fromAddress, name: fromName, sameName }) };
}
