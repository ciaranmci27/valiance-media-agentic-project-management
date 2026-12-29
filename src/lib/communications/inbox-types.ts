/**
 * What the Inbox UI reads and sends: the session routes under
 * /api/workspace/inbox and /api/workspace/email-inboxes return these, and
 * demo mode builds the same shapes from fixtures. Client-safe (no server
 * imports). Nothing here sends email: the Inbox is read-only by design.
 */

import type { CandidateReason } from './mapping';
import type { TriageCategory } from './outreach';
import type { SenderStanding, SenderSignal } from './sender-standing';
import type { MailHost } from '@/lib/email-home';
import type { MakePersonalState } from './make-personal';

/**
 * Views (where a thread lives: Inbox, FYI, Updates, Codes, Filtered), then
 * filters: what waits on someone, a meeting and a thread with files, wherever
 * they live, and the Inbox's done and unassigned threads.
 */
export const INBOX_VIEWS = ['all', 'fyi', 'updates', 'codes', 'ignored', 'everything'] as const;
export const INBOX_FILTERS = ['needs_you', 'needs_reply', 'new', 'handled', 'unassigned', 'meetings', 'attachments'] as const;
export const INBOX_TABS = [...INBOX_VIEWS, ...INBOX_FILTERS] as const;
export type InboxTab = typeof INBOX_TABS[number];
export type InboxFilter = typeof INBOX_FILTERS[number];

export const INBOX_TAB_LABELS: Record<InboxTab, string> = {
  all: 'Inbox',
  fyi: 'FYI',
  updates: 'Updates',
  codes: 'Codes',
  ignored: 'Filtered',
  everything: 'All',
  needs_you: 'Decision needed',
  needs_reply: 'Needs reply',
  new: 'New',
  handled: 'Done',
  unassigned: 'Unassigned',
  meetings: 'Meetings',
  attachments: 'With attachments',
};

export type MessageStatus = 'new' | 'handled' | 'ignored' | 'needs_human';
export type TriageOutcome = 'no_action' | 'task' | 'needs_reply' | 'needs_human';
/**
 * How a thread got its project. inferred: the agent chose among the mapping
 * candidates; guessed: the agent chose with no candidates to go on; address:
 * filed by the address it was sent to, which only older mail was.
 */
export type ProjectSource = 'mapped' | 'inferred' | 'guessed' | 'person' | 'address';

/** The agent's choice, inferred or guessed: shown as unsettled until a person confirms it. */
export function isAgentChoice(source: ProjectSource | null | undefined): boolean {
  return source === 'inferred' || source === 'guessed';
}
export type TrustLevel = 'trusted' | 'untrusted' | 'unknown';
export type { SenderStanding, SenderSignal };

/** A suspicious thread's red pill and why, in plain words: "May not be from Dana Lee". */
export interface SenderWarning {
  label: string;
  reason: string;
}
/**
 * What decided a message's project candidates. sender: its From address.
 * The other two only for mail from a verified teammate: forwarded_original,
 * the original sender of the email they forwarded; team_recipients, the
 * client addresses in To and Cc of their own email, copied to the inbox.
 */
export type RoutingBasis = 'sender' | 'forwarded_original' | 'team_recipients';
/** The one state a thread shows, most pressing first. */
export type ThreadState = 'needs_you' | 'new' | 'needs_reply' | 'handled' | 'ignored';

/** Where a conversation came in: an email thread, or a meeting (its transcript and notes). */
export type InboxChannel = 'email' | 'meeting';

/** Someone said a meeting asked for no new work. */
export interface MeetingDismissal {
  at: string;
  by: { id: string; name: string } | null;
}

/** What only a meeting has, as a list row shows it. */
export interface InboxMeetingSummary {
  title: string;
  starts_at: string | null;
  ends_at: string | null;
  /** Who organized it: their address, and their name when an attendee row carries one. */
  organizer: { address: string; name: string } | null;
  /** The Google Doc with the notes or the transcript. */
  doc_url: string | null;
  dismissed: MeetingDismissal | null;
}

/** A meeting in thread detail: the summary plus everyone who was invited. */
export interface InboxMeeting extends InboxMeetingSummary {
  /** The organizer and guests, once each, organizer first. */
  attendees: { address: string; name: string }[];
}

/** Which package a meeting message is: the full transcript, or Gemini's notes. */
export type MeetingPackageKind = 'transcript' | 'notes';

/**
 * Read from the subject the meeting script gives each package
 * (meeting/ingest.ts meetingSubject): "Meeting transcript: ..." or
 * "Meeting summary: ...". Null for anything else.
 */
export function meetingPackageOf(subject: string | null | undefined): MeetingPackageKind | null {
  if (!subject) return null;
  if (subject.startsWith('Meeting transcript:')) return 'transcript';
  if (subject.startsWith('Meeting summary:')) return 'notes';
  return null;
}

export const MEETING_PACKAGE_LABELS: Record<MeetingPackageKind, string> = {
  transcript: 'Transcript',
  notes: "Gemini's notes",
};

// Configuration only. A new message is never evidence that a worker claimed it.
export type InboxSortingState = 'no_assistant' | 'no_handler' | 'off' | 'missing_access' | 'missing_handler' | 'unavailable' | 'configured' | 'unknown';

