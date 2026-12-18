import { z } from 'zod';
import type { BriefSectionKey } from '@/lib/project-brief';
import type { AssistantSwitch, MyAssistantView } from '@/lib/assistant';

/**
 * Setting up your own assistant, in plain words: the steps of the
 * wizard on AI > Your assistant, where each person's progress is kept
 * (assistant_preferences.setup, so it resumes on any device), what it does
 * and does not do, the example requests to try, asking an Owner for one, and
 * what it remembers about you. Client-safe: no server code here.
 *
 * The steps, one thing per screen (DESIGN.md Rule 18):
 * - meet: choose a useful first request, without leaving PM;
 * - inbox: verify forwarding and choose which mail to share. It comes before
 *   may_do, so Sort my inbox can be turned on there;
 * - may_do: what it may do for you (eligible switches, plain words);
 * - chat: where you talk to it: the app always, and a chat app if linked;
 * - try: example requests that open the chat with the words filled in.
 */

export const SETUP_STEPS = ['meet', 'inbox', 'may_do', 'chat', 'try'] as const;
export type SetupStep = (typeof SETUP_STEPS)[number];
export type SetupStepState = 'done' | 'skipped';

export const SETUP_STEP_LABELS: Record<SetupStep, string> = {
  meet: 'Your goal',
  may_do: 'What it may do',
  inbox: 'Your inbox',
  chat: 'Where you talk',
  try: 'Review',
};

/** Which steps a step may be skipped from: only the optional ones. */
export const SKIPPABLE_STEPS: readonly SetupStep[] = ['inbox', 'chat'];

/** What is stored: each step's state, and when the person finished. */
export interface AssistantSetupStored {
  steps: Partial<Record<SetupStep, SetupStepState>>;
  finished_at: string | null;
  deferred?: boolean;
}

export const EMPTY_SETUP: AssistantSetupStored = { steps: {}, finished_at: null };

/** Stored setup as it reads: anything unknown is dropped, so an old or odd row never breaks the page. */
export function readSetup(stored: unknown): AssistantSetupStored {
  const value = stored && typeof stored === 'object' && !Array.isArray(stored) ? (stored as Record<string, unknown>) : {};
  const raw = value.steps && typeof value.steps === 'object' && !Array.isArray(value.steps) ? (value.steps as Record<string, unknown>) : {};
  const steps: AssistantSetupStored['steps'] = {};
  for (const step of SETUP_STEPS) {
    const state = raw[step];
    if (state === 'done' || (state === 'skipped' && SKIPPABLE_STEPS.includes(step))) steps[step] = state;
  }
  const finished = typeof value.finished_at === 'string' && !Number.isNaN(Date.parse(value.finished_at)) ? value.finished_at : null;
  return { steps, finished_at: finished, ...(value.deferred === true && !finished ? { deferred: true } : {}) };
}

/** PATCH /api/workspace/assistant's setup: one step marked done or skipped (null clears it), or the whole setup started again. */
export const setupChangeSchema = z.union([
  z.object({
    step: z.enum(SETUP_STEPS),
    state: z.enum(['done', 'skipped']).nullable(),
  }).strict().refine((change) => change.state !== 'skipped' || SKIPPABLE_STEPS.includes(change.step), {
    message: `Only ${SKIPPABLE_STEPS.join(' and ')} can be skipped`,
    path: ['state'],
  }),
  z.object({ reset: z.literal(true) }).strict(),
  z.object({ deferred: z.boolean() }).strict(),
]);
export type SetupChange = z.infer<typeof setupChangeSchema>;

/** A change applied to what is stored; finishing the last open step stamps finished_at (at `now`). */
export function applySetupChange(current: AssistantSetupStored, change: SetupChange, now = new Date().toISOString()): AssistantSetupStored {
  if ('reset' in change) return { steps: {}, finished_at: null };
  if ('deferred' in change) return { ...current, deferred: change.deferred };
  const steps = { ...current.steps };
  if (change.state === null) delete steps[change.step];
  else steps[change.step] = change.state;
  const finished = change.step === 'try' && change.state === 'done' ? current.finished_at ?? now : change.step === 'try' && change.state === null ? null : current.finished_at;
  return { steps, finished_at: finished };
}

