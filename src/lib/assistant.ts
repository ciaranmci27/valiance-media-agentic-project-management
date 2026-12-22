import { z } from 'zod';
import { setupChangeSchema, type AssistantSetupStored } from '@/lib/assistant-setup';

/**
 * The personal Assistant as people see it: one plain page per person (My
 * Assistant), separate from the technical Agents area and from inbox
 * routing. Behind it is the person's personal agent (lib/personal-agents.ts);
 * nothing here names keys, scopes, templates or rules.
 *
 * The original switches and what each one does (the server enforces each, and
 * the agent's context pack says it in words):
 * - sort_inbox (default off): the assistant handles the person's own inbox.
 *   On, it becomes a handler of each of their personal inboxes and is given
 *   access to them, exactly as if they had shared the inbox with a helper; it
 *   then reads and sorts only those inboxes. Off removes both.
 * - create_tasks (default on): off, the server refuses every task the
 *   assistant tries to create, and its context says to suggest work to the
 *   person instead. Approval mode would not do: people without
 *   suggestions.manage could never approve what it proposed.
 * - draft_replies (default on): off, the server refuses the assistant's
 *   reply drafts.
 * - remind_me (default on): off, the server refuses reminders the assistant
 *   writes.
 * - remember (default off): on, the assistant keeps notes about the person
 *   in their own memory; off, the server refuses them and it reads none.
 *
 * Client-safe: no server code here.
 */

/** What the sidebar and the page call an assistant when the workspace names none. */
export const ASSISTANT_DEFAULT_LABEL = 'Assistant';
export const ASSISTANT_LABEL_MAX = 40;

export const assistantLabel = (label: string | null | undefined): string => label?.trim() || ASSISTANT_DEFAULT_LABEL;

// A setting can only narrow the person's, agent's and key's existing permissions.
// Keep the original preferences and ordinary reads. New writes require an opt-in.
export const DEFAULT_SWITCHES = {
  read_work: true, read_team: false, create_tasks: true, edit_tasks: true, assign_tasks: false,
  edit_work: false, manage_schedules: false, post_comments: false, share_files: false,
  remind_me: true, remember: false, read_attachments: true,
  inbox_comments: false, inbox_files: false, inbox_context: false, inbox_leads: false,
  sort_inbox: false, draft_replies: true, read_history: false, send_updates: false,
  read_portal: false, publish_portal: false,
  read_clients: true, edit_clients: false, read_sales: true, edit_sales: false,
  read_time: true, track_time: false, read_billing: true, draft_invoices: false, read_reports: false,
};
export type AssistantSwitch = keyof typeof DEFAULT_SWITCHES;
export type AssistantSwitches = Record<AssistantSwitch, boolean>;
export const ASSISTANT_SWITCHES = Object.keys(DEFAULT_SWITCHES) as AssistantSwitch[];

// Keep narrow sorting permissions separate from the corresponding direct tools.
// A broader choice replaces its narrower one, so switching it off revokes both.
export const INBOX_PLAN_OPTIONS = [
  ['comments.create', 'inbox_comments', 'post_comments'],
  ['files.upload', 'inbox_files', 'share_files'],
  ['project_context.write', 'inbox_context', 'edit_work'],
  ['leads.edit', 'inbox_leads', 'edit_sales'],
] as const;

export const SWITCH_GROUPS: { label: string; switches: AssistantSwitch[] }[] = [
  { label: 'Projects and tasks', switches: ['read_work', 'read_team', 'create_tasks', 'edit_tasks', 'assign_tasks', 'edit_work', 'manage_schedules', 'post_comments', 'share_files'] },
  { label: 'Personal assistance', switches: ['remind_me', 'remember', 'read_attachments'] },
  { label: 'Inbox', switches: ['sort_inbox', 'draft_replies', 'inbox_comments', 'inbox_files', 'inbox_context', 'inbox_leads'] },
  { label: 'Contacts', switches: ['read_clients', 'edit_clients'] },
  { label: 'Sales', switches: ['read_sales', 'edit_sales'] },
  { label: 'Time', switches: ['read_time', 'track_time'] },
  { label: 'Client updates', switches: ['read_history', 'send_updates'] },
  { label: 'Client portal', switches: ['read_portal', 'publish_portal'] },
  { label: 'Billing', switches: ['read_billing', 'draft_invoices', 'read_reports'] },
];