export interface PersonalInboxSorting {
  agent_id: string | null;
  name: string | null;
  enabled: boolean;
  inboxes: { inbox_id: string; state: InboxSortingState; selected?: boolean }[];
}

export interface InboxSortingAgent {
  agent_id: string;
  name: string;
  state: 'configured' | 'off' | 'unavailable';
}

export interface InboxSummary {
  sorting_state?: InboxSortingState;
  id: string;
  name: string;
  address: string;
  enabled: boolean;
  handler: { id: string; name: string } | null;
  /** A personal inbox's person; null for a shared inbox. Shown as "Your inbox" or "<Name>'s inbox". */
  owner: { id: string; name: string } | null;
}

/** What an inbox is called to the person reading it: a personal one is "Your inbox" or "<Name>'s inbox". */
export function inboxDisplayName(inbox: Pick<InboxSummary, 'name' | 'owner'>, viewerId: string | null | undefined): string {
  if (!inbox.owner) return inbox.name;
  if (viewerId && inbox.owner.id === viewerId) return 'Your inbox';
  return `${inbox.owner.name}'s inbox`;
}

/** The one line a personal inbox's people see while Owners may read it. */
/** Settings > Email: the words for an inbox's Apply automatically switch, the same on a personal and a shared inbox. */
export const AUTO_APPLY_WORDS = {
  label: 'Apply automatically',
  help: 'Off: the agent suggests and you approve. On: it applies what it is sure of and you can undo. Money, account and unknown senders always wait for you.',
  /** An inbox on the older triage: its email is not planned, but its meetings always are. */
  olderTriage: 'This inbox runs the current triage for email, so this covers its meetings only.',
  /** Beside the switch, and on the inbox's card. */
  off: 'Ask me first',
  onSwitch: 'On, with Undo',
  on: 'Applied automatically, with Undo',
} as const;

export const OWNERS_READ_PERSONAL_LINE = 'Owners in this workspace can read personal inboxes';

export interface ThreadProject {
  id: string;
  name: string;
  source: ProjectSource;
}

export interface InboxThreadSummary {
  id: string;
  inbox_id: string;
  inbox_name: string;
  channel: InboxChannel;
  /** A meeting's own details; null for email. */
  meeting: InboxMeetingSummary | null;
  subject: string;
  project: ThreadProject | null;
  /** Every project the thread is filed on, strongest first (project is the first of them). */
  projects: ThreadProject[];
  last_message_at: string;
  message_count: number;
  /** The latest message's sender: for a teammate's forward, the original sender. */
  sender: { name: string; address: string } | null;
  snippet: string;
  state: ThreadState;
  needs_you: boolean;
  needs_reply: boolean;
  has_new: boolean;
  urgent: boolean;
  untrusted: boolean;
  /** The worst sender standing in it (sender-standing.ts). Left out by older servers. */
  standing?: SenderStanding;
  /** Set when that is suspicious: the only red sender state. */
  sender_warning?: SenderWarning | null;
  /** The one warning the Inbox shows: an impostor sign AND a risky ask. Left out by older servers. */
  impostor?: SenderWarning | null;
  /** An agent should have read it by now and has not: it waits on you, with why. */
  unread?: UnreadNotice | null;
  /** Why a filtered or quiet email needs nothing, in a line. */
  quiet_reason?: string | null;
  /** The newest thing they asked that nobody answered. */
  asked?: { who: string; what: string } | null;
  /** The agent waits for an answer from a person (its own question). */
  question?: boolean;
  /** The agent wrote a reply draft that nobody has copied yet: it keeps the thread in the Inbox. */
  draft_ready: boolean;
  attachment_count: number;
  /** One line on where the conversation stands, kept by the agent. */
  summary: string | null;
  /** Live tasks the thread's emails created, updated or relate to. */
  task_count: number;
  /** Open reminders the thread's emails set. */
  reminder_count: number;
  /** The agent's suggestions still waiting for a person to add or skip (a meeting's checklist, a plan's proposals). */
  suggestion_count: number;
  /** Filed on a project the agent chose, and the reader may confirm it. Left out by older servers. */
  confirm_project?: boolean;
  /** A person marked it handled since its newest email: what is left waits on nobody. */
  reviewed?: boolean;
  /** The reader may act on it (mark handled, send back). Left out by older servers. */
  can_triage?: boolean;
  /** Waits on the reader (waitsOnYou in inbox-view.ts): the Review first group, bold, and the sidebar badge. Left out by older servers. */
  waits_on_you?: boolean;
  /** The view it lives in (all, fyi, updates, codes, ignored), for a search across views. Left out by older servers. */
  place?: 'all' | 'fyi' | 'updates' | 'codes' | 'ignored';
}

export type InboxTabCounts = Record<InboxTab, number>;

export interface InboxThreadList {
  inboxes: InboxSummary[];
  threads: InboxThreadSummary[];
  total: number;
  counts: InboxTabCounts;
  /** The newest one-time code, while it is fresh (CODE_PIN_MINUTES): pinned at the top of the Inbox. */
  latest_code: InboxLatestCode | null;
  /** A personal inbox is listed and the workspace lets Owners read personal inboxes: the Inbox says so. */
  owners_read_personal?: boolean;
  /** How many of the listed threads (every page) wait on the reader: they come first, newest first. Left out by older servers. */
  waiting?: number;
}

