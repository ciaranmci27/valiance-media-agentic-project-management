import { domainToUnicode } from 'node:url';
import { domainOf, organizationalDomain } from './addresses';
import type { AuthVerdict } from './auth-results';
import { headerValues, type HeaderLine } from './headers';
import { isPublicEmailDomain } from './public-domains';
import type { SenderSignal, StandingAnswer } from '../sender-standing';

/**
 * An email's standing (sender-standing.ts), worked out when it arrives from
 * the email check and what the app knows about the sender. Pure: the caller
 * gathers the facts (standing-facts.ts), so the fixtures test it directly.
 *
 * Suspicious needs a positive sign; each one is a signal with plain words:
 * - dkim_failed: the From domain's signature failed, and no forwarding hop
 *   explains it (a mailing list or a forward that adds an ARC seal or a
 *   List-Id often breaks a signature: that is unverified, not a fake);
 * - dmarc_failed: the receiver's DMARC check failed for a domain that
 *   publishes p=reject or p=quarantine (p=none, or no record, is unverified);
 * - own_domain_unproven: From is on one of our own domains, without passing;
 * - name_on_new_address: the display name is a known contact's or a
 *   teammate's (two words or more), on an address that is not theirs;
 * - reply_to_elsewhere: Reply-To is on another domain than From, unless it
 *   is ours, a known client's, a known service's, or the mail is automated;
 * - lookalike_domain: the From domain is one letter off a known client's
 *   domain, the same once look-alike letters are folded (rn for m, 0 for o,
 *   Cyrillic a for Latin a), or the same with a word like "billing" added.
 * An address a person confirmed ("This is really them") drops the three
 * identity signals (name, reply-to, lookalike: the person vouched for the
 * address). It also outranks a failed signature or DMARC check: such an
 * email reads known, with the failure kept among its signals for Details.
 * Our own domain without proof stays suspicious, and a report as fake since
 * means it is not confirmed at all (standing-facts.ts).
 *
 * Without a warning: verified when the check passed or the sender is a
 * verified teammate; known when a person confirmed the address, or it is a
 * mapped contact (client sender address or contact email) with history; else
 * unverified. History that rests on the claimed From alone (we wrote to it,
 * it passed before) counts only when DMARC passed or SPF passed for From's
 * own domain (smtp.mailfrom in the receiver's stamp); otherwise only
 * answering our own email or a person's word does.
 */

export type DmarcPolicy = 'reject' | 'quarantine' | 'none';

export interface StandingFacts {
  verdict: Pick<AuthVerdict, 'trust' | 'spf' | 'dkim' | 'dmarc' | 'reason' | 'dkim_pass_domains'>;
  headers: readonly HeaderLine[];
  fromAddress: string | null;
  fromName: string;
  replyTo: readonly string[];
  /** The From is an active teammate whose mail passed the check. */
  verifiedTeammate: boolean;
  ownDomains: readonly string[];
  /** The envelope sender SPF was checked for, from the receiver's stamp (smtp.mailfrom), or null when it cannot be read. */
  spfMailFrom: string | null;
  /** What the From domain publishes, when known (the receiver's stamp, else DNS). */
  dmarcPolicy: DmarcPolicy | null;
  /** Client domains we know: client domains, the domains of client sender addresses. */
  knownDomains: readonly string[];
  /** Known people (contacts, teammates) whose name is the From name, with their addresses. */
  sameName: readonly { name: string; addresses: readonly string[] }[];
  /** The exact address is a mapped contact: a client sender address, or a contact's email. */
  mapped: boolean;
  history: { repliedBefore: boolean; answersOurs: boolean; verifiedBefore: number };
  /** A person confirmed this address ("This is really them"), and nobody reported it since. */
  confirmed: boolean;
  /** Automated or bulk mail: Reply-To elsewhere is normal there. */
  machine: boolean;
}

/** The check's own warnings: a person's confirmation of the address outranks them. */
const SIGNATURE_WARNINGS: readonly string[] = ['dkim_failed', 'dmarc_failed'];

