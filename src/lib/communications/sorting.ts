import { domainOf, organizationalDomain } from './email/addresses';
import { UNSUBSCRIBE_FOOTER_REASON } from './email/auto-mail';
import { withoutTimesAndDates } from './duplicates';

/**
 * Sorting, as an email arrives and before any agent sees it. Pure, so the
 * fixtures test it directly. It answers three things:
 * - kind: a person (or a teammate's forward of one), a teammate, AI meeting
 *   notes, an automatic notification, or marketing;
 * - topic, for machine mail: money (charges, invoices), receipt (a payment
 *   already made), account risk (failed payments, expired cards,
 *   suspensions), security, usage (plan limits, quotas), event, newsletter,
 *   promotion, survey, calendar (a reply to an invitation), code (a one-time
 *   sign-in or verification code), or a plain update;
 * - action: ignore (Filtered, never triaged), fyi (triaged lightly, "needs
 *   you" only when the email itself asks for something), always (full
 *   triage), or triage (the default).
 * A sender rule decides first (an exact address over a domain, a rule for
 * this topic over one for any topic). Without one, people, teammates and
 * meeting notes are triaged; machine mail about money, account risk or
 * security is triaged; usage alerts, events, newsletters and promotions are
 * filtered; any other notification is FYI.
 *
 * Two kinds of mail read the same from anyone, a client's own calendar
 * included: a one-time code goes straight to Codes (never triaged, never a
 * security alert), and a calendar reply is an update. Neither when the
 * subject is a reply or a forward: that is a person writing.
 */

export const MAIL_KINDS = ['person', 'team', 'meeting_notes', 'notification', 'marketing'] as const;
export type MailKind = typeof MAIL_KINDS[number];

export const MAIL_TOPICS = ['money', 'account_risk', 'security', 'usage', 'event', 'newsletter', 'promotion', 'update', 'receipt', 'calendar', 'survey', 'code'] as const;
export type MailTopic = typeof MAIL_TOPICS[number];

export const RULE_ACTIONS = ['ignore', 'fyi', 'always'] as const;
export type RuleAction = typeof RULE_ACTIONS[number];
export type SortAction = RuleAction | 'triage';

export interface SenderRule {
  id: string;
  match_kind: 'address' | 'domain';
  match_value: string;
  topic: MailTopic | null;
  action: RuleAction;
  /** Only mail sent (To or Cc) to this address; null or absent for any. */
  recipient?: string | null;
  /** A rule for one inbox (null or absent: the workspace). Callers pass only the rules for the inbox the mail is in. */
  inbox_id?: string | null;
  /** Who made it: a person's rule always outranks an agent's. Absent: not compared. */
  source?: 'person' | 'agent';
}

export interface SortInput {
  /** The sender the email is about: a teammate's forward gives its original sender. */
  fromAddress: string | null;
  subject: string;
  /** The readable text; only the start is read. */
  text: string;
  /** Why the headers say machine mail (auto-mail.ts), or null. */
  autoMailReason: string | null;
  /** A teammate wrote it (their own email, not a forward). */
  fromTeam: boolean;
  /** The sender is a known contact or client address. */
  knownPerson: boolean;
  /** The inbox filters bulk mail its headers mark (communications.inboxes.filter_auto_mail). */
  filterAutoMail: boolean;
  rules: readonly SenderRule[];
  /** The addresses it was sent to (To and Cc), for rules scoped to one. */
  recipients?: readonly string[];
}

export interface SortResult {
  kind: MailKind;
  topic: MailTopic | null;
  action: SortAction;
  /** One plain sentence on why, shown on a filtered email. */
  reason: string;
  rule_id: string | null;
}

const TOPIC_LABELS: Record<MailTopic, string> = {
  money: 'a charge, invoice or receipt',
  account_risk: 'an account or payment problem',
  security: 'a security notice',
  usage: 'a usage alert',
  event: 'an event invitation',
  newsletter: 'a newsletter',
  promotion: 'a promotion',
  update: 'an automatic update',
  receipt: 'a receipt',
  calendar: 'a calendar reply',
  survey: 'a survey',
  code: 'a one-time code',
};