export interface InboxLatestCode {
  thread_id: string;
  sender: { name: string; address: string } | null;
  /** Null when neither the subject nor the text shows it: open the email. */
  code: string | null;
  received_at: string;
}

export interface InboxPerson {
  address: string;
  name: string;
  contact_id: string | null;
}

/** How an email was sorted on arrival (sorting.ts). */
export interface InboxSorting {
  kind: 'person' | 'team' | 'meeting_notes' | 'notification' | 'marketing';
  topic: 'money' | 'account_risk' | 'security' | 'usage' | 'event' | 'newsletter' | 'promotion' | 'update' | 'receipt' | 'calendar' | 'survey' | 'code' | null;
  action: 'ignore' | 'fyi' | 'always' | 'triage' | null;
  reason: string | null;
  rule_id: string | null;
  /** The newer alert that replaced this one. */
  superseded_by: string | null;
}

export interface InboxAttachment {
  id: string;
  filename: string;
  content_type: string;
  size_bytes: number | null;
  kind: 'image' | 'pdf' | 'text' | 'other';
  /** Stored and downloadable. */
  available: boolean;
  skipped_reason: string | null;
  agent_label: string | null;
  /** The Content-ID an HTML body points at with cid:, lowercased and without brackets. */
  content_id: string | null;
  /** The stored bytes' hash: a reply that re-sends a file carries the same one. */
  sha256: string | null;
}

/** Why an attachment was not stored (communications.attachments.skipped_reason). */
export type AttachmentSkippedReason = 'over_size_cap' | 'download_failed';

export const ATTACHMENT_SKIPPED_LABELS: Record<AttachmentSkippedReason, string> = {
  over_size_cap: 'Not stored: it was over the size limit',
  download_failed: 'Not stored: it failed to download',
};

/** The words for a file that was not stored, whatever the reason. */
export function skippedReasonLabel(reason: string | null): string {
  return (reason && ATTACHMENT_SKIPPED_LABELS[reason as AttachmentSkippedReason]) || 'Not stored';
}

/** A decision the agent needs, with the choices it offers and the one it would pick. */
export interface InboxQuestion {
  question: string;
  why?: string | null;
  options: { label: string; detail?: string | null }[];
  /** Index into options. */
  recommended: number;
}

export interface InboxTriage {
  id: string;
  outcome: TriageOutcome;
  urgent: boolean;
  summary: string;
  question_for_human: string | null;
  /** The decisions behind question_for_human, answered together; null on older triage. */
  questions: InboxQuestion[] | null;
  suggested_reply: string | null;
  /** What the agent read it as; outreach is a pitch it filtered (or a guardrail kept). */
  category: TriageCategory | null;
  member: { id: string; name: string } | null;
  created_at: string;
}

export type TaskLinkRelation = 'created' | 'updated' | 'related';

export interface InboxLinkedTask {
  task_id: string;
  /** related: about the task, asks for no change. */
  relation: TaskLinkRelation;
  /** Who linked it: the agent at triage, or a person in the Inbox. */
  by: 'agent' | 'person';
  title: string | null;
  status: string | null;
  project_id: string | null;
  /** The task's project, or a neutral label when the member cannot reach it. */
  project_name: string | null;
}

export interface InboxAnswer {
  text: string;
  by: { id: string; name: string } | null;
  at: string;
}

export interface InboxMessage {
  id: string;
  channel: InboxChannel;
  /** A meeting message: which package it is. Null for email. */
  meeting_package: MeetingPackageKind | null;
  status: MessageStatus;
  subject: string;
  /** The Message-ID header without angle brackets: how the person's own mail finds this email; null when it arrived without one. Left out by the demo and older servers. */
  internet_message_id?: string | null;
  received_at: string;
  sent_at: string | null;
  from: InboxPerson | null;
  to: InboxPerson[];
  cc: InboxPerson[];
  is_forward: boolean;
  routing_basis: RoutingBasis;
  /** The verified teammate who forwarded it or copied the inbox (null for sender, or once they are deleted). */
  forwarded_by: { member_id: string; name: string } | null;
  /** Who wrote the email a teammate forwarded (forwarded_original only); shown as the sender. */
  original_sender: { address: string; name: string } | null;
  /** The verdict on the outer message (From), whatever the routing basis. */
  trust: {
    level: TrustLevel; reason: string | null; spf: string | null; dkim: string | null; dmarc: string | null;
    /** Who the sender is to us, and why (sender-standing.ts). Left out by older servers and the demo: read from level. */
    standing?: SenderStanding;
    signals?: SenderSignal[];
    /** A person's word on it: "This is really them" (real) or "Report as fake" (fake). */
    check?: { verdict: 'real' | 'fake'; by: string; at: string } | null;
  };
  auto_mail_reason: string | null;
  /** How it was sorted on arrival; null for mail from before sorting. */
  sorting: InboxSorting | null;
  /** A filtered pitch from a sender who pitched before and no rule filters yet. */
  repeat_pitch: boolean;
  new_text: string | null;
  text_body: string | null;
  html_body: string | null;
  attachments: InboxAttachment[];
  triage: InboxTriage | null;
  linked_tasks: InboxLinkedTask[];
  reminders: InboxReminder[];
  /** A person's answer to the question on the triage shown, if any. */
  answer?: InboxAnswer | null;
  /** The newest triage plan for it: what the agent did and proposed, item by item. */
  plan?: InboxPlan | null;
  /** What someone waits on a person (or the agent) for, raised by this email. */
  reply_points?: InboxReplyPoint[];
  /** When a person said they answered it from their own mail. Left out by older servers. */
  replied_at?: string | null;
  reviewed_at: string | null;
  reviewed_by: { id: string; name: string } | null;
}

