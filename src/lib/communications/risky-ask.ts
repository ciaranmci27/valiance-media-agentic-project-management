/**
 * Does an email ask for something a fraudster asks for: money to move or to go
 * somewhere new, bank or card details, a password or a code, a sign-in through
 * a link, or gift cards? A word check as the email arrives, before any agent
 * reads it. On its own it says nothing about the sender: the Inbox warns only
 * when something about the sender is off too (impostor.ts).
 *
 * It looks for a request, never a mention: an asking verb ("please send",
 * "could you pay", "wire the funds") with its object in the same clause.
 * "Our invoice is attached", "payment received" and "we'll pay you Friday"
 * name money and ask for nothing. Two statements count as asking, since they
 * are how the trick is usually put: "our bank details have changed" and "all
 * payments should go to the new account". Pure and client-safe.
 */

export const RISKY_ASKS = ['new_bank_details', 'gift_cards', 'login', 'sign_in_link', 'account_details', 'payment'] as const;
export type RiskyAskKind = typeof RISKY_ASKS[number];

export interface RiskyAsk {
  kind: RiskyAskKind;
}

/** What it asks for, to follow "asks you to" ("change where money goes"). */
export const RISKY_ASK_WORDS: Record<RiskyAskKind, string> = {
  new_bank_details: 'change where money goes',
  gift_cards: 'buy gift cards',
  login: 'share a password or a code',
  sign_in_link: 'sign in through a link',
  account_details: 'send bank or card details',
  payment: 'send money',
};

/** Only the start is read: a request is never past it, and a long digest costs nothing. */
const READ_CHARS = 20_000;

const MONEY = '(?:[$£€]\\s?\\d[\\d,.]*k?|\\d[\\d,.]*k?\\s?(?:usd|eur|gbp|cad|aud|dollars|euros|pounds)\\b)';
const FILLER = '(?:please|pls|kindly|just|now|also|then|quickly|urgently|immediately|asap|first|next|possibly|today)';
/** Words between a verb and its object: "send [us the remaining] funds". */
const NEAR = '(?:[\\w\'%$£€.,#/&-]+\\s+){0,6}?';
/** The same words naming a piece of work on a site or a document, not money: "the payment page", "the gift card banner". */
const NOT_WORK = '(?!s?\\s+(?:page|button|form|screen|section|template|component|flow|step|field|banner|icon|design|copy|text|mockup|feature|integration|plugin|gateway|provider|settings?|link|schedule|terms|history|receipts?|confirmation|reminders?|date|plan|options?|methods?|process|policy|manager|reset|email|dashboard|report|summary|status|tracker)\\b)';
/** Said of a site or a document the team builds: "add our bank details to the footer". A password is a password wherever it is for. */
const ON_WORK = /\b(?:on|in|to|from) (?:the|our|your|this|that|my) (?:\w+ ){0,2}(?:website|site|store|shop|page|app|homepage|footer|header|template|checkout|theme|figma|mockup|design|prototype|menu|proposal|faq)\b(?! account)/;

const BANK = '(?:bank(?:ing)?(?: account)?|account|payment|payout|remittance|wire|wiring|ach|iban|routing|payee|beneficiary|direct deposit|payroll)(?: and (?:routing|account|card|sort))? (?:details|information|info|instructions|numbers?|code)';
const NEW_ACCOUNT = '(?:new|updated|different|correct|following|other|below) (?:bank |banking |business |checking )?account(?! manager| executive| owner| team| rep)';

interface Rule {
  kind: RiskyAskKind;
  /** The verbs that ask for it, as they follow "please". */
  verbs: string;
  /** What must follow the verb in the same clause. */
  object: string;
}

