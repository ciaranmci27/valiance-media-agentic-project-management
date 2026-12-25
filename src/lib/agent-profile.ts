import type { AgentSection } from './agent-sections';
import { profileDraftOf, type ProfileView } from '@/lib/agent-personalization';
import { agentRulesOf, ESCALATE_DEFAULT_LABEL, type AgentRulesDraft } from '@/lib/agent-rules';
import type { BudgetPeriod } from '@/lib/agent-limits';
import type { AgentDetail, AgentKeyView, AgentOwner } from '@/lib/agent-workspace';
import { ownerPickerValue, rulesRequestFrom, splitOwnerPicker } from '@/lib/agents-ui';
import { groupTargetLabel } from '@/lib/groups';

/**
 * The agent profile's logic, on its own (pure, client-safe): which keys
 * still work, what the owners picker starts on and offers, who an agent
 * escalates to by default, what holds it back, and how the Rules and powers
 * form follows saves made here and elsewhere. Tested by
 * scripts/verify-agent-profile.ts.
 */

// ── Keys ────────────────────────────────────────────────────────────────

/** Where a key stands: working, or ended (past its expiry, switched off, revoked). */
export type KeyState = 'active' | 'expired' | 'disabled' | 'revoked';

export function keyState(key: Pick<AgentKeyView, 'revoked_at' | 'expires_at' | 'disabled_at'>, now: number): KeyState {
  if (key.revoked_at) return 'revoked';
  if (key.disabled_at) return 'disabled';
  if (key.expires_at && new Date(key.expires_at).getTime() <= now) return 'expired';
  return 'active';
}

/** Keys that still work, in the order given. */
export function activeKeys<K extends Pick<AgentKeyView, 'revoked_at' | 'expires_at' | 'disabled_at'>>(keys: readonly K[], now: number): K[] {
  return keys.filter((key) => keyState(key, now) === 'active');
}

/** Ended keys that are still listed (expired or switched off, never revoked): shown so they can be cleaned up. */
export function endedKeys<K extends Pick<AgentKeyView, 'revoked_at' | 'expires_at' | 'disabled_at'>>(keys: readonly K[], now: number): K[] {
  return keys.filter((key) => { const state = keyState(key, now); return state === 'expired' || state === 'disabled'; });
}

/** What its working keys may do, sorted: an ended key grants nothing. */
export function heldKeyScopes(keys: readonly Pick<AgentKeyView, 'scopes' | 'revoked_at' | 'expires_at' | 'disabled_at'>[], now: number): string[] {
  return [...new Set(activeKeys(keys, now).flatMap((key) => key.scopes))].sort();
}

/** The scopes a new key starts on: what its working keys carry, else its template's. */
export function newKeyPresetScopes(keyScopes: readonly string[], templateScopes: readonly string[] | null | undefined): string[] {
  return [...(keyScopes.length ? keyScopes : templateScopes ?? [])];
}

/**
 * What the New key picker starts ticked: the preset's scopes you may give,
 * and for an agent, only what it holds unless you are an Owner (who may give
 * it the rest with the key; agent-scope-grants.ts).
 */
export function startingKeyScopes(preset: readonly string[], available: readonly string[], agentHeld: readonly string[] | null, owner: boolean): string[] {
  return preset.filter((scope) => available.includes(scope) && (owner || !agentHeld || agentHeld.includes(scope)));
}

/** New key on an existing agent: what a power its role lacks says when an Owner may give it with the key. */
export const AGENT_KEY_SCOPE_BEYOND_ROLE = "Agents don't have this by default; this gives it to this agent.";

// ── Owners ──────────────────────────────────────────────────────────────

export interface OwnerPerson { id: string; name: string; role: string; status?: string | null }

/**
 * The owners picker's choices: active people and groups, plus any current
 * owner who is suspended or gone, marked, so they show as a chip and can be
 * removed (the picker drops a value with no option).
 */
export function ownerPickerOptions(
  people: readonly OwnerPerson[],
  groups: readonly { id: string; name: string }[],
  owners: readonly AgentOwner[],
): { value: string; label: string }[] {
  const active = people.filter((p) => p.role !== 'agent' && p.status !== 'suspended');
  const activeIds = new Set(active.map((p) => p.id));
  const inactiveOwners = owners.filter((o) => !activeIds.has(o.id));
  return [
    ...active.map((p) => ({ value: p.id, label: p.name })),
    ...inactiveOwners.map((o) => ({ value: o.id, label: `${o.name || 'Former member'} (suspended)` })),
    ...groups.map((g) => ({ value: ownerPickerValue([], [g.id])[0], label: groupTargetLabel(g.name) })),
  ];
}

/** What Change opens on: always the saved owners and groups, never an earlier draft. */
export function ownersEditorStart(owners: readonly Pick<AgentOwner, 'id'>[], ownerGroups: readonly { id: string }[]): string[] {
  return ownerPickerValue(owners.map((o) => o.id), ownerGroups.map((g) => g.id));
}

