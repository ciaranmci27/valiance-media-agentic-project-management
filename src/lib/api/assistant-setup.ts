import type { SupabaseClient } from '@supabase/supabase-js';
import { isModuleEnabled, type AccessContext } from '@/lib/access-control';
import { assistantLabel } from '@/lib/assistant';
import {
  ASSISTANT_CREATE_ACTION, MEMORY_CHANGE_MAX, MEMORY_GROUP_LABELS, MEMORY_LIST_MAX, MEMORY_UNDO_HOURS, NO_FORGOTTEN,
  type AssistantForgottenMemories, type AssistantMemoryEntry, type AssistantMemoryView, type AssistantRequestView, type ForgetMemory,
} from '@/lib/assistant-setup';
import { BRIEF_SECTIONS } from '@/lib/project-brief';
import { findPersonalAgent, readAssistantSettings, readPreferences } from './assistant';
import { ApiError, forbidden } from './errors';
import { hirePersonalAssistant } from './personal-hire';
import type { ActionPerformer } from './question-actions';
import { requestAppApproval } from './questions';

/**
 * Your assistant, on the server: asking an Owner for one, an Owner's approval
 * giving it, and what it remembers about you. lib/assistant-setup.ts has the
 * rules in plain words.
 *
 * Asking: a person without an assistant asks, and every active Owner gets an
 * approval (a question of kind approval, action assistant.create, which the
 * app performs on approve: lib/api/question-actions.ts). It lands in their
 * Needs you like any approval, so one tap gives the person their assistant;
 * approving closes the same ask to the other Owners. One open ask per person
 * and Owner (a unique index, 20261206400000), so asking twice changes nothing.
 *
 * Memory: the person's own memory (context scope member) is all the
 * assistant remembers about them; the app is its only memory. Only the
 * person reads or changes it here, signed in or with their own key carrying
 * context.memory, never an agent: their assistant reads it through the
 * context tools while "Remember things for me" is on (scopeAccess). Forget
 * is soft so it can be undone: forgotten notes leave every read at once
 * (is_active false, which the assistant's context never reads) and are
 * deleted for good after MEMORY_UNDO_HOURS.
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- rows are read field by field
type Row = Record<string, any>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** At most this many Owners are asked at once. */
const OWNERS_ASKED_MAX = 20;

/** The person's own asks for an assistant (approvals with assistant.create), newest first. */
async function myAsks(service: SupabaseClient, memberId: string): Promise<Row[]> {
  const { data, error } = await service.from('questions').select('id, asked_to, status, answer_choice, created_at, answered_at, performs')
    .eq('asked_by', memberId).eq('kind', 'approval').is('deleted_at', null)
    .order('created_at', { ascending: false }).limit(200);
  if (error) {
    // A database before approvals or actions that do the thing: nobody has asked.
    if (['42703', 'PGRST204', '42P01', 'PGRST205'].includes(error.code ?? '')) return [];
    throw error;
  }
  return ((data ?? []) as Row[]).filter((row) => row.performs?.type === ASSISTANT_CREATE_ACTION && row.performs?.details?.person_id === memberId);
}

async function activeOwners(service: SupabaseClient, except: string): Promise<{ id: string }[]> {
  const { data, error } = await service.from('team_members').select('id').eq('role', 'owner').eq('status', 'active')
    .neq('id', except).order('created_at').limit(OWNERS_ASKED_MAX);
  if (error) throw error;
  return (data ?? []) as { id: string }[];
}

/** Why asking does not apply to this person right now, or null when they may ask. */
async function cannotAsk(service: SupabaseClient, memberId: string, access: AccessContext): Promise<AssistantRequestView['reason']> {
  if (access.role === 'agent') return 'agent';
  // Assistants are for the team: a guest (a client) is never offered one.
  if (access.role === 'guest') return 'guest';
  if (!isModuleEnabled(access, 'agents')) return 'agents_off';
  if (await findPersonalAgent(service, memberId)) return 'has_assistant';
  if (!(await readAssistantSettings(service)).enabled) return 'assistants_off';
  if (access.role === 'owner') return 'owner';
  if ((await activeOwners(service, memberId)).length === 0) return 'no_owner';
  return null;
}

/**
 * Where the person's ask stands: pending while any Owner still has it open,
 * declined when the newest decided ask was rejected (they may ask again),
 * none when they never asked, and unavailable (with why) when asking does
 * not apply: they have one, assistants are off, they are an Owner (who
 * makes their own), or there is no Owner to ask.
 */
