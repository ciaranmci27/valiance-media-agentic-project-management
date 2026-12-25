import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import { isModuleEnabled, type AccessContext } from '@/lib/access-control';
import { isRoutineId, nextRoutineAt, readRoutines, routineIds, routineChangeSchema, type RoutineId } from '@/lib/assistant-routines';
import { assistantMcpSupport } from '@/lib/mcp/assistant-support';
import { resolveMemberAccess } from './access';
import { findPersonalAgent } from './assistant';
import { assistantViews } from './assistant-access';
import { insertAuditRows } from './audit';
import { ApiError, conflict, forbidden, moduleOff, notFound } from './errors';
import { assertPersonCaller } from './people-only';

export const saveRoutineSchema = z.object({
  agent_id: z.string().uuid(), version: z.string().max(64).nullable(), setting: routineChangeSchema,
}).strict();

export const routineOutcomeSchema = z.object({
  status: z.enum(['success', 'failed', 'skipped']),
  started_at: z.string().datetime({ offset: true }),
  finished_at: z.string().datetime({ offset: true }),
}).strict().refine(row => Date.parse(row.finished_at) >= Date.parse(row.started_at)
  && Date.parse(row.finished_at) <= Date.now() + 60_000, 'Check the start and finish times.');
export type RoutineOutcome = z.infer<typeof routineOutcomeSchema>;

const changed = () => conflict('Your routines changed somewhere else. Load them again, then save.', { reason: 'routines_changed' });
const unavailable = () => forbidden('This routine is unavailable. Check your assistant settings.');
const pending = () => new ApiError(503, 'SERVICE_UNAVAILABLE', 'Routine settings need the latest database update.', { reason: 'migration_pending' });

type KeyView = { local_routines?: string[] | null; runtime: 'stock' | 'custom' | null; actions: string[]; supported_routines: string[]; canSignal: boolean };

function hasLocalSchedule(key: KeyView, id: RoutineId) {
  return key.local_routines?.includes(id) ?? (key.runtime === 'custom');
}

export function routineAllowed(id: RoutineId, key: KeyView, stock: string[] | null) {
  const custom = key.runtime === 'custom';
  if (!custom && (key.runtime !== 'stock' || !stock?.includes(id))) return false;
  if (!key.supported_routines.includes(id)) return false;
  const has = (...actions: string[]) => actions.every(action => key.actions.includes(action));
  switch (id) {
    case 'triage': return key.canSignal && (has('inbox.read', 'inbox.triage')
      || ((custom || Array.isArray(key.local_routines)) && has('inbox.drafts')));
    case 'email-summary': return has('inbox.read');
    case 'open-asks': return has('tasks.read', 'comments.read') && (custom || has('questions.read'));
    case 'invoice-drafts': return has('invoices.read', 'invoices.notices');
  }
}

function visible(access: AccessContext, id: RoutineId) {
  if (id === 'triage' || id === 'email-summary') return isModuleEnabled(access, 'inbox');
  if (id === 'invoice-drafts') return isModuleEnabled(access, 'billing');
  return true;
}

async function installation(db: SupabaseClient, agentId: string, person: AccessContext) {
  // Who issued a key says nothing about the installation using it.
  const reports = await assistantViews(db, agentId, person);
  const views = reports.views.filter(key => key.runtime === 'custom' || key.runtime === 'stock');
  const stock = views.some(key => key.runtime === 'stock')
    ? (await assistantMcpSupport(db, agentId)).mcp_routines : null;
  return { views, stock };
}

async function preferences(db: SupabaseClient, agentId: string, personId: string) {
  const { data, error } = await db.from('assistant_preferences').select('routines, routine_person_id, updated_at').eq('agent_id', agentId).maybeSingle();
  if (error && ['42703', 'PGRST204'].includes(error.code)) throw pending();
  if (error) throw error;
  return {
    version: (data?.updated_at ?? null) as string | null,
    settings: readRoutines(data?.routine_person_id === personId ? data.routines : []),
  };
}

