/**
 * The triage policy as a table: for each case from the triage catalog (who
 * is speaking, how the message arrived, what the item is), the decision the
 * app must make with the inbox's Apply automatically on; then the same cases
 * with it off (the default), where everything allowed is a suggestion, and
 * the cases that always wait whatever the setting.
 *
 * Run: npx tsx --tsconfig tsconfig.mcp-test.json scripts/verify-triage-policy.ts
 */
import { ASK_FIRST_REASON, decideItem, type PolicyItem, type PolicyMessage, type PolicyOutcome } from '../src/lib/communications/triage-policy';
import { outreachPlacement, type OutreachFacts } from '../src/lib/communications/outreach';
import { meetingFacts } from '../src/lib/communications/speaker';

let passed = 0;
const failures: string[] = [];

// Apply automatically on: the rules decide. Each case below also runs with it off further down.
const client: PolicyMessage = { speaker: 'client', trust: 'trusted', delivery: 'direct', addressedToAgent: true, suspicious: false, autoApply: true };
const gemini: PolicyMessage = { speaker: 'machine', trust: 'trusted', delivery: 'direct', addressedToAgent: false, suspicious: false, mailedMeetingNotes: true, autoApply: true };
const item = (fields: Partial<PolicyItem> = {}): PolicyItem => ({
  type: 'create_task', intent: 'new_work', addressee: 'owner', confidence: 'sure',
  hasProject: true, projectSource: 'mapped', projectStatus: 'active', ...fields,
});

