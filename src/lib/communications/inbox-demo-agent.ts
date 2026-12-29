/**
 * What the demo's agent makes of things: the plan it reads out of an email,
 * the reply it writes, and what it does when someone asks for a change in
 * the chat. A script, not a model: it knows its own sample emails and a
 * handful of requests, and says so about the rest. It decides and changes
 * nothing itself: inbox-demo.ts applies what it answers.
 */
import { demoTasks, demoTeam } from '@/lib/demo-data';
import { draftWaiting } from './inbox-view';
import { livePlan } from './live-plan';
import {
  BLOOMWELL, CREST, DEMO_THREADS, EMILY, JAKE, NEOFORGE, SARAH, SOLSTICE, commentOn, conferenceDay, dayWords, filedUnder, inDays, memberOf, newContact, newLead, newTask, owed, planOf,
  readAs, remind, shiftDay, shortName, workday, type DemoThreadKey,
} from './inbox-demo-data';
import type { InboxMessage, InboxPlan, InboxPlanItem, InboxReplyPoint, InboxThreadDetail, InboxTriage } from './inbox-types';

export const threadKey = (detail: Pick<InboxThreadDetail, 'id'>): DemoThreadKey | null =>
  (Object.keys(DEMO_THREADS) as DemoThreadKey[]).find((key) => DEMO_THREADS[key] === detail.id) ?? null;

const now = () => new Date().toISOString();
const newestOf = (detail: InboxThreadDetail) => detail.messages[detail.messages.length - 1];
export const writerOf = (message: InboxMessage) => message.original_sender ?? message.from ?? { name: 'Someone', address: '' };
const firstName = (name: string) => name.split(' ')[0];
const lowerFirst = (text: string) => text.charAt(0).toLowerCase() + text.slice(1);
const upperFirst = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
/** What a line is about, in a few words: a task's title, the task it changes, or a person. */
export const lineTitle = (item: InboxPlanItem): string => item.title ?? item.target_title ?? item.lead?.name ?? item.contact?.name ?? item.label;
/** The day a line carries, if any. */
const dayOn = (item: InboxPlanItem) => item.changes?.find((change) => change.field === 'due_date')?.to ?? item.due_date ?? item.remind_on ?? null;

// ── Reading an email ─────────────────────────────────────────────────────

/** What a reading leaves on an email. */
export interface Reading {
  triage: InboxTriage;
  plan: InboxPlan | null;
  reply_points?: InboxReplyPoint[];
  /** A reply written along with it. */
  draft?: string;
}

const planned = (summary: string, items: InboxPlanItem[], more: Partial<InboxTriage> = {}): Reading => ({ triage: readAs({ summary, created_at: now(), ...more }), plan: planOf(summary, now(), items) });

/** The agent reads an email it had not, or had read as nothing to do. */
export function readingOf(detail: InboxThreadDetail, message: InboxMessage): Reading {
  const project = detail.project?.id ?? null;
  const { name } = writerOf(message);
  switch (threadKey(detail)) {
    case 'lisa': {
      const day = dayWords(conferenceDay());
      return planned(`Lisa needs 500 business cards before ${day}. Last year’s order took 8 days, so I left room for that.`, [
        newTask(project, 'Order 500 business cards with the new logo', {
          due: shiftDay(conferenceDay(), -12), who: SARAH, section: project === CREST ? '1d1d1d1d-0003-4000-8000-000000000003' : undefined,
          said: `Could you get us 500 business cards for the ${day} conference?`, about: `Same design as last year with the new logo. Deliver before the ${day} conference.`,
        }),
        ...(project ? [filedUnder(project)] : []),
      ]);
    }
    case 'priya': return planned('Priya runs a motion design studio and would like a call about partnering.', [
      newTask(project, 'Set up a call with Priya', { due: workday(5), who: SARAH, said: 'Would you be open to a quick call about partnering?', about: 'A first call about partnering on motion design.' }),
      newLead('Priya Nair', 'Northlight Studio', { said: 'I run a small motion design studio', about: 'Wrote to us about partnering.' }),
    ]);
    case 'checkin': return planned('The homepage is in review, so the pricing page comes next.', [
      newTask(project, 'Start the pricing page', { due: workday(6), who: JAKE, said: 'the pricing page is next', about: 'It follows the homepage, which is in review.' }),
    ]);
    case 'pitch': return {
      triage: readAs({ outcome: 'no_action', summary: 'Kyle offers a free audit of your site. Nothing is needed unless you want one.', created_at: now() }), plan: null,
    };
    default: {
      const machine = message.sorting?.kind === 'notification' || message.sorting?.kind === 'marketing';
      return planned(`Here’s a plan for ${detail.channel === 'meeting' ? 'this meeting' : `${firstName(name)}’s email`}.`, [
        newTask(project, machine ? `Look at the email from ${name}` : `Answer ${name}`, { due: workday(5), who: SARAH }),
      ]);
    }
  }
}

