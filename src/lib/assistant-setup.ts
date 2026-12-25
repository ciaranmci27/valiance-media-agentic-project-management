import { z } from 'zod';
import { hasPermission, isModuleEnabled, type AccessContext } from '@/lib/access-control';
import type { BriefSectionKey } from '@/lib/project-brief';
import type { AssistantSwitch, MyAssistantView } from '@/lib/assistant';

/**
 * Setting up your own assistant, in plain words: the steps of the full-screen
 * wizard at /setup/assistant, where each person's progress is kept
 * (assistant_preferences.setup, so it resumes on any device), the example
 * requests to try, asking an Owner for one, and what it remembers about you.
 * Client-safe: no server code here.
 *
 * The steps, one thing per screen (DESIGN.md Rule 18):
 * - name: its name and picture;
 * - help: what it helps with, each choice really turned on;
 * - email: connect and share an inbox, only when they want help with email;
 * - hello: a real message and its real reply. Optional: skipping it finishes setup too.
 */

/**
 * The stored step keys, also the API's (PATCH /api/workspace/assistant, v1
 * and MCP). They are older than the wizard's own steps, so they stay as they
 * are: chat (linking a chat account) is still accepted but is no step now.
 */
export const SETUP_STEPS = ['meet', 'inbox', 'may_do', 'chat', 'try'] as const;
export type SetupStep = (typeof SETUP_STEPS)[number];
export type SetupStepState = 'done' | 'skipped';

/** The wizard's steps, in order. */
export const WIZARD_STEPS = ['name', 'help', 'email', 'hello'] as const;
export type WizardStep = (typeof WIZARD_STEPS)[number];

export const WIZARD_STEP_LABELS: Record<WizardStep, string> = {
  name: 'Name it',
  help: 'What it does',
  email: 'Your email',
  hello: 'Say hello',
};

/** The stored key each wizard step is kept under. */
export const STORED_STEP: Record<WizardStep, SetupStep> = { name: 'meet', help: 'may_do', email: 'inbox', hello: 'try' };

/** Which stored steps may be skipped: only the optional ones. */
export const SKIPPABLE_STEPS: readonly SetupStep[] = ['inbox', 'chat', 'try'];

/** What is stored: each step's state, and when the person finished. */
export interface AssistantSetupStored {
  steps: Partial<Record<SetupStep, SetupStepState>>;
  finished_at: string | null;
  deferred?: boolean;
  /** Whether they want help with email. Missing: they have not said. */
  email?: boolean;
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
  return {
    steps, finished_at: finished,
    ...(value.deferred === true && !finished ? { deferred: true } : {}),
    ...(typeof value.email === 'boolean' ? { email: value.email } : {}),
  };
}

/** PATCH /api/workspace/assistant's setup: one step marked done or skipped (null clears it), or the whole setup started again. */
export const setupChangeSchema = z.union([
  z.object({
    step: z.enum(SETUP_STEPS),
    state: z.enum(['done', 'skipped']).nullable(),
  }).strict().refine((change) => change.state !== 'skipped' || SKIPPABLE_STEPS.includes(change.step), {
    message: `Only ${SKIPPABLE_STEPS.join(', ')} can be skipped`,
    path: ['state'],
  }),
  z.object({ reset: z.literal(true) }).strict(),
  z.object({ deferred: z.boolean() }).strict(),
  z.object({ email: z.boolean() }).strict(),
]);
export type SetupChange = z.infer<typeof setupChangeSchema>;

/**
 * A change applied to what is stored. Saying hello or skipping it (try) finishes setup and
 * stamps finished_at (at `now`), but only once the assistant's abilities have
 * loaded (`ready`): before that nobody could have chosen any.
 */
export function applySetupChange(current: AssistantSetupStored, change: SetupChange, now = new Date().toISOString(), ready = true): AssistantSetupStored {
  if ('reset' in change) return { steps: {}, finished_at: null };
  if ('deferred' in change) return { ...current, deferred: change.deferred };
  const kept: AssistantSetupStored = { steps: current.steps, finished_at: current.finished_at, ...(current.email === undefined ? {} : { email: current.email }) };
  const steps = { ...current.steps };
  if ('email' in change) {
    // Wanting email again opens a step they skipped before.
    if (change.email && steps.inbox === 'skipped') delete steps.inbox;
    return { ...kept, steps, email: change.email };
  }
  const { step, state } = change;
  if (state === null) delete steps[step];
  else steps[step] = state;
  if (step !== 'try') return { ...kept, steps };
  if (state === null) return { ...kept, steps, finished_at: null };
  if (!ready && !current.finished_at) {
    delete steps.try;
    return { ...kept, steps };
  }
  return { ...kept, steps, finished_at: current.finished_at ?? now };
}

type SetupView = Pick<MyAssistantView, 'assistant' | 'capabilities'>;

/**
 * Whether the server has said what this assistant can do. Until its key is
 * collected the lists come back empty, which means "not known yet", never
 * "it can do nothing".
 */
export function abilitiesLoaded({ assistant, capabilities }: SetupView): boolean {
  if (!assistant || !capabilities) return false;
  return capabilities.configurable.length > 0 || capabilities.inboxSetup || assistant.state === 'working';
}

export interface AssistantSetupStatus {
  /** They finished once, saying hello or skipping it. It stays finished whatever is offered later. */
  finished: boolean;
  /** Something only they can choose is still open. Saying hello never counts: it is optional. */
  needed: boolean;
  /** They chose Finish later. */
  deferred: boolean;
  /** The assistant's abilities have loaded: without them setup cannot be finished. */
  ready: boolean;
  /** The steps this person goes through, in order. */
  steps: { key: WizardStep; label: string; state: SetupStepState | null }[];
  /** The steps still open; empty once finished. */
  left: { key: WizardStep; label: string }[];
  /** Where the wizard opens: the first open step, or null once finished. */
  next: WizardStep | null;
}

/** Whether this person may connect an inbox of their own here at all. */
export function emailInWorkspace(access: AccessContext | null | undefined): boolean {
  return isModuleEnabled(access, 'inbox') && hasPermission(access, 'inbound_email.personal');
}

/** Whether they want help with email: what they said, else what they already use. */
export function wantsEmail({ assistant }: SetupView): boolean {
  if (!assistant) return false;
  return assistant.setup?.email ?? (assistant.setup?.steps.inbox === 'done' || assistant.preferences.switches.sort_inbox);
}

/**
 * Where a person stands with setting up their assistant, or null while they
 * have none. Only their own choice adds or removes a step (email); what the
 * assistant can do right now never does, so nothing vanishes while it starts.
 */
export function assistantSetupStatus(view: SetupView | null | undefined, access: AccessContext | null | undefined): AssistantSetupStatus | null {
  if (!view?.assistant) return null;
  const stored = view.assistant.setup ?? EMPTY_SETUP;
  const finished = !!stored.finished_at;
  const email = emailInWorkspace(access) && wantsEmail(view);
  const steps = WIZARD_STEPS.filter((key) => key !== 'email' || email)
    .map((key) => ({ key, label: WIZARD_STEP_LABELS[key], state: stored.steps[STORED_STEP[key]] ?? null }));
  // Without finished_at the last step is still open, whatever an older app stored.
  const left = finished ? [] : steps.filter(({ key, state }) => key === 'hello' || state === null).map(({ key, label }) => ({ key, label }));
  const needed = left.some(({ key }) => key !== 'hello');
  return { finished, needed, deferred: !finished && !!stored.deferred, ready: abilitiesLoaded(view), steps, left, next: left[0]?.key ?? null };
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
