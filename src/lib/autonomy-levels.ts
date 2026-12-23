import { heldReceipt, isSensitiveWrite, legacyWriteReview, needsWriteReview, previewIsWhole, readablePreview, RECEIPT_EFFECT, reviewText, type WriteReview } from './agent-write-preview';
import { isProjectViewWrite } from './agent-write-targets';

/**
 * How much an agent asks before it acts: its autonomy level, in the words
 * people see. Three levels, stored as ask_all, ask_risky (the default) and
 * autonomous; the server decides which writes ask (src/lib/api/write-risk.ts)
 * and who may set each level (may_set on the view). Pure, so the screens,
 * the demo and the tests say the same thing.
 */

export const AUTONOMY_LEVELS = ['ask_all', 'ask_risky', 'autonomous'] as const;
export type AutonomyLevel = (typeof AUTONOMY_LEVELS)[number];

/** Every agent starts here. */
export const DEFAULT_AUTONOMY_LEVEL: AutonomyLevel = 'ask_risky';

/** The row's label on the Rules tab and Your assistant. */
export const AUTONOMY_FIELD_LABEL = 'How much it asks';

export const AUTONOMY_WORDS: Record<AutonomyLevel, { label: string; description: string; /** "Aria now ..." after a change. */ now: string }> = {
  ask_all: { label: 'Ask me first', description: 'Asks before any change.', now: 'asks before any change' },
  ask_risky: {
    label: 'Ask for risky things',
    description: 'Asks before emailing or posting outside, money, deleting or access.',
    now: 'asks for risky things',
  },
  autonomous: {
    label: 'Fully autonomous',
    description: 'Works on its own; still asks for money, deleting and access.',
    now: 'works fully on its own',
  },
};

export function isAutonomyLevel(value: unknown): value is AutonomyLevel {
  return typeof value === 'string' && (AUTONOMY_LEVELS as readonly string[]).includes(value);
}

/** GET /api/workspace/agents/{id}/autonomy, as the viewer may see it. */
export interface AutonomyView {
  level: AutonomyLevel;
  set_by: { id: string; name: string } | null;
  set_at: string | null;
  /** The levels this viewer may choose (Fully autonomous needs agents.autonomy). */
  may_set: AutonomyLevel[];
  /** The viewer may ask for Fully autonomous (they manage it, cannot choose it, and it is not already). */
  can_request: boolean;
  /** An open request for full autonomy: whom it asked, when. */
  open_request: { approval_ids: string[]; asked: { id: string; name: string }[]; requested_by: { id: string; name: string } | null; requested_at: string } | null;
}

/** The label of the button that asks for Fully autonomous. */
export const REQUEST_AUTONOMY_LABEL = 'Request full autonomy';