/** One item of a triage plan, as a person reads it. */
export interface InboxPlanItem {
  id: string;
  type: string;
  intent: string;
  decision: 'apply' | 'apply_unsure' | 'propose' | 'reject';
  /** Why the app decided so. */
  decision_reason: string | null;
  state: 'applying' | 'done' | 'failed' | 'pending' | 'accepting' | 'accepted' | 'dismissed' | 'expired' | 'undone' | 'skipped';
  /** What it does, in a line: "New task: Add the size chart". */
  label: string;
  /** The words or attachment that justify it. */
  evidence: string | null;
  project_id: string | null;
  project_name: string | null;
  task_id: string | null;
  error: string | null;
  /** What it would add, in full: a comment's text, a new task's description, a reminder's notes. */
  body?: string | null;
  /** A suggested task or reminder's own title and a task's due date: what Change starts from. */
  title?: string | null;
  due_date?: string | null;
  /** A suggested reminder's day (YYYY-MM-DD), when it has one. */
  remind_on?: string | null;
  /** The task or reminder it made is finished since: it reads as done, with nothing to wave off. */
  target_done?: boolean;
  /** A new task that is a piece of another in the same plan (a group): that item's id and title. */
  parent_item_id?: string;
  parent_title?: string | null;
  /** Who the agent suggests the new task for: a person adding it gives it to them. */
  suggested_assignee?: { id: string; name: string };
  /** A suggested reminder's time (HH:MM), when it has one. */
  remind_at?: string | null;
  /**
   * What a change to existing work does, field by field, for the row's words
   * ("Due Fri 12 Dec to Mon 15 Dec"): from is the value now (absent when not
   * known), to the new one. Dates are YYYY-MM-DD, a project is its name.
   */
  changes?: PlanItemChange[];
  /** Files it puts on a task. */
  file_count?: number;
  /** The existing task it works on, by name (a change, comment, files or link); null when out of reach. */
  target_title?: string | null;
  /** A new task suggested under an open task: that task (its title null when out of reach). */
  under_task?: { id: string; title: string | null };
  /** A suggested lead: who, and where they work. */
  lead?: { name: string; company: string | null };
  /** It went back to the agent with the email (Send back) before anyone added it. */
  sent_back?: boolean;
  /** A new task's, or the task a change is about: shown in the line's details. */
  priority?: string | null;
  /** The section a new task goes in, or the task a change is about sits in. */
  section?: { id: string; name: string } | null;
  /** update_task and comment: who has the task, and where it stands. */
  target_assignees?: { id: string; name: string }[];
  target_status?: string | null;
  /** create_contact: who, and how to reach them. */
  contact?: { name: string; email: string | null; company: string | null };
  /** Asked for in the chat after the plan was made. */
  from_chat?: boolean;
  /** A newer line took its place (the agent updated its plan). */
  replaced?: boolean;
  /** Somebody already worked on what it made: who, for the question Undo asks first. */
  started_by?: string | null;
}

/** One field a suggestion changes on a task or a reminder. */
export interface PlanItemChange {
  field: 'due_date' | 'priority' | 'project' | 'description' | 'status' | 'title' | 'notes' | 'remind_on' | 'remind_at';
  from?: string | null;
  to: string | null;
}

export interface InboxPlan {
  id: string;
  status: 'applying' | 'applied' | 'partial' | 'undone';
  created_at: string;
  /** What the agent said about the message in this reply. */
  summary?: string | null;
  items: InboxPlanItem[];
  /** The agent read it as asking for money, new bank details, a password or a code. */
  risky_ask?: boolean;
  /**
   * The reply this one replaced: the message's live plan before it, when the
   * message was planned again (sent back, or its question answered). Read
   * only; shown behind the card's Replaced toggle.
   */
  earlier?: InboxPlan | null;
}

export interface InboxReplyPoint {
  id: string;
  who: string;
  what: string;
  kind: 'info' | 'decision' | 'security' | 'schedule';
  by_when: string | null;
  urgent: boolean;
  /** Owed by the agent rather than a person (a teammate asked it). */
  to_agent: boolean;
  note: string | null;
  state: 'open' | 'resolved' | 'expired';
}

/** How a candidate's reason reads in the UI ("matched by contact and sender address"). */
export const CANDIDATE_REASON_LABELS: Record<CandidateReason, string> = {
  contact: 'contact',
  domain: 'sender domain',
  sender: 'sender address',
};