const RULES: readonly Rule[] = [
  { kind: 'new_bank_details', verbs: 'update|change|amend|replace|switch|correct|edit', object: `${NEAR}(?:our|my|the|this|these|their|vendor|supplier|payee)\\s+(?:\\w+\\s+){0,3}?(?:${BANK}|bank account|direct deposit)${NOT_WORK}` },
  { kind: 'new_bank_details', verbs: 'use|note|save|record|add', object: `${NEAR}(?:(?:our|my|the|this|these)\\s+)?(?:new|updated|revised)\\s+(?:${BANK}|bank account)${NOT_WORK}` },
  { kind: 'new_bank_details', verbs: 'use|send|pay|wire|transfer|direct|redirect|route|remit|make|deposit|submit|move', object: `(?:[\\w'%$£€.,#/&-]+\\s+){0,9}?(?:to |into |in |for )?(?:our|my|the|this|a)?\\s*${NEW_ACCOUNT}\\b` },
  { kind: 'gift_cards', verbs: 'buy|get|purchase|grab|pick up|order|send|arrange|scratch|email|text', object: `${NEAR}(?:gift|itunes|google play|steam|amazon|apple|prepaid|vanilla)\\s+(?:gift\\s+)?(?:cards?|vouchers?)${NOT_WORK}` },
  { kind: 'login', verbs: 'send|share|give|tell|forward|reply with|respond with|provide|text|read|confirm|email|message|let me have', object: `${NEAR}(?:passwords?|passcodes?|passphrase|pin(?: number| code)?|credentials|log-?in (?:details|info|information|credentials)|(?:verification|security|one[- ]time|sign[- ]?in|log-?in|access|auth(?:entication|enticator)?|2fa|two[- ]factor|confirmation|\\d[- ]digit|sms) (?:codes?|passcodes?|pins?)|otp|codes? (?:that |which |we |they |i )*(?:you )?(?:just )?(?:sent|texted|emailed|received|receive|got|get))\\b${NOT_WORK}` },
  { kind: 'account_details', verbs: 'send|share|give|provide|confirm|reply with|respond with|forward|email|text|tell|supply|submit|verify|let me have', object: `${NEAR}(?:${BANK}|bank details|(?:credit |debit |company |business )?card (?:details|information|info|numbers?)|cvv|cvc|expiry date|sort code|social security number|ssn)${NOT_WORK}` },
  { kind: 'account_details', verbs: 'update|enter|re-?enter|add|confirm|verify', object: 'your\\s+(?:\\w+\\s+){0,2}?(?:payment (?:method|details|information|info)|billing (?:details|information|info)|(?:credit |debit )?card(?: details| information| info| number)?|bank (?:details|information|info|account))(?! (?:page|button|form|section|component|design|sort)\\b)' },
  { kind: 'payment', verbs: 'pay|settle|clear', object: `(?:${NEAR}(?:invoices?|bills?|balance|deposit|amount|fees?|retainer|vendor|supplier|payment)\\b${NOT_WORK}|${NEAR}${MONEY}|(?:me|us|them|him|her|this|it|that)(?: back| now| today| directly| asap| in full| by \\w+)*\\s*$|(?:now|today|asap|immediately)\\b)` },
  { kind: 'payment', verbs: 'send|wire|transfer|remit|release|process|make|complete|initiate|arrange|authori[sz]e|approve|deposit|handle|submit|issue|push through|take care of|put through|expedite', object: `${NEAR}(?:payments?|funds?|money|wires?|(?:wire|bank|money) transfers?|bank deposit|${MONEY})(?![\\w-])${NOT_WORK}` },
  { kind: 'payment', verbs: 'wire|venmo|zelle|cash ?app|paypal', object: `(?:me|us|him|her|them|it|the|${MONEY})\\b` },
];

const VERBS = [...new Set(RULES.flatMap((rule) => rule.verbs.split('|')))].join('|');
/** Somebody is told or asked to: "could you", "I need you to", "don't forget to", "would you be able to". */
const ASKS = `(?:(?:can|could|would|will|may|might) (?:you|someone|somebody|anyone|your team)(?: (?:${FILLER}|be able to|be so kind as to|help me|help us|help))*`
  + `|(?:are|is) (?:you|anyone|someone) (?:able|free|available) to(?: ${FILLER})*`
  + `|(?:need|want|like|ask|asking|require|request|requesting|urge|instruct|expect|trust) (?:you|someone|your team) to(?: ${FILLER})*`
  + `|you(?:'ll| will)? (?:need to|have to|must|should|are required to|are asked to)(?: ${FILLER})*`
  + `|(?:be sure to|make sure (?:to|you)|remember to|(?:don't|do not) forget to|go ahead and|feel free to|action required:?|let's)(?: ${FILLER})*`
  + `|(?:please|pls|kindly)(?: ${FILLER}| go ahead and| help me| be sure to| make sure to)*)`;
