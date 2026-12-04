import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import { isModuleEnabled } from '@/lib/access-control';
import { ApiError, forbidden, moduleOff, notFound } from './errors';
import { requireAgentsEnabled } from './agents';
import { callerHolds, type AgentCaller } from './agent-owners';
import { assertPersonCaller } from './people-only';

/**
 * How an agent's time is billed (20261204100000_agent_parallel_billing.sql),
 * the agent's Billing tab and /api/v1/agents/{id}/billing:
 *
 * - may_bill: off (the default: a new agent has no settings row) records its
 *   time as internal (kept, never invoiced). The database enforces it on
 *   every new entry and on any change of an entry to client work, whatever
 *   wrote it, so an agent that may not bill never creates billable time.
 * - hourly_rate: its own client rate per hour, snapshotted on each new entry
 *   in place of the project's rate; null bills at the project's rate.
 * - projects: 'all' bills every project it works on; 'selected' only
 *   project_ids, and its new time elsewhere is internal.
 * - billing_multiplier: worked time times this becomes the billed session
 *   when its time is approved (team_members.billing_multiplier, as before).
 *
 * The database applies the first three to each new entry (a trigger), so
 * every way time is recorded follows them. Changes apply to new time only:
 * stored entries keep their rate and kind. Needs billing.manage, with the
 * Client invoicing and AI agents modules on. Only a person changes them
 * (403 people_only for every agent key, the agent's own or another's); an
 * agent with billing.manage may read another agent's, never its own.
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- rows are read field by field
type Row = Record<string, any>;

export const AGENT_BILLING_PROJECT_MODES = ['all', 'selected'] as const;

export const agentBillingPatchSchema = z.object({
  may_bill: z.boolean().optional(),
  hourly_rate: z.number().min(0).max(100_000).nullable().optional(),
  billing_multiplier: z.number().min(0.1).max(10).optional(),
  projects: z.enum(AGENT_BILLING_PROJECT_MODES).optional(),
  project_ids: z.array(z.uuid('project_ids must be project ids')).max(500).optional(),
}).strict().refine((body) => Object.values(body).some((value) => value !== undefined), 'Send at least one field to change');
export type AgentBillingPatch = z.infer<typeof agentBillingPatchSchema>;

export interface AgentBillingSettings {
  agent_id: string;
  may_bill: boolean;
  /** Its own rate per hour; null bills at each project's rate. */
  hourly_rate: number | null;
  billing_multiplier: number;
  projects: (typeof AGENT_BILLING_PROJECT_MODES)[number];
  /** With projects 'selected': the projects it bills. */
  project_ids: string[];
  /** The projects it works on (project members), to choose from. */
  agent_projects: { id: string; name: string }[];
  updated_at: string | null;
}

const missingSchema = (error: { code?: string } | null) =>
  !!error && ['42P01', '42703', 'PGRST205', 'PGRST204'].includes(error.code ?? '');

const pending = () => new ApiError(503, 'SERVICE_UNAVAILABLE', 'Agent billing settings work once the database update 20261204100000_agent_parallel_billing.sql is applied', { reason: 'migration_pending' });

function requireBillingCaller(caller: AgentCaller, agentId: string) {
  requireAgentsEnabled(caller.access);
  if (!isModuleEnabled(caller.access, 'billing')) throw moduleOff('billing');
  if (!callerHolds(caller, 'billing.manage')) {
    throw forbidden('An agent\'s billing needs billing.manage', { reason: 'missing_permission', needs: 'billing.manage' });
  }
  // An agent never sets how its own time is billed.
  if (caller.memberId === agentId) {
    throw forbidden('An agent never reads or changes its own billing', { reason: 'own_billing', hint: 'A person with billing.manage sets it on the agent\'s Billing tab.' });
  }
}

async function loadAgent(db: SupabaseClient, agentId: string): Promise<Row> {
  const { data, error } = await db.from('team_members').select('id, name, role, billing_multiplier').eq('id', agentId).maybeSingle();
  if (error) throw error;
  if (!data) throw notFound('Agent');
  if ((data as Row).role !== 'agent') throw new ApiError(422, 'VALIDATION_ERROR', `${(data as Row).name} is not an agent`, { reason: 'agents_only' });
  return data as Row;
}