export interface AssistantCapabilities {
  configurable: AssistantSwitch[];
  enabled: AssistantSwitch[];
  revocable: AssistantSwitch[];
  actions: string[];
  inboxSetup: boolean;
}

/** Each switch for people: its label and one line on what it does. */
export const SWITCH_WORDS: Record<AssistantSwitch, { label: string; help: string }> = {
  read_work: { label: 'Read work', help: 'Looks up only the work you and your assistant can both access.' },
  read_team: { label: 'Look up teammates', help: 'Finds names, email addresses and roles in your team directory. Assigning tasks needs separate access.' },
  edit_tasks: { label: 'Update tasks', help: 'Changes existing tasks and subtasks within your access.' },
  assign_tasks: { label: 'Assign tasks', help: 'Sets who is responsible for a task.' },
  edit_work: { label: 'Organize projects', help: 'Updates projects, sections, notes and goals.' },
  manage_schedules: { label: 'Plan recurring work', help: 'Manages templates, repeating tasks and schedules.' },
  post_comments: { label: 'Post comments', help: 'Adds comments to your tasks.' },
  share_files: { label: 'Attach files', help: 'Adds files to work you can edit.' },
  read_attachments: { label: 'Read chat attachments', help: 'Opens files you share in your private chat.' },
  read_history: { label: 'Read client history', help: 'Looks up project communications.' },
  send_updates: { label: 'Email clients', help: 'Sends a project summary only after you approve it.' },
  read_portal: { label: 'Read portal updates', help: 'Checks what clients can see on their portal.' },
  publish_portal: { label: 'Publish portal updates', help: 'Posts client updates only after you approve them.' },
  read_clients: { label: 'Look up contacts', help: 'Finds people and companies you can see.' },
  edit_clients: { label: 'Update contacts', help: 'Creates and edits contact records.' },
  read_sales: { label: 'Read leads and proposals', help: 'Checks the sales work you can see.' },
  edit_sales: { label: 'Update sales work', help: 'Creates and edits leads and proposals.' },
  read_time: { label: 'Read tracked time', help: 'Looks up time entries you can see.' },
  track_time: { label: 'Track time', help: 'Logs time and manages timers. Hour approvals stay with people.' },
  read_billing: { label: 'Read billing details', help: 'Checks invoices, payment history and retainers you can see.' },
  draft_invoices: { label: 'Prepare invoice drafts', help: 'Saves an unsent draft only after you approve it in My Tasks.' },
  read_reports: { label: 'Read billing reports', help: 'Checks earned work across projects you can see.' },
  inbox_comments: { label: 'Comment from email', help: 'Adds task comments while sorting your inbox.' },
  inbox_files: { label: 'Attach files from email', help: 'Adds mail attachments to tasks while sorting.' },
  inbox_context: { label: 'Save notes from email', help: 'Adds project notes while sorting your inbox.' },
  inbox_leads: { label: 'Record leads from email', help: 'Adds leads and logs interactions while sorting.' },
  sort_inbox: { label: 'Sort my inbox', help: 'Reads your own inbox and files what arrives.' },
  create_tasks: { label: 'Create tasks for me', help: 'Turns what you ask for into tasks.' },
  draft_replies: { label: 'Draft replies', help: 'Drafts replies for you to review and send. With sorting off, it reads only the emails you request drafts for.' },
  remind_me: { label: 'Remind me', help: 'Sets reminders so nothing slips.' },
  remember: { label: 'Remember things for me', help: 'Keeps notes about how you work. Review or delete them in Memory.' },
};

export const ASSISTANT_TONES = ['warm', 'brief', 'formal'] as const;
export type AssistantTone = (typeof ASSISTANT_TONES)[number];

export const TONE_WORDS: Record<AssistantTone, { label: string; says: string }> = {
  warm: { label: 'Warm', says: 'Write warmly and plainly, like a helpful colleague.' },
  brief: { label: 'Brief', says: 'Keep every message short: the answer first, no small talk.' },
  formal: { label: 'Formal', says: 'Write in a polite, professional register.' },
};