/** The agent's question answered: what it does next. Null when the answer is about who sent it, which is not a plan. */
export function readingAfterAnswer(detail: InboxThreadDetail, message: InboxMessage, answer: string): Reading {
  const words = answer.toLowerCase();
  const project = detail.project?.id ?? null;
  switch (threadKey(detail)) {
    case 'andre': {
      if (/\bno\b|host/.test(words)) {
        return {
          triage: readAs({ outcome: 'needs_reply', urgent: true, summary: 'Their own host runs the live site. Here’s a short note for Andre.', created_at: now() }), plan: null,
          reply_points: [owed('Andre', 'Can someone look at the site ASAP?')],
          draft: 'Hi Andre,\n\nYour live site runs with your own host, so they’ll be fastest on this. If they need anything from us, send them my way.\n\nSarah',
        };
      }
      return planned('NeoForge’s live site is yours to fix, so this comes first today.', [
        newTask(NEOFORGE, 'Fix the homepage error', { due: inDays(0), who: SARAH, priority: 'urgent', said: 'Our homepage shows a 500 error right now', about: 'The homepage answers with a 500 error, and investors look at it this afternoon.' }),
        remind(NEOFORGE, 'update Andre', inDays(0), { said: 'Can someone look ASAP?', about: 'Tell him what you found, even before it is fixed.' }),
      ], { urgent: true });
    }
    case 'crestAccounts': return planned('Thanks. I’ll trust this address from now on.', [
      newTask(CREST, 'Update Crest’s bank details', { due: workday(1), who: SARAH, said: 'Please update our remittance details', about: 'You checked with Crest that this is really them.' }),
    ]);
    default: return planned(`Thanks, I’ll go with that. Here’s a plan for ${firstName(writerOf(message).name)}’s email.`, [
      newTask(project, `Answer ${writerOf(message).name}`, { due: workday(5), who: SARAH, about: answer.trim() }),
    ]);
  }
}

/** The email was reported as fake: nothing more is needed. */
export const afterFake = (by?: InboxTriage['member']): InboxTriage => readAs({ outcome: 'no_action', summary: 'Reported. Anything else from this address goes straight to Filtered.', created_at: now() }, by ?? undefined);

// ── Writing a reply ──────────────────────────────────────────────────────

