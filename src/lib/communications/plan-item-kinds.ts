/**
 * Every kind of thing an agent's triage plan can do, in one table: where its
 * card groups it, whether a person can take it back (undo) and put it back
 * again (restore), and the words its row uses. The server (plans.ts) and the
 * thread view (ThreadView.tsx) both read it, so a new kind is one entry here
 * plus its apply and undo cases in plans.ts; TypeScript refuses a kind that
 * is in PLAN_ITEM_TYPES but missing here. Client-safe: no server imports.
 */
import type { PlanItemType } from './triage-policy';

/** How long a suggestion waits before it lapses (expired, still shown folded on the card). */
export const PROPOSAL_DAYS = 30;

/** The sections of the agent's card, in the order a person settles them. */
export const PLAN_GROUPS = ['task', 'reminder', 'comment', 'existing', 'lead', 'other'] as const;
export type PlanGroup = typeof PLAN_GROUPS[number];

export const PLAN_GROUP_WORDS: Record<PlanGroup, {
  /** The section heading: one, many. */
  heading: [string, string];
  /** What waits, as nouns: "2 new tasks and 1 reminder". */
  noun: [string, string];
  /** What was done, as verbs; # is the count: "created 3 tasks". */
  done: [string, string];
}> = {
  task: { heading: ['New task', 'New tasks'], noun: ['new task', 'new tasks'], done: ['created 1 task', 'created # tasks'] },
  reminder: { heading: ['Reminder', 'Reminders'], noun: ['reminder', 'reminders'], done: ['set 1 reminder', 'set # reminders'] },
  comment: { heading: ['Comment on a task', 'Comments on tasks'], noun: ['comment', 'comments'], done: ['commented on 1 task', 'commented on # tasks'] },
  existing: { heading: ['Existing task', 'Existing tasks'], noun: ['change to an existing task', 'changes to existing tasks'], done: ['updated 1 existing task', 'updated # existing tasks'] },
  lead: { heading: ['Lead', 'Leads'], noun: ['lead', 'leads'], done: ['saved 1 lead', 'saved # leads'] },
  other: { heading: ['Other change', 'Other changes'], noun: ['other change', 'other changes'], done: ['made 1 other change', 'made # other changes'] },
};

/** How a row offers its undo: the word, and what it does, said on hover. */
export type UndoWords = { label: string; tip?: string; trash?: boolean };

const TRASH_TIP = 'Moves it to Trash. Restore brings it back.';

export interface PlanItemKind {
  group: PlanGroup;
  /** A person can take it back once it applied (plans.ts undoItem handles it). */
  undo: boolean;
  /** Once taken back, it can be put back as it was (plans.ts restoreItem). */
  restore: boolean;
  /** The row's undo button. */
  undoWords?: UndoWords;
  /** Its row links to the task it touched. */
  opensTask?: boolean;
  /** Shown apart from the card's rows: the question, replies owed. */
  apart?: boolean;
}

export const PLAN_ITEM_KINDS: Record<PlanItemType, PlanItemKind> = {
  create_task: { group: 'task', undo: true, restore: true, opensTask: true, undoWords: { label: 'Not a task', tip: TRASH_TIP, trash: true } },
  update_task: { group: 'existing', undo: true, restore: false, opensTask: true },
  comment: { group: 'comment', undo: true, restore: true, opensTask: true },
  attach_file: { group: 'existing', undo: true, restore: true, opensTask: true },
  link_task: { group: 'existing', undo: true, restore: true, opensTask: true, undoWords: { label: 'Unlink', tip: 'Takes this email off the task. The task stays.' } },
  add_reminder: { group: 'reminder', undo: true, restore: true, undoWords: { label: 'Not needed', tip: TRASH_TIP, trash: true } },
  update_reminder: { group: 'reminder', undo: true, restore: false },
  complete_reminder: { group: 'reminder', undo: true, restore: false },
  create_lead: { group: 'lead', undo: true, restore: true, undoWords: { label: 'Not a lead', tip: TRASH_TIP, trash: true } },
  log_interaction: { group: 'lead', undo: true, restore: true },
  add_context: { group: 'other', undo: true, restore: false },
  mute_conversation: { group: 'other', undo: true, restore: false },
  file_project: { group: 'other', undo: false, restore: false },
  propose_mapping: { group: 'other', undo: false, restore: false },
  revert_item: { group: 'other', undo: false, restore: false },
  reply_owed: { group: 'other', undo: true, restore: false, apart: true },
  ask: { group: 'other', undo: false, restore: false, apart: true },
};

/** A kind this app version does not know (a newer agent's): it shows under Other changes, with nothing to take back. */
const UNKNOWN: PlanItemKind = { group: 'other', undo: false, restore: false };

export function planItemKind(type: string): PlanItemKind {
  return (PLAN_ITEM_KINDS as Record<string, PlanItemKind>)[type] ?? UNKNOWN;
}

/** Kinds an undo can put back as they were (plans.ts refuses a restore of any other). */
export const RESTORABLE_TYPES: ReadonlySet<string> = new Set(
  Object.entries(PLAN_ITEM_KINDS).filter(([, kind]) => kind.restore).map(([type]) => type),
);