export interface InboxCandidate {
  project_id: string;
  name: string | null;
  reasons: CandidateReason[];
}

/** A sender the thread could be remembered by: never a teammate or the inbox itself. */
export interface RememberableSender {
  address: string;
  name: string;
  domain: string;
  /** Public webmail: only the exact address can be remembered. */
  domain_is_public: boolean;
  contact_ids: string[];
  /** Projects this address already maps to through a contact or a client email address. */
  mapped_project_ids: string[];
  /** Projects the domain already maps to. */
  domain_project_ids: string[];
}

export interface InboxThreadDetail {
  id: string;
  /**
   * The viewer may act on this thread (file it, mark it handled, send it back,
   * settle the agent's work): triage is per inbox. Left out by the demo and
   * older servers, where the role decides.
   */
  can_triage?: boolean;
  inbox: InboxSummary;
  channel: InboxChannel;
  /** A meeting's own details; null for email. */
  meeting: InboxMeeting | null;
  subject: string;
  project: ThreadProject | null;
  /** Every project the thread is filed on, strongest first (project is the first of them). */
  projects: ThreadProject[];
  state: ThreadState;
  urgent: boolean;
  untrusted: boolean;
  standing?: SenderStanding;
  sender_warning?: SenderWarning | null;
  impostor?: SenderWarning | null;
  unread?: UnreadNotice | null;
  /** Why a filtered or quiet email needs nothing, in a line. */
  quiet_reason?: string | null;
  /** Where the conversation was sorted. */
  place?: 'all' | 'fyi' | 'updates' | 'codes' | 'ignored';
  /** The agent asks before making a habit of a choice this person made three times in a row. */
  habit?: InboxHabitQuestion | null;
  /** Who "Ask" opens a chat with here, and whether this person may. Null: nobody to ask. */
  ask_agent?: { id: string; name: string } | null;
  candidates: InboxCandidate[];
  messages: InboxMessage[];
  senders: RememberableSender[];
  /** One line on where the conversation stands, kept by the agent. */
  summary: string | null;
  /** The newest reply draft asked for on this thread. */
  reply_draft?: InboxReplyDraft | null;
  /**
   * Who writes a reply draft asked for here: the inbox's agent, or on a
   * personal inbox its person's assistant; null when nobody does. Left out
   * by the demo and older servers, where the inbox's handler decides.
   */
  reply_drafter?: { id: string; name: string } | null;
  /** Only the person who owns the inbox can see their own assistant preference. */
  draft_replies_off?: boolean;
  /**
   * Where the inbox's own mail lives (gmail, google-workspace, microsoft,
   * icloud, other), from its address or its domain's MX records; null when
   * not known. Picks "Reply in Gmail" or "Reply in Outlook". Left out by the
   * demo and older servers.
   */
  mail_host?: MailHost | null;
}

/** A reply the agent drafted on request: copied into a person's own mail, never sent. */
export interface InboxReplyDraft {
  avoided_phrases?: string[];
  id: string;
  status: 'requested' | 'ready' | 'failed';
  instructions: string;
  body: string | null;
  failure: string | null;
  requested_by: { id: string; name: string } | null;
  drafted_by: { id: string; name: string } | null;
  created_at: string;
  completed_at: string | null;
  /** When a person first copied it; copied and then handled, it is taken as the reply that went out. */
  copied_at: string | null;
}

/** A reminder that came from an email (reminders.source_message_id). */
export interface InboxReminder {
  id: string;
  title: string;
  remind_on: string | null;
  status: 'open' | 'done';
  task_id: string | null;
  /** The viewer's own reminder (marking the thread handled closes their "Reply to ..." ones). */
  mine?: boolean;
  /** Who set it: an agent's reminder can be waved off as "Not needed". */
  created_by?: string | null;
}

export interface SetThreadProjectRequest {
  project_id: string;
  remember_sender?: { address: string; project_ids: string[] } | null;
  remember_domain?: { domain: string; project_ids: string[] } | null;
}

export interface SetThreadProjectResult {
  project: ThreadProject;
  /** contact_id is null when every chosen project already had the address as a client email address, so no contact was needed. */
  remembered_sender: { contact_id: string | null; created_contact: boolean; linked_project_ids: string[] } | null;
  remembered_domain: { domain: string; added_project_ids: string[] } | null;
}

export interface TaskSourceEmail {
  message_id: string;
  thread_id: string;
  inbox_id: string;
  channel: InboxChannel;
  /** The meeting's title and start, for a meeting message; null for email. */
  meeting_title: string | null;
  meeting_starts_at: string | null;
  subject: string;
  from: { name: string; address: string } | null;
  received_at: string;
  relation: TaskLinkRelation;
  by: 'agent' | 'person';
  /** When it was linked to the task, and by which person (null for an agent's triage). */
  linked_at: string;
  linked_by: string | null;
}

export interface TaskSourceEmails {
  /** Every link the task has, readable or not. */
  link_count: number;
  emails: TaskSourceEmail[];
}

