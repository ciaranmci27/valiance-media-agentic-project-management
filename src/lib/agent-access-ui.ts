/**
 * Pure rules behind an agent's Access tab, its keys, Settings > Developers'
 * key hygiene and the hire flow's branches (client-safe, no I/O). The server
 * (lib/api/agent-powers.ts, lib/api/key-hygiene.ts) uses the same functions,
 * so what a screen previews is what the server does.
 */

// ── What it may do: summary ────────────────────────────────────────────

export interface PowerKey {
  id: string;
  scopes?: readonly string[] | null;
  revoked_at?: string | null;
  expires_at?: string | null;
  disabled_at?: string | null;
  paused_at?: string | null;
  permissions?: string;
  rotated_from?: string | null;
  issued_by_other_key?: boolean;
  collected_by_ai_server?: boolean;
  key_prefix?: string | null;
  prefix?: string | null;
}

/** A key that still works or can work again: not revoked, not ended, not a one-hour AI setup key. Paused keys count. */
export function isLivePowerKey(key: PowerKey, now: number): boolean {
  if (key.revoked_at || key.disabled_at) return false;
  if (key.expires_at && new Date(key.expires_at).getTime() <= now) return false;
  const prefix = key.key_prefix ?? key.prefix ?? '';
  return !prefix.startsWith('pk_setup_');
}

/** Summary only. A connection is edited from its own scopes. */
export function mergedPowers(keys: readonly PowerKey[], ownAllows: readonly string[], now: number): string[] {
  const set = new Set<string>(ownAllows);
  for (const key of keys) if (isLivePowerKey(key, now)) for (const scope of key.scopes ?? []) set.add(scope);
  return [...set].sort();
}

const sameScopes = (a: readonly string[], b: readonly string[]) => {
  const set = new Set(a);
  return set.size === new Set(b).size && b.every((scope) => set.has(scope));
};

/** True when its live keys and own powers disagree: some key lacks part of the one list. */
export function powersOutOfStep(keys: readonly PowerKey[], ownAllows: readonly string[], now: number): boolean {
  const merged = mergedPowers(keys, ownAllows, now);
  const live = keys.filter((key) => isLivePowerKey(key, now));
  return live.some((key) => !sameScopes(key.scopes ?? [], merged));
}

/** The summary can only stand in for one key whose scopes match it.
 * Count overlaps and paused keys even when their scope lists are identical. */
export function powersPlan(keys: readonly PowerKey[], ownAllows: readonly string[], chosen: readonly string[], now: number) {
  const next = [...new Set(chosen)].sort();
  const live = keys.filter((key) => isLivePowerKey(key, now));
  const reason = !live.length ? 'no_live_key' : live.length > 1 ? 'multiple_live_keys'
    : powersOutOfStep(live, ownAllows, now) ? 'separate_permissions' : null;
  return {
    scopes: next,
    reason,
    keysToChange: !reason && !sameScopes(live[0].scopes ?? [], next) ? [live[0].id] : [],
  };
}

/** Plain words for how many things it may do ("Can do 1 thing", "Can do 12 things"). */
export function powersCountWords(count: number): string {
  if (count === 0) return 'Can do nothing yet';
  return `Can do ${count} ${count === 1 ? 'thing' : 'things'}`;
}

// ── Keys ────────────────────────────────────────────────────────────────

/** Replace key keeps the old secret working this long, so the host swaps it in without dropping off. */
export const REPLACE_OVERLAP_HOURS = 1;

/** A key nobody used for this many days counts as unused. */
export const UNUSED_KEY_DAYS = 90;

export interface HygieneKey {
  id: string;
  created_at?: string | null;
  last_used_at?: string | null;
  revoked_at?: string | null;
  expires_at?: string | null;
  disabled_at?: string | null;
  paused_at?: string | null;
  permissions?: string | null;
  key_prefix?: string | null;
}

/**
 * Why a key counts as unused, or null: never used at all (and made over a
 * day ago, so a key just handed to a host is never caught), or not used for
 * UNUSED_KEY_DAYS. Only keys that still work or are paused; never a connected
 * AI tool's key (Settings > Account disconnects those) or a one-hour AI setup key.
 */