const cases: [string, PolicyMessage, PolicyItem, PolicyOutcome][] = [
  // The everyday path.
  ['a mapped client asks for work: the task applies', client, item(), 'apply'],
  ['a comment on a tracked task applies', client, item({ type: 'comment', intent: 'change' }), 'apply'],
  ['a reply owed applies', client, item({ type: 'reply_owed', intent: 'reply_owed' }), 'apply'],
  ['a filing question applies', client, item({ type: 'ask', intent: 'new_work', projectSource: null }), 'apply'],
  ['the agent is unsure: applied, with Undo', client, item({ confidence: 'unsure' }), 'apply'],
  ['work aimed at a teammate: applied, with Undo', client, item({ addressee: 'teammate' }), 'apply'],
  ['a cc on its own changes nothing', { ...client, delivery: 'cc' }, item(), 'apply'],
  ['a group thread on its own changes nothing', { ...client, delivery: 'group' }, item(), 'apply'],
  ['noise produces nothing', client, item({ intent: 'noise' }), 'reject'],

  // Scope and projects.
  ['a project outside the message\'s scope is proposed, never refused', client, item({ projectSource: null }), 'propose'],
  ['a finished project takes no new task', client, item({ projectStatus: 'completed' }), 'reject'],
  ['an archived project takes no new task', client, item({ projectStatus: 'archived' }), 'reject'],
  ['a reply owed on an out-of-scope project still applies', client, item({ type: 'reply_owed', intent: 'reply_owed', projectSource: null }), 'apply'],

  // Trust.
  ['an untrusted sender only proposes', { ...client, trust: 'untrusted' }, item(), 'propose'],
  ['a suspicious message only proposes', { ...client, suspicious: true }, item(), 'propose'],
  ['an unknown sender\'s money matter waits for Morgan', { ...client, trust: 'unknown' }, item({ type: 'add_reminder', intent: 'money' }), 'propose'],
  // Unverified is no sign of a fake (owner decision 2026-12-04): internal, undoable work applies; the rest waits.
  ['an unverified sender\'s plain task applies with Apply automatically', { ...client, trust: 'unknown' }, item(), 'apply'],
  ['an unverified standing (an untrusted check, no warning) applies a task too', { ...client, trust: 'untrusted', standing: 'unverified' }, item(), 'apply'],
  ['an unverified sender\'s attachment waits', { ...client, trust: 'unknown' }, item({ type: 'attach_file' }), 'propose'],
  ['an unverified sender\'s task change waits', { ...client, trust: 'unknown' }, item({ type: 'update_task', changes: ['due_date'] }), 'propose'],
  ['an unverified sender\'s money item waits', { ...client, trust: 'unknown' }, item({ type: 'add_reminder', intent: 'money' }), 'propose'],
  ['a suspicious sender\'s plain request waits, even with Apply automatically', { ...client, trust: 'untrusted', standing: 'suspicious' }, item(), 'propose'],
  ['a suspicious sender waits even with a passing check (a look-alike domain signs its own mail)', { ...client, trust: 'trusted', standing: 'suspicious' }, item(), 'propose'],
  ['a known sender (mapped contact with history) follows the rules', { ...client, trust: 'untrusted', standing: 'known' }, item(), 'apply'],
  // Words inside inbound mail never authorize deletion by themselves, whoever sends them.
  ['a client asking to undo through a reply owed still reaches a person', client, item({ type: 'reply_owed', intent: 'reply_owed' }), 'apply'],
  ['account-risk machine mail suggests its reminder, never sets it', { ...client, speaker: 'machine', trust: 'unknown', delivery: 'broadcast' },
    item({ type: 'add_reminder', intent: 'account_risk', hasProject: false, projectSource: null }), 'propose'],
  ['a verified account-risk alert still waits for a person', { ...client, speaker: 'machine', delivery: 'broadcast' },
    item({ type: 'add_reminder', intent: 'account_risk', hasProject: false, projectSource: null }), 'propose'],
  ['a trusted client\'s invoice reminder still waits for a person', client, item({ type: 'add_reminder', intent: 'money' }), 'propose'],

  // Delivery.
  ['a blind copy creates nothing', { ...client, delivery: 'bcc' }, item(), 'reject'],
  ['a blind copy is still filed', { ...client, delivery: 'bcc' }, item({ type: 'file_project', intent: 'context' }), 'apply'],
  ['bulk mail creates no task', { ...client, delivery: 'broadcast' }, item(), 'reject'],
  ['bulk mail can add a fact (proposed)', { ...client, delivery: 'broadcast' }, item({ type: 'add_context', intent: 'context' }), 'propose'],

  // Speakers.
  ['a stranger reaches no client work', { ...client, speaker: 'stranger' }, item({ projectSource: null }), 'propose'],
  ['a stranger may be proposed as a mapping', { ...client, speaker: 'stranger' }, item({ type: 'propose_mapping', intent: 'context', projectSource: null }), 'propose'],
  ['a prospect\'s task is proposed', { ...client, speaker: 'prospect' }, item({ projectSource: null }), 'propose'],
  ['a prospect\'s lead interaction waits, even with Apply automatically', { ...client, speaker: 'prospect' },
    item({ type: 'log_interaction', intent: 'new_business', hasProject: false, projectSource: null }), 'propose'],
  ['a stranger\'s reply owed still reaches a person', { ...client, speaker: 'stranger' }, item({ type: 'reply_owed', intent: 'reply_owed', projectSource: null }), 'apply'],
  ['a new lead is proposed', client, item({ type: 'create_lead', intent: 'new_business', hasProject: false, projectSource: null }), 'propose'],
  ['a context entry is proposed', client, item({ type: 'add_context', intent: 'context' }), 'propose'],

  // Morgan.
  ['Morgan asks Planner for a task: applied', { ...client, speaker: 'owner' }, item({ intent: 'owner_instruction', projectSource: null }), 'apply'],
  ['Morgan asks Planner for a lead: applied', { ...client, speaker: 'owner' }, item({ type: 'create_lead', intent: 'owner_instruction', hasProject: false, projectSource: null }), 'apply'],
  ['Morgan mutes a conversation', { ...client, speaker: 'owner' }, item({ type: 'mute_conversation', intent: 'owner_instruction', hasProject: false }), 'apply'],
  ['Morgan undoes an item', { ...client, speaker: 'owner' }, item({ type: 'revert_item', intent: 'owner_instruction', hasProject: false }), 'apply'],
  ['Morgan\'s copied promise sets a due date', { ...client, speaker: 'owner', addressedToAgent: false },
    item({ type: 'update_task', intent: 'commitment', changes: ['due_date'] }), 'apply'],
  ['Morgan\'s copied mail to a client makes no task from his brainstorm', { ...client, speaker: 'owner', addressedToAgent: false }, item(), 'reject'],
  ['Morgan\'s forward with no note is context only', { ...client, speaker: 'owner', ownerForwardWithoutNote: true }, item({ type: 'add_reminder', intent: 'commitment' }), 'reject'],
  ['a meeting suggests new work, even his own commitment', { ...client, speaker: 'owner', addressedToAgent: false, delivery: null, meeting: true }, item({ type: 'create_task', intent: 'commitment' }), 'propose'],
  ['a meeting suggests reminders', { ...client, speaker: 'owner', addressedToAgent: false, delivery: null, meeting: true }, item({ type: 'add_reminder', intent: 'waiting_on' }), 'propose'],
  ['a meeting suggests comments on existing tasks', { ...client, speaker: 'owner', addressedToAgent: false, delivery: null, meeting: true }, item({ type: 'comment', intent: 'change' }), 'propose'],
  ['a meeting links the tasks it discussed at once', { ...client, speaker: 'owner', addressedToAgent: false, delivery: null, meeting: true }, item({ type: 'link_task', intent: 'context' }), 'apply'],
  ['a meeting is filed on its project at once', { ...client, speaker: 'owner', addressedToAgent: false, delivery: null, meeting: true }, item({ type: 'file_project', intent: 'context' }), 'apply'],
  ['a teammate\'s meeting suggests too', { ...client, speaker: 'teammate', addressedToAgent: false, delivery: null, meeting: true }, item({ type: 'create_task', intent: 'new_work' }), 'propose'],
  ['a meeting never undoes earlier work', { ...client, speaker: 'owner', addressedToAgent: false, delivery: null, meeting: true }, item({ type: 'revert_item', intent: 'change' }), 'reject'],
  ['Morgan\'s forward with no note may add context', { ...client, speaker: 'owner', ownerForwardWithoutNote: true }, item({ type: 'add_context', intent: 'context' }), 'apply'],
  ['Morgan asks for a task on a finished project: proposed', { ...client, speaker: 'owner' }, item({ intent: 'owner_instruction', projectStatus: 'completed' }), 'propose'],

  // Meeting notes mailed in (Gemini notes sorted meeting_notes by their From address) only suggest,
  // after the trust checks, since anyone can fake that address.
  ['meeting notes by email suggest new work', { ...gemini }, item({ type: 'create_task', intent: 'commitment' }), 'propose'],
  ['meeting notes by email suggest reminders', { ...gemini, trust: 'unknown' }, item({ type: 'add_reminder', intent: 'waiting_on', undated: true }), 'propose'],
  ['meeting notes by email are filed at once', gemini, item({ type: 'file_project', intent: 'context' }), 'apply'],
  ['meeting notes by email link the tasks they discussed', gemini, item({ type: 'link_task', intent: 'context' }), 'apply'],
  ['meeting notes by email propose context', gemini, item({ type: 'add_context', intent: 'context' }), 'propose'],
  ['faked meeting notes (untrusted) file nothing', { ...gemini, trust: 'untrusted' }, item({ type: 'file_project', intent: 'context' }), 'propose'],
  ['faked meeting notes (untrusted) link nothing', { ...gemini, trust: 'untrusted' }, item({ type: 'link_task', intent: 'context' }), 'propose'],
  ['faked meeting notes (untrusted) add no context', { ...gemini, trust: 'untrusted' }, item({ type: 'add_context', intent: 'context' }), 'propose'],
  ['suspicious meeting notes file nothing', { ...gemini, suspicious: true }, item({ type: 'file_project', intent: 'context' }), 'propose'],
  ['suspicious meeting notes add no context', { ...gemini, suspicious: true }, item({ type: 'add_context', intent: 'context' }), 'propose'],
  ['Morgan sends the agent notes and asks for tasks: applied', { ...client, speaker: 'owner', mailedMeetingNotes: true },
    item({ type: 'create_task', intent: 'owner_instruction' }), 'apply'],
  ['a meeting package still adds context at once', { ...client, speaker: 'owner', addressedToAgent: false, delivery: null, meeting: true },
    item({ type: 'add_context', intent: 'context' }), 'apply'],

  // A blind copy still shows a reply owed or a question.
  ['a blind copy proposes the reply owed', { ...client, delivery: 'bcc' }, item({ type: 'reply_owed', intent: 'reply_owed' }), 'propose'],
  ['a blind copy proposes a filing question', { ...client, delivery: 'bcc' }, item({ type: 'ask', intent: 'new_work', projectSource: null }), 'propose'],
  ['a blind copy still sets no reminder', { ...client, delivery: 'bcc' }, item({ type: 'add_reminder', intent: 'commitment' }), 'reject'],

  // A reminder with no date is unsure at most.
  ['a dated reminder from a client applies', client, item({ type: 'add_reminder', intent: 'waiting_on', undated: false }), 'apply'],
  ['a dateless reminder from a client applies, with Undo', client, item({ type: 'add_reminder', intent: 'waiting_on', undated: true }), 'apply'],
  ['Morgan asks for a dateless reminder: applied, with Undo', { ...client, speaker: 'owner' }, item({ type: 'add_reminder', intent: 'owner_instruction', undated: true }), 'apply'],
  ['a dateless reminder in a meeting is still proposed', { ...client, speaker: 'owner', addressedToAgent: false, delivery: null, meeting: true },
    item({ type: 'add_reminder', intent: 'waiting_on', undated: true }), 'propose'],
  ['a dateless reminder from an untrusted sender is still proposed', { ...client, trust: 'untrusted' }, item({ type: 'add_reminder', intent: 'waiting_on', undated: true }), 'propose'],
  ['Morgan\'s forward with no note still sets no dateless reminder', { ...client, speaker: 'owner', ownerForwardWithoutNote: true },
    item({ type: 'add_reminder', intent: 'commitment', undated: true }), 'reject'],

  // Undo and mute need the right speaker.
  ['a client cannot undo anything', client, item({ type: 'revert_item', intent: 'change', hasProject: false }), 'reject'],
  ['a client cannot mute', client, item({ type: 'mute_conversation', intent: 'context', hasProject: false }), 'reject'],
  ['a teammate corrects the agent\'s untouched item', { ...client, speaker: 'teammate' }, item({ type: 'revert_item', intent: 'change', targetUntouched: true }), 'apply'],
  ['a teammate\'s revert of worked-on items is proposed', { ...client, speaker: 'teammate' }, item({ type: 'revert_item', intent: 'change', targetUntouched: false }), 'propose'],

  // Field changes.
  ['a due date the agent set moves', client, item({ type: 'update_task', intent: 'change', changes: ['due_date'], changesPersonSet: false }), 'apply'],
  ['a due date a person set waits for them', client, item({ type: 'update_task', intent: 'change', changes: ['due_date'], changesPersonSet: true }), 'propose'],
  ['assignment from a client waits for Morgan', client, item({ type: 'update_task', intent: 'change', changes: ['assignee_ids'] }), 'propose'],
  ['status from a client waits for Morgan', client, item({ type: 'update_task', intent: 'change', changes: ['status'] }), 'propose'],
  ['a teammate puts their own task in review', { ...client, speaker: 'teammate' }, item({ type: 'update_task', intent: 'handoff', changes: ['status'], teammateOwnReview: true }), 'apply'],
  ['an untouched draft takes the new copy', client, item({ type: 'update_task', intent: 'handoff', changes: ['description'], targetUntouched: true }), 'apply'],
  ['a worked-on task keeps its description', client, item({ type: 'update_task', intent: 'handoff', changes: ['description'], targetUntouched: false }), 'reject'],
];