/** Verified emails from the address before, for known without a reply. */
export const KNOWN_AFTER_VERIFIED = 3;

/**
 * Services that send for someone else, or take replies for them: Reply-To or
 * From on one of these is how they work, not a sign of a fake.
 */
const SERVICE_DOMAINS: ReadonlySet<string> = new Set([
  'zendesk.com', 'freshdesk.com', 'helpscout.net', 'intercom-mail.com', 'intercom.io', 'hubspot.com', 'hubspotemail.net', 'hs-inbox.com',
  'salesforce.com', 'force.com', 'mailchimp.com', 'mcsv.net', 'mcdlv.net', 'sendgrid.net', 'mailgun.org', 'amazonses.com',
  'googlegroups.com', 'google.com', 'github.com', 'gitlab.com', 'atlassian.net', 'linear.app', 'asana.com', 'notion.so', 'slack.com',
  'calendly.com', 'docusign.net', 'docusign.com', 'intuit.com', 'quickbooks.com', 'xero.com', 'stripe.com', 'paypal.com', 'squareup.com',
  'freshbooks.com', 'zoho.com', 'monday.com', 'clickup.com', 'typeform.com', 'basecamp.com', 'trello.com', 'pipedrive.com', 'gusto.com',
]);

/** The first Authentication-Results a listed receiver stamped (receivers put theirs above anything handed to them). */
function receiverStamp(headers: readonly HeaderLine[], receiverIds: readonly string[]): string | null {
  const receivers = new Set(receiverIds.map((id) => id.toLowerCase()));
  return headerValues(headers, 'authentication-results')
    .find((value) => receivers.has((value.trim().split(/[\s;]+/)[0] ?? '').toLowerCase())) ?? null;
}

/**
 * The DMARC policy the receiver noted beside a failed DMARC check: Google's
 * "dmarc=fail (p=REJECT sp=REJECT dis=NONE)", Microsoft's
 * "dmarc=fail action=oreject", or policy.dmarc=reject. Null when it noted none.
 */
export function stampedDmarcPolicy(headers: readonly HeaderLine[], receiverIds: readonly string[]): DmarcPolicy | null {
  const stamp = receiverStamp(headers, receiverIds);
  const segment = stamp ? /dmarc\s*=\s*fail\b([^;]*)/i.exec(stamp)?.[1] ?? null : null;
  if (segment === null) return null;
  const found = /\bp\s*=\s*(reject|quarantine|none)\b/i.exec(segment)
    ?? /\baction\s*=\s*o?(reject|quarantine|none)\b/i.exec(segment)
    ?? /\bpolicy\.(?:dmarc|published-domain-policy)\s*=\s*(reject|quarantine|none)\b/i.exec(segment);
  return found ? found[1].toLowerCase() as DmarcPolicy : null;
}

/**
 * The envelope sender (smtp.mailfrom, or Amazon SES's envelope-from) the receiver checked SPF for: an
 * address or a domain, lowercased. Null when the stamp names none. The
 * sender chooses it, so it says nothing about From until it is on From's domain.
 */
export function stampedSpfMailFrom(headers: readonly HeaderLine[], receiverIds: readonly string[]): string | null {
  const stamp = receiverStamp(headers, receiverIds);
  if (!stamp) return null;
  // Inside the spf= result (smtp.mailfrom=, or Amazon SES's envelope-from=), or as SES's own envelope-from= part.
  const segment = /\bspf\s*=\s*[a-z]+\b([^;]*)/i.exec(stamp)?.[1] ?? '';
  const found = /\b(?:smtp\.mailfrom|envelope-from)\s*=\s*"?([^\s";]+)/i.exec(segment)
    ?? /(?:^|;)\s*envelope-from\s*=\s*"?([^\s";]+)/i.exec(stamp);
  return found ? found[1].toLowerCase() : null;
}