export function unusedReason(key: HygieneKey, now: number, days: number = UNUSED_KEY_DAYS): 'never_used' | 'stale' | null {
  if (key.revoked_at || key.disabled_at) return null;
  if (key.expires_at && new Date(key.expires_at).getTime() <= now) return null;
  if (key.permissions === 'connection') return null;
  if ((key.key_prefix ?? '').startsWith('pk_setup_')) return null;
  const dayMs = 86_400_000;
  if (!key.last_used_at) {
    const made = key.created_at ? new Date(key.created_at).getTime() : 0;
    return now - made >= dayMs ? 'never_used' : null;
  }
  return now - new Date(key.last_used_at).getTime() >= days * dayMs ? 'stale' : null;
}

/** The keys Revoke unused keys would revoke, oldest use first. */
export function unusedKeys<K extends HygieneKey>(keys: readonly K[], now: number, days: number = UNUSED_KEY_DAYS): (K & { unused: 'never_used' | 'stale' })[] {
  return keys
    .map((key) => ({ key, unused: unusedReason(key, now, days) }))
    .filter((row): row is { key: K; unused: 'never_used' | 'stale' } => row.unused !== null)
    .sort((a, b) => (a.key.last_used_at ?? '').localeCompare(b.key.last_used_at ?? '') || (a.key.created_at ?? '').localeCompare(b.key.created_at ?? ''))
    .map(({ key, unused }) => ({ ...key, unused }));
}

/** "Never used" or "Unused for 90 days", for the preview list. */
export function unusedWords(reason: 'never_used' | 'stale', days: number = UNUSED_KEY_DAYS): string {
  return reason === 'never_used' ? 'Never used' : `Unused for ${days}+ days`;
}

export function keyEditMode(count: number, canEdit: boolean, suspended: boolean) {
  if (!canEdit || suspended || !count) return 'none';
  return count === 1 ? 'single' : 'each';
}

/** Offer a replacement only when the host is unambiguous. */
export function liveKeyOf<K extends PowerKey>(keys: readonly K[], now: number): K | null {
  const live = keys.filter(key => isLivePowerKey(key, now));
  return live.length === 1 && !live[0].paused_at && live[0].permissions !== 'full' ? live[0] : null;
}

/** Mirror planAiServerMove: an overlap has one successor, but moving
 * off the server revokes both keys. Disabled keys also block a move. */
export function agentHostMove(keys: readonly PowerKey[], now: number) {
  const live = keys.filter(key => key.permissions !== 'connection' && isLivePowerKey({ ...key, disabled_at: null }, now));
  const replaced = new Set(live.map(key => key.rotated_from));
  const current = live.filter(key => !replaced.has(key.id));
  const key = current[0];
  let blocked = '';
  if (current.length > 1) blocked = 'The AI server needs a single key to take over. Review the separate connections in Keys.';
  else if (key?.issued_by_other_key) blocked = 'A separate connection issued this key. The AI server cannot take it over.';
  else if (key?.paused_at) blocked = 'Resume the paused key before moving to the AI server.';
  else if (key && (key.disabled_at || key.permissions !== 'scoped')) blocked = 'The AI server can only take over an active scoped key. Review this key in Keys.';
  return { blocked, takesOver: !!key && !blocked, serverKeys: live.filter(key => key.collected_by_ai_server).length };
}

// ── Who can use it ──────────────────────────────────────────────────────

export type AudienceKind = 'everyone' | 'role' | 'group' | 'member';
export interface AudienceEntry { kind: AudienceKind; ref: string | null; effect: 'include' | 'exclude' }

/** The picker's value for one entry ("everyone", "role:admin", "group:<id>", "member:<id>"). */
export function audienceValue(entry: Pick<AudienceEntry, 'kind' | 'ref'>): string {
  return entry.kind === 'everyone' ? 'everyone' : `${entry.kind}:${entry.ref}`;
}

export function audienceFromValue(value: string, effect: 'include' | 'exclude'): AudienceEntry | null {
  if (value === 'everyone') return { kind: 'everyone', ref: null, effect };
  const at = value.indexOf(':');
  if (at < 0) return null;
  const kind = value.slice(0, at) as AudienceKind;
  const ref = value.slice(at + 1);
  if (!['role', 'group', 'member'].includes(kind) || !ref) return null;
  return { kind, ref, effect };
}

/**
 * The audience as two picker lists: who can use it (an empty list means
 * everyone who may give it work) and the Except list.
 */
export function audienceLists(entries: readonly AudienceEntry[]): { include: string[]; exclude: string[] } {
  return {
    include: entries.filter((e) => e.effect === 'include').map(audienceValue),
    exclude: entries.filter((e) => e.effect === 'exclude').map(audienceValue),
  };
}

