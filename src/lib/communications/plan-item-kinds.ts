/**
 * Every kind of thing an agent's triage plan can do, in one table: where its
 * card groups it, the one verb its waiting row offers, whether a person can
 * take it back (undo) and put it back again (restore), and the words its row
 * uses. The server (plans.ts) and the
 * Inbox's card (components/inbox/assistant) both read it, so a new kind is one entry here
 * plus its apply and undo cases in plans.ts; TypeScript refuses a kind that
 * is in PLAN_ITEM_TYPES but missing here. Client-safe: no server imports.
 */
import { PLAIN_SUGGESTION_REASONS, type PlanItemType } from './triage-policy';

/** How long a suggestion waits before it lapses (expired, still shown folded on the card). */
export const PROPOSAL_DAYS = 30;

/**
 * The sections of the agent's card, in the order a person settles them: new
 * work, changes to work that exists (fields, comments, files), reminders,
 * leads, then housekeeping (filing, links, mappings, notes for a project).
 */
export const PLAN_GROUPS = ['task', 'existing', 'reminder', 'lead', 'other'] as const;
export type PlanGroup = typeof PLAN_GROUPS[number];

export const PLAN_GROUP_WORDS: Record<PlanGroup, {
  /** The section heading: one, many. */
  heading: [string, string];
  /** What waits, as nouns: "2 new tasks and 1 reminder". */
  noun: [string, string];
  /** What was done, as verbs; # is the count: "created 3 tasks". */
  done: [string, string];
}> = {
  task: { heading: ['New work', 'New work'], noun: ['new task', 'new tasks'], done: ['created 1 task', 'created # tasks'] },
  existing: { heading: ['Update to an existing task', 'Updates to existing tasks'], noun: ['update to an existing task', 'updates to existing tasks'], done: ['updated 1 existing task', 'updated # existing tasks'] },
  reminder: { heading: ['Reminder', 'Reminders'], noun: ['reminder', 'reminders'], done: ['set 1 reminder', 'set # reminders'] },
  lead: { heading: ['Lead', 'Leads'], noun: ['lead', 'leads'], done: ['saved 1 lead', 'saved # leads'] },
  other: { heading: ['Housekeeping', 'Housekeeping'], noun: ['housekeeping change', 'housekeeping changes'], done: ['made 1 housekeeping change', 'made # housekeeping changes'] },
};

/** How a row offers its undo: always the word Undo, and what it does, said on hover. */
export type UndoWords = { tip?: string; trash?: boolean };

const TRASH_TIP = 'Moves it to Trash. Restore brings it back.';

export interface PlanItemKind {
  group: PlanGroup;
  /** A person can take it back once it applied (plans.ts undoItem handles it). */
  undo: boolean;
  /** Once taken back, it can be put back as it was (plans.ts restoreItem). */
  restore: boolean;
  /** What the row's Undo does, said on hover. */
  undoWords?: UndoWords;
  /** The one button a waiting suggestion of this kind offers: what adding it does, in a word or two. */
  verb: string;
  /** Its row links to the task it touched. */
  opensTask?: boolean;
  /** Shown apart from the card's rows: the question, replies owed. */
  apart?: boolean;
}

export const PLAN_ITEM_KINDS: Record<PlanItemType, PlanItemKind> = {
  create_task: { group: 'task', verb: 'Add', undo: true, restore: true, opensTask: true, undoWords: { tip: TRASH_TIP, trash: true } },
  update_task: { group: 'existing', verb: 'Apply', undo: true, restore: false, opensTask: true },
  comment: { group: 'existing', verb: 'Apply', undo: true, restore: true, opensTask: true },
  attach_file: { group: 'existing', verb: 'Apply', undo: true, restore: true, opensTask: true },
  add_reminder: { group: 'reminder', verb: 'Remind', undo: true, restore: true, undoWords: { tip: TRASH_TIP, trash: true } },
  update_reminder: { group: 'reminder', verb: 'Apply', undo: true, restore: false },
  complete_reminder: { group: 'reminder', verb: 'Apply', undo: true, restore: false },
  create_lead: { group: 'lead', verb: 'Add lead', undo: true, restore: true, undoWords: { tip: TRASH_TIP, trash: true } },
  create_contact: { group: 'lead', verb: 'Save contact', undo: true, restore: true, undoWords: { tip: TRASH_TIP, trash: true } },
  log_interaction: { group: 'lead', verb: 'Add note', undo: true, restore: true },
  link_task: { group: 'other', verb: 'Link', undo: true, restore: true, opensTask: true, undoWords: { tip: 'Takes this email off the task. The task stays.' } },
  add_context: { group: 'other', verb: 'File', undo: true, restore: false },
  mute_conversation: { group: 'other', verb: 'Mute', undo: true, restore: false },
  file_project: { group: 'other', verb: 'File', undo: false, restore: false },
  propose_mapping: { group: 'other', verb: 'Remember', undo: false, restore: false },
  revert_item: { group: 'other', verb: 'Apply', undo: false, restore: false },
  reply_owed: { group: 'other', verb: 'Apply', undo: true, restore: false, apart: true },
  ask: { group: 'other', verb: 'Apply', undo: false, restore: false, apart: true },
};

/** A kind this app version does not know (a newer agent's): it shows under Other changes, with nothing to take back. */
const UNKNOWN: PlanItemKind = { group: 'other', verb: 'Apply', undo: false, restore: false };