/** "Add all" on a meeting: every waiting suggestion accepted, as the person's. */
export interface MeetingAddAllResult {
  /** The suggestions it added, in the order it added them (Undo goes in reverse). */
  added: string[];
  /** Ones that did not go through (a task gone since, no access): still waiting. */
  failed: { id: string; label: string; error: string }[];
}

/** A message "Nothing to do" marked handled, and the state it had before, for Undo. */
export interface MeetingHandledMessage {
  id: string;
  status: 'new' | 'needs_human' | 'handled';
  /** It had not been reviewed yet: Undo clears the review again. */
  unreviewed: boolean;
}

/**
 * "Nothing to do" on a meeting: what it skipped and handled, and the mark.
 * Nothing is created or trashed: the agent only suggests from a meeting.
 */
export interface MeetingDismissResult {
  /** The waiting suggestions (and any open question) it skipped. */
  skipped: string[];
  handled: MeetingHandledMessage[];
  dismissed: MeetingDismissal;
}

/**
 * Mark handled's receipt, which its Undo sends back: each email it changed
 * and how it was before, and the person's own "Reply to" reminders it closed.
 */
export interface ThreadHandledUndo {
  messages: MeetingHandledMessage[];
  reminders: string[];
  /** The suggestions still waiting that Done set aside. Left out by older servers. */
  suggestions?: string[];
  /** The replies owed it closed. */
  reply_points?: string[];
}

/** What Mark handled answers: what it changed, and its Undo receipt. */
export interface ThreadHandledResult {
  handled: number;
  reviewed: number;
  /** The titles of the reminders it closed. */
  closed_reminders: string[];
  /** How many suggestions it set aside without approving. */
  suggestions_left?: number;
  /** Left out by older servers. */
  undo?: ThreadHandledUndo;
}

// -- One plan per conversation ----------------------------------------------

/** An agent should have read it by now: since when it has waited, and why it did, in the agent's own words. */
export interface UnreadNotice {
  since: string;
  reason: string;
}

/** What a person approves in one go: the lines kept (with their changes), and those they unticked. */
export interface ApprovePlanRequest {
  items: { id: string; edits?: PlanLineEdits }[];
  left_out: string[];
}

/** What a line lets a person change before approving it. */
export interface PlanLineEdits {
  due_date?: string | null;
  remind_on?: string | null;
  remind_at?: string | null;
  suggested_assignee_id?: string | null;
  project_id?: string;
}

/** Approve's receipt, which its Undo sends back. */
export interface ApprovePlanUndo {
  approved: string[];
  left_out: string[];
  /** Set when approving also finished the conversation. */
  handled: ThreadHandledUndo | null;
}

export interface ApprovePlanResult {
  /** Every line it settled, as the thread shows it now. */
  items: InboxPlanItem[];
  failed: { id: string; error: string }[];
  /** Nothing else waited, so the conversation is done. */
  finished: boolean;
  /** They still wait for an answer, so it stays in Needs you. */
  reply_needed: boolean;
  undo: ApprovePlanUndo;
}

/** Undoing an approval somebody already works on: the server asks first (409 work_started). */
export interface StartedWork {
  item_id: string;
  title: string;
  by: string;
}

/** "I replied": its receipt. */
export interface ThreadRepliedResult {
  finished: boolean;
  /** Sent back whole. reminders and draft_id: what it closed when the conversation did not finish. */
  undo: { messages: string[]; reply_points: string[]; reminders?: string[]; draft_id?: string | null; handled: ThreadHandledUndo | null };
}

/** What an agent changed on the waiting plan because someone asked in the chat. */
export interface PlanChangeReceipt {
  id: string;
  thread_id: string;
  added: string[];
  changed: string[];
  removed: string[];
  /** Asked for, and already there. */
  already: string[];
  undone: boolean;
}

/** The project changed from the picker: what happened to the plan, in the agent's words, and the receipt for Undo. */
export interface ThreadProjectChange {
  project: ThreadProject;
  note: string;
  undo: {
    projects: { id: string; source: ProjectSource }[];
    items: { id: string; project_id: string | null; payload: Record<string, unknown> }[];
    taken_off: string[];
    /** The conversation's own project before, on servers that send it: sent back as it came. */
    project_id?: string | null;
  };
}

export interface InboxHabitQuestion {
  id: string;
  /** "You've given Maya the last 3 Crest tasks. Do this every time?" */
  text: string;
  /** The three it was seen on, by title. */
  evidence: string[];
}

/** What Undo sends back: the same suggestions and messages, to put back as they were. */
export interface MeetingDismissUndo {
  skipped: string[];
  handled: MeetingHandledMessage[];
}

/**
 * What one "Undo all" on the agent's work took back, so "Restore all" can put
 * exactly that back: the plan items it undid, the tasks and reminders the
 * agent made that went to Trash, the links it removed, and what stayed.
 */
export interface AgentWorkUndo {
  plan_items: string[];
  tasks: string[];
  reminders: string[];
  links: { message_id: string; task_id: string; relation: TaskLinkRelation; triage_id: string | null; linked_by: string | null }[];
  /** What stayed as it was, and why ("done, so it stays"). */
  kept: { label: string; reason: string }[];
}

// -- Settings ---------------------------------------------------------------

export const AGENT_READABLE_TYPES = ['image', 'pdf', 'text'] as const;
export type AgentReadableType = typeof AGENT_READABLE_TYPES[number];