export function topicLabel(topic: MailTopic): string {
  return TOPIC_LABELS[topic];
}

// AI note takers: Gemini, Otter, Fireflies, Fathom, Read, tl;dv, Zoom's summaries.
const MEETING_NOTE_SENDERS = /^(gemini-notes@google\.com|.*@(otter\.ai|fireflies\.ai|fathom\.video|read\.ai|tldv\.io)|no-reply@zoom\.us)$/i;
const MEETING_NOTE_SUBJECT = /^(notes:|meeting (notes|summary|recap)\b|summary of\b|.*\bmeeting (notes|summary|recap)\b)/i;

// Mailboxes no person reads.
// Mailboxes no person reads. Not info@, hello@ or support@: small clients write from those.
const AUTOMATED_LOCAL = /^(notifications?|notify|alerts?|mailer|news(letter)?|updates?|marketing|billing|receipts?|invoices?|system|automated|bounce|feedback|surveys?)([._+-].*)?$|(^|[._+-])(no-?reply|do-?not-?reply|donotreply)([._+-]|$)/i;
// Bulk senders mail from a subdomain of their own (t.upwork.com, em.brand.com).
const BULK_SUBDOMAIN = /^(t|e|em|email|mail|mailer|mg|mkt|news|newsletter|notify|notifications?|bounce|reply|messages?|comms|feedback|surveys?)\d*\./i;