for (const [label, message, planned, expected] of cases) {
  const got = decideItem(message, planned);
  if (got.decision === expected && got.reason.length > 0) passed++;
  else failures.push(`${label}: expected ${expected}, got ${got.decision} (${got.reason})`);
}

// Apply automatically off (the default for every inbox): what the rules allow is a suggestion.
// A question and a reply owed still reach a person as before; nothing proposed or refused changes.
for (const [label, message, planned, whenOn] of cases) {
  const got = decideItem({ ...message, autoApply: false }, planned);
  const notice = planned.type === 'ask' || planned.type === 'reply_owed';
  // The person's own instruction to the agent is the approval: it applies either way.
  const instructed = message.speaker === 'owner' && message.addressedToAgent && !message.ownerForwardWithoutNote && planned.intent === 'owner_instruction';
  const expected: PolicyOutcome = whenOn === 'apply' && !notice && !instructed ? 'propose' : whenOn;
  if (got.decision === expected && got.reason.length > 0) passed++;
  else failures.push(`off, ${label}: expected ${expected}, got ${got.decision} (${got.reason})`);
}
{
  const off = (message: PolicyMessage) => ({ ...message, autoApply: false });
  const offCases: [string, PolicyMessage, PolicyItem, PolicyOutcome, RegExp][] = [
    ['off: a mapped client\'s task is a suggestion', off(client), item(), 'propose', /^A suggestion/],
    ['off: Morgan telling the agent to make a task applies: being told is the approval', off({ ...client, speaker: 'owner' }), item({ intent: 'owner_instruction' }), 'apply', /asked for it/],
    ['off: Morgan\'s instructed reminder with no date applies, saying to check when', off({ ...client, speaker: 'owner' }), item({ type: 'add_reminder', intent: 'owner_instruction', undated: true }), 'apply', /No date/],
    ['off: Morgan\'s instruction about money still waits', off({ ...client, speaker: 'owner' }), item({ type: 'add_reminder', intent: 'money' }), 'propose', /Money/],
    ['off: an instruction from an unverified "Morgan" still waits', off({ ...client, speaker: 'owner', trust: 'unknown' }), item({ intent: 'owner_instruction' }), 'propose', /verified/],
    ['off: a suspicious instruction still waits', off({ ...client, speaker: 'owner', suspicious: true }), item({ intent: 'owner_instruction' }), 'propose', /suspicious/],
    ['off: an instruction on a finished project still waits, as the rules say', off({ ...client, speaker: 'owner' }), item({ intent: 'owner_instruction', projectStatus: 'completed' }), 'propose', /finished/],
    ['off: Morgan\'s mail copied to the agent (not to it) is not an instruction', off({ ...client, speaker: 'owner', addressedToAgent: false }),
      item({ type: 'update_task', intent: 'commitment', changes: ['due_date'] }), 'propose', /^A suggestion/],
    ['off: a client claiming owner_instruction is not one', off(client), item({ intent: 'owner_instruction' }), 'propose', /^A suggestion/],
    // A personal inbox's person (Sam, a Member) instructs their own agent, but within their own reach and scope.
    ['off: Sam\'s instruction from their personal inbox applies', off({ ...client, speaker: 'owner', inboxPerson: true }), item({ intent: 'owner_instruction', speakerReach: true }), 'apply', /asked for it/],
    ['off: Sam\'s instruction on a project Sam cannot open waits', off({ ...client, speaker: 'owner', inboxPerson: true }), item({ intent: 'owner_instruction', speakerReach: false }), 'propose', /cannot open/],
    ['off: Sam\'s instruction outside the message\'s scope waits', off({ ...client, speaker: 'owner', inboxPerson: true }), item({ intent: 'owner_instruction', projectSource: null, speakerReach: true }), 'propose', /not tied/],
    ['off: the Owner\'s instruction outside the scope still applies', off({ ...client, speaker: 'owner' }), item({ intent: 'owner_instruction', projectSource: null }), 'apply', /asked for it/],
    ['off: Sam changing a field another person set waits', off({ ...client, speaker: 'owner', inboxPerson: true }),
      item({ type: 'update_task', intent: 'owner_instruction', changes: ['due_date'], changesPersonSet: true, speakerReach: true }), 'propose', /person set/],
    ['off: Sam\'s copied promise on a project Sam cannot open waits', off({ ...client, speaker: 'owner', inboxPerson: true, addressedToAgent: false }),
      item({ type: 'add_reminder', intent: 'commitment', speakerReach: false }), 'propose', /cannot open/],
    ['off: a meeting\'s link to a task it discussed is a suggestion', off({ ...client, speaker: 'owner', addressedToAgent: false, delivery: null, meeting: true }),
      item({ type: 'link_task', intent: 'context' }), 'propose', /^A suggestion/],
    ['off: a meeting\'s new task is a suggestion, as before', off({ ...client, speaker: 'teammate', addressedToAgent: false, delivery: null, meeting: true }),
      item(), 'propose', /meeting suggests/],
    ['off: the reason for a money item says why it waits', off(client), item({ type: 'add_reminder', intent: 'money' }), 'propose', /Money/],
    ['off: a filing question still applies (it waits on its answer)', off(client), item({ type: 'ask', intent: 'new_work', projectSource: null }), 'apply', /./],
    ['off: noise is still refused', off(client), item({ intent: 'noise' }), 'reject', /Noise/],
    ['left out, the setting is off', { ...client, autoApply: undefined }, item(), 'propose', /^A suggestion/],
    // A suggestion keeps what to check: the card hides only the plain "a suggestion" reasons.
    ['off: an unsure task waits and keeps why to check it', off(client), item({ confidence: 'unsure' }), 'propose', /^The agent is not sure/],
    ['off: a task aimed at a teammate waits and says so', off(client), item({ addressee: 'teammate' }), 'propose', /aimed at someone other than you/],
    ['off: a reminder with no date waits and says to check when', off(client), item({ type: 'add_reminder', intent: 'waiting_on', undated: true }), 'propose', /^No date/],
    ['a meeting\'s unsure task keeps why to check it', off({ ...client, speaker: 'owner', addressedToAgent: false, delivery: null, meeting: true }),
      item({ confidence: 'unsure' }), 'propose', /^The agent is not sure/],
    ['a meeting\'s reminder with no date says to check when', off({ ...client, speaker: 'owner', addressedToAgent: false, delivery: null, meeting: true }),
      item({ type: 'add_reminder', intent: 'waiting_on', undated: true }), 'propose', /^No date/],
    ['meeting notes by email: an unsure task keeps why to check it', gemini, item({ confidence: 'unsure' }), 'propose', /^The agent is not sure/],
    ['a meeting\'s plain task keeps the plain reason the card hides', off({ ...client, speaker: 'owner', addressedToAgent: false, delivery: null, meeting: true }),
      item(), 'propose', /meeting suggests/],
    ['on: an applied item says it can be undone', client, item(), 'apply', /undo/],
    ['on: an unsure item applies and keeps why to check it', client, item({ confidence: 'unsure' }), 'apply', /not sure/],
  ];
  for (const [label, message, planned, expected, reason] of offCases) {
    const got = decideItem(message, planned);
    if (got.decision === expected && reason.test(got.reason)) passed++;
    else failures.push(`${label}: expected ${expected} (${reason}), got ${got.decision} (${got.reason})`);
  }
  // Whatever the setting, no outcome is the older apply_unsure.
  const outcomes = cases.flatMap(([, message, planned]) => [decideItem(message, planned), decideItem({ ...message, autoApply: false }, planned)]);
  if (outcomes.every((got) => (got.decision as string) !== 'apply_unsure')) passed++;
  else failures.push('no case decides apply_unsure any more');
  if (decideItem(off(client), item()).reason === ASK_FIRST_REASON) passed++;
  else failures.push('the plain suggestion reason is ASK_FIRST_REASON, which the thread leaves out');
}