async function current(db: SupabaseClient, memberId: string, access: AccessContext) {
  assertPersonCaller(access);
  if (!isModuleEnabled(access, 'agents')) throw moduleOff('agents');
  if (memberId !== access.member_id || access.status !== 'active' || access.role === 'guest') throw unavailable();
  const agent = await findPersonalAgent(db, memberId);
  if (!agent) throw notFound('Assistant');
  const agentId = agent.id as string;
  const [{ views, stock }, { settings, version }, outcomes] = await Promise.all([
    installation(db, agentId, access), preferences(db, agentId, memberId),
    db.from('assistant_routine_outcomes').select('routine_id, status, started_at, finished_at').eq('agent_id', agentId).eq('person_id', memberId),
  ]);
  if (outcomes.error) throw outcomes.error;
  const routines = routineIds.flatMap(id => {
    if (!visible(access, id)) return [];
    const setting = settings.find(item => item.id === id) ?? null;
    const supported = views.filter(key => key.supported_routines.includes(id));
    if (!setting && !supported.length) return [];
    const eligible = supported.filter(key => routineAllowed(id, key, stock));
    const available = eligible.length > 0;
    // A pause survives a disconnect. Resume requires the same key to have
    // both the local schedule and the permissions to run it.
    const local = (available ? eligible : supported).some(key => hasLocalSchedule(key, id));
    const draftOnly = id === 'triage' && available
      && eligible.every(key => !(key.actions.includes('inbox.read') && key.actions.includes('inbox.triage')));
    const result = outcomes.data?.find(row => row.routine_id === id);
    const outcome: RoutineOutcome | null = result ? { status: result.status, started_at: result.started_at, finished_at: result.finished_at } : null;
    return [{ id, setting, available, local, draftOnly, outcome, next_at: available && setting ? nextRoutineAt(setting) : null }];
  });
  const manual = routines.some(row => row.local);
  return { settings, view: { agent_id: agentId, version, manual, routines } };
}

export async function assistantRoutines(db: SupabaseClient, memberId: string, access: AccessContext) {
  return (await current(db, memberId, access)).view;
}
export type AssistantRoutineView = Awaited<ReturnType<typeof assistantRoutines>>;

export async function saveAssistantRoutine(db: SupabaseClient, memberId: string, access: AccessContext, input: z.infer<typeof saveRoutineSchema>) {
  const { view, settings } = await current(db, memberId, access);
  if (input.agent_id !== view.agent_id || view.version !== input.version) throw changed();
  const row = view.routines.find(r => r.id === input.setting.id);
  if (!row) throw unavailable();
  const remaining = settings.filter(item => item.id !== row.id);
  const requested = input.setting;
  if ('use_local' in requested) {
    if (!row.local || !row.available || !row.setting || row.setting.enabled || 'time' in row.setting) throw unavailable();
  } else if (requested.enabled) {
    if (!row.available) throw unavailable();
    remaining.push(requested);
  } else if (row.setting) {
    // Even without access a person can stop a routine. Keep the saved hours.
    remaining.push({ ...row.setting, enabled: false });
  } else {
    // An existing local job may have no PM schedule to preserve.
    if (!row.local || 'time' in requested) throw unavailable();
    remaining.push(requested);
  }
  const patch = { routines: remaining, routine_person_id: memberId };
  const table = db.from('assistant_preferences');
  const write = view.version
    ? table.update(patch).eq('agent_id', view.agent_id).eq('updated_at', view.version)
    : table.insert({ agent_id: view.agent_id, ...patch });
  const { data, error } = await write.select('agent_id').maybeSingle();
  if (error?.code === '23505') throw changed();
  if (error) throw error;
  if (!data) throw changed();
  const { error: auditError } = await insertAuditRows(db, {
    method: 'PATCH', endpoint: '/api/workspace/assistant/routines', via: 'app', entity_type: 'team_member',
    entity_id: view.agent_id, team_member_id: memberId, request_body: requested, status_code: 200,
  });
  if (auditError) console.error('[assistant] routine audit write failed', auditError.code);
  return assistantRoutines(db, memberId, access);
}

export async function recordRoutineOutcome(db: SupabaseClient, agentId: string, personId: string, keyId: string, id: string, outcome: RoutineOutcome) {
  if (!isRoutineId(id)) throw notFound('Routine');
  const person = await resolveMemberAccess(db, personId);
  if (!person || !visible(person, id)) throw unavailable();
  const [{ views, stock }, { settings }] = await Promise.all([
    installation(db, agentId, person), preferences(db, agentId, personId),
  ]);
  const key = views.find(view => view.keyId === keyId);
  if (!key || !routineAllowed(id, key, stock)
    || !(settings.find(item => item.id === id)?.enabled ?? hasLocalSchedule(key, id))) throw unavailable();
  const { data, error } = await db.rpc('record_assistant_routine_outcome', {
    p_agent_id: agentId, p_person_id: personId, p_key_id: keyId, p_id: id,
    p_status: outcome.status, p_started: outcome.started_at, p_finished: outcome.finished_at,
  });
  if (error) throw error;
  if (data !== true) throw unavailable();
  return { id, ...outcome };
}