export interface InboxSettings {
  id: string;
  name: string;
  address: string;
  routing_local_part: string;
  routing_domain: string;
  routing_address: string;
  handler_member_id: string | null;
  enabled: boolean;
  retention_days: number;
  max_attachment_mb: number;
  agent_readable_types: AgentReadableType[];
  summary_interval_minutes: number;
  filter_auto_mail: boolean;
  /** Addresses that reach the inbox without being its own (a personal address forwarding here). */
  aliases: string[];
  /** Which triage runs it: legacy (the older one), shadow (both; plans only recorded), plans. */
  triage_mode: 'legacy' | 'shadow' | 'plans';
  /**
   * Apply automatically, I can undo: what the triage policy allows is applied
   * (with Undo) instead of waiting as a suggestion. Off by default. Money,
   * account matters, strangers, prospects and unverified senders always wait.
   */
  auto_apply: boolean;
  verification_code: string;
  verified_at: string | null;
  last_received_at: string | null;
  last_error: string | null;
  last_error_at: string | null;
  access_member_ids: string[];
  message_count: number;
  /** How many of your addresses deliver to this inbox. */
  address_count: number;
  created_at: string;
  /** A personal inbox's person; null for a shared inbox. */
  owner_member_id: string | null;
  /** Who handles it: the primary (a member, the same as handler_member_id) first, then the others, members or groups. */
  handlers: InboxHandler[];
  /** Who new work goes to when a request names no one (a member, or a group's leads); both null: the workspace Owner. */
  default_assignee_member_id: string | null;
  default_assignee_group_id: string | null;
  /** The project used when a request leaves the project out and may have none. */
  default_project_id: string | null;
  /** Who gets its decisions (a member, or every member of a group); both null: the workspace Owner. */
  decision_member_id: string | null;
  decision_group_id: string | null;
  /**
   * A shared inbox, for an Owner only: whose personal inbox it can become
   * and who would lose access (Make it personal). Left out for anyone else,
   * for a personal inbox, and by older servers.
   */
  make_personal?: MakePersonalState;
}

/** One handler of an inbox: a member or a group; only a member is ever the primary. */
export interface InboxHandler {
  member_id: string | null;
  group_id: string | null;
  is_primary: boolean;
}

/**
 * A personal inbox as those who manage inboxes see it in Settings: that it
 * exists and how it is doing, never its mail, its routing or who reads it.
 */
export interface PersonalInboxHealth {
  needs_repair?: boolean;
  /** Its forwarding address is on the domain saved now, so its mail proves that one works. Never the address itself. */
  current_relay?: boolean;
  id: string;
  name: string;
  address: string;
  owner: { id: string; name: string } | null;
  enabled: boolean;
  verified_at: string | null;
  last_received_at: string | null;
  last_error: string | null;
  last_error_at: string | null;
  message_count: number;
  created_at: string;
}

export interface InboxSettingsList {
  sorting_agents?: InboxSortingAgent[];
  relay_domain: string;
  /** Shared inboxes (no owner), in full. */
  inboxes: InboxSettings[];
  /** Every personal inbox's health. Left out by older servers and the demo. */
  personal?: PersonalInboxHealth[];
  /** business_settings.owners_read_personal_inboxes. */
  owners_read_personal?: boolean;
  /**
   * People added as members of shared inboxes when shared inboxes became groups (20261205200000), so nobody
   * who read them by managing inboxes lost access (until those inboxes'
   * members are next changed). Left out by older servers and the demo.
   */
  added_by_update?: number;
  /**
   * Each shared inbox's members (people and groups), by inbox id, read in one
   * batch with the list so Settings > Email counts readers without a request
   * per inbox. Left out by older servers and the demo.
   */
  members?: Record<string, InboxMember[]>;
}

/** Member (reads) or Handler (also acts on its mail). */
export type InboxMemberRole = 'member' | 'handler';

/** One member of a shared inbox: a person (or agent), or a group. */
export interface InboxMember {
  kind: 'person' | 'group';
  /** A team member id, or a group id. */
  id: string;
  name: string;
  role: InboxMemberRole;
  /** The person is an AI agent. */
  is_agent?: boolean;
  /** The main handler (inboxes.handler_member_id): new work goes to them first. */
  is_primary?: boolean;
  /** Added when shared inboxes became groups (20261205200000), so nobody lost access. */
  added_by_update?: boolean;
}

export interface InboxMemberList {
  inbox_id: string;
  members: InboxMember[];
}

/** A shared inbox the signed-in person is in: Settings > Email, Shared inboxes you're in. */
export interface InboxMembership {
  id: string;
  name: string;
  address: string;
  enabled: boolean;
  /** Your own role in it. */
  role: InboxMemberRole;
  members: InboxMember[];
  last_received_at: string | null;
}

export interface InboxMembershipList {
  inboxes: InboxMembership[];
}

/** Settings > Email > Your inbox: the signed-in person's own personal inboxes. */
export interface MyInboxList {
  inbox_sorting?: PersonalInboxSorting;
  sorting_agents?: InboxSortingAgent[];
  relay_domain: string;
  inboxes: InboxSettings[];
  /** While true, every personal inbox's settings say Owners can read it. */
  owners_read_personal: boolean;
}