/** The PATCH body for the picker's choice: groups only when they change or the agent has some. */
export function ownersSaveBody(value: readonly string[], savedGroupCount: number): { owner_ids: string[]; owner_group_ids?: string[] } {
  const { ownerIds, groupIds } = splitOwnerPicker(value);
  return { owner_ids: ownerIds, ...(groupIds.length > 0 || savedGroupCount > 0 ? { owner_group_ids: groupIds } : {}) };
}

/** Whether saving this choice takes the viewer off the agent's owners (in person or through every group of theirs). */
export function dropsViewer(saved: readonly string[], next: readonly string[], viewerId: string | null | undefined, viewerGroupIds: ReadonlySet<string>): boolean {
  if (!viewerId) return false;
  const owns = (value: readonly string[]) => {
    const { ownerIds, groupIds } = splitOwnerPicker(value);
    return ownerIds.includes(viewerId) || groupIds.some((id) => viewerGroupIds.has(id));
  };
  return owns(saved) && !owns(next);
}

// ── Escalation ──────────────────────────────────────────────────────────

/**
 * The escalation picker's empty choice with who that is today: its first
 * active owner, then its first owner group, else a workspace Owner (the
 * server's order).
 */
export function escalateDefaultLabel(owners: readonly { id: string; name: string }[], ownerGroups: readonly { name: string }[], suspendedIds: ReadonlySet<string>): string {
  const first = owners.find((o) => !suspendedIds.has(o.id));
  if (first) return `${ESCALATE_DEFAULT_LABEL} (first: ${first.name})`;
  if (ownerGroups.length) return `${ESCALATE_DEFAULT_LABEL} (first: ${groupTargetLabel(ownerGroups[0].name)})`;
  return `${ESCALATE_DEFAULT_LABEL} (none yet: a workspace Owner)`;
}

// ── What holds it back ──────────────────────────────────────────────────

const PERIOD_WORDS: Record<BudgetPeriod, string> = { day: 'today', week: 'this week', month: 'this month' };

export function periodWords(period: BudgetPeriod): string {
  return PERIOD_WORDS[period] ?? 'this month';
}

export type AgentHold =
  | { kind: 'retired'; at: string }
  | { kind: 'suspended' }
  | { kind: 'workspace_paused'; at: string | null; by: string | null }
  | { kind: 'person_paused'; person: string; at: string | null }
  | { kind: 'paused'; at: string }
  | { kind: 'budget'; period: BudgetPeriod };

/**
 * Everything stopping it now, most fundamental first: retired, suspended,
 * every agent paused, its person's pause, its own pause, a spent budget. A
 * retired or suspended agent shows only that: nothing else matters until it
 * is back.
 */
export function agentHolds(input: {
  /** When it was retired (it is suspended too); null or absent while it is not. */
  retiredAt?: string | null;
  suspended: boolean;
  workspacePausedAt: string | null;
  workspacePausedBy?: string | null;
  person: { name: string; paused_at: string | null } | null;
  pausedAt: string | null;
  budgetSpent: boolean;
  budgetPeriod: BudgetPeriod;
}): AgentHold[] {
  if (input.retiredAt) return [{ kind: 'retired', at: input.retiredAt }];
  if (input.suspended) return [{ kind: 'suspended' }];
  const holds: AgentHold[] = [];
  if (input.workspacePausedAt) holds.push({ kind: 'workspace_paused', at: input.workspacePausedAt, by: input.workspacePausedBy ?? null });
  if (input.person?.paused_at) holds.push({ kind: 'person_paused', person: input.person.name, at: input.person.paused_at });
  if (input.pausedAt) holds.push({ kind: 'paused', at: input.pausedAt });
  if (input.budgetSpent) holds.push({ kind: 'budget', period: input.budgetPeriod });
  return holds;
}

// ── The Rules and powers form ───────────────────────────────────────────

export function rulesDraftOf(rules: AgentDetail['rules']): AgentRulesDraft {
  return { ...agentRulesOf(rules), agent_escalate_to_group: rules.agent_escalate_to_group ?? null };
}

interface RulesFormState {
  draft: AgentRulesDraft;
  base: AgentRulesDraft;
  conflict: boolean;
}

export function startRulesForm(saved: AgentRulesDraft): RulesFormState {
  return { draft: saved, base: saved, conflict: false };
}

function sameRules(a: AgentRulesDraft, b: AgentRulesDraft): boolean {
  return a.agent_self_assign === b.agent_self_assign && a.agent_close_policy === b.agent_close_policy
    && a.agent_create_policy === b.agent_create_policy && a.agent_escalate_to === b.agent_escalate_to
    && a.agent_escalate_to_group === b.agent_escalate_to_group;
}

/** Only the Rules fields can travel with this save, even if the agent was renamed elsewhere. */
export function rulesPatch(draft: AgentRulesDraft, saved: AgentRulesDraft) {
  return sameRules(draft, saved) ? {} : { rules: rulesRequestFrom(rulesDraftOf(draft), saved) };
}