export const PERSONALITY_MAX = 1000;
export const AVATAR_TONES = 8;

/** Stored switches as they read: anything missing or not a boolean is the default. */
export function readSwitches(stored: unknown): AssistantSwitches {
  const value = stored && typeof stored === 'object' && !Array.isArray(stored) ? (stored as Record<string, unknown>) : {};
  const out = { ...DEFAULT_SWITCHES };
  for (const key of ASSISTANT_SWITCHES) if (typeof value[key] === 'boolean') out[key] = value[key] as boolean;
  // An existing sorter had these plan options before individual controls
  // existed. Never infer a direct grant, or override any recorded choice.
  for (const [, narrow, broad] of INBOX_PLAN_OPTIONS) {
    if (out[broad]) out[narrow] = false;
    else if (value.sort_inbox === true && !('read_work' in value) && !(broad in value) && !(narrow in value)) out[narrow] = true;
  }
  return out;
}

export function readTone(stored: unknown): AssistantTone {
  return (ASSISTANT_TONES as readonly string[]).includes(stored as string) ? (stored as AssistantTone) : 'warm';
}

export interface AssistantPreferences {
  tone: AssistantTone;
  personality: string | null;
  avatar_tone: number | null;
  switches: AssistantSwitches;
}

export const DEFAULT_PREFERENCES: AssistantPreferences = { tone: 'warm', personality: null, avatar_tone: null, switches: DEFAULT_SWITCHES };

/**
 * What a person's settings tell their assistant, in plain words, for its
 * context pack. One line per setting; each switch that is off says what the
 * server will refuse, so the agent never tries.
 */
export function preferencesToContext(prefs: AssistantPreferences, personName: string, separateStyle = false, capabilities?: AssistantCapabilities): string[] {
  const lines = separateStyle ? [] : [TONE_WORDS[prefs.tone].says];
  if (!separateStyle && prefs.personality?.trim()) lines.push(`${personName} says about how they like to work: ${prefs.personality.replace(/\s+/g, ' ').trim()}`);
  if (capabilities) {
    for (const key of capabilities.enabled) lines.push(SWITCH_WORDS[key].label + ' is on. ' + SWITCH_WORDS[key].help);
    if (capabilities.configurable.includes('create_tasks') && !prefs.switches.create_tasks) {
      lines.push('Create tasks for me is off. Never create tasks.');
    }
    return lines;
  }
  lines.push(prefs.switches.sort_inbox
    ? `Sort my inbox is on: you handle ${personName}'s own inbox. Read it and file what arrives; only their personal inboxes, nothing shared.`
    : `Sort my inbox is off: leave ${personName}'s inbox alone.`);
  lines.push(prefs.switches.create_tasks
    ? `Create tasks for me is on: turn what ${personName} asks for into tasks.`
    : `Create tasks for me is off: never create tasks (the app refuses them). Suggest the work to ${personName} instead.`);
  lines.push(prefs.switches.draft_replies
    ? 'Draft replies is on: write reply drafts when asked.'
    : 'Draft replies is off: do not write reply drafts (the app refuses them).');
  lines.push(prefs.switches.remind_me
    ? `Remind me is on: set reminders for ${personName} so nothing slips.`
    : `Remind me is off: do not set reminders (the app refuses them).`);
  lines.push(prefs.switches.remember
    ? `Remember things for me is on: save what ${personName} wants remembered with add_context (scope_type member, scope_id the works_for id); it is theirs, and only you and they see it.`
    : `Remember things for me is off: do not save notes about ${personName} (the app refuses them).`);
  return lines;
}

