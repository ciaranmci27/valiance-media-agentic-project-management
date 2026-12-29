/**
 * The demo Inbox's emails, meetings and files: invented people writing about
 * the demo workspace's own projects and tasks, with dates that follow today.
 * One conversation for each thing the Inbox can show. Only what there is:
 * what acting on it does is inbox-demo.ts, and what the agent makes of a
 * request is inbox-demo-agent.ts.
 */
import { demoProjectSections, demoProjects, demoTasks, demoTeam } from '@/lib/demo-data';
import { ASK_FIRST_REASON } from './triage-policy';
import type { ImpostorFacts } from './impostor';
import type { MailKind, MailTopic } from './sorting';
import type {
  InboxAttachment, InboxLinkedTask, InboxMeeting, InboxMessage, InboxPlan, InboxPlanItem, InboxReplyDraft, InboxReplyPoint, InboxSorting, InboxSummary, InboxThreadDetail, InboxTriage, ProjectSource, ThreadProject,
} from './inbox-types';

// ── Who and what ─────────────────────────────────────────────────────────

export const SARAH = { id: 'a1a1a1a1-0001-4000-8000-000000000001', name: 'Sarah Chen' };
export const MARCUS = { id: 'a1a1a1a1-0002-4000-8000-000000000002', name: 'Marcus Johnson' };
export const EMILY = { id: 'a1a1a1a1-0003-4000-8000-000000000003', name: 'Emily Rodriguez' };
export const JAKE = { id: 'a1a1a1a1-0004-4000-8000-000000000004', name: 'Jake Thompson' };
export const ATLAS = { id: 'a1a1a1a1-0006-4000-8000-000000000006', name: 'Atlas' };
export const SCOUT = { id: 'a1a1a1a1-0007-4000-8000-000000000007', name: 'Scout' };

export const CREST = 'c3c3c3c3-0001-4000-8000-000000000001';
export const BLOOMWELL = 'c3c3c3c3-0002-4000-8000-000000000002';
export const NEOFORGE = 'c3c3c3c3-0003-4000-8000-000000000003';
export const SOLSTICE = 'c3c3c3c3-0004-4000-8000-000000000004';

/** The demo tasks the emails are about. */
export const TASKS = {
  guidelines: 'e5e5e5e5-0003-4000-8000-000000000003',
  helpCenterLaunch: 'e5e5e5e5-0102-4000-8000-000000000130',
  helpCenterWireframes: 'e5e5e5e5-0102-4000-8000-000000000121',
  helpCenterHosting: 'e5e5e5e5-0102-4000-8000-000000000127',
  stagingReview: 'e5e5e5e5-0023-4000-8000-000000000023',
  innerPages: 'e5e5e5e5-0016-4000-8000-000000000016',
} as const;

const SECTIONS = {
  website: '1d1d1d1d-0002-4000-8000-000000000002',
  print: '1d1d1d1d-0003-4000-8000-000000000003',
  neoforgeLaunch: '1d1d1d1d-0004-4000-8000-000000000004',
} as const;

export const INBOX_SCOUT: InboxSummary = { id: '9e9e9e9e-0001-4000-8000-000000000001', name: 'Scout', address: 'scout@example.com', enabled: true, handler: SCOUT, owner: null, sorting_state: 'configured' };
export const INBOX_BILLING: InboxSummary = { id: '9e9e9e9e-0002-4000-8000-000000000002', name: 'Billing', address: 'billing@example.com', enabled: true, handler: ATLAS, owner: null, sorting_state: 'configured' };

/** The conversations, by what they are for, so the agent's script and the tests can name them. */
export const DEMO_THREADS = {
  monica: '9c9c9c9c-0001-4000-8000-000000000001',
  andre: '9c9c9c9c-0002-4000-8000-000000000002',
  david: '9c9c9c9c-0003-4000-8000-000000000003',
  priya: '9c9c9c9c-0004-4000-8000-000000000004',
  omar: '9c9c9c9c-0005-4000-8000-000000000005',
  walkthrough: '9c9c9c9c-0006-4000-8000-000000000006',
  lisa: '9c9c9c9c-0007-4000-8000-000000000007',
  rachel: '9c9c9c9c-0008-4000-8000-000000000008',
  crestAccounts: '9c9c9c9c-0009-4000-8000-000000000009',
  statementOfWork: '9c9c9c9c-0010-4000-8000-000000000010',
  checkin: '9c9c9c9c-0011-4000-8000-000000000011',
  brandFiles: '9c9c9c9c-0012-4000-8000-000000000012',
  receipt: '9c9c9c9c-0013-4000-8000-000000000013',
  calendar: '9c9c9c9c-0014-4000-8000-000000000014',
  pitch: '9c9c9c9c-0015-4000-8000-000000000015',
  newsletter: '9c9c9c9c-0016-4000-8000-000000000016',
  away: '9c9c9c9c-0017-4000-8000-000000000017',
  code: '9c9c9c9c-0018-4000-8000-000000000018',
} as const;
export type DemoThreadKey = keyof typeof DEMO_THREADS;

export const NEWSLETTER_RULE = '9a9a9a9a-0401-4000-8000-000000000001';

/** What the email check would keep about an address that poses as somebody (messages.auth.impostor). */
export const IMPOSTOR_FACTS: Readonly<Record<string, ImpostorFacts>> = {
  'accounts@crestfinancial-billing.com': { who: 'Crest', writes_from: 'crestfinancial.com', came_from: 'crestfinancial-billing.com' },
};

export const projectName = (id: string): string => demoProjects.find((project) => project.id === id)?.name ?? 'Project';
/** What people call a project: "Crest" for "Crest Financial Rebrand". */
export const shortName = (id: string): string => projectName(id).split(' ')[0];
export const memberOf = (id: string) => {
  const member = demoTeam.find((one) => one.id === id);
  return member ? { id: member.id, name: member.name } : null;
};
export const taskOf = (id: string) => demoTasks.find((task) => task.id === id) ?? null;
const sectionOf = (id: string | null | undefined) => {
  const section = demoProjectSections.find((one) => one.id === id);
  return section ? { id: section.id, name: section.name } : null;
};

// ── When ─────────────────────────────────────────────────────────────────