export function planItemKind(type: string): PlanItemKind {
  return (PLAN_ITEM_KINDS as Record<string, PlanItemKind>)[type] ?? UNKNOWN;
}

/** Kinds an undo can put back as they were (plans.ts refuses a restore of any other). */
export const RESTORABLE_TYPES: ReadonlySet<string> = new Set(
  Object.entries(PLAN_ITEM_KINDS).filter(([, kind]) => kind.restore).map(([type]) => type),
);

/**
 * Why a waiting suggestion asks to be checked, in plain words, or null when
 * its reason only says it is a suggestion (every waiting row is one).
 */
export function checkReason(item: { decision_reason: string | null }): string | null {
  return item.decision_reason && !PLAIN_SUGGESTION_REASONS.includes(item.decision_reason) ? item.decision_reason : null;
}

/**
 * What Add all takes: plain suggestions only. One held for trust, money, a
 * lookalike or anything else to check waits for its own button, and
 * housekeeping (filing, links, mappings, notes) is never added in bulk.
 */
export function addsWithAll(item: { type: string; decision_reason: string | null }): boolean {
  return planItemKind(item.type).group !== 'other' && checkReason(item) === null;
}

type GroupedItem = { id: string; type: string; decision_reason: string | null; parent_item_id?: string | null };

/**
 * The Ungroup a person chose on a card, as each item's edits: a group's parent
 * ungrouped goes in alone, and each of its pieces as a top-level task. Add
 * all and Select some send these, so they add what the rows show.
 */
export function ungroupEdits(items: readonly GroupedItem[], ungrouped: ReadonlySet<string>): Record<string, { parent_item: null }> {
  return Object.fromEntries(items
    .filter((item) => ungrouped.has(item.id) || (!!item.parent_item_id && ungrouped.has(item.parent_item_id)))
    .map((item) => [item.id, { parent_item: null }]));
}

/**
 * What a card's Add all takes from its waiting suggestions (addsWithAll),
 * and how many that adds. A group stays whole: a piece adds its waiting
 * parent first, so a piece whose parent is held to check waits with it, and
 * a parent with a held piece is left out (it would take every piece along),
 * though its plain pieces still bring it in, counted once. A group the person
 * ungrouped is plain rows: each goes alone, with its Ungroup (edits).
 */
export function addAllChoice<T extends GroupedItem>(waiting: readonly T[], ungrouped: ReadonlySet<string>): { items: T[]; count: number; edits: Record<string, { parent_item: null }> } {
  const byId = new Map(waiting.map((item) => [item.id, item]));
  const parentOf = (item: T) => (item.parent_item_id && !ungrouped.has(item.parent_item_id) ? byId.get(item.parent_item_id) : undefined);
  const heldPiece = (item: T) => !ungrouped.has(item.id) && waiting.some((piece) => piece.parent_item_id === item.id && !addsWithAll(piece));
  const items = waiting.filter((item) => {
    const parent = parentOf(item);
    return addsWithAll(item) && !heldPiece(item) && (!parent || addsWithAll(parent));
  });
  const chosen = new Set(items.map((item) => item.id));
  const broughtIn = new Set(items.map(parentOf).filter((parent): parent is T => !!parent && !chosen.has(parent.id)).map((parent) => parent.id));
  return { items, count: items.length + broughtIn.size, edits: ungroupEdits(items, ungrouped) };
}

/** One suggestion's line in the bulk answer: added, or refused with why. */
export interface AddAllResult { id: string; ok: boolean; error?: string }

/**
 * What the Add all toast says once the answer is in: how many were added,
 * and what could not be, by name with why. "Added 4", "Added 4. Could not
 * add "Send the brief": That task is in Trash.", "Added 3. Could not add 2.
 * Each one says why." An id the answer left out did not go in. Without
 * results (one at a time), everything counts as added.
 */
export function addAllWords(
  items: readonly { id: string; name: string }[],
  results: readonly AddAllResult[] | null | undefined,
): { tone: 'success' | 'info' | 'error'; text: string; failed: string[] } {
  if (!results) return { tone: 'success', text: `Added ${items.length}`, failed: [] };
  const byId = new Map(results.map((result) => [result.id.toLowerCase(), result]));
  const failed = items
    .map((item) => ({ item, result: byId.get(item.id.toLowerCase()) }))
    .filter(({ result }) => !result?.ok)
    .map(({ item, result }) => ({ id: item.id, name: item.name, reason: result?.error?.trim() || 'There was no answer for it' }));
  const added = items.length - failed.length;
  const done = added ? `Added ${added}` : '';
  if (!failed.length) return { tone: 'success', text: done, failed: [] };
  const sameReason = failed.every((f) => f.reason === failed[0].reason);
  const why = (reason: string) => (/[.!?]$/.test(reason) ? reason : `${reason}.`);
  const notAdded = failed.length === 1 ? `Could not add "${failed[0].name}": ${why(failed[0].reason)}`
    : sameReason ? `Could not add ${failed.length}: ${why(failed[0].reason)}`
      : `Could not add ${failed.length}. Each one says why.`;
  return { tone: added ? 'info' : 'error', text: done ? `${done}. ${notAdded}` : notAdded, failed: failed.map((f) => f.id) };
}