/** PATCH /api/workspace/assistant: what a person changes about their own assistant. */
export const updateMyAssistantSchema = z.object({
  name: z.string().trim().min(1, 'Give it a name').max(60, 'At most 60 characters').optional(),
  tone: z.enum(ASSISTANT_TONES).optional(),
  personality: z.string().trim().max(PERSONALITY_MAX, `At most ${PERSONALITY_MAX} characters`).nullable().optional(),
  avatar_tone: z.number().int().min(1).max(AVATAR_TONES).nullable().optional(),
  switches: z.object(Object.fromEntries(ASSISTANT_SWITCHES.map((key) => [key, z.boolean().optional()])) as Record<AssistantSwitch, z.ZodOptional<z.ZodBoolean>>).strict().optional(),
  paused: z.boolean().optional(),
  /** The setup wizard's progress: one step done or skipped (null clears it), or { reset: true } to start again. */
  setup: setupChangeSchema.optional(),
}).strict().refine((body) => Object.keys(body).length > 0, 'Send something to change');
export type UpdateMyAssistant = z.infer<typeof updateMyAssistantSchema>;

/** PATCH /api/workspace/assistants/settings: the workspace switch and name (Owner). */
export const assistantSettingsSchema = z.object({
  enabled: z.boolean().optional(),
  label: z.string().trim().max(ASSISTANT_LABEL_MAX, `At most ${ASSISTANT_LABEL_MAX} characters`).regex(/^[^\r\n]*$/, 'One line').nullable().optional(),
}).strict().refine((body) => Object.keys(body).length > 0, 'Send enabled or label');

/** POST /api/workspace/assistant/undo: one thing the assistant did, taken back. */
export const assistantUndoSchema = z.object({
  /** task_restore: a task it made, back out of Trash. */
  kind: z.enum(['task_created', 'task_completed', 'inbox_sorted', 'task_restore']),
  id: z.uuid('id must be an id'),
}).strict();
export type AssistantUndo = z.infer<typeof assistantUndoSchema>;

// ── State ─────────────────────────────────────────────────────────────────

/**
 * How the assistant is, in one word for the page:
 * - working: running.
 * - paused: its person paused it (they can resume it).
 * - on_hold: deliberate, so nobody is told it is broken; it picks up again
 *   once lifted: assistants are off for the workspace, an admin paused it
 *   (suspended it), every agent is paused (the kill switch), or someone
 *   paused this agent on its agent page. When its host has also stopped
 *   reporting (the same rule as broken offline), it says so (hostDown) and
 *   the admins are told, since resuming alone will not bring it back. A
 *   pause by an admin never reads host down: its keys stop with it, so its
 *   host cannot report.
 * - getting_ready: just made, its harness has not collected its key yet.
 * - broken: no key after the grace period (never connected, or its key
 *   expired or was revoked), or its host stopped reporting well past its
 *   interval. The page says it is not working and why, and who fixes it.
 */
export type AssistantState = 'working' | 'paused' | 'on_hold' | 'getting_ready' | 'broken';
export type BrokenReason = 'no_key' | 'key_lapsed' | 'offline';
/** budget_used_up: an AI budget that applies to it is used up this month (src/lib/api/ai-budgets.ts); it is back when one is extended, raised or removed, or next month. */
export type HoldReason = 'assistants_off' | 'paused_by_admin' | 'agents_paused' | 'agent_paused' | 'budget_used_up';
export type AssistantReason = BrokenReason | HoldReason;

/** A state with its reason: broken and on_hold always say why, the rest never do. */
export type AssistantStatus =
  | { state: 'broken'; reason: BrokenReason }
  | { state: 'on_hold'; reason: HoldReason; hostDown?: true }
  | { state: 'working' | 'paused' | 'getting_ready'; reason: null };

/** A new assistant has this long to get its key before it reads as broken. */
export const KEY_GRACE_MS = 15 * 60_000;
/** Offline: the host's last report is older than this many expected intervals. */
export const OFFLINE_INTERVALS = 3;

export interface AssistantStateInput {
  status: string | null;
  suspendedBy: string | null;
  /** When it was suspended (team_members.suspended_at): when a pause began. */
  suspendedAt?: string | null;
  personId: string;
  liveKeys: number;
  /** When its newest key was made, revoked or not: a no_key spell begins after it. */
  lastKeyAt?: string | null;
  createdAt: string;
  health: { reportedAt: string; intervalSeconds: number } | null;
  /** Assistants are switched off for the workspace (business_settings.assistants_enabled); personal agents only. */
  assistantsOff?: boolean;
  /** The workspace kill switch (business_settings.agents_paused_at). */
  workspacePausedAt?: string | null;
  /** This agent paused on its agent page (team_members.agent_paused_at). */
  agentPausedAt?: string | null;
  /** When an AI budget that applies to it was used up this month (pm.ai_budget_periods.reached_at), or null. */
  budgetReachedAt?: string | null;
  now?: number;
}