/** A reply to the conversation as it stands, so a date the plan moved reads the new way. */
export function replyFor(detail: InboxThreadDetail, instructions = ''): string {
  const live = livePlan(detail);
  const lines = [...live.waiting.flatMap(({ item, steps }) => [item, ...steps]), ...live.added];
  const dayOf = (title: RegExp) => { const found = lines.find((item) => title.test(lineTitle(item))); return found ? dayOn(found) : null; };
  const wrote = newestOf(detail).new_text ?? '';
  switch (threadKey(detail)) {
    case 'monica': {
      const day = dayOf(/go live/i);
      if (!day) break;
      const asked = wrote.includes(dayWords(day));
      return `Hi Monica,\n\n${asked ? `${dayWords(day)} works, we’ll move the help center launch.` : `Let’s make it ${dayWords(day)} to be safe.`} It doesn’t change the cost.\n\nSarah`;
    }
    case 'david': {
      const launch = dayOf(/spring launch/i);
      const guidelines = dayOf(/guidelines/i);
      if (!launch) break;
      const thanks = lines.some((item) => item.type === 'create_lead') ? '\n\nThanks for introducing Dana. I’ll reach out.' : '';
      return wrote.includes(dayWords(launch))
        ? `Hi David,\n\n${dayWords(launch)} works for the launch${guidelines ? `, and we’ll hold the brand guidelines until ${dayWords(guidelines)} for legal` : ''}.${lines.some((item) => /photo shoot/i.test(lineTitle(item))) ? ' I’ll send photo shoot dates this week.' : ''}${thanks}\n\nSarah`
        : `Hi David,\n\nCould we run the launch on ${dayWords(launch)} instead? That gives us room for the photo shoot, and legal gets longer with the brand guidelines.${thanks}\n\nSarah`;
    }
    case 'omar': {
      const headlines = dayOf(/headlines/i);
      const pricing = dayOf(/pricing/i);
      return `Hi Omar,\n\nThanks, that matches my notes.${headlines && pricing ? ` We’ll send the headlines by ${dayWords(headlines)} and have the pricing page updated by ${dayWords(pricing)}.` : ''}\n\nSarah`;
    }
    case 'walkthrough': {
      const filter = dayOf(/square foot/i);
      const review = dayOf(/staging/i);
      const agreed = [
        filter && `We’ll add the price per square foot filter by ${dayWords(filter)}.`, review && `The staging review moves to ${dayWords(review)}.`, 'I’ll send the training dates this week.',
      ].filter(Boolean).map((words, index) => `${index + 1}. ${words}`);
      return `Hi Rachel and Tom,\n\nThanks for your time today. Here’s what we agreed:\n\n${agreed.join('\n')}\n\nTom, I’m still checking if brokers can change their own photos.\n\nSarah`;
    }
    case 'lisa': return 'Hi Lisa,\n\nHappy to. I’ll have 500 with the new logo to you before the conference.\n\nSarah';
    case 'rachel': return /short/i.test(instructions)
      ? 'Hi Rachel,\n\nYes, sold listings stay up for 12 months, marked as sold.\n\nSarah'
      : 'Hi Rachel,\n\nYes, sold listings stay visible for 12 months, marked as sold. If your brokers would like a different window, tell me and we’ll change it.\n\nSarah';
    case 'andre': return 'Hi Andre,\n\nWe’re on it now. I’ll update you within the hour.\n\nSarah';
    case 'priya': return 'Hi Priya,\n\nThanks for writing, your work looks great. We don’t need a partner right now, but I’ll keep you in mind for the next project with motion in it.\n\nSarah';
    case 'statementOfWork': return 'Hi Monica,\n\nThanks for the signed statement of work. We’ve started on the wireframes, and I’ll send you the first ones next week.\n\nSarah';
    default: break;
  }
  return `Hi ${firstName(writerOf(newestOf(detail)).name)},\n\nThanks for your email. I’ll come back to you this week.\n\nSarah`;
}

// ── Asked in the chat ────────────────────────────────────────────────────

/** A message in the chat about an email: what was typed, and the words picked in the email, if any. */
export interface ChatRequest {
  say: string;
  quote?: string | null;
}

/** What the agent answers, and what it wants changed. */
export interface Understood {
  answer: string;
  add?: InboxPlanItem[];
  /** Waiting lines as they should read after. */
  change?: InboxPlanItem[];
  remove?: string[];
  /** Asked for, and already there. */
  already?: string[];
  /** The plan's summary, when the change makes the old one wrong. */
  summary?: string;
  /** The conversation belongs to another project. */
  project?: string;
  /** A reply written again. */
  draft?: string;
  /** Mail from its sender is filtered from now on. */
  filter?: boolean;
}