export const hoursAgo = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();
/** A calendar day (YYYY-MM-DD), `days` from today. */
export function inDays(days: number): string {
  const day = new Date();
  day.setDate(day.getDate() + days);
  return `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}`;
}
export function shiftDay(day: string, days: number): string {
  return new Date(Date.parse(`${day}T12:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
}
const weekday = (day: string) => new Date(`${day}T12:00:00Z`).getUTCDay();
/** The first working day `days` from today or after. */
export function workday(days: number): string {
  const day = inDays(days);
  return shiftDay(day, weekday(day) === 6 ? 2 : weekday(day) === 0 ? 1 : 0);
}
/** The next of a weekday (0 is Sunday), `weeks` after the coming one. */
const next = (which: number, weeks = 0) => shiftDay(inDays(1), ((which - weekday(inDays(1)) + 7) % 7) + weeks * 7);
const inWords = (day: string, options: Intl.DateTimeFormatOptions) => new Date(`${day}T12:00:00Z`).toLocaleDateString('en-US', { ...options, timeZone: 'UTC' });
/** "March 12", as people write a date. */
export const dayWords = (day: string) => inWords(day, { month: 'long', day: 'numeric' });
const ordinal = (day: string) => {
  const n = Number(day.slice(8));
  return `${n}${n % 10 === 1 && n !== 11 ? 'st' : n % 10 === 2 && n !== 12 ? 'nd' : n % 10 === 3 && n !== 13 ? 'rd' : 'th'}`;
};

// ── Files ────────────────────────────────────────────────────────────────

/** Where each stored file opens: a picture among the app's own files, or the file itself in its address. */
export const demoFiles = new Map<string, { url: string; filename: string }>();

const KINDS: Record<string, [string, InboxAttachment['kind']]> = {
  svg: ['image/svg+xml', 'image'], pdf: ['application/pdf', 'pdf'], csv: ['text/csv', 'text'], txt: ['text/plain', 'text'], ai: ['application/postscript', 'other'],
};
/** A file on an email. `url` null: it was too big to keep. */
function file(filename: string, url: string | null, size: number, about: string | null = null): InboxAttachment {
  const id = uid('9b9b9b9b');
  const [contentType, kind] = KINDS[filename.split('.').pop()!];
  if (url) demoFiles.set(id, { url, filename });
  return {
    id, filename, content_type: contentType, size_bytes: size, kind, available: !!url, skipped_reason: url ? null : 'over_size_cap', agent_label: about, content_id: null, sha256: null,
  };
}
const textFile = (filename: string, text: string, about: string | null = null) =>
  file(filename, `data:${KINDS[filename.split('.').pop()!][0]};charset=utf-8,${encodeURIComponent(text)}`, new TextEncoder().encode(text).length, about);

/** One page of plain words as a PDF, so it can carry today's dates. Latin letters only. */
function pdfFile(filename: string, title: string, lines: readonly string[], about: string): InboxAttachment {
  const words = (text: string) => `(${text.replace(/[\\()]/g, '\\$&')}) Tj`;
  const page = ['BT', '/F2 20 Tf', '60 760 Td', words(title), '/F1 12 Tf', '0 -40 Td', ...lines.flatMap((line) => [words(line), '0 -22 Td']), 'ET'].join('\n');
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 6 0 R /Resources << /Font << /F1 4 0 R /F2 5 0 R >> >> >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>',
    `<< /Length ${page.length} >>\nstream\n${page}\nendstream`,
  ];
  let body = '%PDF-1.4\n';
  const places = objects.map((object, index) => {
    const at = body.length;
    body += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return at;
  });
  const table = body.length;
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${places.map((at) => `${String(at).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${table}\n%%EOF`;
  return file(filename, `data:application/pdf;base64,${btoa(body)}`, body.length, about);
}

// ── Pieces ───────────────────────────────────────────────────────────────

let counter = 0;
/** An id for the next piece: the same ones each time the demo starts. */
function uid(prefix: string): string {
  counter += 1;
  return `${prefix}-${String(counter).padStart(4, '0')}-4000-8000-${String(counter).padStart(12, '0')}`;
}

interface LineMore {
  /** The words in the email it comes from, exactly as written. */
  said?: string | null;
  /** What its details say. */
  about?: string | null;
}

function line(project: string | null, partial: Partial<InboxPlanItem> & Pick<InboxPlanItem, 'type' | 'intent' | 'label'>, more: LineMore): InboxPlanItem {
  return {
    id: uid('9d9d9d9d'), decision: 'propose', decision_reason: ASK_FIRST_REASON, state: 'pending', task_id: null, error: null,
    evidence: more.said ?? null, body: more.about ?? null, project_id: project, project_name: project ? projectName(project) : null, ...partial,
  };
}

export function newTask(project: string | null, title: string, more: LineMore & {
  due?: string | null; who?: { id: string; name: string } | null; priority?: string; section?: string; under?: InboxPlanItem;
} = {}): InboxPlanItem {
  return line(project, {
    type: 'create_task', intent: 'new_work', title, label: `New task: ${title}`, due_date: more.due ?? null, priority: more.priority ?? 'medium', section: sectionOf(more.section),
    ...(more.who ? { suggested_assignee: more.who } : {}),
    ...(more.under ? { parent_item_id: more.under.id, parent_title: more.under.title ?? null } : {}),
  }, more);
}

/** A line about a task that is already there, with what its details say about it. */
function onTask(taskId: string, partial: Partial<InboxPlanItem> & Pick<InboxPlanItem, 'type' | 'label'>, more: LineMore): InboxPlanItem {
  const task = taskOf(taskId)!;
  return line(task.project_id, {
    intent: 'change', task_id: task.id, target_title: task.title, target_status: task.status, priority: task.priority, section: sectionOf(task.initiative_id),
    target_assignees: task.assignee_ids.map(memberOf).filter((member) => member !== null), ...partial,
  }, more);
}
const moveTask = (taskId: string, to: string, more: LineMore) => onTask(taskId, {
  type: 'update_task', label: `Change due date on ${taskOf(taskId)!.title}`, changes: [{ field: 'due_date', from: taskOf(taskId)!.due_date, to }],
}, more);
export const commentOn = (taskId: string, text: string, said: string | null) => onTask(taskId, { type: 'comment', label: `Comment on ${taskOf(taskId)!.title}` }, { said, about: text });

export const remind = (project: string | null, title: string, on: string, more: LineMore & { at?: string } = {}) => line(project, {
  type: 'add_reminder', intent: 'waiting_on', title, label: `Reminder: ${title}`, remind_on: on, remind_at: more.at ?? null,
}, more);
export const newLead = (name: string, company: string | null, more: LineMore = {}) => line(null, {
  type: 'create_lead', intent: 'new_business', label: `New lead: ${name}`, lead: { name, company },
}, more);
export const newContact = (project: string | null, name: string, email: string | null, company: string | null, more: LineMore = {}) => line(project, {
  type: 'create_contact', intent: 'context', label: `New contact: ${name}`, contact: { name, email, company },
}, more);

const DONE = { decision: 'apply', decision_reason: 'Applied automatically. You can undo it.', state: 'done' } as const;
/** What the agent did on its own beside the plan: filed it, put its files on a task. */
export const filedUnder = (project: string) => ({ ...line(project, { type: 'file_project', intent: 'context', label: `File on ${projectName(project)}` }, {}), ...DONE });
const filesPut = (taskId: string, count: number) => ({ ...onTask(taskId, { type: 'attach_file', label: `Files on ${taskOf(taskId)!.title}`, file_count: count }, {}), ...DONE });

export const planOf = (summary: string, at: string, items: InboxPlanItem[]): InboxPlan => ({ id: uid('aeaeaeae'), status: 'applied', created_at: at, summary, items });

export const readAs = (partial: Pick<InboxTriage, 'summary' | 'created_at'> & Partial<InboxTriage>, member = SCOUT): InboxTriage => ({
  id: uid('9d9d9d9d'), member, outcome: 'needs_human', urgent: false, category: 'work', question_for_human: null, questions: null, suggested_reply: null, ...partial,
});
/** A question with two answers, the likelier first. */
const asking = (question: string, why: string, options: [string, string]): Pick<InboxTriage, 'question_for_human' | 'questions'> => ({
  question_for_human: question, questions: [{ question, why, options: options.map((label) => ({ label })), recommended: 0 }],
});
export const owed = (who: string, what: string, kind: InboxReplyPoint['kind'] = 'info'): InboxReplyPoint => ({
  id: uid('9d9d9d9d'), who, what, kind, by_when: null, urgent: false, to_agent: false, note: null, state: 'open',
});
export const writtenDraft = (body: string, at: string, more: Partial<InboxReplyDraft> = {}): InboxReplyDraft => ({
  id: uid('9a9a9a9a'), status: 'ready', instructions: '', body, failure: null, requested_by: null, drafted_by: SCOUT, created_at: at, completed_at: at, copied_at: null, ...more,
});
export const linkTo = (taskId: string, relation: InboxLinkedTask['relation'], by: InboxLinkedTask['by']): InboxLinkedTask => {
  const task = taskOf(taskId);
  return {
    task_id: taskId, relation, by, title: task?.title ?? null, status: task?.status ?? null, project_id: task?.project_id ?? null, project_name: task ? projectName(task.project_id) : null,
  };
};

const TRUSTED: InboxMessage['trust'] = { level: 'trusted', reason: 'DKIM pass aligned with the From domain', spf: 'pass', dkim: 'pass', dmarc: 'pass' };
/** Nothing proved who sent it, and nothing looks wrong. */
const UNPROVEN: InboxMessage['trust'] = {
  level: 'unknown', reason: 'No authentication results to rely on', spf: null, dkim: null, dmarc: null,
  standing: 'unverified', signals: [{ code: 'no_proof', text: 'Nothing proved or disproved who sent it.' }],
};
const LOOKALIKE: InboxMessage['trust'] = {
  level: 'untrusted', reason: 'DKIM failed for the From domain', spf: 'softfail', dkim: 'fail', dmarc: 'fail',
  standing: 'suspicious',
  signals: [{ code: 'lookalike_domain', text: 'crestfinancial-billing.com looks like crestfinancial.com, a domain you work with, but it is a different one.' }],
};

const person = (name: string, address: string, contactId: string | null = null) => ({ name, address, contact_id: contactId });
const PEOPLE = {
  sarah: person(SARAH.name, 'sarah@example.com'),
  jake: person(JAKE.name, 'jake@example.com'),
  david: person('David Lawson', 'david@crestfinancial.com', 'b2b2b2b2-0001-4000-8000-000000000001'),
  lisa: person('Lisa Martinez', 'lisa@crestfinancial.com', 'b2b2b2b2-0006-4000-8000-000000000006'),
  jordan: person('Jordan Blake', 'jordan@crestfinancial.com', 'b2b2b2b2-0020-4000-8000-000000000020'),
  monica: person('Monica Reeves', 'monica@bloomwell.co', 'b2b2b2b2-0002-4000-8000-000000000002'),
  grace: person('Grace Liu', 'grace@bloomwell.co'),
  andre: person('Andre Williams', 'andre.williams@gmail.com'),
  omar: person('Omar Haddad', 'omar@neoforge.io'),
  rachel: person('Rachel Kim', 'rachel@solsticerealty.com', 'b2b2b2b2-0004-4000-8000-000000000004'),
  tom: person('Tom Alvarez', 'tom@solsticerealty.com'),
};

/** How it was sorted as it arrived. */
const sorted = (kind: MailKind, topic: MailTopic | null = null, reason: string | null = null, more: Partial<InboxSorting> = {}): InboxSorting => ({
  // The type lists fewer topics than sorting.ts has: a receipt, a calendar answer, a survey and a code are missing.
  kind, topic: topic as InboxSorting['topic'], action: null, reason, rule_id: null, superseded_by: null, ...more,
});

function message(partial: Partial<InboxMessage> & Pick<InboxMessage, 'subject' | 'received_at' | 'from' | 'new_text'>): InboxMessage {
  return {
    id: uid('9f9f9f9f'), channel: 'email', meeting_package: null, status: 'handled', repeat_pitch: false, sent_at: partial.received_at,
    to: [person('Scout', INBOX_SCOUT.address)], cc: [], is_forward: false, routing_basis: 'sender', forwarded_by: null, original_sender: null,
    trust: TRUSTED, auto_mail_reason: null, sorting: sorted('person'), text_body: partial.new_text, html_body: null,
    attachments: [], triage: null, linked_tasks: [], reminders: [], reviewed_at: null, reviewed_by: null, ...partial,
  };
}

const filedOn = (id: string, source: ProjectSource = 'mapped'): ThreadProject => ({ id, name: projectName(id), source });

type ThreadPart = Pick<InboxThreadDetail, 'subject' | 'messages'> & Partial<InboxThreadDetail>;
function thread(key: DemoThreadKey, detail: ThreadPart): InboxThreadDetail {
  const project = detail.project ?? null;
  const newest = detail.messages[detail.messages.length - 1];
  return {
    id: DEMO_THREADS[key], inbox: INBOX_SCOUT, channel: 'email', meeting: null, project, projects: project ? [project] : [], state: 'handled', urgent: false, untrusted: false,
    candidates: project ? [{ project_id: project.id, name: project.name, reasons: ['contact'] }] : [], senders: [], summary: newest.triage?.summary ?? null, ...detail,
  };
}

/** What was said in a meeting, a line each: "Rachel Kim: Can we filter by price?". */
const spoken = (lines: readonly [{ name: string }, string][]) => lines.map(([who, words]) => `${who.name}: ${words}`).join('\n');

/** A meeting as the meeting script sends it: its words in the message, and the same words as a file. */
function meetingPackage(kind: 'notes' | 'transcript', title: string, day: string, text: string, partial: Partial<InboxMessage> & Pick<InboxMessage, 'received_at'>): InboxMessage {
  return message({
    channel: 'meeting', meeting_package: kind, subject: `${kind === 'notes' ? 'Meeting summary' : 'Meeting transcript'}: ${title}`, from: PEOPLE.sarah, new_text: text,
    attachments: [textFile(`${title} ${day} - ${kind === 'notes' ? 'Notes' : 'Transcript'}.txt`, text)], sorting: null, ...partial,
  });
}

/** When it started: about `hours` ago, on a quarter hour. */
function meetingTimes(hours: number, minutes: number): Pick<InboxMeeting, 'starts_at' | 'ends_at'> {
  const quarter = 900_000;
  const start = Math.floor((Date.now() - hours * 3_600_000) / quarter) * quarter;
  return { starts_at: new Date(start).toISOString(), ends_at: new Date(start + minutes * 60_000).toISOString() };
}

// ── The conversations ────────────────────────────────────────────────────

/** A new date asked for twice: the plan follows the newest email, and a question waits beside it. */
function monica(): InboxThreadDetail {
  const now = taskOf(TASKS.helpCenterLaunch)!.due_date!;
  const first = shiftDay(now, 7);
  const second = shiftDay(now, 14);
  const about = 'The day the help center opens to everyone. Hosting and the articles are ready before then.';
  return thread('monica', {
    subject: 'Can we move the help center launch?', project: filedOn(BLOOMWELL),
    messages: [
      message({
        subject: 'Can we move the help center launch?', received_at: hoursAgo(51), from: PEOPLE.monica,
        new_text: 'Hi Sarah,\n\nThe first 40 help articles are ready. I’ll send them over once the launch date is final.\n\nMonica',
        triage: readAs({ outcome: 'no_action', summary: 'The first 40 help articles are ready. Monica sends them once the date is final.', created_at: hoursAgo(50.9) }),
      }),
      message({
        subject: 'Re: Can we move the help center launch?', received_at: hoursAgo(3), from: PEOPLE.monica,
        new_text: `Hi team,\n\nOur compliance review slipped a week. Could we move the help center launch to ${dayWords(first)}, and would that change the cost?\n\nMonica`,
        triage: readAs({ summary: `Compliance slipped a week, so Monica wants the help center launch on ${dayWords(first)}.`, created_at: hoursAgo(2.9) }),
        plan: planOf(`Compliance slipped a week, so Monica wants the help center launch on ${dayWords(first)}.`, hoursAgo(2.9), [
          { ...moveTask(TASKS.helpCenterLaunch, first, { said: `Could we move the help center launch to ${dayWords(first)}`, about }), state: 'expired', replaced: true },
          filedUnder(BLOOMWELL),
        ]),
        reply_points: [owed('Monica', 'Does the new date change the cost?', 'decision')],
      }),
      message({
        subject: 'Re: Can we move the help center launch?', received_at: hoursAgo(0.2), from: PEOPLE.monica, status: 'needs_human',
        new_text: `Sorry, one more change. Legal is out that week, so could we make it ${dayWords(second)} instead?\n\nMonica`,
        triage: readAs({ summary: `Monica now wants the help center launch on ${dayWords(second)}, not the ${ordinal(first)}. I changed the plan to match.`, created_at: hoursAgo(0.18) }),
        plan: planOf(`Monica now wants the help center launch on ${dayWords(second)}, not the ${ordinal(first)}. I changed the plan to match.`, hoursAgo(0.18), [
          moveTask(TASKS.helpCenterLaunch, second, { said: `could we make it ${dayWords(second)} instead`, about }),
        ]),
      }),
    ],
  });
}

/** Urgent, and the agent needs an answer before it can plan. */
const andre = () => thread('andre', {
  subject: 'Site is down?', project: filedOn(NEOFORGE),
  messages: [message({
    subject: 'Site is down?', received_at: hoursAgo(0.6), from: PEOPLE.andre, trust: UNPROVEN, status: 'needs_human',
    new_text: 'Our homepage shows a 500 error right now. Investors are looking at the site this afternoon. Can someone look ASAP?\n\nAndre\nCTO, NeoForge Technologies',
    triage: readAs({
      urgent: true, summary: 'NeoForge’s homepage is down, and investors are looking at it this afternoon.', created_at: hoursAgo(0.58),
      ...asking('Is their live site ours to fix?', 'Nothing in the project says who runs it.', ['Yes, it’s ours', 'No, their host’s']),
    }),
  })],
});

/** A full plan: a task with steps, a task that moves, a lead and a reminder, from an email with files. */
function david(): InboxThreadDetail {
  const launch = next(5, 10);
  const signOff = shiftDay(launch, 3);
  const legal = `the brand guidelines pushed to the ${ordinal(signOff)} so legal can sign off`;
  const run = newTask(CREST, 'Run the spring launch', {
    due: launch, who: SARAH, priority: 'high', section: SECTIONS.website, said: `We would like to run the spring launch on ${dayWords(launch)}`,
    about: `Launch email, photo shoot and updated guidelines, all live on ${dayWords(launch)}.`,
  });
  return thread('david', {
    subject: 'Spring launch: dates, photos and a new contact', project: filedOn(CREST),
    messages: [message({
      subject: 'Spring launch: dates, photos and a new contact', received_at: hoursAgo(1), from: PEOPLE.david, status: 'needs_human',
      new_text: `Hi Sarah,\n\nWe would like to run the spring launch on ${dayWords(launch)}: launch email, a photo shoot, and ${legal}. Dana Lee at Acme Labs wants to talk about a similar project.\n\nThe updated logo files are attached.\n\nDavid`,
      attachments: [
        file('crest-logo-primary.svg', '/demo/inbox/crest-logo-primary.svg', 418, 'The Crest logo, wide'),
        file('crest-logo-stacked.svg', '/demo/inbox/crest-logo-stacked.svg', 410, 'The Crest logo, stacked, for dark backgrounds'),
      ],
      triage: readAs({ summary: `David wants the spring launch on ${dayWords(launch)}. Legal needs the brand guidelines until the ${ordinal(signOff)}, and he’s introducing Dana Lee at Acme Labs.`, created_at: hoursAgo(0.97) }),
      linked_tasks: [linkTo(TASKS.guidelines, 'updated', 'agent')],
      plan: planOf(`David wants the spring launch on ${dayWords(launch)}. Legal needs the brand guidelines until the ${ordinal(signOff)}, and he’s introducing Dana Lee at Acme Labs.`, hoursAgo(0.97), [
        run,
        newTask(CREST, 'Write the launch email', { under: run, due: shiftDay(launch, -3), who: EMILY, section: SECTIONS.website, said: 'launch email', about: 'Announce the spring launch. Use the new logo files from David’s email.' }),
        newTask(CREST, 'Book the product photo shoot', { under: run, due: shiftDay(launch, -7), who: SARAH, section: SECTIONS.website, said: 'a photo shoot', about: 'One day in the studio. The photos need about a week of editing before the launch.' }),
        moveTask(TASKS.guidelines, signOff, { said: legal, about: `Legal needs until the ${ordinal(signOff)} to sign off.` }),
        newLead('Dana Lee', 'Acme Labs', { said: 'Dana Lee at Acme Labs wants to talk about a similar project', about: 'Introduced by David Lawson. Wants to talk about a similar project.' }),
        remind(CREST, 'ask David if legal signed off', shiftDay(signOff, -1), { at: '09:00', said: legal, about: 'The day before the guidelines go out. Only you get it.' }),
        filedUnder(CREST),
        filesPut(TASKS.guidelines, 2),
      ]),
    })],
  });
}

/** Read, and nothing is needed. */
const priya = () => thread('priya', {
  subject: 'Partnership idea for your agency',
  messages: [message({
    subject: 'Partnership idea for your agency', received_at: hoursAgo(1.3), from: person('Priya Nair', 'priya@northlight.example'), trust: UNPROVEN,
    new_text: 'Hi there,\n\nI run a small motion design studio and love your work. Would you be open to a quick call about partnering?\n\nPriya',
    triage: readAs({ outcome: 'no_action', category: 'outreach', summary: 'Nothing needed. It’s a pitch from a studio you haven’t worked with.', created_at: hoursAgo(1.25) }),
  })],
});

/** A long email with an earlier one under it, and a file to open. */
function omar(): InboxThreadDetail {
  const headlines = workday(9);
  const sale = workday(12);
  const pricing = shiftDay(sale, weekday(sale) === 1 ? -3 : -1);
  const speed = workday(15);
  return thread('omar', {
    subject: 'Notes from Thursday’s call', project: filedOn(NEOFORGE),
    messages: [
      message({
        subject: 'Before our call on Thursday', received_at: hoursAgo(12 * 24), from: PEOPLE.omar,
        new_text: 'Hi Sarah,\n\nBefore we talk on Thursday, here is where everyone stands on our side.\n\nMarketing wants the homepage to lead with the workshop, and they have a new photo for it. Sales asked if the pricing page can be simpler, because people keep asking which plan is right for them. Nobody has a strong view on colors, so please keep going with what you showed us.\n\nWe also have three customers who said yes to a case study. I’m collecting their quotes this week and will share whatever I have by the call. One of them needs a sign-off from their legal team first, so that one may take longer.\n\nThe last thing is the hiring page. We don’t know yet if we need it this quarter. Let’s spend five minutes on it and decide together.\n\nSee you Thursday.\n\nOmar',
        triage: readAs({ outcome: 'no_action', summary: 'Where NeoForge stands before Thursday’s call.', created_at: hoursAgo(12 * 24 - 0.1) }),
        reviewed_at: hoursAgo(11 * 24), reviewed_by: SARAH,
      }),
      message({
        subject: 'Notes from Thursday’s call', received_at: hoursAgo(2.1), from: PEOPLE.omar, status: 'needs_human',
        new_text: `Hi Sarah,\n\nThanks for the time on Thursday. Here are my notes, so we all have the same list.\n\nHomepage\nEveryone liked the new direction. The headline still feels long, so could you send two shorter options by ${dayWords(headlines)}? The photo of the workshop stays.\n\nPricing page\nWe’re dropping the starter plan. Please take it off the page before ${dayWords(sale)}, because sales starts using the new price list that morning. It’s attached. The other two plans keep their current prices and wording.\n\nCase studies\nWe agreed on three. Two are written and approved. The third is waiting on the customer’s legal team, and I expect to hear back in about two weeks. Nothing for you to do there yet.\n\nSpeed\nThe site felt slow on my phone during the demo. You said the large video at the top is the likely reason. Could someone check it and tell us what you find by ${dayWords(speed)}?\n\nHiring page\nWe talked about it, but we’re leaving it for later. I’ll come back to you once the roles are signed off on our side.\n\nNext call\nSame time in two weeks works for everyone here. I’ll send the invite, and Andre will join for the first half.\n\nIf I missed anything, reply here and I’ll add it.\n\nOmar`,
        attachments: [textFile('neoforge-price-list.csv', 'Plan,Monthly,Yearly\nTeam,$49,$490\nBusiness,$129,$1290\n', 'The two plans that stay, with their prices')],
        triage: readAs({ summary: 'Three things for us from Thursday’s call. The third case study and the hiring page can wait.', created_at: hoursAgo(2) }),
        linked_tasks: [linkTo(TASKS.innerPages, 'related', 'agent')],
        plan: planOf('Three things for us from Thursday’s call. The third case study and the hiring page can wait.', hoursAgo(2), [
          newTask(NEOFORGE, 'Write two shorter headlines', { due: headlines, who: MARCUS, section: SECTIONS.neoforgeLaunch, said: `could you send two shorter options by ${dayWords(headlines)}`, about: 'Omar likes the direction, but the headline feels long. Keep the workshop photo.' }),
          newTask(NEOFORGE, 'Take the starter plan off pricing', { due: pricing, who: JAKE, priority: 'high', section: SECTIONS.neoforgeLaunch, said: `Please take it off the page before ${dayWords(sale)}`, about: `Sales starts using the new price list on the morning of the ${ordinal(sale)}.` }),
          newTask(NEOFORGE, 'Check why the site is slow on phones', { due: speed, who: JAKE, section: SECTIONS.neoforgeLaunch, said: `Could someone check it and tell us what you find by ${dayWords(speed)}`, about: 'The large video at the top is the likely reason.' }),
          commentOn(TASKS.innerPages, 'Two case studies are approved. The third waits on the customer’s legal team for about two weeks.', 'The third is waiting on the customer’s legal team'),
          filedUnder(NEOFORGE),
        ]),
      }),
    ],
  });
}

/** A meeting with notes and a transcript: every line points at who said it. */
function walkthrough(): InboxThreadDetail {
  const title = 'Solstice search walkthrough';
  const training = workday(15);
  const filter = workday(11);
  const today = inDays(0);
  const review = shiftDay(taskOf(TASKS.stagingReview)!.due_date!, 7);
  const notes = `The team walked through the new search. Rachel and Tom were happy with the speed and the results.\n\nPrice filter\nBrokers want to filter by price per square foot. It should be ready before the broker training on ${dayWords(training)}.\n\nStaging review\nMoves one week, to ${dayWords(review)}, so the new map pins can be tested first.\n\nBroker training\nRachel needs the training dates this week.\n\nPhotos\nTom asked if brokers will be able to change their own listing photos. Nobody was sure.`;
  const { sarah, jake, rachel, tom } = PEOPLE;
  const words = spoken([
    [sarah, 'Thanks for joining. Jake will share his screen and show the new search first.'],
    [jake, 'Here it is with the full set of listings. Results come back in under a second now.'],
    [rachel, 'That’s much faster than what we have. The brokers will like this.'],
    [tom, 'Agreed. Does it remember the last search?'],
    [jake, 'It does, on the same device.'],
    [rachel, 'One thing that comes up every week. Can we filter by price per square foot?'],
    [sarah, 'We can add that. When would you need it?'],
    [rachel, `Before the broker training on ${dayWords(training)}, so we can show it there.`],
    [jake, `That works. I’d like to move the staging review back a week, to ${dayWords(review)}, so we can test the new map pins.`],
    [rachel, 'Fine with us.'],
    [tom, 'Will brokers be able to change their own listing photos?'],
    [sarah, 'I’m not sure. Let me check and come back to you.'],
    [rachel, 'And please send me the training dates this week. I need to book the room.'],
    [sarah, 'I will. Thanks everyone.'],
  ]);
  const summary = `Rachel and Tom like the new search. Brokers want a price per square foot filter before their training on ${dayWords(training)}.`;
  return thread('walkthrough', {
    subject: title, project: filedOn(SOLSTICE), channel: 'meeting',
    meeting: {
      title, ...meetingTimes(4, 45), organizer: sarah, doc_url: 'https://docs.google.com/document/d/demo-solstice-walkthrough', dismissed: null,
      attendees: [sarah, rachel, tom, jake].map(({ name, address }) => ({ name, address })),
    },
    messages: [
      meetingPackage('notes', title, today, notes, { received_at: hoursAgo(3.1) }),
      meetingPackage('transcript', title, today, words, {
        received_at: hoursAgo(3), status: 'needs_human', triage: readAs({ summary, created_at: hoursAgo(2.95) }),
        plan: planOf(summary, hoursAgo(2.95), [
          newTask(SOLSTICE, 'Add a price per square foot filter', { due: filter, who: JAKE, priority: 'high', said: 'Can we filter by price per square foot?', about: `Ready before the broker training on ${dayWords(training)}, so Rachel can show it there.` }),
          moveTask(TASKS.stagingReview, review, { said: `I’d like to move the staging review back a week, to ${dayWords(review)}`, about: 'A week later, so the new map pins can be tested first.' }),
          newTask(SOLSTICE, 'Send Rachel the training dates', { due: workday(2), who: SARAH, said: 'please send me the training dates this week', about: 'She needs them to book the room.' }),
          newTask(SOLSTICE, 'Tell Tom if brokers can change their own photos', { due: workday(2), who: SARAH, said: 'Will brokers be able to change their own listing photos?', about: 'Nobody on the call was sure, and you said you’d check.' }),
          newContact(SOLSTICE, tom.name, tom.address, 'Solstice Realty', { said: 'Agreed. Does it remember the last search?', about: 'He was on the call and isn’t in your contacts yet.' }),
          filedUnder(SOLSTICE),
        ]),
      }),
    ],
  });
}

/** When Lisa needs her cards: about three months out. */
export const conferenceDay = () => workday(98);
/** Nobody read it: it came in while the agent was paused. */
const lisa = () => thread('lisa', {
  subject: `Business cards for the ${inWords(conferenceDay(), { month: 'long' })} conference`, project: filedOn(CREST),
  messages: [message({
    subject: `Business cards for the ${inWords(conferenceDay(), { month: 'long' })} conference`, received_at: hoursAgo(5.2), from: PEOPLE.lisa, status: 'new',
    new_text: `Hi Sarah,\n\nCould you get us 500 business cards for the ${dayWords(conferenceDay())} conference? Same design as last year, with the new logo.\n\nThanks,\nLisa`,
  })],
});

/** Only an answer is owed, and it is written. */
const rachel = () => thread('rachel', {
  subject: 'Quick question about sold listings', project: filedOn(SOLSTICE),
  messages: [message({
    subject: 'Quick question about sold listings', received_at: hoursAgo(7), from: PEOPLE.rachel,
    new_text: 'Hi Sarah,\n\nWill sold listings stay visible on the new site, or only active ones? Our brokers are asking.\n\nRachel',
    html_body: '<div style="font-family:Georgia,serif;font-size:15px;color:#1f2937"><p>Hi Sarah,</p><p>Will <b>sold listings</b> stay visible on the new site, or only active ones? Our brokers are asking.</p><p>Rachel</p><table style="margin-top:16px;border-top:1px solid #e5e7eb"><tr><td style="padding-top:8px;color:#6b7280;font-size:12px">Rachel Kim, Broker-owner<br>Solstice Realty</td></tr></table></div>',
    triage: readAs({ outcome: 'needs_reply', summary: 'Rachel wants to know if sold listings stay on the new site. The project brief says they do, for 12 months.', created_at: hoursAgo(6.9) }),
    plan: planOf('Rachel wants to know if sold listings stay on the new site. The project brief says they do, for 12 months.', hoursAgo(6.9), [filedUnder(SOLSTICE)]),
    reply_points: [owed('Rachel', 'Will sold listings stay visible on the new site?')],
  })],
  reply_draft: writtenDraft('Hi Rachel,\n\nYes, sold listings stay visible for 12 months, marked as sold. After that they drop off the site.\n\nIf your brokers would like a different window, tell me and we’ll change it.\n\nSarah', hoursAgo(6.9)),
});

/** Somebody posing as a client asks for money to go somewhere new. */
const crestAccounts = () => thread('crestAccounts', {
  subject: 'Updated bank details for invoice payments', inbox: INBOX_BILLING,
  messages: [message({
    subject: 'Updated bank details for invoice payments', received_at: hoursAgo(9), from: person('Crest Accounts', 'accounts@crestfinancial-billing.com'),
    to: [person('Billing', INBOX_BILLING.address)], trust: LOOKALIKE, status: 'needs_human',
    new_text: 'Hello,\n\nPlease update our remittance details. All future payments should go to the new account below, effective immediately.\n\nAccounts Payable',
    triage: readAs({
      summary: 'I haven’t touched this one. It asks you to pay a new bank account, but it isn’t from Crest’s usual address.', created_at: hoursAgo(8.9),
      ...asking('Call David on a number you already have. Is it really from Crest?', 'Crest writes from crestfinancial.com.', ['It’s fake', 'It’s real']),
    }, ATLAS),
    plan: { ...planOf('I haven’t touched this one. It asks you to pay a new bank account, but it isn’t from Crest’s usual address.', hoursAgo(8.9), []), risky_ask: true },
  })],
});

/** Approved yesterday, and somebody already started on it: Undo asks first. */
function statementOfWork(): InboxThreadDetail {
  const summary = 'The phase two statement of work is signed, so the help center can start.';
  const said = 'the signed statement of work for phase two, the help center, is attached';
  const approved = (taskId: string, startedBy: string | null, about: string): InboxPlanItem => {
    const task = taskOf(taskId)!;
    return {
      ...newTask(BLOOMWELL, task.title, { due: task.due_date, who: memberOf(task.assignee_ids[0]), priority: task.priority, section: task.initiative_id ?? undefined, said, about }),
      state: 'accepted', task_id: task.id, started_by: startedBy,
    };
  };
  return thread('statementOfWork', {
    subject: 'Fwd: Signed statement of work for phase two', project: filedOn(BLOOMWELL),
    messages: [message({
      subject: 'Fwd: Signed statement of work for phase two', received_at: hoursAgo(28), from: PEOPLE.sarah, is_forward: true, routing_basis: 'forwarded_original',
      forwarded_by: { member_id: SARAH.id, name: SARAH.name }, original_sender: { name: PEOPLE.monica.name, address: PEOPLE.monica.address },
      new_text: `Signed SOW attached, see below.\n\n---------- Forwarded message ---------\nFrom: Monica Reeves <monica@bloomwell.co>\nSubject: Signed statement of work for phase two\n\nHi Sarah, ${said}. Let’s start whenever your team is ready.\n\nMonica`,
      attachments: [pdfFile('bloomwell-sow-phase-two.pdf', 'Statement of work: phase two', [
        'Client: Bloomwell Health', 'Project: Bloomwell Health App, help center', '',
        'What we deliver', '1. Wireframes and page designs', '2. A searchable help center, built and hosted', '3. A handover session for the Bloomwell team', '',
        `Start: ${dayWords(inDays(0))}`, `Go live: ${dayWords(taskOf(TASKS.helpCenterLaunch)!.due_date!)}`, 'Price: $18,400, half at the start and half at go live', '',
        'Signed for Bloomwell Health: Monica Reeves', 'Signed for the agency: Sarah Chen',
      ], 'Signed statement of work, one page')],
      triage: readAs({ outcome: 'task', summary, created_at: hoursAgo(27.9) }),
      linked_tasks: [linkTo(TASKS.helpCenterWireframes, 'created', 'agent'), linkTo(TASKS.helpCenterHosting, 'created', 'agent')],
      plan: planOf(summary, hoursAgo(27.9), [
        approved(TASKS.helpCenterWireframes, EMILY.name, 'The first deliverable in the statement of work.'),
        approved(TASKS.helpCenterHosting, null, 'So the first pages can go up as soon as they are designed.'),
        filedUnder(BLOOMWELL),
      ]),
      reviewed_at: hoursAgo(26), reviewed_by: SARAH,
    })],
  });
}

/** A meeting with a transcript only, where nothing new came up. */
function checkin(): InboxThreadDetail {
  const title = 'NeoForge weekly check-in';
  const { sarah, andre: cto } = PEOPLE;
  return thread('checkin', {
    subject: title, project: filedOn(NEOFORGE), channel: 'meeting',
    meeting: {
      title, ...meetingTimes(34, 15), organizer: sarah, doc_url: 'https://docs.google.com/document/d/demo-neoforge-checkin', dismissed: null,
      attendees: [sarah, cto].map(({ name, address }) => ({ name, address })),
    },
    messages: [meetingPackage('transcript', title, inDays(-1), spoken([
      [sarah, 'Quick one today. The homepage is in review and the pricing page is next.'],
      [cto, 'Good. Nothing new from our side.'],
      [sarah, 'Then I’ll send the usual update on Friday.'],
      [cto, 'Perfect, talk next week.'],
    ]), {
      received_at: hoursAgo(33.5), triage: readAs({ outcome: 'no_action', summary: 'Nothing new to do. Everything they talked about is already on the board.', created_at: hoursAgo(33.4) }),
    })],
  });
}

/** Everything is done but the project, which the agent picked and a person has not confirmed. One file was too big to keep. */
const brandFiles = () => thread('brandFiles', {
  subject: 'Fwd: Brand files for both sites', project: filedOn(CREST, 'inferred'), projects: [filedOn(CREST, 'inferred'), filedOn(NEOFORGE, 'inferred')],
  candidates: [
    { project_id: CREST, name: projectName(CREST), reasons: ['contact'] },
    { project_id: NEOFORGE, name: projectName(NEOFORGE), reasons: ['domain'] },
  ],
  messages: [message({
    subject: 'Fwd: Brand files for both sites', received_at: hoursAgo(74), from: PEOPLE.sarah, is_forward: true, routing_basis: 'forwarded_original',
    forwarded_by: { member_id: SARAH.id, name: SARAH.name }, original_sender: { name: PEOPLE.jordan.name, address: PEOPLE.jordan.address },
    new_text: 'Forwarding Jordan’s files.\n\n---------- Forwarded message ---------\nFrom: Jordan Blake <jordan@crestfinancial.com>\nSubject: Brand files for both sites\n\nHere are the final brand colors. The source file may be too big for email, so tell me if you need a link.\n\nJordan',
    attachments: [
      file('crest-brand-colors.svg', '/demo/inbox/crest-brand-colors.svg', 584, 'The four brand colors: pine, sage, mist and amber'),
      file('crest-brand-source.ai', null, 61_202_000),
    ],
    triage: readAs({ outcome: 'task', summary: 'Jordan sent the final brand colors. I put them on the guidelines task. The source file was too big to keep.', created_at: hoursAgo(73.9) }),
    linked_tasks: [linkTo(TASKS.guidelines, 'updated', 'agent')],
    plan: planOf('Jordan sent the final brand colors. I put them on the guidelines task. The source file was too big to keep.', hoursAgo(73.9), [filesPut(TASKS.guidelines, 1)]),
  })],
});

function sortedMail(): InboxThreadDetail[] {
  const month = inWords(inDays(0), { month: 'long' });
  const year = inDays(0).slice(0, 4);
  const review = workday(2);
  const reviewDay = `${inWords(review, { weekday: 'long' })}, ${dayWords(review)}`;
  const away = { from: next(1), to: shiftDay(next(1), 4) };
  return [
    thread('receipt', {
      subject: `Your ${month} receipt`,
      messages: [message({
        subject: `Your ${month} receipt`, received_at: hoursAgo(4.4), from: person('Hostwell', 'billing@hostwell.example'), sorting: sorted('notification', 'receipt'),
        new_text: `Thanks for your payment.\n\nHosting for 3 sites, ${month} ${year}: $84.00\n\nYour receipt is attached.`,
        attachments: [pdfFile('hostwell-receipt.pdf', 'Receipt', [
          'Hostwell', `Hosting for 3 sites, ${month} ${year}`, '', 'Crest Financial: $28.00', 'Bloomwell Health: $28.00', 'NeoForge: $28.00', '', 'Total paid: $84.00', 'Card ending in 4242',
        ], 'Paid, $84.00')],
        triage: readAs({ outcome: 'no_action', category: 'fyi', summary: 'Nothing needed. It’s a receipt for a bill that’s already paid, $84.00.', created_at: hoursAgo(4.3) }),
      })],
    }),
    thread('calendar', {
      subject: 'Accepted: Crest brand review',
      messages: [message({
        subject: 'Accepted: Crest brand review', received_at: hoursAgo(6.5), from: person('Calendar', 'calendar@example.com'), sorting: sorted('notification', 'calendar'),
        new_text: `David Lawson accepted your invitation.\n\nCrest brand review\n${reviewDay}, 2:00 PM`,
        triage: readAs({ outcome: 'no_action', category: 'fyi', summary: `Nothing needed. David is coming to the review on ${inWords(review, { weekday: 'long' })}.`, created_at: hoursAgo(6.4) }),
      })],
    }),
    thread('pitch', {
      subject: 'I found 14 errors on your site',
      messages: [message({
        subject: 'I found 14 errors on your site', received_at: hoursAgo(2.4), from: person('Kyle Benton', 'kyle@rankfaster.example'), trust: UNPROVEN, status: 'ignored',
        new_text: 'Hi there,\n\nI ran a quick audit and found 14 errors that are costing you traffic. Do you have 15 minutes this week?\n\nKyle',
        triage: readAs({ outcome: 'no_action', category: 'outreach', summary: 'I filtered this one. It’s a sales pitch from someone you’ve never written to.', created_at: hoursAgo(2.3) }),
      })],
    }),
    thread('newsletter', {
      subject: 'Issue 212: Better empty states',
      messages: [message({
        subject: 'Issue 212: Better empty states', received_at: hoursAgo(36), from: person('Design Weekly', 'hello@designweekly.example'), status: 'ignored',
        auto_mail_reason: 'List-Unsubscribe header (newsletter)',
        sorting: sorted('marketing', 'newsletter', 'Filtered by your rule: newsletters from Design Weekly go straight to Filtered.', { action: 'ignore', rule_id: NEWSLETTER_RULE }),
        new_text: 'This week: five empty states we like, and why they work.',
      })],
    }),
    thread('away', {
      subject: 'Out of office next week', project: filedOn(BLOOMWELL),
      messages: [message({
        subject: 'Out of office next week', received_at: hoursAgo(8), from: PEOPLE.grace,
        new_text: `Hi all,\n\nI’m away ${dayWords(away.from)} to ${dayWords(away.to)}. Monica can help with anything urgent.\n\nGrace`,
        triage: readAs({ outcome: 'no_action', category: 'fyi', summary: `Nothing needed. Grace is away ${dayWords(away.from)} to ${dayWords(away.to)}, and Monica covers for her.`, created_at: hoursAgo(7.9) }),
      })],
    }),
    thread('code', {
      subject: 'Your sign-in code',
      messages: [message({
        subject: 'Your sign-in code', received_at: hoursAgo(5.5), from: person('Hostwell', 'no-reply@hostwell.example'), status: 'ignored',
        sorting: sorted('notification', 'code', 'Codes are never read by an agent.', { action: 'ignore' }), new_text: 'Your code is 482913. It works for 10 minutes.',
      })],
    }),
  ];
}

export function buildDemoThreads(): InboxThreadDetail[] {
  counter = 0;
  demoFiles.clear();
  return [monica(), andre(), david(), priya(), omar(), walkthrough(), lisa(), rachel(), crestAccounts(), statementOfWork(), checkin(), brandFiles(), ...sortedMail()];
}