/** Its host stopped reporting: the last report is older than OFFLINE_INTERVALS of its promised intervals. No report yet is not silence. */
function hostSilent(health: AssistantStateInput['health'], now: number): boolean {
  return !!health && now - new Date(health.reportedAt).getTime() > OFFLINE_INTERVALS * health.intervalSeconds * 1000;
}

export function assistantState(input: AssistantStateInput): AssistantStatus {
  const now = input.now ?? Date.now();
  if (input.status === 'suspended') {
    // Its person's pause is theirs to lift; anyone else's is a hold. A
    // suspended agent's keys stop, so its host cannot report: never host down.
    return input.suspendedBy === input.personId ? { state: 'paused', reason: null } : { state: 'on_hold', reason: 'paused_by_admin' };
  }
  const hold = (reason: HoldReason): AssistantStatus =>
    hostSilent(input.health, now) ? { state: 'on_hold', reason, hostDown: true } : { state: 'on_hold', reason };
  if (input.assistantsOff) return hold('assistants_off');
  if (input.workspacePausedAt) return hold('agents_paused');
  if (input.agentPausedAt) return hold('agent_paused');
  if (input.budgetReachedAt) return hold('budget_used_up');
  if (input.liveKeys === 0) {
    // It had a key once: that key ran out or was revoked, no grace.
    if (input.lastKeyAt) return { state: 'broken', reason: 'key_lapsed' };
    return now - new Date(input.createdAt).getTime() < KEY_GRACE_MS ? { state: 'getting_ready', reason: null } : { state: 'broken', reason: 'no_key' };
  }
  if (hostSilent(input.health, now)) return { state: 'broken', reason: 'offline' };
  return { state: 'working', reason: null };
}

/**
 * When the spell behind a state began, so "once per hold" can tell one spell
 * from the next: the pause's own stamp, the newest key for no_key, the last
 * report for offline. Null for working and getting ready, and for
 * assistants off (the switch keeps no time). It only names the start of what
 * assistantState decided; it never decides a state itself.
 */
export function assistantStateSince(input: AssistantStateInput, status: AssistantStatus): string | null {
  if (status.state === 'paused') return input.suspendedAt ?? null;
  if (status.state === 'on_hold') {
    if (status.reason === 'paused_by_admin') return input.suspendedAt ?? null;
    if (status.reason === 'assistants_off') return null;
    if (status.reason === 'budget_used_up') return input.budgetReachedAt ?? null;
    return (status.reason === 'agents_paused' ? input.workspacePausedAt : input.agentPausedAt) ?? null;
  }
  if (status.state !== 'broken') return null;
  if (status.reason === 'no_key' || status.reason === 'key_lapsed') return input.lastKeyAt ?? input.createdAt;
  return input.health?.reportedAt ?? null;
}

export const BROKEN_WORDS: Record<BrokenReason, string> = {
  no_key: 'It was never connected to the service that runs it.',
  key_lapsed: 'Its key expired or was revoked.',
  offline: 'The service that runs it stopped reporting.',
};

const ADMIN_PAUSED_PERSON = 'An admin paused your assistant. It starts again when they resume it.';

/** Why it is on hold, for the person (My Assistant) and the Owner (Settings > Assistants). */
export const HOLD_WORDS: Record<HoldReason, { person: string; owner: string }> = {
  assistants_off: {
    person: 'Assistants are switched off for everyone right now. Yours starts again when an Owner turns them back on.',
    owner: 'Assistants are off.',
  },
  paused_by_admin: {
    person: ADMIN_PAUSED_PERSON,
    owner: 'Paused by an admin.',
  },
  agents_paused: {
    person: 'All AI here is paused for now, yours too. It starts again when an Owner resumes it.',
    owner: 'Every agent is paused.',
  },
  agent_paused: {
    person: ADMIN_PAUSED_PERSON,
    owner: 'Paused on its agent page.',
  },
  budget_used_up: {
    person: 'This month\'s AI budget is used up. Your assistant is back when someone who manages AI budgets extends it, or next month.',
    owner: 'Budget used up.',
  },
};