const UNKNOWN = 'This is a demo, so I only know a few changes. Try “move it all a week later” or “give it all to Emily”.';

/** What it answers from what it knows, changing nothing. */
const ANSWERS: readonly [DemoThreadKey, RegExp, () => string][] = [
  ['david', /why|shoot\?/, () => 'The photos need about a week of editing before the launch. Want it on another day? Just tell me.'],
  ['monica', /cost/, () => 'No. The proposal covers launch help for a month after go live, whichever day that is.'],
  ['rachel', /where|12 months/, () => 'From the Solstice project brief, under Listings.'],
  ['crestAccounts', /how|tell|why/, () => 'Crest has only ever written from crestfinancial.com. This came from crestfinancial-billing.com, and it asks you to change where money goes.'],
  ['walkthrough', /promise|agree/, () => 'Three things: the price filter before the broker training, the staging review a week later, and the training dates this week.'],
  ['checkin', /miss|anything/, () => 'No. The homepage and the pricing page are both on the board, and nobody asked for anything else.'],
  ['priya', /why|nothing/, () => 'She’s new to you and isn’t asking about a project. If you’d like to talk to her, I can set up a call.'],
];

/** What it hears in the words somebody picks: a line that covers them already (`is`), or a proper title for them. */
interface Heard { is?: RegExp; title?: string; due?: () => string; who?: { id: string; name: string } }
const HEARD: readonly [DemoThreadKey, RegExp, Heard][] = [
  ['david', /logo/i, { title: 'Send the new logo files to the team', due: () => workday(6), who: EMILY }],
  ['monica', /compliance|legal/i, { title: 'Check the new launch date with Bloomwell’s legal team', due: () => workday(8), who: SARAH }],
  ['monica', /articles/i, { title: 'Get the help articles from Monica', due: () => workday(8), who: SARAH }],
  ['omar', /headline|direction/i, { is: /headlines/i }],
  ['omar', /price|plan|sales/i, { is: /pricing/i }],
  ['omar', /slow|video|phone/i, { is: /slow/i }],
  ['omar', /case stud|third|approved/i, { title: 'Ask Omar about the third case study', due: () => workday(16), who: SARAH }],
  ['omar', /hiring|roles/i, { title: 'Plan the hiring page with Omar', due: () => workday(60), who: SARAH }],
  ['omar', /two weeks|invite|andre/i, { title: 'Prepare for the next call with Omar', due: () => workday(9), who: SARAH }],
  ['walkthrough', /square foot|broker training/i, { is: /square foot/i }],
  ['walkthrough', /staging|pins/i, { is: /staging/i }],
  ['walkthrough', /training dates|book the room/i, { is: /training dates/i }],
  ['walkthrough', /photo/i, { is: /photos/i }],
  ['walkthrough', /speed|fast|second/i, { title: 'Share the new search speed with the brokers', due: () => workday(11), who: SARAH }],
  ['checkin', /pricing|homepage/i, { title: 'Start the pricing page', due: () => workday(6), who: JAKE }],
  ['checkin', /update|friday/i, { title: 'Send Andre the Friday update', due: () => workday(4), who: SARAH }],
  ['rachel', /sold|active|brokers/i, { title: 'Keep sold listings on the new site', due: () => workday(9), who: JAKE }],
  ['andre', /./, { title: 'Fix the homepage error', due: () => inDays(0), who: SARAH }],
  ['lisa', /./, { title: 'Order 500 business cards with the new logo', due: () => shiftDay(conferenceDay(), -12), who: SARAH }],
  ['priya', /./, { title: 'Set up a call with Priya', due: () => workday(5), who: SARAH }],
  ['away', /./, { title: 'Send Bloomwell questions to Monica while Grace is away', due: () => workday(5), who: SARAH }],
];

