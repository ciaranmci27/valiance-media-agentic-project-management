import type { ApiKey, TeamMember } from '@/lib/types';
import { keyEnded } from '@/lib/developers-settings';

/**
 * AI server keys for company agents on screen (AI > Setup > AI server,
 * Settings > Developers): a key that carries agents.host, an Owner's, bound to the
 * agents the server runs (lib/api/host-keys.ts on the server). Client-safe.
 */

export const HOST_SCOPE = 'agents.host';

/** What GET /api/workspace/api-keys/{id}/agents answers. */
export interface HostKeyAgents {
  key_id: string;
  /** The agents an Owner ticked. */
  agent_ids: string[];
  /** It also runs every assistant, including new ones (false before 20261204900000_ai_server.sql). */
  all_assistants?: boolean;
  /** It also runs every company agent set to run on the AI server (false before 20261205100000_ai_server_runtime.sql). */
  all_runtime_agents?: boolean;
  /** Everyone it runs now: the ticked agents, plus every active assistant while all_assistants is on. */
  agents: { id: string; name: string; status: string }[];
}

/** Whether a key is an AI server's key for company agents (it carries agents.host). */
export const isHostKeyRow = (key: Pick<ApiKey, 'scopes'>) => (key.scopes ?? []).includes(HOST_SCOPE);

/** The working AI server keys for company agents: carrying agents.host, an Owner's, not ended. Newest first, as the store keeps them. */
export function workingHostKeys(keys: readonly ApiKey[], team: readonly Pick<TeamMember, 'id' | 'role'>[], now: Date = new Date()): ApiKey[] {
  const owners = new Set(team.filter((m) => m.role === 'owner').map((m) => m.id));
  return keys.filter((key) => key.permissions !== 'connection' && isHostKeyRow(key) && !keyEnded(key, now) && !!key.team_member_id && owners.has(key.team_member_id));
}

/** "Runs Alexa, Jeff and John", or that it runs none yet. */
export function servesLine(names: readonly string[], verb = 'Runs'): string {
  const shown = names.map((n) => n.trim() || 'Unnamed agent');
  if (shown.length === 0) return 'Runs no agents yet';
  if (shown.length === 1) return `${verb} ${shown[0]}`;
  return `${verb} ${shown.slice(0, -1).join(', ')} and ${shown[shown.length - 1]}`;
}

/** A name for a new AI server key that no working one has: "AI server", then "AI server 2". */
export function nextHostKeyName(existing: readonly Pick<ApiKey, 'name'>[]): string {
  const names = new Set(existing.map((k) => k.name.trim().toLowerCase()));
  if (!names.has('ai server')) return 'AI server';
  let n = 2;
  while (names.has(`ai server ${n}`)) n++;
  return `AI server ${n}`;
}

/**
 * How long a new AI server key lasts: never (null), so the fleet never
 * stops on a date nobody saw coming. The workspace key lifetime
 * (business_settings.personal_key_lifetime_days) is a default for everyone
 * but a maximum only for non-Owners (lib/api/key-lifetime.ts,
 * capKeyLifetime), and only an Owner makes a server key, so nothing caps it.
 */
export const HOST_KEY_EXPIRES_IN_DAYS: number | null = null;

const DAY_MS = 86_400_000;
/** Inside this many days a server key's expiry warns. */
export const HOST_KEY_EXPIRY_WARN_DAYS = 14;

/** A server key's expiry on its row: null without one; a warning ("Expires in 3 days") inside 14 days, else the date. */
export function hostKeyExpiry(expiresAt: string | null | undefined, now: Date, formatDate: (iso: string) => string): { soon: boolean; label: string } | null {
  if (!expiresAt) return null;
  const left = new Date(expiresAt).getTime() - now.getTime();
  if (left < HOST_KEY_EXPIRY_WARN_DAYS * DAY_MS) {
    const days = Math.max(1, Math.ceil(left / DAY_MS));
    return { soon: true, label: `Expires in ${days} ${days === 1 ? 'day' : 'days'}` };
  }
  return { soon: false, label: `Expires ${formatDate(expiresAt)}` };
}

/**
 * What a server key runs, in one line: its active agents, then any it is
 * bound to that are suspended (the server is refused for them): "Runs Alexa
 * and Jeff. Scout is suspended, not served".
 */
export function hostServesSummary(agents: readonly HostKeyAgents['agents'][number][], verb = 'Runs'): string {
  const active = agents.filter((a) => a.status === 'active').map((a) => a.name);
  const suspended = agents.filter((a) => a.status !== 'active').map((a) => a.name.trim() || 'Unnamed agent');
  const line = active.length ? servesLine(active, verb) : `${verb} no agents yet`;
  if (!suspended.length) return line;
  const who = suspended.length === 1 ? `${suspended[0]} is` : `${suspended.slice(0, -1).join(', ')} and ${suspended[suspended.length - 1]} are`;
  return `${line}. ${who} suspended, not served`;
}

/**
 * A server key's whole line: its ticked agents (hostServesSummary), and
 * "every assistant" while it runs them all: "Runs Alexa and every
 * assistant", "Runs every assistant".
 */
export function hostRunsLine(view: Pick<HostKeyAgents, 'agent_ids' | 'agents' | 'all_assistants' | 'all_runtime_agents'>, verb = 'Runs'): string {
  const listed = view.agents.filter((a) => view.agent_ids.includes(a.id));
  if (!view.all_assistants && !view.all_runtime_agents) return hostServesSummary(listed, verb);
  const active = listed.filter((a) => a.status === 'active').map((a) => a.name.trim() || 'Unnamed agent');
  const every = view.all_assistants && view.all_runtime_agents ? 'every assistant and every agent set to run on the AI server'
    : view.all_assistants ? 'every assistant' : 'every agent set to run on the AI server';
  const line = `${verb} ${active.length ? `${active.join(', ')} and ` : ''}${every}`;
  const rest = hostServesSummary(listed.filter((a) => a.status !== 'active'), verb);
  return rest.includes('. ') ? `${line}${rest.slice(rest.indexOf('. '))}` : line;
}

/** What the setup dialog's Make key ends with: the secret (shown once) and whether the agents were bound. */
export interface MadeHostKey {
  keyId: string;
  name: string;
  secret: string;
  /** The agents bound, or null when none were ticked or the bind failed. */
  bound: HostKeyAgents | null;
  /** Why the bind failed: the key exists and its secret still shows; agents are ticked later with Edit agents. */
  bindError: string | null;
}

/**
 * Makes an AI server key, then binds the ticked agents to it, and every
 * assistant when allAssistants is on (nothing ticked and no assistants: no
 * bind). null when no key was made (the caller has said why).
 * A failed bind never loses the secret: it answers the key with bindError.
 */
export async function makeHostKey(agentIds: string[], deps: {
  create: () => Promise<{ key: { id: string; name: string }; secret: string } | undefined>;
  bind: (keyId: string, agentIds: string[], allAssistants?: boolean) => Promise<HostKeyAgents>;
}, allAssistants = false): Promise<MadeHostKey | null> {
  const made = await deps.create();
  if (!made) return null;
  const base = { keyId: made.key.id, name: made.key.name, secret: made.secret };
  if (agentIds.length === 0 && !allAssistants) return { ...base, bound: null, bindError: null };
  try {
    return { ...base, bound: await deps.bind(made.key.id, agentIds, allAssistants || undefined), bindError: null };
  } catch (error) {
    return { ...base, bound: null, bindError: error instanceof Error ? error.message : 'Could not save the agents' };
  }
}