/** "Dana and Sam have been asked.", under the Requested pill. */
export function askedLine(asked: readonly { name: string }[]): string {
  const names = asked.map((person) => person.name.trim()).filter(Boolean);
  if (names.length === 0) return 'The people who can allow it have been asked.';
  if (names.length === 1) return `${names[0]} has been asked.`;
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]} have been asked.`;
}

/**
 * The server's refusal of a level change or request, in plain words, from
 * its reason (details.reason); null leaves the server's own message.
 */
export function autonomyRefusal(reason: string | null | undefined, agentName = 'This agent'): string | null {
  switch (reason) {
    case 'already_autonomous': return `${agentName} already works fully on its own.`;
    case 'can_set_yourself': return `You can choose ${AUTONOMY_WORDS.autonomous.label} yourself in How much it asks.`;
    case 'no_approver': return 'Nobody else can let agents work fully on their own yet. An Owner can give someone that in Settings > Roles & permissions.';
    case 'autonomy_needs_permission': return `Only someone who may let agents work on their own can choose ${AUTONOMY_WORDS.autonomous.label}.`;
    case 'not_your_agent': return 'Only someone who manages this agent can change how much it asks.';
    case 'migration_pending': return 'This needs a database update first. An Owner applies it in Settings > Updates.';
    default: return null;
  }
}

/**
 * The choices the Select offers: the levels the viewer may set, in order,
 * plus the current one (so a level someone else set still reads as chosen,
 * even when this viewer could not pick it).
 */
export function autonomyChoices(view: Pick<AutonomyView, 'level' | 'may_set'>): { value: AutonomyLevel; label: string; detail: string }[] {
  return AUTONOMY_LEVELS
    .filter((level) => level === view.level || view.may_set.includes(level))
    .map((level) => ({ value: level, label: AUTONOMY_WORDS[level].label, detail: AUTONOMY_WORDS[level].description }));
}

/** Whether the viewer may change the level at all. */
export function mayChangeAutonomy(view: Pick<AutonomyView, 'level' | 'may_set'>): boolean {
  return view.may_set.some((level) => level !== view.level);
}

/** "Aria now asks for risky things", the line an immediate save leaves (with Undo). */
export function autonomyChangedLine(agentName: string, level: AutonomyLevel): string {
  return `${agentName || 'It'} now ${AUTONOMY_WORDS[level].now}`;
}

/** The agent Overview's pill: only a level other than the default is worth a label. */
export function autonomyPill(level: AutonomyLevel | null | undefined): { tone: 'info' | 'neutral'; label: string } | null {
  if (level === 'autonomous') return { tone: 'info', label: 'Fully autonomous' };
  if (level === 'ask_all') return { tone: 'neutral', label: 'Asks first' };
  return null;
}

// ---------------------------------------------------------------------------
// A write an agent was held on (an approval with action type agent.write)
// ---------------------------------------------------------------------------

/** The app's own action type for a held agent write. */
export const AGENT_WRITE_ACTION = 'agent.write';

/** What each risk class is, in a word or two. */
export const RISK_CLASS_WORDS: Record<number, string> = {
  2: 'Internal change',
  3: 'External action',
  4: 'Financial change',
  5: 'Deletion or access change',
};

/** What kind of change the approver is deciding. */
export function riskLabel(riskClass: unknown): string | null {
  const value = typeof riskClass === 'string' ? Number(riskClass) : riskClass;
  if (typeof value !== 'number' || !Number.isInteger(value)) return null;
  return RISK_CLASS_WORDS[value] ?? null;
}

interface HeldWriteQuestion {
  kind?: 'approval';
  write_review?: WriteReview;
  asked_by_name: string | null;
  action?: { type: string; summary?: string | null; details?: Record<string, unknown> | null } | null;
}

/** Whether an approval is an agent's held write. */
export function isAgentWrite(question: HeldWriteQuestion): boolean {
  return question.kind === 'approval' && question.action?.type === AGENT_WRITE_ACTION;
}

const PREVIEW_MAX = 140;

/** The record a held write changes, as people say it: 'task "Homepage" in Acme Site'. */
function targetWords(target: unknown): string | null {
  if (!target || typeof target !== 'object') return null;
  const { type, title, project } = target as { type?: unknown; title?: unknown; project?: unknown };
  if (typeof type !== 'string' || !type.trim()) return null;
  const named = typeof title === 'string' && title.trim() ? ` "${title.trim()}"` : '';
  const where = typeof project === 'string' && project.trim() ? ` in ${project.trim()}` : '';
  return `${type.trim()}${named}${where}`;
}

/**
 * A held write as a Needs you row reads it: "Aria wants to email Acme Site's
 * client", and a short preview with the kind of change.
 * Open shows the record it changes (target) and the whole
 * preview. Null for any other approval. The agent's name: agentName (the
 * screen's own), then details.agent_name, then asked_by_name.
 */
export function agentWriteRow(question: HeldWriteQuestion, agentName?: string | null): {
  headline: string; preview: string | null; fullPreview: string | null; risk: string | null; target: string | null;
  requiresReview: boolean; unavailable: boolean; blocked: boolean; warning: string | null;
} | null {
  if (!isAgentWrite(question)) return null;
  const named = question.action?.details?.agent_name;
  const who = agentName?.trim() || (typeof named === 'string' ? named.trim() : '') || question.asked_by_name?.trim() || 'An agent';
  const details = question.action?.details ?? {};
  const receipt = heldReceipt(details);
  const summary = receipt ?? question.write_review?.action ?? (question.action?.summary ?? '').trim().replace(/[.\s]+$/, '');
  const headline = summary ? `${who} wants to ${summary}` : `${who} wants to make a change`;
  const sensitive = needsWriteReview(question.action);
  const review = receipt ? null : question.write_review ?? legacyWriteReview(details.preview);
  const raw = receipt ? RECEIPT_EFFECT : review ? reviewText(review) || null : readablePreview(details.preview);
  const preview = raw ? (raw.length > PREVIEW_MAX ? `${raw.slice(0, PREVIEW_MAX - 1).trimEnd()}…` : raw) : null;
  const blocked = sensitive && question.write_review?.blocked === true;
  const warning = review?.hidden.length ? `Not shown: ${review.hidden.join(', ')}.` : null;
  const unavailable = sensitive && !question.write_review;
  const requiresReview = (sensitive && !previewIsWhole(question.action)) || !!warning || raw !== preview || !!raw?.startsWith('Not shown:');
  const risk = isSensitiveWrite(question.action) && isProjectViewWrite(details.method, details.path) ? 'Shared project settings' : riskLabel(receipt ? 2 : details.risk_class);
  return { headline, preview, fullPreview: raw, risk,
    target: question.write_review?.action ? null : targetWords(details.target),
    requiresReview, unavailable, blocked, warning };
}