/** Who the sample emails name, for "save as a contact". */
const NAMED: readonly [RegExp, string, string | null, string, string | null][] = [
  [/dana/i, 'Dana Lee', null, 'Acme Labs', CREST],
  [/\btom\b/i, 'Tom Alvarez', 'tom@solsticerealty.com', 'Solstice Realty', SOLSTICE],
  [/omar/i, 'Omar Haddad', 'omar@neoforge.io', 'NeoForge', NEOFORGE],
  [/andre/i, 'Andre Williams', 'andre.williams@gmail.com', 'NeoForge', NEOFORGE],
  [/priya|motion design/i, 'Priya Nair', 'priya@northlight.example', 'Northlight Studio', null],
  [/grace/i, 'Grace Liu', 'grace@bloomwell.co', 'Bloomwell', BLOOMWELL],
];

/** People work can go to, by first name. */
const personIn = (text: string) => {
  const found = demoTeam.find((member) => member.role !== 'agent' && member.role !== 'guest' && new RegExp(`\\b${firstName(member.name)}\\b`, 'i').test(text));
  return found ? memberOf(found.id) : null;
};
const projectIn = (text: string, current: string | null) =>
  [CREST, BLOOMWELL, NEOFORGE, SOLSTICE].find((id) => id !== current && new RegExp(`\\b${shortName(id)}\\b`, 'i').test(text)) ?? null;

/** Words that say nothing about which line is meant. */
const COMMON = new Set(['take', 'remove', 'drop', 'skip', 'delete', 'without', 'need', 'plan', 'with', 'from', 'that', 'this', 'them', 'task', 'reminder', 'their', 'have', 'line', 'please', 'spring', 'launch']);
const wordsOf = (text: string) => text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((word) => word.length > 3 && !COMMON.has(word));

/** The line a sentence names, by the most words they share. */
function lineNamed(lines: readonly InboxPlanItem[], text: string): InboxPlanItem | null {
  const said = new Set(wordsOf(text));
  const scored = lines.map((item) => ({ item, score: wordsOf(lineTitle(item)).filter((word) => said.has(word)).length })).filter((one) => one.score > 0);
  return scored.sort((a, b) => b.score - a.score)[0]?.item ?? null;
}

const withDay = (item: InboxPlanItem, move: (day: string) => string): InboxPlanItem | null => {
  if (item.changes?.some((change) => change.field === 'due_date' && change.to)) {
    return { ...item, changes: item.changes.map((change) => (change.field === 'due_date' && change.to ? { ...change, to: move(change.to) } : change)) };
  }
  if (item.due_date) return { ...item, due_date: move(item.due_date) };
  return item.remind_on ? { ...item, remind_on: move(item.remind_on) } : null;
};

/** A day or two ahead of another, never before tomorrow. */
const aheadOf = (day: string, days: number) => { const early = shiftDay(day, -days); return early < inDays(1) ? inDays(1) : early; };
const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
const KIND_WORDS: Record<string, string> = { create_task: 'a task', add_reminder: 'a reminder', create_contact: 'a contact', create_lead: 'a lead', comment: 'a comment' };

/** One more line, unless it is there already. */
function adding(lines: readonly InboxPlanItem[], item: InboxPlanItem): Understood {
  const twin = lines.find((one) => one.type === item.type && same(lineTitle(one), lineTitle(item)) && (item.type !== 'comment' || same(one.body ?? '', item.body ?? '')));
  if (twin) return { answer: 'That’s already in the plan, so I didn’t add it twice.', already: [twin.id] };
  return { answer: item.type === 'add_reminder' ? `Added a reminder for ${dayWords(item.remind_on!)}.` : `Added ${KIND_WORDS[item.type]} to the plan.`, add: [item] };
}

export function understand(detail: InboxThreadDetail, { say, quote }: ChatRequest): Understood {
  const live = livePlan(detail);
  const waiting = live.waiting.flatMap(({ item, steps }) => [item, ...steps]);
  // What was approved still counts as there: nothing goes in twice.
  const lines = [...waiting, ...live.added];
  return quote?.trim() ? aboutQuote(detail, lines, waiting, say, quote) : typed(detail, lines, waiting, say.trim());
}