/** The policy in a DMARC TXT record ("v=DMARC1; p=reject"); sp= for a subdomain when asked. */
export function parseDmarcRecord(record: string, subdomain = false): DmarcPolicy | null {
  if (!/^\s*v\s*=\s*DMARC1\b/i.test(record)) return null;
  const tags = new Map(record.split(';').map((part) => part.split('=').map((s) => s.trim().toLowerCase()) as [string, string]));
  const value = (subdomain ? tags.get('sp') : undefined) ?? tags.get('p');
  return value === 'reject' || value === 'quarantine' || value === 'none' ? value : null;
}

/** The email passed through a forwarding hop on the way: a mailing list, or a forwarder's ARC seal. */
function forwardedOnTheWay(headers: readonly HeaderLine[]): boolean {
  return headerValues(headers, 'list-id').length > 0 || headerValues(headers, 'arc-seal').some((seal) => !/\bcv\s*=\s*fail\b/i.test(seal));
}

/** Two names are the same person's when they match word for word, case and accents aside. */
export function normalizeName(name: string): string {
  return name.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/["'.,()]/g, ' ').replace(/\s+/g, ' ').trim();
}

/** A name worth matching: two words or more ("Support" or "Dana" alone is anyone). */
export function matchableName(name: string): boolean {
  return normalizeName(name).split(' ').filter((word) => word.length > 0).length >= 2;
}

// Letters that read the same: folded before comparing.
const CONFUSABLES: Record<string, string> = {
  'а': 'a', 'е': 'e', 'о': 'o', 'р': 'p', 'с': 'c', 'х': 'x', 'у': 'y', 'і': 'i', 'ј': 'j', 'ѕ': 's', 'ԁ': 'd', 'ɡ': 'g', 'ӏ': 'l',
  '0': 'o', '1': 'l', '3': 'e', '5': 's',
};

function skeleton(domain: string): string {
  const unicode = domainToUnicode(domain) || domain;
  return [...unicode.normalize('NFKD').replace(/[̀-ͯ]/g, '')]
    .map((char) => CONFUSABLES[char] ?? char).join('')
    .replace(/rn/g, 'm').replace(/vv/g, 'w').replace(/cl/g, 'd').replace(/i/g, 'l');
}

/** Edits to turn one into the other: insert, delete, replace, or swap two neighbours. */
function editDistance(a: string, b: string): number {
  const rows = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array<number>(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) rows[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      rows[i][j] = Math.min(rows[i - 1][j] + 1, rows[i][j - 1] + 1, rows[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) rows[i][j] = Math.min(rows[i][j], rows[i - 2][j - 2] + 1);
    }
  }
  return rows[a.length][b.length];
}

/**
 * Words a fake domain adds to a real name ("crest-billing.com") to look like
 * its accounts or support desk. Not "mail" or "team": companies send their
 * own newsletters from those.
 */
const LURE_WORDS = new Set([
  'billing', 'invoice', 'invoices', 'invoicing', 'payment', 'payments', 'pay', 'account', 'accounts', 'accounting', 'finance',
  'secure', 'security', 'login', 'verify', 'support',
]);

/** `domain` is the known one's name with only lure words added, before or after it. */
function addsLureWord(domain: string, known: string): boolean {
  const [name, knownName] = [domain, known].map((value) => value.split('.')[0]);
  // A short name ("pay", "acme") turns up inside unrelated ones.
  if (knownName.length < 5) return false;
  const at = name.indexOf(knownName);
  if (at === -1) return false;
  const added = [...name.slice(0, at).split('-'), ...name.slice(at + knownName.length).split('-')].filter(Boolean);
  return added.length > 0 && added.every((word) => LURE_WORDS.has(word));
}

/** The known domain this one imitates, or null. Never a domain we know, ours, or a public mail service. */
export function lookalikeOf(domain: string, known: readonly string[], own: readonly string[] = []): string | null {
  const org = organizationalDomain(domain);
  const knownOrgs = [...new Set([...known, ...own].map((d) => organizationalDomain(d)).filter((d) => d && !isPublicEmailDomain(d)))];
  if (!org || isPublicEmailDomain(org) || knownOrgs.includes(org) || SERVICE_DOMAINS.has(org)) return null;
  for (const candidate of knownOrgs) {
    const shorter = Math.min(org.length, candidate.length);
    const allowed = shorter >= 12 ? 2 : shorter >= 6 ? 1 : 0;
    if (skeleton(org) === skeleton(candidate) || (allowed > 0 && editDistance(org, candidate) <= allowed) || addsLureWord(org, candidate)) return candidate;
  }
  return null;
}

/** A sender as they present themselves: a From, or the original sender of a forward. */
export interface ClaimedSender extends Pick<StandingFacts, 'sameName' | 'knownDomains' | 'ownDomains'> {
  address: string;
  name: string;
}

/** The known person whose name this sender uses from an address that is nobody's of that name, or null. */
export function borrowedName(sender: ClaimedSender): StandingFacts['sameName'][number] | null {
  if (!matchableName(sender.name)) return null;
  const wanted = normalizeName(sender.name);
  const people = sender.sameName.filter((person) => person.addresses.length > 0 && normalizeName(person.name) === wanted);
  // One person can be stored twice, as a contact and a teammate or under two companies.
  const theirs = people.some((person) => person.addresses.some((address) => address.toLowerCase() === sender.address));
  return theirs ? null : people[0] ?? null;
}

/** The signs that a sender poses as someone we know, from who they say they are alone. */
export function identitySignals(sender: ClaimedSender): SenderSignal[] {
  const signals: SenderSignal[] = [];
  const person = borrowedName(sender);
  if (person) signals.push({ code: 'name_on_new_address', text: `The name matches ${person.name} but the address is new.` });
  const domain = domainOf(sender.address);
  const imitated = lookalikeOf(domain, sender.knownDomains, sender.ownDomains);
  if (imitated) signals.push({ code: 'lookalike_domain', text: `${organizationalDomain(domain)} looks like ${imitated}, a domain you work with, but it is a different one.` });
  return signals;
}

export function evaluateStanding(facts: StandingFacts): StandingAnswer {
  const { verdict } = facts;
  const passed = verdict.trust === 'trusted';
  const fromDomain = facts.fromAddress ? domainOf(facts.fromAddress) : null;
  const fromOrg = fromDomain ? organizationalDomain(fromDomain) : null;
  const ownOrgs = new Set(facts.ownDomains.map((domain) => organizationalDomain(domain)));
  const knownOrgs = new Set(facts.knownDomains.map((domain) => organizationalDomain(domain)));
  const warnings: SenderSignal[] = [];
  const notes: SenderSignal[] = [];
  const forwarded = forwardedOnTheWay(facts.headers);

  // The check itself.
  if (!passed && String(verdict.dkim ?? '').toLowerCase() === 'fail') {
    if (forwarded) notes.push({ code: 'forwarded_signature_broke', text: 'Its signature broke on the way, which forwarding and mailing lists often do.' });
    else warnings.push({ code: 'dkim_failed', text: `The signature from ${fromDomain ?? 'the sender\'s domain'} did not check out, so the email may have been changed or faked.` });
  }
  if (!passed && String(verdict.dmarc ?? '').toLowerCase() === 'fail' && (facts.dmarcPolicy === 'reject' || facts.dmarcPolicy === 'quarantine')) {
    warnings.push({ code: 'dmarc_failed', text: `${fromOrg} asks for mail that fails its check to be ${facts.dmarcPolicy === 'reject' ? 'rejected' : 'quarantined'}, and this one failed.` });
  }
  if (!passed && !facts.verifiedTeammate && fromOrg && ownOrgs.has(fromOrg)) {
    warnings.push({ code: 'own_domain_unproven', text: `It says it is from ${fromDomain}, one of your own domains, but it did not pass your domain's check.` });
  }

  // Who it claims to be. A confirmed address keeps these quiet: a person vouched for it.
  if (!facts.confirmed && !facts.verifiedTeammate && facts.fromAddress) {
    warnings.push(...identitySignals({ ...facts, address: facts.fromAddress, name: facts.fromName }));
  }
  // A confirmed address whose signature failed may be forged: replies sent elsewhere still count then.
  const signatureFailed = warnings.some((warning) => SIGNATURE_WARNINGS.includes(warning.code));
  if ((!facts.confirmed || signatureFailed) && !facts.machine && fromOrg && !SERVICE_DOMAINS.has(fromOrg)) {
    const elsewhere = facts.replyTo.map((address) => organizationalDomain(domainOf(address)))
      .find((org) => org && org !== fromOrg && !ownOrgs.has(org) && !knownOrgs.has(org) && !SERVICE_DOMAINS.has(org));
    if (elsewhere) warnings.push({ code: 'reply_to_elsewhere', text: `Replies would go to ${elsewhere}, not ${fromOrg}.` });
  }

  // A person's word on the address outranks a failed signature or DMARC check: known, the failure kept for Details.
  if (warnings.length && facts.confirmed && warnings.every((warning) => SIGNATURE_WARNINGS.includes(warning.code))) {
    return { standing: 'known', signals: [{ code: 'confirmed_by_person', text: 'Someone on your team confirmed this address is really them.' }, ...warnings, ...notes] };
  }
  if (warnings.length) return { standing: 'suspicious', signals: [...warnings, ...notes] };
  if (passed || facts.verifiedTeammate) {
    return { standing: 'verified', signals: [{ code: 'verified', text: `${fromOrg ?? 'The sender\'s domain'} vouched for this email.` }] };
  }
  if (facts.confirmed) {
    return { standing: 'known', signals: [{ code: 'confirmed_by_person', text: 'Someone on your team confirmed this address is really them.' }, ...notes] };
  }
  const { answersOurs } = facts.history;
  // History is keyed on the claimed From, which anyone can write: it only
  // counts when nothing in the check points the other way. A failed DMARC
  // check, or SPF failing with no passing signature (an unsigned spoof's
  // shape), leaves only proof the sender could not fake: answering an email
  // we really sent, or a person's word.
  // Without DMARC passing, only SPF passing for From's own domain ties the
  // email to the address: the sender picks the envelope, so SPF passing for
  // another domain (or one we cannot read) proves nothing about From.
  const mailFromOrg = facts.spfMailFrom ? organizationalDomain(facts.spfMailFrom.includes('@') ? domainOf(facts.spfMailFrom) : facts.spfMailFrom) : null;
  const spfForFrom = String(verdict.spf ?? '').toLowerCase() === 'pass' && !!mailFromOrg && mailFromOrg === fromOrg;
  const spoofShape = String(verdict.dmarc ?? '').toLowerCase() !== 'pass' && !spfForFrom;
  const repliedBefore = facts.history.repliedBefore && !spoofShape;
  const verifiedBefore = spoofShape ? 0 : facts.history.verifiedBefore;
  if (facts.mapped && (repliedBefore || answersOurs || verifiedBefore >= KNOWN_AFTER_VERIFIED)) {
    const why = answersOurs ? 'this answers an email from your team'
      : repliedBefore ? 'your team has written to them before'
        : `${verifiedBefore} earlier emails from this address passed the check`;
    return { standing: 'known', signals: [{ code: 'known_history', text: `A contact you know: ${why}.` }, ...notes] };
  }
  return { standing: 'unverified', signals: [...notes, { code: 'no_proof', text: noProofText(verdict, fromDomain) }] };
}

/** Why nothing was proved, in plain words. */
function noProofText(verdict: StandingFacts['verdict'], fromDomain: string | null): string {
  const other = (verdict.dkim_pass_domains ?? []).find((domain) => !fromDomain || organizationalDomain(domain) !== organizationalDomain(fromDomain));
  if (other) return `It was signed by ${other}, not by ${fromDomain ?? 'the sender\'s domain'}, so we could not check the address.`;
  if (String(verdict.dkim ?? '').toLowerCase() === 'gray') return `It was not signed by ${fromDomain ?? 'the sender\'s domain'}, so we could not check the address.`;
  return 'Nothing proved or disproved who sent it.';
}