export async function assistantRequestView(service: SupabaseClient, memberId: string, access: AccessContext): Promise<AssistantRequestView> {
  const reason = await cannotAsk(service, memberId, access);
  if (reason) return { state: 'unavailable', at: null, reason };
  const asks = await myAsks(service, memberId);
  const open = asks.filter((row) => row.status === 'open');
  if (open.length) return { state: 'pending', at: open[open.length - 1].created_at, reason: null };
  const decided = asks.find((row) => row.status === 'answered');
  if (decided?.answer_choice === 'reject') return { state: 'declined', at: decided.answered_at ?? decided.created_at, reason: null };
  return { state: 'none', at: null, reason: null };
}

const CANNOT_ASK_WORDS: Record<NonNullable<AssistantRequestView['reason']>, { status: number; code: string; message: string }> = {
  agent: { status: 403, code: 'FORBIDDEN', message: 'An agent has no assistant of its own' },
  guest: { status: 403, code: 'FORBIDDEN', message: 'Assistants are for team members; a guest does not get one' },
  agents_off: { status: 403, code: 'FORBIDDEN', message: 'AI agents are off in this workspace' },
  has_assistant: { status: 409, code: 'CONFLICT', message: 'You already have an assistant' },
  assistants_off: { status: 423, code: 'LOCKED', message: 'Assistants are off for this workspace. An Owner turns them on first.' },
  owner: { status: 409, code: 'CONFLICT', message: 'As an Owner you make your own assistant: no one needs to approve it' },
  no_owner: { status: 409, code: 'CONFLICT', message: 'There is no Owner to ask' },
};

/**
 * Asks every active Owner for the person's assistant. Asking again while an
 * ask is open changes nothing (created false). Answers the ask's view.
 */
export async function requestAssistant(service: SupabaseClient, memberId: string, access: AccessContext): Promise<AssistantRequestView & { created: boolean }> {
  const reason = await cannotAsk(service, memberId, access);
  if (reason) {
    const words = CANNOT_ASK_WORDS[reason];
    throw new ApiError(words.status, words.code, words.message, { reason });
  }
  const asks = await myAsks(service, memberId);
  const openTo = new Set(asks.filter((row) => row.status === 'open').map((row) => row.asked_to as string));
  if (openTo.size) return { ...(await assistantRequestView(service, memberId, access)), created: false };
  const [owners, settings, me] = await Promise.all([
    activeOwners(service, memberId),
    readAssistantSettings(service),
    service.from('team_members').select('name').eq('id', memberId).maybeSingle().then(({ data }) => (data as Row | null)?.name as string | undefined),
  ]);
  const name = me ?? 'Someone';
  const label = assistantLabel(settings.label).toLowerCase();
  const ctx = { db: service, access, memberId, channel: 'app' as const };
  let created = false;
  for (const owner of owners) {
    try {
      await requestAppApproval(ctx, {
        action: { type: ASSISTANT_CREATE_ACTION, summary: `Give ${name} their own ${label}`, details: { person_id: memberId } },
        question: `${name} asked for their own ${label}. Approve to set it up for them.`,
        asked_to: owner.id,
      });
      created = true;
    } catch (error) {
      // The same ask made a moment ago (one open ask per person and Owner): already asked.
      if ((error as { code?: string })?.code === '23505') continue;
      throw error;
    }
  }
  return { ...(await assistantRequestView(service, memberId, access)), created };
}

/**
 * An Owner approved someone's ask (question-actions performs it as them):
 * the person gets their assistant (hirePersonalAssistant: Owner only,
 * assistants on, one per person, and it closes their other open asks).
 */
export async function approveAssistantRequest(db: SupabaseClient, performer: ActionPerformer, personId: string): Promise<Record<string, unknown>> {
  const hired = await hirePersonalAssistant(db, { memberId: performer.memberId, access: performer.access, scopes: performer.scopes }, { person_id: personId }, { keepAsk: performer.questionId });
  return { person_id: personId, agent_id: hired.agent.id, agent_name: hired.agent.name, created: hired.created };
}

// ── What it remembers ─────────────────────────────────────────────────────

function requireOwnMemory(access: AccessContext) {
  if (access.role === 'agent') {
    throw forbidden("Only the person reads or changes their own memory here. Their assistant reads it with the context tools while they allow it.", { reason: 'people_only' });
  }
}

/** Forgotten notes past the undo window go for good. */
async function purgeForgotten(service: SupabaseClient, memberId: string): Promise<void> {
  const before = new Date(Date.now() - MEMORY_UNDO_HOURS * 3_600_000).toISOString();
  const { error } = await service.from('project_context').delete()
    .eq('scope_type', 'member').eq('scope_id', memberId).eq('is_active', false).lt('updated_at', before);
  if (error) console.error('[assistant] could not delete forgotten memories', error);
}