// Subject words, then stricter body phrases: mail footers carry "sign in",
// "password" and prices, so the body only counts a clear statement.
const TOPIC_RULES: readonly { topic: MailTopic; subject: RegExp; body: RegExp }[] = [
  {
    topic: 'account_risk',
    subject: /\b(payment (failed|declined|unsuccessful|issue|problem)|card (has )?(expired|expiring|declined)|past due|overdue (invoice|payment|balance|bill)|suspend(ed)?|deactivat(ed|ion)|disconnect(ed)?|service (interrupted|interruption)|account (is )?(locked|on hold|restricted|at risk))\b/i,
    body: /\b(payment (has )?(failed|was declined|was unsuccessful|could not be processed)|card (has )?(expired|was declined)|(is|are) past due|will be suspended|has been suspended|has been deactivated|service will (stop|be interrupted)|update your (payment method|billing details|card))\b/i,
  },
  {
    // Before security: a survey about a support case quotes the case ("cannot sign in").
    topic: 'survey',
    subject: /\b(survey|your feedback matters|rate your (experience|support|recent)|how did we do|how was your (experience|support|visit|stay|order)|tell us (how we did|what you think))\b/i,
    body: /\b(take (our|a|the) (short |quick |brief )?survey|share your feedback)\b/i,
  },
  {
    topic: 'security',
    subject: /\b(password|sign[- ]?in|log[- ]?in|verification code|security (alert|code|notice)|two[- ]factor|2fa|new device|suspicious|unusual activity|forwarding confirmation)\b/i,
    body: /\b(verification code|security alert|new sign[- ]?in|password (was )?(changed|reset)|suspicious (activity|sign[- ]?in)|unusual activity|requested to automatically forward)\b/i,
  },
  {
    // A payment already made; an invoice (still to pay) is money.
    topic: 'receipt',
    subject: /^(?!.*\binvoice\b).*\b(receipt|payment (received|confirmation|confirmed|successful)|order (confirmation|confirmed)|thanks? (you )?for your (order|purchase|payment))\b/i,
    body: /\b(this is your receipt|thank you for your (payment|purchase|order))\b/i,
  },
  {
    topic: 'money',
    subject: /(\binvoice\b|\breceipt\b|\bpayment (received|confirmation|successful)\b|\bcharged\b|\byour bill\b|\bstatement\b|\brefund\b|\brenewal\b|\$\s?\d)/i,
    body: /\b(you (were|have been) charged|we charged your|your (invoice|receipt) (for|is)|payment (of|for) \$\s?\d|refund (of|for) \$\s?\d)/i,
  },
  {
    topic: 'usage',
    subject: /(\b\d{1,3}\s?%|\bplan limit\b|\busage\b|\bquota\b|\blimit (reached|is at)\b|\b(storage|inbox) (is )?(almost )?full\b)/i,
    body: /(\breached \d{1,3}\s?% of\b|\bplan limit\b|\bquota\b|\b(storage|inbox) is (almost )?full\b)/i,
  },
  {
    topic: 'event',
    subject: /\b(webinar|join us|register|rsvp|conference|summit|livestream|workshop|meetup|you'?re invited)\b/i,
    body: /\b(register (now|today|here) for|join (us|the webinar) (on|for))\b/i,
  },
  {
    topic: 'newsletter',
    subject: /\b(newsletter|digest|roundup|edition|this week in|weekly (update|summary)|monthly (update|summary)|what'?s new)\b/i,
    body: /\b(you'?re receiving this (newsletter|digest)|in this (issue|edition))\b/i,
  },
  {
    topic: 'promotion',
    subject: /(\b\d{1,2}\s?% off\b|\bsale\b|\bdeals?\b|\bdiscount\b|\bspecial offer\b|\bpromo\b|\bfree trial\b|\blimited time\b|\btips\b|\bimprove your\b|\bboost your\b|\bget more\b|\bupgrade (now|today)\b)/i,
    body: /(\b\d{1,2}\s?% off\b|\buse code [A-Z0-9]{3,}\b|\blimited[- ]time offer\b)/i,
  },
];

/** What machine mail is about: the first topic its subject names, else the first its opening states, else an update. */
export function topicOf(subject: string, text: string): MailTopic {
  const head = text.slice(0, 2000);
  for (const rule of TOPIC_RULES) if (rule.subject.test(subject)) return rule.topic;
  for (const rule of TOPIC_RULES) if (rule.body.test(head)) return rule.topic;
  return 'update';
}

/**
 * The rule for this sender and topic: a person's rule over an agent's, then
 * the inbox's own rule over a workspace rule, then one scoped to an address the mail was sent to over
 * any other, then an exact address over a domain, then this topic over any
 * topic. A scoped rule never matches mail to other addresses.
 */
export function matchRule(rules: readonly SenderRule[], fromAddress: string | null, topic: MailTopic | null, recipients: readonly string[] = []): SenderRule | null {
  if (!fromAddress) return null;
  const domain = domainOf(fromAddress);
  const org = organizationalDomain(domain);
  const sentTo = new Set(recipients.map((address) => address.toLowerCase()));
  const score = (rule: SenderRule): number => {
    if (rule.topic && rule.topic !== topic) return -1;
    if (rule.recipient && !sentTo.has(rule.recipient)) return -1;
    const exact = rule.match_kind === 'address' && rule.match_value === fromAddress;
    const byDomain = rule.match_kind === 'domain' && (rule.match_value === domain || rule.match_value === org || domain.endsWith(`.${rule.match_value}`));
    if (!exact && !byDomain) return -1;
    return (rule.source === 'person' ? 16 : 0) + (rule.inbox_id ? 8 : 0) + (rule.recipient ? 4 : 0) + (exact ? 2 : 0) + (rule.topic ? 1 : 0);
  };
  let best: SenderRule | null = null;
  let bestScore = -1;
  for (const rule of rules) {
    const value = score(rule);
    if (value > bestScore) {
      best = rule;
      bestScore = value;
    }
  }
  return best;
}

function kindOf(input: SortInput, topic: MailTopic): MailKind {
  const address = input.fromAddress ?? '';
  if (MEETING_NOTE_SENDERS.test(address) || (MEETING_NOTE_SUBJECT.test(input.subject) && /@(google\.com|zoom\.us)$/i.test(address))) return 'meeting_notes';
  if (input.fromTeam) return 'team';
  // Headers that mark machine mail win even for a contact: their out-of-office is not them writing.
  // An unsubscribe footer alone does not: a contact's own mail tool may add one.
  if ((!input.autoMailReason || input.autoMailReason === UNSUBSCRIBE_FOOTER_REASON) && input.knownPerson) return 'person';
  const domain = domainOf(address);
  const automated = !!input.autoMailReason
    || AUTOMATED_LOCAL.test(address.split('@')[0] ?? '')
    || (domain !== organizationalDomain(domain) && BULK_SUBDOMAIN.test(domain));
  if (!automated) return 'person';
  return topic === 'promotion' || topic === 'newsletter' || topic === 'event' ? 'marketing' : 'notification';
}

const DEFAULT_ACTION: Record<MailTopic, SortAction> = {
  money: 'triage',
  account_risk: 'triage',
  security: 'triage',
  usage: 'ignore',
  event: 'ignore',
  newsletter: 'ignore',
  promotion: 'ignore',
  update: 'fyi',
  receipt: 'fyi',
  calendar: 'fyi',
  survey: 'fyi',
  code: 'ignore',
};

// One-time codes by their subject ("807155 is your verification code", "Your Shopify login code").
const VERIFICATION_LABEL = /\b((verification|security|login|log-in|sign[- ]?in|one[- ]time|confirmation|access|authentication|two[- ]factor|2fa) code|pass ?code|one[- ]time pass(word|code)|otp)\b/i;
export function mentionsVerificationCode(text: string): boolean { return VERIFICATION_LABEL.test(text); }
// This looser subject hint is for Inbox sorting. In message bodies it can
// also mean "Is your code ready for review?" with no code to protect.
const CODE_SUBJECT_HINT = /\bis your\b.{0,40}\bcode\b/i;
// A security alert names a code too, but it is about the account: never Codes.
const NOT_A_CODE = /\b(alert|new (sign[- ]?in|device|login)|password (was )?(changed|reset)|recovery|suspicious|unusual|blocked|locked)\b/i;
// Google Calendar and Outlook replies to an invitation. A new invitation is not one: someone may need to act.
const CALENDAR_SUBJECT = /^\s*(accepted|declined|tentative(ly accepted)?|updated invitation|invitation updated|cancel+ed( event| invitation)?|event cancel+ed)( with note)?\s*:/i;
const REPLY_OR_FORWARD = /^\s*(re|fwd?|fw|aw|wg)\s*:/i;

/** A code or a calendar reply, whoever sent it; null for anything else. */
function readsTheSame(subject: string): 'code' | 'calendar' | null {
  if (REPLY_OR_FORWARD.test(subject)) return null;
  if ((mentionsVerificationCode(subject) || CODE_SUBJECT_HINT.test(subject)) && !NOT_A_CODE.test(subject)) return 'code';
  if (CALENDAR_SUBJECT.test(subject)) return 'calendar';
  return null;
}

export function sortEmail(input: SortInput): SortResult {
  const same = readsTheSame(input.subject);
  const machineTopic = same ?? topicOf(input.subject, input.text);
  const kind = same ? 'notification' : kindOf(input, machineTopic);
  const machine = kind === 'notification' || kind === 'marketing';
  const topic = machine ? machineTopic : null;

  const rule = matchRule(input.rules, input.fromAddress, topic, input.recipients);
  if (rule) {
    const scope = (rule.topic ? `${topicLabel(rule.topic)} from ${rule.match_value}` : `mail from ${rule.match_value}`)
      + (rule.recipient ? ` to ${rule.recipient}` : '');
    const reason = rule.action === 'ignore' ? `Filtered by the rule for ${scope}.`
      : rule.action === 'fyi' ? `FYI by the rule for ${scope}.`
        : `Always triaged by the rule for ${scope}.`;
    return { kind, topic, action: rule.action, reason, rule_id: rule.id };
  }
  if (!machine) {
    const reason = kind === 'meeting_notes' ? 'Meeting notes: the agent picks out your action items.'
      : kind === 'team' ? 'From a teammate.' : 'From a person.';
    return { kind, topic, action: 'triage', reason, rule_id: null };
  }
  const what = topicLabel(topic!);
  // A code waits in Codes whatever the inbox does with bulk mail.
  if (topic === 'code') return { kind, topic, action: 'ignore', reason: `In Codes: ${what}.`, rule_id: null };
  // Never filtered as bulk mail: what is about money (paid or not), an account or security.
  const important = topic === 'money' || topic === 'receipt' || topic === 'account_risk' || topic === 'security';
  let action = DEFAULT_ACTION[topic!];
  // Bulk mail the headers mark stays filtered, unless it is about money, an account problem or security.
  if (input.autoMailReason && input.filterAutoMail && !important) action = 'ignore';
  // An inbox that keeps bulk mail filters nothing by default; only rules filter there.
  if (!input.filterAutoMail && action === 'ignore') action = 'fyi';
  const reason = action === 'ignore' ? `Filtered: ${what}.` : action === 'fyi' ? `FYI: ${what}.` : `Triaged: ${what}.`;
  return { kind, topic, action, reason, rule_id: null };
}

/** Alerts in one series differ only in their numbers ("at 75%", "at 90%"). */
export function alertSeriesKey(subject: string): string {
  return subject.toLowerCase().replace(/\d+([.,]\d+)?/g, '#').replace(/\s+/g, ' ').trim();
}

/**
 * Repeat alerts. Usage alerts climb in a series (alertSeriesKey); any other
 * alert repeats only with the very same subject ("Data health: run failed"
 * every hour), since in an invoice, a past-due notice or a security alert a
 * number names a different one. A security notice never counts as a repeat:
 * each new sign-in matters on its own.
 */
export function repeatAlertKey(topic: MailTopic | null, subject: string): string {
  return topic === 'usage' ? alertSeriesKey(subject) : subject.toLowerCase().replace(/\s+/g, ' ').trim();
}

/**
 * Topics where two alerts with the same words can still be two events (a
 * second failed payment, a second sign-in, a second code, a second receipt): each one reaches a
 * person, never filtered or replaced as a repeat.
 */
const NEVER_REPEATS: readonly MailTopic[] = ['money', 'account_risk', 'security', 'code', 'receipt'];

/** A sorted email that can repeat an earlier alert: a notification whose topic is not in NEVER_REPEATS. */
export function canRepeatAlert(result: SortResult): boolean {
  return result.kind === 'notification' && !!result.topic && !NEVER_REPEATS.includes(result.topic);
}

/**
 * Two alerts of one series say the same thing: a usage alert by its subject
 * alone (its number climbs); any other only when its own text matches too,
 * clock times, dates and digits aside. "The 14:00 run failed" and "The 15:00
 * run failed" repeat; two contact-form submissions from different people do not.
 */
export function sameAlertText(topic: MailTopic | null, a: string | null | undefined, b: string | null | undefined): boolean {
  if (topic === 'usage') return true;
  const key = (text: string | null | undefined) => withoutTimesAndDates(text ?? '').replace(/\d+/g, '#').replace(/\s+/g, ' ').trim();
  return key(a) === key(b);
}

/** How long after an alert was triaged its repeats are filtered. */
export const REPEAT_ALERT_HOURS = 24;

/**
 * An alert the same sender sent with the same subject, already triaged in
 * the last REPEAT_ALERT_HOURS, is filtered rather than triaged again. A
 * sender rule decides first, and a usage alert never (its number climbs).
 */
export function filterRepeatAlert(result: SortResult, triagedRepeat: boolean): SortResult {
  if (!triagedRepeat || !canRepeatAlert(result) || result.topic === 'usage' || result.rule_id || result.action === 'ignore') return result;
  return { ...result, action: 'ignore', reason: 'Filtered: the same alert from this sender was already triaged in the last day.' };
}
