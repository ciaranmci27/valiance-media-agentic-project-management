import type { SupabaseClient } from '@supabase/supabase-js';
import type { AccessContext } from '@/lib/access-control';
import { notFound } from '@/lib/api/errors';
import { comms } from './db';
import { htmlToText } from './email/html-text';
import { actingForOf } from './inbox-visibility';
import { mentionsVerificationCode } from './sorting';

// Exclude only the business reference. A quoted reply in the same body can
// carry a real challenge, even when the subject is an order or a promotion.
const BUSINESS_CODE = /\b(?:zip|post|postal|promo(?:tional)?|coupon|discount|voucher|booking|gift|referral|building|order|product|project|job|error|tracking|source|regional)[-\s]+code\b/gi;
const CHECKOUT_OFFER = /\b(?:use|enter)\scode:?\s[a-z0-9-]{3,20}\s(?:at\scheckout|(?:for|to\sget)\s(?:\d+%\soff|free\s(?:shipping|delivery)))\b/gi;
// A company name and a number alone can be an ordinary client reference.
// Keep direct prompts private, even without an explicit sign-in instruction.
const CODE_CONTEXT = /(?:^|[.!?:;,>\n]|\b(?:your|reset|recovery|password|backup|temporary|login|security|enter|use|type|this|the|following|(?:two|2)[ -]?(?:step|factor)|2fa|mfa))[ -]*$/i;
const SIGN_IN = /(?:sign(?:ing)?|log(?:ging)?)[ -]?in(?:to)?/.source;
const MULTI_FACTOR = /(?:(?:two|2|multi)[ -]?(?:step|factor) (?:authentication|verification)|2fa|mfa)/.source;
const AUTH_ACTION = SIGN_IN + '|' + MULTI_FACTOR + '|' + /authenticate|authentication|(?:reset|change) (?:your )?password|access your account|password reset|account recovery|(?:email|account) verification/.source;
const ACTION = '(?:(?:finish|complete) )?(?:your )?(?:' + AUTH_ACTION + '|verify|continue|reset|recover|confirm)';
const AUTH_TITLE = /^(?:(?:your(?: [\w&.-]+){0,6} )?(?:sign|log)[ -]?in(?: ?to [^():\n]{1,80})?|password reset|reset your password|recover your account|verify your (?:account|identity|email))[.!:]?$/i;
const AUTH_EVENT = new RegExp('\\b(?:' + MULTI_FACTOR + '|' + SIGN_IN + ' (?:attempt|request)|(?:request|attempt) to ' + SIGN_IN + '|(?:finish|complete|confirm) (?:your )?' + SIGN_IN + ')\\b', 'i');
const GREETING = /^(?:hi|hey|hello|dear)(?: [\p{L}'’-]+){0,4}[,!]?$/iu;
const ONE_TIME_LABEL = /\bone[ -]?time(?: [\w&.-]+){0,6}[ -]+$/i;
const AUTH_PURPOSE = new RegExp('\\b(?:to|for) (?:(?:finish|complete) )?(?:your )?(?:' + AUTH_ACTION + ')\\b', 'i');
const CHALLENGE_NOTICE = /\b(?:expires?|valid (?:for|until)|good for (?:\d+|[a-z]+) (?:min(?:ute)?|sec(?:ond)?|hour)s?|invalid after|(?:do not|don['’]t|never) (?:share|give|send|forward)(?! (?:this |the )?(?:email|message)\b)|(?:did not|didn['’]t) request|trying to access your account)\b/i;
const ACCOUNT_PROMPT = /\b(?:sign[ -]?in to continue|(?:verify|confirm) (?:your )?(?:account|identity|email)|(?:reset|change) (?:your )?password|password reset|account recovery)\b/i;
const PASSWORD_CHANGE_SUBJECT = /(?:^|\b(?:request(?:ed)?|asked|attempt) to )change (?:your )?password[.!:]?$/i;
// Only a complete navigation sentence at the end of the message is boilerplate.
// Match it before splitting on line breaks or limiting the context around a code.
const SETTINGS_FOOTER = /(?:[.!?]\s*|\n)to change (?:your )?password,? (?:visit|go to) (?:your )?(?:account )?settings[.!?]?\s*$/i;
const USE_REFERENCE = /^(?:please )?(?:use|enter|type) (?:it|this|the code|this code)\b/i;
const SIGN_IN_PAGE = /\bon (?:the |your )?(?:sign|log)[ -]?in (?:page|screen)\b/i;
const SENTENCE = /(?:[!?]|\.(?!\w))\s*|\n/;
const VALUE = /(?:\d(?: \d){3,7}|\d{2,4}(?:[ -]\d{2,4}){1,2}|[a-z0-9-]{4,16})\b/.source;
const MARKED_VALUE = /[\s:=(<"'*`\u201c\u2018\u2013\u2014-]{0,12}/.source + '(' + VALUE + ')';
const AFTER_LABEL = new RegExp('^(?: (?:you requested|is|for your account))?' + MARKED_VALUE, 'i');
const DIRECTIVE = new RegExp('^ (?:to ' + ACTION + '|for (?:' + AUTH_ACTION + ')|expires?|is valid for)\\b', 'i');
const NEXT_LINE_VALUE = new RegExp('^[.!?]?\\n(?:> ?){0,4}' + MARKED_VALUE + /[)"'*\x60\u201d\u2019>.,!]*(?:\n|$)/.source, 'i');
const DIRECTIVE_VALUE = new RegExp(
  /(?:^|\b(?:is|account|password|email(?: address)?|identity)\b|[:=\n\u2013\u2014]| - )/.source + MARKED_VALUE, 'gi',
);
const INSTRUCTIONS = [
  new RegExp('\\b(?:use|enter|type) (' + VALUE + ') (?:to ' + ACTION + '|as your (?:code|pin))\\b', 'gi'),
  new RegExp('\\b(?:sign[ -]?in|log[ -]?in) (?:with|using) (' + VALUE + ')', 'gi'),
];
const VALUE_FIRST = new RegExp('\\b(' + VALUE + ') is (?:the|your)(?: [\\w&.-]+){0,8} (?:code|pin)$', 'i');
const LINK_PROMPT = /\b(?:reset your password|password reset|recover your account|click (?:here )?to (?:sign[ -]?in|log[ -]?in)|(?:magic|login|sign[ -]?in|password reset) link(?: to sign in)?)[: (]*https?:\/\//i;

// An ordinary portal footer can say "Log in to your account". An account
// button alone or an action link with a token remains private.
const ACCOUNT_LINK = /\b(?:sign|log)[ -]?in(?: to [^()\n:]{1,60})?[: (]*https?:\/\/[^\s)]*/gi;
function hasLoginLink(text: string): boolean {
  if (LINK_PROMPT.test(text)) return true;
  for (const match of text.matchAll(ACCOUNT_LINK)) {
    if (match.index === 0 && /^\)?\s*$/.test(text.slice(match[0].length))) return true;
    if (/\/(?:sign[-_]?in|log[-_]?in|verify|auth)\/[\w.-]{12,}/i.test(match[0])) return true;
    if (/[?&#](?:access_token|token(?:_hash)?|code|otp|ticket)=|\/(?:magic[-_]?link|auth\/v1\/verify|reset[-_]?password)\b/i.test(match[0])) return true;
  }
  return false;
}

// A provider or password manager name in sign-in help can contain digits.
// Without a code label, require a numeric, grouped or digit-heavy value.
function challengeValue(value: string, labelled: boolean): boolean {
  const digits = value.replace(/\D/g, '').length;
  if (labelled) return digits > 0 || /^[A-Z]{2,6}-[A-Z]{2,6}$/.test(value);
  if (/^[a-z0-9]{2,6}-[a-z0-9]{2,6}$/i.test(value) && value.split('-').every(group => /\d/.test(group))) return true;
  return digits >= 3 && digits * 2 >= value.length;
}

// A service name often comes between the action and the value. Across a
// sentence or HTML block boundary accept only a value on a line by itself.
function directiveValue(instruction: string, actionLength: number): boolean {
  // Preserve a soft wrap in the middle of "to your account" or "into Acme".
  const tail = instruction.replace(/\b(into|to|your|the|for|at)\n(?=[a-z])/gi, '$1 ').slice(actionLength);
  const clause = tail.split(SENTENCE, 1)[0];
  if (clause.length <= 48) {
    const standalone = NEXT_LINE_VALUE.exec(tail.slice(clause.length))?.[1];
    if (standalone && challengeValue(standalone, false)) return true;
  }
  for (const match of clause.matchAll(DIRECTIVE_VALUE)) {
    if (match.index > 48) break;
    if (challengeValue(match[1], true)) return true;
  }
  return false;
}

// A footer or a discussion of the login page is not a challenge. Look for
// instructions tied to this reference, or a warning in the adjacent sentence.
function challengeContext(before: string, after: string): boolean {
  const sentences = before.split(SENTENCE);
  const current = sentences.pop() ?? '';
  if (ONE_TIME_LABEL.test(current)) return true;
  const lead = [sentences.reverse().find(part => !GREETING.test(part)) ?? '', current];
  if (lead.some(part => AUTH_TITLE.test(part) || (/^(?:to|for) /i.test(part) && AUTH_PURPOSE.test(part)))) return true;
  const [rest, next = ''] = after.split(SENTENCE, 2);
  const local = [...lead, rest, next].join(' ');
  if (AUTH_EVENT.test(local) || CHALLENGE_NOTICE.test(local) || ACCOUNT_PROMPT.test(local)) return true;
  return AUTH_PURPOSE.test(rest) || (USE_REFERENCE.test(next) && (AUTH_PURPOSE.test(next) || SIGN_IN_PAGE.test(next)));
}

function protectedText(value: string, authSubject = false): boolean {
  // Keep line starts for a label on its own line. Flatten for split prompts.
  const lines = value.replace(BUSINESS_CODE, ' ').replace(/\s+/g, space => space.includes('\n') ? '\n' : ' ')
    .replace(SETTINGS_FOOTER, '').replace(CHECKOUT_OFFER, ' ');
  const text = lines.replace(/\n/g, ' ');
  if (mentionsVerificationCode(text) || hasLoginLink(text)) return true;
  for (const label of text.matchAll(/\b(?:code|pin)\b/gi)) {
    const contextStart = Math.max(0, label.index - 100);
    const before = lines.slice(contextStart, label.index);
    const start = label.index + label[0].length;
    const after = text.slice(start, start + 110);
    const directive = DIRECTIVE.exec(after);
    if (directive && directiveValue(lines.slice(start, start + 110), directive[0].length)) return true;
    // Treat the label and its value as one unit, even across HTML blocks.
    // Measure nearby instructions from the outside edges of that unit.
    const preceding = VALUE_FIRST.exec(text.slice(contextStart, start));
    const following = AFTER_LABEL.exec(after);
    const hasBefore = preceding && challengeValue(preceding[1], false);
    const hasAfter = following && challengeValue(following[1], true);
    if (!hasBefore && !hasAfter && !/^ (?:is )?below\b/i.test(after)) continue;
    if (label[0].toLowerCase() === 'pin' || CODE_CONTEXT.test(before) || (authSubject && label.index < 160)) return true;
    const lead = hasBefore
      ? before.slice(0, preceding.index) + before.slice(preceding.index + preceding[1].length).replace(/\n/g, ' ')
      : before;
    const end = start + (hasAfter ? following[0].length : 0);
    if (challengeContext(lead, lines.slice(end, end + 110))) return true;
  }
  for (const prompt of INSTRUCTIONS) {
    for (const match of text.matchAll(prompt)) if (challengeValue(match[1], false)) return true;
  }
  return false;
}

export function isVerificationMail(row: Record<string, unknown>): boolean {
  if (row.topic === 'code') return true;
  const subject = typeof row.subject === 'string' ? row.subject.trim() : '';
  if (subject && protectedText(subject)) return true;
  // Some providers split the label and the credential across subject and body.
  const authSubject = AUTH_TITLE.test(subject) || AUTH_EVENT.test(subject) || PASSWORD_CHANGE_SUBJECT.test(subject);
  const splitLabel = /\b(?:code|pin)\b.{0,80}$/i.test(subject);
  const reset = /^(?:reset your password|recover your account|your (?:login|sign[ -]?in) link)$/i.test(subject);
  function protectedBody(body: unknown): boolean {
    if (typeof body !== 'string' || !body) return false;
    return protectedText(body, authSubject) || (splitLabel && protectedText(subject + '\n' + body))
      || (reset && /https?:\/\//i.test(body));
  }
  return protectedBody(row.new_text) || protectedBody(row.text_body)
    || (typeof row.html_body === 'string' && protectedBody(htmlToText(row.html_body)));
}

// Summaries, drafts and quoted replies can repeat a code from another message.
// Check whole conversations after inbox scoping, paging even under a lower
// server row cap. Discard the bodies after each batch.
export async function filterAssistantMail<T>(
  db: SupabaseClient, access: AccessContext | null | undefined, rows: T[], threadOf: (row: T) => unknown,
): Promise<T[]> {
  if (!access || !actingForOf(access)) return rows;
  // Asked about one conversation, it reads that one: anything else in the same inbox stays hidden.
  const only = access.asked_conversation?.id;
  const ids = [...new Set(rows.map(threadOf).filter((id): id is string => typeof id === 'string' && !!id && (!only || id === only)))];
  const seen = new Set<unknown>();
  const hidden = new Set<unknown>();
  for (let i = 0; i < ids.length; i += 100) {
    const chunk = ids.slice(i, i + 100);
    let offset = 0;
    for (;;) {
      const { data, error, count } = await comms(db).from('messages')
        .select('id, thread_id, topic, subject, text_body, html_body, new_text', { count: 'exact' })
        .in('thread_id', chunk).order('id').range(offset, offset + 49);
      if (error) throw error;
      if (count == null || (!data?.length && offset < count)) throw notFound('Email');
      for (const message of data ?? []) {
        seen.add(message.thread_id);
        if (!hidden.has(message.thread_id) && isVerificationMail(message)) hidden.add(message.thread_id);
      }
      offset += data?.length ?? 0;
      if (offset >= count || chunk.every(id => hidden.has(id))) break;
    }
  }
  return rows.filter(row => seen.has(threadOf(row)) && !hidden.has(threadOf(row)));
}

export async function assertAssistantThread(db: SupabaseClient, access: AccessContext, threadId: string) {
  if (!(await filterAssistantMail(db, access, [threadId], id => id)).length) throw notFound('Email');
}