/** A refresh updates untouched fields. Keep edits when a competing save arrives. */
export function syncRulesForm(state: RulesFormState, saved: AgentRulesDraft): RulesFormState {
  if (sameRules(state.base, saved)) return state;
  if (sameRules(state.draft, state.base) || sameRules(state.draft, saved)) return startRulesForm(saved);
  return { draft: state.draft, base: saved, conflict: true };
}

export function demoProfileView({ agent }: AgentDetail, viewerId?: string | null, timezone?: string | null): ProfileView {
  const personal = !!agent.delegate_of;
  return {
    agent_id: agent.id, personal, avatar_url: agent.avatar_url, revision: 'demo',
    draft: profileDraftOf({ ...agent, timezone }, null, personal),
    can_edit: true, can_edit_timezone: !personal, can_edit_style: !personal || agent.delegate_of === viewerId,
    preview: { available: false, reason: 'Live samples are off in the demo.', delivery: '' },
  };
}

// ── The profile's header words and tabs ─────────────────────────────────

/**
 * The one line under an agent's name: its title, then its template and role
 * only where they say something the title does not ("Builder", never
 * "Builder · Builder · Builder").
 */
export function agentSubtitle({ title, templateLabel, role }: { title: string | null | undefined; templateLabel: string | null | undefined; role: string | null | undefined }): string {
  const seen = new Set<string>();
  const words: string[] = [];
  for (const word of [title, templateLabel, role]) {
    const text = word?.trim();
    if (!text || seen.has(text.toLowerCase())) continue;
    seen.add(text.toLowerCase());
    words.push(text);
  }
  return words.join(' · ') || 'No role yet';
}

/** "3 working now" when an agent runs several workers at once; nothing for one. */
export function instancesLine(pool: { count: number; working: number } | null | undefined): string | null {
  if (!pool || pool.count <= 1) return null;
  return pool.working >= pool.count ? `${pool.count} working now` : `${pool.count} running, ${pool.working} working now`;
}

/**
 * A company agent page's parts, in tab order (agent-sections). Memory ends Profile and the technical
 * setup ends Settings (`limits`). Activity ends Overview; it is a part of its own only inside a manager's own assistant.
 */
export const PROFILE_TABS = ['overview', 'activity', 'rules', 'profile', 'projects', 'limits'] as const;
export type ProfileTab = (typeof PROFILE_TABS)[number];
/** Where Settings turns technical: where it runs, its keys, connecting a host. */
export const ADVANCED_ANCHOR = 'agent-advanced';

/** The shared name of a part: its tab, label and place on an assistant's page follow from it. */
export function profileSection(key: ProfileTab): AgentSection {
  return key === 'rules' ? 'settings' : key === 'activity' ? 'overview' : key === 'projects' ? 'connections' : key;
}

/** Limits show to anyone who may see its usage or set its billing. */
export function profileTabs({ activity, limits }: { activity: boolean; limits: boolean }): ProfileTab[] {
  return PROFILE_TABS.filter(key => (key !== 'activity' || activity) && (key !== 'limits' || limits));
}

/** Keep old deep links, including anchors that were once part of Overview or Rules. */
export function profileTabOf(requested: string | null | undefined, hash = ''): { tab: ProfileTab; anchor: string | null } {
  if (hash === '#rp-identity') return { tab: 'profile', anchor: 'rp-identity' };
  if (hash === '#ov-activity') return { tab: 'activity', anchor: 'ov-activity' };
  if (hash === '#cn-host' || hash === '#cn-pack') return { tab: 'limits', anchor: hash.slice(1) };
  if (hash === '#rp-notes') return { tab: 'profile', anchor: 'rp-notes' };
  if (hash === '#rp-limits') return { tab: 'limits', anchor: 'rp-limits' };
  if (hash === '#access-audience' || hash === '#access-works-for' || hash === '#access-managers') return { tab: 'projects', anchor: hash.slice(1) };
  if (hash === '#access-powers' || hash === '#access-permissions') return { tab: 'rules', anchor: hash.slice(1) };
  if (requested === 'access' || requested === 'advanced') return { tab: 'limits', anchor: ADVANCED_ANCHOR };
  if (requested === 'settings' || requested === 'abilities') return { tab: 'rules', anchor: null };
  if (requested === 'billing') return { tab: 'limits', anchor: null };
  if (requested === 'connections' || requested === 'people') return { tab: 'projects', anchor: null };
  if (requested === 'memory' || requested === 'notes') return { tab: 'profile', anchor: 'rp-notes' };
  if (requested === 'runs') return { tab: 'activity', anchor: 'profile-runs' };
  if (requested === 'activity') return { tab: 'activity', anchor: 'ov-activity' };
  if (requested === 'connect') return { tab: 'limits', anchor: 'cn-host' };
  return { tab: PROFILE_TABS.find((key) => key === requested) ?? 'overview', anchor: null };
}