// Which messages are a meeting, and which are meeting notes mailed in.
const meetingCases: [string, { channel: string; kind: string | null }, { meeting: boolean; mailedMeetingNotes: boolean }][] = [
  ['a meeting package is a meeting', { channel: 'meeting', kind: null }, { meeting: true, mailedMeetingNotes: false }],
  ['Gemini notes mailed in are mailed meeting notes, not a meeting', { channel: 'email', kind: 'meeting_notes' }, { meeting: false, mailedMeetingNotes: true }],
  ['a client email is neither', { channel: 'email', kind: 'person' }, { meeting: false, mailedMeetingNotes: false }],
  ['a notification is neither', { channel: 'email', kind: 'notification' }, { meeting: false, mailedMeetingNotes: false }],
];
for (const [label, row, expected] of meetingCases) {
  const got = meetingFacts(row);
  if (got.meeting === expected.meeting && got.mailedMeetingNotes === expected.mailedMeetingNotes) passed++;
  else failures.push(`meeting facts, ${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(got)}`);
}

// Outreach: a pitch from a stranger is filtered; anything guarded stays.
const pitch: OutreachFacts = { speaker: 'stranger', sortAction: 'triage', topic: null, ourSideWrote: false, hasTasks: false };
const outreachCases: [string, OutreachFacts, boolean][] = [
  ['a cold pitch from a stranger is filtered', pitch, true],
  ['a pitch from bulk mail is filtered', { ...pitch, speaker: 'machine', topic: 'promotion' }, true],
  ['a pitch marked FYI by a rule is filtered', { ...pitch, sortAction: 'fyi' }, true],
  ['a client is never filtered', { ...pitch, speaker: 'client' }, false],
  ['someone on a client conversation is never filtered', { ...pitch, speaker: 'client_colleague' }, false],
  ['a live lead is never filtered', { ...pitch, speaker: 'prospect' }, false],
  ['a teammate is never filtered', { ...pitch, speaker: 'teammate' }, false],
  ['the owner is never filtered', { ...pitch, speaker: 'owner' }, false],
  ['a sender a person said to always read stays', { ...pitch, sortAction: 'always' }, false],
  ['money stays', { ...pitch, topic: 'money' }, false],
  ['an account problem stays', { ...pitch, topic: 'account_risk' }, false],
  ['security stays', { ...pitch, topic: 'security' }, false],
  ['a conversation we wrote in stays', { ...pitch, ourSideWrote: true }, false],
  ['a conversation linked to a task stays', { ...pitch, hasTasks: true }, false],
];
for (const [label, facts, expected] of outreachCases) {
  const got = outreachPlacement(facts);
  if (got.filter === expected && (got.filter || got.kept.length > 0)) passed++;
  else failures.push(`outreach, ${label}: expected ${expected ? 'filtered' : 'kept'}, got ${JSON.stringify(got)}`);
}

if (failures.length) {
  console.error(`triage policy: ${passed} checks passed, ${failures.length} failed:\n - ${failures.join('\n - ')}`);
  process.exitCode = 1;
} else {
  console.log(`triage policy: ${passed} checks passed.`);
}