/** An agent's billing settings (defaults when none are stored). */
export async function getAgentBilling(db: SupabaseClient, caller: AgentCaller, agentId: string): Promise<AgentBillingSettings> {
  requireBillingCaller(caller, agentId);
  const agent = await loadAgent(db, agentId);
  const [settings, chosen, memberships] = await Promise.all([
    db.from('agent_billing_settings').select('*').eq('agent_id', agentId).maybeSingle(),
    db.from('agent_billing_projects').select('project_id').eq('agent_id', agentId),
    db.from('project_members').select('project_id, projects!inner(id, name, deleted_at, is_home)').eq('member_id', agentId),
  ]);
  if (settings.error) {
    if (missingSchema(settings.error)) throw pending();
    throw settings.error;
  }
  if (chosen.error) {
    if (missingSchema(chosen.error)) throw pending();
    throw chosen.error;
  }
  if (memberships.error) throw memberships.error;
  const row = (settings.data as Row | null) ?? null;
  const projects = ((memberships.data ?? []) as Row[])
    .map((m) => (Array.isArray(m.projects) ? m.projects[0] : m.projects) as Row | null)
    // The home project is never billed (its time is always internal), so it is never offered.
    .filter((p): p is Row => !!p && !p.deleted_at && p.is_home !== true)
    .map((p) => ({ id: p.id as string, name: p.name as string }))
    .sort((a, b) => a.name.localeCompare(b.name));
  return {
    agent_id: agentId,
    // No row: it does not bill (new agents start with billing off).
    may_bill: row ? row.may_bill === true : false,
    hourly_rate: row && row.hourly_rate !== null && row.hourly_rate !== undefined ? Number(row.hourly_rate) : null,
    billing_multiplier: Number(agent.billing_multiplier ?? 1) || 1,
    projects: row && row.all_projects === false ? 'selected' : 'all',
    project_ids: ((chosen.data ?? []) as Row[]).map((r) => r.project_id as string).sort(),
    agent_projects: projects,
    updated_at: (row?.updated_at as string | undefined) ?? null,
  };
}

/** Changes the fields sent; answers the settings before and after. */
export async function setAgentBilling(db: SupabaseClient, caller: AgentCaller, agentId: string, patch: AgentBillingPatch): Promise<{ before: AgentBillingSettings; after: AgentBillingSettings }> {
  // How an agent's time is billed is a person's decision, never an agent's.
  assertPersonCaller(caller.access);
  const before = await getAgentBilling(db, caller, agentId);
  if (patch.project_ids !== undefined && patch.project_ids.length > 0) {
    const ids = [...new Set(patch.project_ids)];
    const { data, error } = await db.from('projects').select('id, is_home').in('id', ids).is('deleted_at', null);
    if (error) throw error;
    const rows = (data ?? []) as Row[];
    const found = new Set(rows.map((r) => r.id as string));
    const unknown = ids.filter((id) => !found.has(id));
    if (unknown.length) throw new ApiError(422, 'VALIDATION_ERROR', `Not live projects: ${unknown.join(', ')}`, { reason: 'unknown_project', project_ids: unknown });
    const home = rows.filter((r) => r.is_home === true).map((r) => r.id as string);
    if (home.length) throw new ApiError(422, 'VALIDATION_ERROR', 'The home project is never billed, so it cannot be a project an agent bills', { reason: 'home_project', project_ids: home });
  }
  const touchesSettings = patch.may_bill !== undefined || patch.hourly_rate !== undefined || patch.projects !== undefined;
  if (touchesSettings) {
    const { error } = await db.from('agent_billing_settings').upsert({
      agent_id: agentId,
      may_bill: patch.may_bill ?? before.may_bill,
      hourly_rate: patch.hourly_rate !== undefined ? patch.hourly_rate : before.hourly_rate,
      all_projects: (patch.projects ?? before.projects) === 'all',
      updated_at: new Date().toISOString(),
      updated_by: caller.memberId,
    }, { onConflict: 'agent_id' });
    if (error) {
      if (missingSchema(error)) throw pending();
      throw error;
    }
  }
  if (patch.project_ids !== undefined) {
    const next = new Set(patch.project_ids);
    const gone = before.project_ids.filter((id) => !next.has(id));
    const added = [...next].filter((id) => !before.project_ids.includes(id));
    if (gone.length) {
      const { error } = await db.from('agent_billing_projects').delete().eq('agent_id', agentId).in('project_id', gone);
      if (error) throw error;
    }
    if (added.length) {
      const { error } = await db.from('agent_billing_projects').insert(added.map((project_id) => ({ agent_id: agentId, project_id })));
      if (error) throw error;
    }
  }
  if (patch.billing_multiplier !== undefined) {
    const { error } = await db.from('team_members').update({ billing_multiplier: patch.billing_multiplier }).eq('id', agentId);
    if (error) throw error;
  }
  return { before, after: await getAgentBilling(db, caller, agentId) };
}