/** Words picked in the email, and what to do with them. */
function aboutQuote(detail: InboxThreadDetail, lines: InboxPlanItem[], waiting: InboxPlanItem[], say: string, quote: string): Understood {
  const key = threadKey(detail);
  const text = say.toLowerCase();
  const project = detail.project?.id ?? null;
  const newest = newestOf(detail);
  // The longest line picked is what it is about.
  const said = quote.split('\n').map((part) => part.trim()).sort((a, b) => b.length - a.length)[0];
  if (key === 'crestAccounts' && newest.trust.check?.verdict !== 'real') {
    return { answer: 'I’d leave this one until Crest confirms it. The address isn’t the one they’ve always used.' };
  }
  const heard = HEARD.find(([thread, words]) => thread === key && words.test(said))?.[2];
  const covering = lines.filter((item) => (item.evidence && (item.evidence.includes(said) || said.includes(item.evidence))) || heard?.is?.test(lineTitle(item)));

  if (/contact|lead/.test(text)) {
    const who = NAMED.find(([words]) => words.test(quote));
    if (!who) return { answer: 'I don’t see a name in there. Who do you mean?' };
    const [, name, address, company, theirs] = who;
    const known = lines.find((item) => (item.type === 'create_lead' || item.type === 'create_contact') && lineTitle(item) === name);
    if (known) return { answer: `${name} is already in the plan, as ${KIND_WORDS[known.type]}.`, already: [known.id] };
    return adding(lines, /lead/.test(text) ? newLead(name, company, { said }) : newContact(theirs, name, address, company, { said }));
  }
  if (/comment|note/.test(text)) {
    const tasks = demoTasks.filter((task) => task.project_id === project);
    const task = tasks.find((one) => text.includes(one.title.toLowerCase())) ?? tasks.find((one) => one.id === lines.find((item) => item.target_title)?.task_id);
    return task ? adding(lines, commentOn(task.id, `“${said}”`, said)) : { answer: 'Which task should the comment go on?' };
  }
  if (/remind/.test(text)) {
    const about = covering.find((item) => item.type !== 'add_reminder');
    const title = about ? `check on “${lineTitle(about)}”` : heard?.title ? lowerFirst(heard.title) : `look at ${firstName(writerOf(newest).name)}’s message`;
    return adding(lines, remind(project, title, aheadOf((about && dayOn(about)) ?? heard?.due?.() ?? workday(4), 2), { said, about: `“${said}”` }));
  }
  if (/task|add|plan|to.?do/.test(text)) {
    const there = covering.filter((item) => item.type === 'create_task' || item.type === 'update_task' || item.type === 'create_lead');
    if (there.length) {
      return { answer: there.length === 1 ? 'That’s already in the plan, so I didn’t add it twice.' : 'Those are already in the plan, so I didn’t add them twice.', already: there.map((item) => item.id) };
    }
    const title = heard?.title ?? `Look into this for ${detail.channel === 'meeting' ? 'the client' : firstName(writerOf(newest).name)}`;
    return adding(lines, newTask(project, title, { due: heard?.due?.() ?? workday(6), who: heard?.who ?? SARAH, said, about: `“${said}”` }));
  }
  return typed(detail, lines, waiting, say.trim());
}