/** What the wizard knows about the person beyond what they stored. */
export interface SetupFacts {
  /** The person has an address. This alone never verifies forwarding. */
  hasInbox: boolean;
  /** Connected or eligible to connect, according to the assistant policy. */
  inboxAvailable: boolean;
  hasControls?: boolean;
  /** They linked a chat account the assistant answers on. */
  chatLinked: boolean;
  chatAvailable?: boolean;
}

export interface SetupProgress {
  /** The steps this person goes through, in order (inbox left out when the workspace has no Inbox). */
  steps: { key: SetupStep; label: string; state: SetupStepState | null }[];
  /** Steps done or skipped. */
  handled: number;
  total: number;
  /** The first step still open, or null when every one is done or skipped. */
  next: SetupStep | null;
  finished: boolean;
}

/**
 * Where the person stands: a step is done when they said so, or when the app
 * already sees it done (a chat account they linked).
 * Setup is finished once every step is done or skipped.
 */
export function setupProgress(stored: AssistantSetupStored, facts: SetupFacts): SetupProgress {
  // Newly available options belong in Settings once setup is complete.
  const keys = SETUP_STEPS.filter((step) => {
    if (step === 'inbox') return facts.inboxAvailable && (!stored.finished_at || !!stored.steps.inbox);
    if (step === 'chat') return facts.chatAvailable !== false && (!stored.finished_at || !!stored.steps.chat || facts.chatLinked);
    if (step === 'may_do') return facts.hasControls !== false && (!stored.finished_at || !!stored.steps.may_do);
    return true;
  });
  const steps = keys.map((key) => {
    let state: SetupStepState | null = stored.steps[key] ?? null;
    if (key === 'chat' && facts.chatLinked) state = 'done';
    return { key, label: SETUP_STEP_LABELS[key], state };
  });
  const handled = steps.filter((step) => step.state !== null).length;
  const next = steps.find((step) => step.state === null)?.key ?? null;
  return { steps, handled, total: steps.length, next, finished: next === null };
}

// ── What it is, does and does not ─────────────────────────────────────────

/** The one line on how a personal assistant differs from the company's agents. */
export const ASSISTANT_VS_COMPANY = 'It works only for you, inside what you can see. Company AI works for the whole team.';

/** Examples describe actual tools. A single switch can cover several unrelated read actions. */
export function assistantExamples(capabilities: MyAssistantView['capabilities'], feature?: AssistantSwitch): string[] {
  if (!capabilities) return [];
  const { actions } = capabilities;
  const enabled = capabilities.enabled.filter(key => !feature || key === feature);
  const examples: string[] = [];
  if (enabled.includes('read_work') && actions.includes('tasks.read')) examples.push('What needs my attention today?');
  if (enabled.includes('sort_inbox') && actions.includes('inbox.read')) examples.push('Summarize my inbox now');
  if (enabled.includes('remind_me') && actions.includes('reminders.create')) examples.push('Remind me tomorrow at 9 to send the weekly update');
  if (enabled.includes('create_tasks') && actions.includes('tasks.create')) examples.push('Add a task to send my weekly update on Friday');
  if (enabled.includes('read_work') && actions.includes('projects.read')) examples.push('Which projects can I see?');
  if (enabled.includes('read_billing') && actions.includes('invoices.read')) examples.push('Which invoices need my attention?');
  if (enabled.includes('remember') && actions.includes('memory.write')) examples.push('Remember that I prefer short updates');
  return examples.slice(0, 3);
}

// ── Asking for one ────────────────────────────────────────────────────────

/** The approval an Owner decides to give someone their assistant; made only by the app. */
export const ASSISTANT_CREATE_ACTION = 'assistant.create';