/** On hold, and its host stopped reporting too: the person's page and Settings > Assistants > Status say this. */
export const HOST_DOWN_WORDS = 'On hold, and the service that runs it is not responding.';

/** The state in a word or two, for the person's own page. */
export const PERSON_STATE_WORDS: Record<AssistantState, string> = {
  working: 'Working for you',
  paused: 'Paused by you',
  on_hold: 'On hold',
  getting_ready: 'Getting ready',
  broken: 'Not working',
};

/**
 * Who fixes an assistant that is not working, as the person reads it:
 * admin, when someone else was told; settings, when nobody else could be
 * (the person is an Owner, or no other admin is there to tell).
 */
export type AssistantFixer = 'admin' | 'settings';

/** The line after why: an admin was told, or where the person fixes it themselves. */
export const fixerWords = (fixer: AssistantFixer): string =>
  fixer === 'admin' ? 'Your admin has been told.' : 'Fix it in AI > Setup.';

/** One plain line on why, for a row that has a reason. */
export const reasonWords = (reason: AssistantReason): string =>
  reason in HOLD_WORDS ? HOLD_WORDS[reason as HoldReason].owner : BROKEN_WORDS[reason as BrokenReason];

/** Where an Owner turns assistants on or off: AI > Setup. */
export const ASSISTANTS_SETUP_HREF = '/ai?tab=setup';

/** Where an admin fixes a broken assistant: its AI server, on Settings > Assistants. */
export const ASSISTANT_SERVICE_ANCHOR = 'assistant-service';
export const ASSISTANT_SERVICE_HREF = `/ai?tab=setup#${ASSISTANT_SERVICE_ANCHOR}`;

/** The published guide to assistants and their AI server. */
export const ASSISTANTS_DOCS_URL = 'https://github.com/ciaranmci27/valiance-media-agentic-project-management/blob/main/docs/agents/assistants.md';

/** The key scopes the AI server always needs besides its templates' own: collecting keys, and one webhook per setup. */
export const ASSISTANT_SERVICE_SCOPES = ['assistants.provision', 'webhooks.manage'] as const;

/**
 * The AI server, as Settings > Assistants shows it:
 * - none: no live key carries assistants.provision.
 * - waiting: a key exists, but no assistant's key was collected with it yet.
 * - connected: it collected at least one assistant's key.
 */
export interface AssistantServiceView {
  state: 'none' | 'waiting' | 'connected';
  /** Live keys that carry assistants.provision: never a secret. */
  keys: { id: string; name: string; prefix: string; created_at: string; last_used_at: string | null }[];
  /** When it first collected an assistant's key, if it has. */
  first_collected_at: string | null;
  /** How many assistants hold a live key it collected. */
  collected: number;
}

// ── What the page reads ───────────────────────────────────────────────────

export interface ChatConnectionCard {
  id: string;
  provider: string;
  provider_label: string;
  display_name: string;
  bot_handle: string | null;
  /** The provider workspace (a Slack team) the bot lives in: a linked account matches it. */
  workspace_id: string | null;
  /** A link that opens a chat with the bot, when the provider has one. */
  open_url: string | null;
  /** Switched off by an Owner: listed with an Off tag, and the bot answers that it is off. */
  enabled: boolean;
}

/** The person's linked account for a chat app, if they linked one (the sidebar's AI nudge reads it too). */
export function linkedFor<T extends { provider: string; workspace_id: string | null; verified: boolean }>(connection: ChatConnectionCard, identities: T[]): T | undefined {
  return identities.find((identity) => identity.provider === connection.provider && identity.verified
    && (connection.workspace_id === null || identity.workspace_id === connection.workspace_id));
}