function typed(detail: InboxThreadDetail, lines: InboxPlanItem[], waiting: InboxPlanItem[], say: string): Understood {
  const key = threadKey(detail);
  const text = say.toLowerCase();
  const project = detail.project?.id ?? null;
  const newest = newestOf(detail);
  if (/\bagain\b/.test(text)) return { answer: 'I read it again. The plan stays the same.' };

  const own = /^(?:please )?(remind me|add a task|add)\b(?: (?:to|about))?:? (.{4,})$/i.exec(say);
  if (own) {
    const title = own[2].replace(/[.!?]+$/, '');
    return adding(lines, /remind/i.test(own[1]) ? remind(project, title, workday(2)) : newTask(project, upperFirst(title), { due: workday(6), who: SARAH }));
  }

  const client = waiting.find((item) => item.type === 'create_lead' && text.includes(firstName(lineTitle(item)).toLowerCase()));
  if (client && /client|contact|know|already/.test(text)) {
    return { answer: `Took ${firstName(lineTitle(client))} off. Next time I’ll check your contacts first.`, remove: [client.id], summary: livePlan(detail).summary?.replace(/, and he’s introducing [^.]+\.$/, '.') };
  }
  if (/\b(take|remove|drop|skip|delete|without)\b|don.t need/.test(text)) {
    const less = lineNamed(waiting, text);
    if (less) return { answer: `Took “${lineTitle(less)}” off the plan.`, remove: [less.id, ...waiting.filter((item) => item.parent_item_id === less.id).map((item) => item.id)] };
  }

  if (key === 'pitch' && /always|filter/.test(text)) return { answer: 'Done. Email from Kyle goes straight to Filtered from now on.', filter: true };
  const known = ANSWERS.find(([thread, words]) => thread === key && words.test(text));
  if (known) return { answer: known[2]() };

  const elsewhere = projectIn(text, project);
  if (elsewhere) return { answer: '', project: elsewhere };

  if (/later|\bweek|push|delay/.test(text)) {
    const days = /\btwo\b|\b2\b/.test(text) ? 14 : 7;
    const moved = waiting.map((item) => withDay(item, (day) => shiftDay(day, days))).filter((item) => item !== null);
    if (!moved.length) return { answer: 'Nothing with a date is waiting here.' };
    const later = days === 14 ? 'two weeks' : 'a week';
    const day = (title: RegExp) => { const item = moved.find((one) => title.test(lineTitle(one))); return item ? dayWords(dayOn(item)!) : null; };
    const launch = day(/spring launch/i);
    const guidelines = day(/guidelines/i);
    const summary = launch ? `The launch is now ${launch}, with everything else moved to match.${guidelines ? ` The brand guidelines move to ${guidelines}.` : ''}`
      : key === 'monica' ? `The help center launch now moves to ${day(/go live/i)}. Monica also asks if that changes the cost, which is yours to answer.`
        : `Everything is ${later} later now.`;
    return { answer: `Moved it ${later} later. The plan under the email has the new ${moved.length === 1 ? 'date' : 'dates'}.`, change: moved, summary };
  }

  const who = personIn(text);
  const tasks = waiting.filter((item) => item.type === 'create_task');
  if (who && tasks.length) {
    return { answer: `Gave ${tasks.length === 1 ? 'it' : 'it all'} to ${firstName(who.name)}. The plan is updated.`, change: tasks.filter((item) => item.suggested_assignee?.id !== who.id).map((item) => ({ ...item, suggested_assignee: who })) };
  }

  if (/\bshort/.test(text) && draftWaiting(detail.reply_draft ? [detail.reply_draft] : [], [])) return { answer: 'Here’s a shorter one.', draft: replyFor(detail, say) };
  if (key === 'priya' && /lead/.test(text)) return adding(lines, newLead('Priya Nair', 'Northlight Studio', { about: 'Wrote to us about partnering.' }));

  // Nothing is planned yet, and it asks for work: the agent reads the email now, the way it was asked.
  if (!lines.length && !livePlan(detail).questionOn && key !== 'code' && (who || /plan|call|order|task|printer/.test(text))) {
    const { plan, triage } = readingOf(detail, newest);
    const items = (plan?.items ?? []).filter((item) => item.state === 'pending').map((item) => (item.type !== 'create_task' ? item
      : { ...item, ...(who ? { suggested_assignee: who } : {}), ...(/printer/.test(text) ? { body: `${item.body ?? ''} Use the same printer as last year.`.trim() } : {}) }));
    if (items.length) return { answer: 'Done. The plan is under the email.', add: items, summary: triage.summary };
  }
  return { answer: UNKNOWN };
}