/**
 * The two picker lists back as the audience the server takes. "Everyone"
 * (or nothing picked) saves as no include rows (today's behaviour). A subject in both lists stays
 * only in Except (an exclude always wins, and the server refuses doubles).
 */
export function audienceFromLists(include: readonly string[], exclude: readonly string[]): AudienceEntry[] {
  const excluded = new Set(exclude);
  const inc = [...new Set(include)].filter((value) => !excluded.has(value));
  // Everyone, alone or beside others, is everyone: no include rows.
  const includes = inc.includes('everyone') ? [] : inc;
  const out: AudienceEntry[] = [];
  for (const value of includes) { const entry = audienceFromValue(value, 'include'); if (entry) out.push(entry); }
  for (const value of [...excluded]) { const entry = audienceFromValue(value, 'exclude'); if (entry && entry.kind !== 'everyone') out.push(entry); }
  return out;
}

/**
 * The includes after a pick: choosing Everyone clears the rest, choosing
 * anyone else takes Everyone away; nothing left means everyone.
 */
export function pickIncludes(previous: string[], next: string[]): string[] {
  const before = previous.length ? previous : ['everyone'];
  const added = next.filter((v) => !before.includes(v));
  if (added.includes('everyone')) return [];
  return next.filter((v) => v !== 'everyone');
}

/** Agents it may work for: other company agents, never itself or one already under it (the chart would loop). */
export function orchestratorChoices<A extends { id: string; orchestrator_id: string | null; personal?: boolean }>(agents: readonly A[], agentId: string): A[] {
  const under = new Set<string>([agentId]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const agent of agents) {
      if (agent.orchestrator_id && under.has(agent.orchestrator_id) && !under.has(agent.id)) { under.add(agent.id); grew = true; }
    }
  }
  return agents.filter((agent) => !under.has(agent.id) && !agent.personal);
}

/** The one line under Works for: what "no skipping levels" means for this agent. */
export function worksForWords(agentName: string, orchestratorName: string | null, reportCount: number): string {
  if (!orchestratorName) {
    return reportCount
      ? `${agentName} is at the top. It hands work only to the ${reportCount === 1 ? 'agent' : `${reportCount} agents`} directly under it.`
      : `${agentName} works for no one. Pick an orchestrator to put it on a team.`;
  }
  return `No skipping levels: work reaches ${agentName} through ${orchestratorName}, and ${agentName} hands work only to agents directly under it.`;
}

// ── Hire ────────────────────────────────────────────────────────────────

export const COMPANY_HIRE_STEPS = [
  { key: 'template', label: 'Template' },
  { key: 'identity', label: 'Identity' },
  { key: 'team', label: 'Team' },
  { key: 'audience', label: 'Users' },
  { key: 'projects', label: 'Projects' },
  { key: 'powers', label: 'Access' },
  { key: 'review', label: 'Review' },
  { key: 'connect', label: 'Connect' },
  { key: 'done', label: 'Done' },
] as const;

/**
 * The gentle line the hire screen shows when hiring a second company agent
 * and no agent works under an orchestrator yet: null when it does not apply.
 */
export function orchestratorSuggestion(companyAgents: readonly { orchestrator_id: string | null; role?: string | null; template_key?: string | null; report_count?: number }[], templateKey: string | null): string | null {
  if (templateKey === 'orchestrator') return null;
  if (companyAgents.length < 1) return null;
  const hasTeam = companyAgents.some((agent) => agent.orchestrator_id || (agent.report_count ?? 0) > 0 || agent.role === 'orchestrator' || agent.template_key === 'orchestrator');
  return hasTeam ? null : 'Tip: with more than one agent, add an orchestrator first. It takes the work, hands it to the right agent and brings you only real decisions.';
}

// ── Settings > Developers tabs ──────────────────────────────────────────

export const KEY_TABS = [
  { key: 'active', label: 'Active' },
  { key: 'paused', label: 'Paused' },
  { key: 'revoked', label: 'Revoked' },
] as const;
export type KeyTab = (typeof KEY_TABS)[number]['key'];

/** Which tab a key sits on: working, paused, or ended for good (revoked, expired or switched off). */
export function keyTabOf(key: { revoked_at?: string | null; expires_at?: string | null; disabled_at?: string | null; paused_at?: string | null }, now: number): KeyTab {
  if (key.revoked_at || key.disabled_at) return 'revoked';
  if (key.expires_at && new Date(key.expires_at).getTime() <= now) return 'revoked';
  return key.paused_at ? 'paused' : 'active';
}