/**
 * Asking an Owner for an assistant, as the person sees it:
 * - none: they may ask;
 * - pending: they asked and no Owner has decided yet;
 * - declined: an Owner said no to their last ask (they may ask again);
 * - unavailable: asking does not apply (reason says why).
 */
export type AssistantRequestState = 'none' | 'pending' | 'declined' | 'unavailable';
export type AssistantRequestUnavailable = 'agent' | 'guest' | 'agents_off' | 'assistants_off' | 'has_assistant' | 'owner' | 'no_owner';

export interface AssistantRequestView {
  state: AssistantRequestState;
  /** When they asked (pending), or when it was declined. */
  at: string | null;
  reason: AssistantRequestUnavailable | null;
}

/** Point back to an existing request instead of inviting another one. */
export function assistantRequestHint(request?: AssistantRequestView | null) {
  if (request?.state === 'pending') return { summary: 'Waiting for an owner to approve your request.', action: 'View request' };
  if (request?.state === 'declined') return { summary: 'Your request was declined. You can ask again.', action: 'View request' };
  if (request?.state === 'unavailable') return { summary: 'Assistant requests are unavailable.', action: 'View details' };
  return { summary: 'Get a personal assistant for your work.', action: 'Get started' };
}

// ── What it remembers ─────────────────────────────────────────────────────

/** Memory groups, named for the person (the store's sections underneath). */
export const MEMORY_GROUP_LABELS: Record<BriefSectionKey, string> = {
  overview: 'About you',
  rules: 'How you like things done',
  decisions: 'Decisions you made',
  links: 'Links',
  glossary: 'Words you use',
  history: 'From before',
};

export interface AssistantMemoryEntry {
  id: string;
  content: string;
  /** Who wrote it: you, or your assistant. */
  written_by: 'you' | 'assistant';
  created_at: string;
  updated_at: string;
}

export interface AssistantMemoryView {
  /** Whether "Remember things for me" is on (null: no assistant). */
  remembering: boolean | null;
  total: number;
  groups: { key: BriefSectionKey; label: string; entries: AssistantMemoryEntry[] }[];
  /**
   * Notes forgotten inside the undo window (MEMORY_UNDO_HOURS), so Undo
   * outlives a reload and a second Forget: their ids (restoreMemory brings
   * them back), how many, when the newest was forgotten and when the oldest
   * goes for good, and the same per group.
   */
  forgotten: AssistantForgottenMemories;
}

export interface AssistantForgottenMemories {
  count: number;
  ids: string[];
  /** When the newest of them was forgotten. */
  forgotten_at: string | null;
  /** When the first of them is deleted for good (oldest forgotten + MEMORY_UNDO_HOURS). */
  gone_at: string | null;
  groups: { key: BriefSectionKey; label: string; ids: string[] }[];
}

export const NO_FORGOTTEN: AssistantForgottenMemories = { count: 0, ids: [], forgotten_at: null, gone_at: null, groups: [] };

/** At most this many memories are listed, newest first per group. */
export const MEMORY_LIST_MAX = 500;
/** At most this many are forgotten or brought back in one call. */
export const MEMORY_CHANGE_MAX = 500;
/** Forgotten memories can be brought back for this long, then are deleted for good. */
export const MEMORY_UNDO_HOURS = 24;

const memoryIds = z.array(z.uuid('Each id must be a memory id')).min(1, 'Send at least one id').max(MEMORY_CHANGE_MAX, `At most ${MEMORY_CHANGE_MAX} at once`);

/** POST .../memory/forget: these memories, or every one (all true). */
export const forgetMemorySchema = z.union([
  z.object({ entry_ids: memoryIds }).strict(),
  z.object({ all: z.literal(true) }).strict(),
]);
export type ForgetMemory = z.infer<typeof forgetMemorySchema>;

/** POST .../memory/restore: forgotten memories back (the Undo). */
export const restoreMemorySchema = z.object({ entry_ids: memoryIds }).strict();
export type RestoreMemory = z.infer<typeof restoreMemorySchema>;