/** One unlink action per identity, even when it reaches more than one bot. */
export function chatAccountGroups<T extends { id: string; provider: string; workspace_id: string | null; verified: boolean }>(
  connections: ChatConnectionCard[], identities: T[], setup = false,
) {
  const byAccount = new Map<string, ChatConnectionCard[]>();
  const available: ChatConnectionCard[] = [];
  for (const connection of connections) {
    const linked = linkedFor(connection, identities);
    if (!linked) available.push(connection);
    else byAccount.set(linked.id, [...(byAccount.get(linked.id) ?? []), connection]);
  }
  const accounts = identities.filter((identity) => !setup || byAccount.has(identity.id))
    .map((identity) => ({ identity, connections: byAccount.get(identity.id) ?? [] }));
  return { accounts, available };
}

export interface MyAssistantView {
  capabilities?: AssistantCapabilities;
  enabled: boolean;
  label: string;
  /** The AI agents module: assistants run on it. */
  agents_on: boolean;
  assistant: null | {
    id: string;
    name: string;
    avatar_url?: string | null;
    avatar_tone: number | null;
    state: AssistantState;
    reason: AssistantReason | null;
    /** On hold, and its host stopped reporting (HOST_DOWN_WORDS). */
    host_down?: boolean;
    /** Not working (or host down): who fixes it, as the person reads it. */
    fixer: AssistantFixer;
    preferences: AssistantPreferences;
    /** Whether the person has a personal inbox for "Sort my inbox" to handle. */
    has_personal_inbox: boolean;
    inbox_sorting?: import('./communications/inbox-types').PersonalInboxSorting;
    /** How far they are through setting it up (lib/assistant-setup.ts); empty before the update that stores it. */
    setup?: AssistantSetupStored;
  };
  connections: ChatConnectionCard[];
}

export type ActivityKind = 'task_created' | 'task_completed' | 'inbox_sorted' | 'run' | 'event';

export interface AssistantActivityItem {
  id: string;
  kind: ActivityKind;
  at: string;
  /** One plain line: "Created a task: Call the bank". */
  text: string;
  /** Where it opens, when somewhere does. */
  href: string | null;
  /** The undo for it, or null when nothing can be taken back. */
  undo: AssistantUndo | null;
  /** A task it made that is now in Trash: the way back. */
  restore?: AssistantUndo | null;
  /** Already undone (a task back out of Trash, a sort undone). */
  undone?: boolean;
}

export interface AssistantDraft {
  id: string;
  message_id?: string;
  thread_id: string;
  subject: string | null;
  completed_at: string | null;
}

export interface AssistantActivity {
  items: AssistantActivityItem[];
  drafts: AssistantDraft[];
}

/** Owner's status list: one row per personal agent. */
export interface AssistantStatusRow {
  id: string;
  name: string;
  person: { id: string; name: string };
  state: AssistantState;
  reason: AssistantReason | null;
  /** On hold, and its host stopped reporting (HOST_DOWN_WORDS). */
  host_down?: boolean;
  created_at: string;
}

/** An assistant setup as Settings > Assistants reads it (GET /api/workspace/assistants/setups). */
export interface AssistantSetupView {
  id: string;
  match_role: string | null;
  match_group_id: string | null;
  match_group_name: string | null;
  template_key: string;
  template_label: string | null;
  enabled: boolean;
  created_at: string;
  /** Set when the setup cannot be used (its template is gone, or its feature is off). */
  skipped_reason?: string | null;
}

/** POST /api/workspace/assistants/provision's answer, as the preview reads it. */
export interface ProvisionPreview {
  dry_run: boolean;
  agents: { person: { id: string; name: string }; agent_id: string | null; setup_id: string; template_key: string }[];
  total_missing: number;
  remaining: number;
  next_after: string | null;
  skipped_setups: { setup_id: string; template_key: string; reason: string }[];
}

/** Why a setup cannot give anyone an assistant, in plain words. */
export const SKIPPED_SETUP_WORDS: Record<string, string> = {
  unknown_template: 'Its template is gone, so nobody gets an assistant from it.',
  module_off: "Its template needs a feature that is off, so it can't be used.",
};
export const skippedSetupWords = (reason: string): string => SKIPPED_SETUP_WORDS[reason] ?? "It can't be used right now.";