const REFUSED = /\b(?:never|don't|do not|not|no need|won't|cannot|didn't|did not|without|instead of|avoid|stop)\b/;
/** A clause about what the writer, or somebody else, does: its "and pay the invoice" is theirs too. */
const THEIR_OWN = /^(?:(?:so|but|and|then|once|if|when|after|before|as|because|since|today|tomorrow) )*(?:i|we|they|he|she|it|our team|the team|\w+)(?:'ll|'ve|'re|'d|'m| will| have| has| are| is| am| was| were| can| could| would| did| do| plan| usually| already| just)\b/;
const SPLIT = new RegExp(`(?<!\\d)[,;:](?!\\d)|\\s+-\\s+|\\s+(?=(?:and|then|but|so)\\s+(?:(?:${FILLER})\\s+)*(?:i|we|you|they|he|she|it|i'm|i'll|we'll|we're|please|kindly|can|could|would|will|${VERBS})\\b)`);

const asked = RULES.map((rule) => ({ kind: rule.kind, pattern: new RegExp(`(?:^|\\b)${ASKS}\\s+(?:${rule.verbs})\\s+${rule.object}`) }));
const bare = RULES.map((rule) => ({ kind: rule.kind, pattern: new RegExp(`^(?:(?:and|then|so|but|${FILLER})\\s+)*(?:${rule.verbs})\\s+${rule.object}`) }));

/** Requests put as a fact, and a few that name no verb of their own. */
const STATEMENTS: readonly { kind: RiskyAskKind; pattern: RegExp }[] = [
  // "Our bank details have changed", "my direct deposit information is new".
  { kind: 'new_bank_details', pattern: new RegExp(`\\b(?:our|my) (?:new |company |business )?(?:${BANK}|bank account|bank|direct deposit)(?: \\w+)? (?:have|has|are|is|will be)(?: now| recently| just| been| also)* (?:changed|changing|updated|different|new|moved|switched)\\b`) },
  // "We have changed banks", "we recently moved to a new bank account".
  { kind: 'new_bank_details', pattern: /\b(?:we|i)(?:'ve| have)?(?: recently| just| now)* (?:changed|switched|moved|updated)(?: over)?(?: to)? (?:banks\b|(?:our|my|a new|a different|another) (?:bank|banking|bank account|payment details|account details|account number|direct deposit)\b)(?! holiday)/ },
  // "All future payments should go to the new account".
  { kind: 'new_bank_details', pattern: /\b(?:payments?|transfers?|remittances?|funds|deposits?|wires?|money|invoices) (?:\w+ ){0,5}?(?:should|must|needs? to|will need to|are to|is to|has to|have to|can now) (?:\w+ ){0,2}?(?:go|be) (?:\w+ ){0,4}?(?:to|into) (?:\w+ ){0,4}?(?:account|iban|bank)\b/ },
  // "I'd like to change my direct deposit".
  { kind: 'new_bank_details', pattern: new RegExp(`\\b(?:i|we)(?:'d| would|'ll)?(?: like| need| want| wish)(?:ed)? to (?:change|update|switch) (?:my|our) (?:${BANK}|bank account|bank|direct deposit)\\b`) },
  // "I need your password", "what is the code you received".
  { kind: 'login', pattern: /\b(?:i|we)(?:'ll)? (?:just |also |still )?(?:need|require) (?:your|the) (?:\w+ ){0,2}?(?:password|passcode|credentials|login details|(?:verification|security|one[- ]time|login|sign[- ]?in|2fa|\d[- ]digit) code|code you)\b(?! (?:reset|policy|manager|page|field))/ },
  { kind: 'login', pattern: /\bwhat(?:'s| is| was) (?:your password|the (?:(?:verification|security|one[- ]time|login|2fa|\d[- ]digit) code|code (?:you|that|they|we) \w+))\b/ },
  { kind: 'account_details', pattern: new RegExp(`\\b(?:i|we)(?:'ll)? (?:just |also |still |will )?(?:need|require) your (?:\\w+ ){0,2}?(?:${BANK}|bank details|(?:credit |debit )?card (?:details|information|info|number))${NOT_WORK}`) },
  { kind: 'gift_cards', pattern: /\b(?:i|we)(?:'ll)? (?:just |also |still |urgently )?need (?:\w+ ){0,4}?gift ?cards?\b(?! (?:page|design|section|template|feature|banner|copy|product))/ },
  { kind: 'payment', pattern: /\b(?:i|we)(?:'ll)? (?:just |also |still |urgently )?need (?:a|an|the|this) (?:\w+ ){0,2}?(?:wire|payment|transfer|wire transfer|bank transfer) (?:to be )?(?:sent|made|processed|completed|done|out|released|today|urgently)\b/ },
];

/** "Click here to verify your account": a link, and an account to open with it, in one sentence. */
const OPENS_LINK = /\b(?:click|tap|follow|use|open|visit|go to)\b(?: \S+){0,6}? (?:link|here|below|button|https?:\/\/\S+|portal)\b/;
const SIGNS_IN = /\b(?:sign[- ]?in|log[- ]?in|sign back in|log back in|(?:verify|confirm|validate|re-?activate|unlock|restore|secure|authenticate) (?:your|the) (?:\w+ )?(?:account|identity|mailbox|email|password|credentials|details|access))\b/;
const DIRECT_SIGN_IN = /^(?:(?:please|pls|kindly|now|then|and|so) )*(?:sign[- ]?in|log[- ]?in|(?:verify|confirm|validate|re-?activate|unlock|restore) your (?:\w+ )?(?:account|identity|mailbox|email|password|credentials|access))\b.{0,60}?(?:\bhere\b|\bbelow\b|\blink\b|\bbutton\b|https?:\/\/)/;
const POSSESSED_LINK = /\b(?:if you|you can|you may|whenever|didn't|did not)\b/;

/** Sentences, with the lines a mail client wrapped put back together. */
function sentences(text: string): string[] {
  const lines = text.slice(0, READ_CHARS).toLowerCase().replace(/[‘’ʼ]/g, '\'').replace(/[“”"*_]/g, '').replace(/\r\n?/g, '\n').split('\n');
  let joined = '';
  let previous = '';
  for (const line of lines.map((value) => value.trim())) {
    // A long line that ends mid-sentence was wrapped; a short one ended on purpose.
    joined += previous.length >= 55 && line && !/[.!?:]$/.test(previous) ? ` ${line}` : `\n${line}`;
    previous = line;
  }
  return joined.split(/\n+|(?<=[.!?])\s+/).map((part) => part.replace(/\s+/g, ' ').replace(/[.!?]+$/, '').trim()).filter(Boolean);
}

function askIn(sentence: string): RiskyAskKind | null {
  const opens = !REFUSED.test(sentence) && !POSSESSED_LINK.test(sentence);
  if (opens && ((OPENS_LINK.test(sentence) && SIGNS_IN.test(sentence)) || DIRECT_SIGN_IN.test(sentence))) return 'sign_in_link';
  for (const { kind, pattern } of STATEMENTS) {
    const found = pattern.exec(sentence);
    if (found && !REFUSED.test(sentence.slice(0, found.index + found[0].length))) return kind;
  }
  const work = ON_WORK.test(sentence);
  let theirs = false;
  for (const clause of sentence.split(SPLIT).map((part) => part?.trim()).filter(Boolean)) {
    const ask = asked.find(({ pattern }) => {
      const found = pattern.exec(clause);
      return !!found && !REFUSED.test(clause.slice(0, found.index).replace(/\b(?:don't|do not) forget to\b/, '')) && !/^(?:how|when|why|where|if)\b/.test(clause);
    }) ?? (theirs ? undefined : bare.find(({ pattern }) => pattern.test(clause)));
    if (ask && (!work || ask.kind === 'login')) return ask.kind;
    theirs = THEIR_OWN.test(clause) || (theirs && !/\b(?:you|please|kindly)\b/.test(clause));
  }
  return null;
}

/** The riskiest thing the text asks for, or null. */
export function riskyAsk(text: string): RiskyAsk | null {
  let found: RiskyAskKind | null = null;
  for (const sentence of sentences(text)) {
    const kind = askIn(sentence);
    if (kind && (!found || RISKY_ASKS.indexOf(kind) < RISKY_ASKS.indexOf(found))) found = kind;
  }
  return found ? { kind: found } : null;
}

/** The word check stored when the email arrived (messages.auth.risky_ask), or null. */
export function riskyAskOf(auth: unknown): RiskyAsk | null {
  const stored = auth && typeof auth === 'object' ? (auth as Record<string, unknown>).risky_ask : null;
  const kind = stored && typeof stored === 'object' ? (stored as Record<string, unknown>).kind : null;
  return typeof kind === 'string' && (RISKY_ASKS as readonly string[]).includes(kind) ? { kind: kind as RiskyAskKind } : null;
}