const entryOf = (row: Row): AssistantMemoryEntry => ({
  id: row.id,
  content: row.content,
  written_by: row.source === 'agent' ? 'assistant' : 'you',
  created_at: row.created_at,
  updated_at: row.updated_at,
});

/** Everything the app holds as the person's memory, grouped, newest first in each group. */
export async function myAssistantMemory(service: SupabaseClient, memberId: string, access: AccessContext): Promise<AssistantMemoryView> {
  requireOwnMemory(access);
  await purgeForgotten(service, memberId);
  const since = new Date(Date.now() - MEMORY_UNDO_HOURS * 3_600_000).toISOString();
  const columns = 'id, section, content, source, created_at, updated_at';
  const [active, gone] = await Promise.all([
    service.from('project_context').select(columns)
      .eq('scope_type', 'member').eq('scope_id', memberId).eq('is_active', true)
      .order('updated_at', { ascending: false }).order('id').limit(MEMORY_LIST_MAX),
    service.from('project_context').select('id, section, updated_at')
      .eq('scope_type', 'member').eq('scope_id', memberId).eq('is_active', false).gte('updated_at', since)
      .order('updated_at', { ascending: false }).order('id').limit(MEMORY_CHANGE_MAX),
  ]);
  const error = active.error ?? gone.error;
  if (error) {
    if (['42703', 'PGRST204'].includes(error.code ?? '')) return { remembering: null, total: 0, groups: [], forgotten: NO_FORGOTTEN };
    throw error;
  }
  const agent = isModuleEnabled(access, 'agents') ? await findPersonalAgent(service, memberId) : null;
  const remembering = agent ? (await readPreferences(service, agent.id)).switches.remember : null;
  const rows = (active.data ?? []) as Row[];
  const groups = BRIEF_SECTIONS.map(({ key }) => ({
    key,
    label: MEMORY_GROUP_LABELS[key],
    entries: rows.filter((row) => (row.section ?? 'overview') === key).map(entryOf),
  })).filter((group) => group.entries.length > 0);
  return { remembering, total: rows.length, groups: groups as AssistantMemoryView['groups'], forgotten: forgottenOf((gone.data ?? []) as Row[]) };
}

/** Forgotten notes still inside the undo window, newest first, grouped like the list. */
function forgottenOf(rows: Row[]): AssistantForgottenMemories {
  if (!rows.length) return NO_FORGOTTEN;
  const oldest = rows[rows.length - 1].updated_at as string;
  return {
    count: rows.length,
    ids: rows.map((row) => row.id as string),
    forgotten_at: rows[0].updated_at as string,
    gone_at: new Date(new Date(oldest).getTime() + MEMORY_UNDO_HOURS * 3_600_000).toISOString(),
    groups: BRIEF_SECTIONS.map(({ key }) => ({
      key,
      label: MEMORY_GROUP_LABELS[key],
      ids: rows.filter((row) => (row.section ?? 'overview') === key).map((row) => row.id as string),
    })).filter((group) => group.ids.length > 0) as AssistantForgottenMemories['groups'],
  };
}

/**
 * Forgets memories: the ones named, or every one (all). Only the person's
 * own: an id that is not theirs is skipped, never touched. Answers the ids
 * forgotten, for Undo (restoreMemory) within MEMORY_UNDO_HOURS.
 */
export async function forgetMemory(service: SupabaseClient, memberId: string, access: AccessContext, input: ForgetMemory): Promise<{ forgotten: string[] }> {
  requireOwnMemory(access);
  let query = service.from('project_context').update({ is_active: false, updated_at: new Date().toISOString() })
    .eq('scope_type', 'member').eq('scope_id', memberId).eq('is_active', true);
  if ('entry_ids' in input) query = query.in('id', [...new Set(input.entry_ids.filter((id) => UUID.test(id)))]);
  const { data, error } = await query.select('id');
  if (error) throw error;
  return { forgotten: ((data ?? []) as Row[]).map((row) => row.id as string) };
}

/** Brings forgotten memories back (the Undo). Only the person's own, still within the undo window. */
export async function restoreMemory(service: SupabaseClient, memberId: string, access: AccessContext, entryIds: string[]): Promise<{ restored: string[] }> {
  requireOwnMemory(access);
  const ids = [...new Set(entryIds.filter((id) => UUID.test(id)))];
  if (!ids.length) return { restored: [] };
  const { data, error } = await service.from('project_context').update({ is_active: true, updated_at: new Date().toISOString() })
    .eq('scope_type', 'member').eq('scope_id', memberId).eq('is_active', false).in('id', ids).select('id');
  if (error) throw error;
  return { restored: ((data ?? []) as Row[]).map((row) => row.id as string) };
}