/** Connecting or changing one of your own inboxes. */
export interface MyInboxInput {
  use_workspace_relay?: boolean;
  address: string;
  handler_member_id: string | null;
  enabled: boolean;
  access_member_ids: string[];
  /** Apply automatically; left out, it stays as it is. */
  auto_apply?: boolean;
}

export interface InboxSettingsInput {
  name: string;
  address: string;
  routing_local_part: string;
  routing_domain: string;
  handler_member_id: string | null;
  enabled: boolean;
  retention_days: number;
  max_attachment_mb: number;
  agent_readable_types: AgentReadableType[];
  summary_interval_minutes: number;
  filter_auto_mail: boolean;
  aliases?: string[];
  triage_mode?: 'legacy' | 'shadow' | 'plans';
  /** Apply automatically; left out, it stays as it is. People only. */
  auto_apply?: boolean;
  access_member_ids: string[];
  /** The handlers beside the primary; left out, they stay as they are. */
  handlers?: { member_id?: string; group_id?: string }[];
  default_assignee_member_id?: string | null;
  default_assignee_group_id?: string | null;
  default_project_id?: string | null;
  decision_member_id?: string | null;
  decision_group_id?: string | null;
}

export interface MxStatus {
  domain: string;
  found: boolean;
  records: { exchange: string; priority: number }[];
  error: string | null;
}

export interface ClientEmailDomain {
  id: string;
  domain: string;
  project_id: string;
  created_at: string;
}

/**
 * An address whose mail maps to the project. source contact: an address of one
 * of the project's contacts, managed in Contacts (contact_id and contact_name
 * are null for a member who cannot read contacts). source manual: a client
 * email address added on the project (communications.client_addresses). id is the
 * manual row, set whenever one exists, so a contact address that is also a
 * manual row can still have that row removed.
 */
export interface ClientSenderAddress {
  address: string;
  source: 'contact' | 'manual';
  id: string | null;
  contact_id: string | null;
  contact_name: string | null;
  created_at: string | null;
}

export interface ClientSenderAddressList {
  addresses: ClientSenderAddress[];
}

/**
 * One of your addresses (Settings > Email > Your addresses): mail comes in on
 * it and reads as written to you or the company.
 */
export interface YourAddress {
  id: string;
  /** What people write to; the relay address when it has no public one. */
  address: string;
  /** Whose it is: a person, or the company when null. */
  owner_member_id: string | null;
  /** A relay address of its own, which some older addresses have; null when it forwards to the inbox's. */
  routing_address: string | null;
  inbox_id: string;
  enabled: boolean;
  last_received_at: string | null;
}

/** An address of ours that mail arrived on but nobody listed yet. */
export interface UnlistedAddress {
  address: string;
  messages: number;
  last_seen: string;
  /** The inbox its latest mail arrived at: add it there. */
  inbox_id: string;
}

/** A domain of yours: any address on it reads as written to you, listed or not. */
export interface OwnDomain {
  id: string;
  domain: string;
  created_at: string;
}

/** An inbox an address can deliver to: where its forwarder points, and who handles it. */
export interface YourAddressInbox {
  id: string;
  name: string;
  routing_address: string;
  enabled: boolean;
  handler_member_id: string | null;
}

/** Unlisted addresses on one domain that is not yours yet (or is, with addresses to name). */
export interface UnlistedDomain {
  domain: string;
  addresses: UnlistedAddress[];
}

export interface YourAddressList {
  addresses: YourAddress[];
  domains: OwnDomain[];
  inboxes: YourAddressInbox[];
  /** Asked for with review: addresses mail arrived on, by domain, that nobody listed or dismissed. */
  unlisted: UnlistedDomain[];
  relay_domain: string;
}

/** A new one of your addresses; owner_member_id null is the company. inbox_id defaults to the first enabled inbox. */
export interface YourAddressInput {
  address: string;
  owner_member_id: string | null;
  inbox_id?: string;
}

export type YourAddressPatchInput = Partial<Pick<YourAddress, 'owner_member_id' | 'enabled' | 'inbox_id'>>;

/** Fired on window when inbox data may have changed (sidebar badge, open views). */
export const INBOX_UPDATED_EVENT = 'inbox-updated';

/**
 * The tables inbox views read from (in pm since 2.0, labelled
 * communications.<name> as live sync reports them): a cached inbox read goes stale
 * when any of them changes.
 */
export const INBOX_TABLES = [
  'communications.inboxes', 'communications.inbox_access', 'communications.client_domains', 'communications.client_addresses',
  'communications.endpoints', 'communications.conversations', 'communications.conversation_projects',
  'communications.messages', 'communications.participants', 'communications.message_candidates', 'communications.attachments',
  'communications.triage', 'communications.task_links', 'communications.meetings',
  // Suggestions and replies owed: an Add, Skip or undo anywhere updates an open thread.
  'communications.plans', 'communications.plan_items', 'communications.reply_points',
  // A draft written or copied changes the thread's list row ("Draft ready") and the open thread.
  'communications.reply_drafts',
] as const;
