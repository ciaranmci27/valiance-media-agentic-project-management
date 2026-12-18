import type { SupabaseClient } from '@supabase/supabase-js';
import { isModuleEnabled } from '@/lib/access-control';
import { assistantCapabilities } from '@/lib/api/assistant-access';
import { comms } from './db';
import { assistantInboxSelection } from './inbox-visibility';
import { inboxHandlerRows } from './inbox-handlers';
import type { InboxContext } from './inbox-service';
import type { InboxSettings, InboxSortingAgent, InboxSortingState, PersonalInboxSorting } from './inbox-types';

type Agent = { id: string; name: string; status: string; delegate_of: string | null; assistant_template: string | null };
type Inbox = Pick<InboxSettings, 'id' | 'handler_member_id'> & Partial<Pick<InboxSettings, 'owner_member_id' | 'handlers' | 'access_member_ids'>>;
type Links = { id: string; handlers: string[]; readers: string[]; group: boolean };
type Candidate = InboxSortingAgent & { personal: boolean; selection?: Set<string> | null };
type Report = { sorting_agents?: InboxSortingAgent[]; inbox_sorting?: PersonalInboxSorting; states?: Map<string, InboxSortingState> };

const REQUIRED = ['inbound_email.read', 'inbound_email.triage'];

// Display only. A single usable key needs both scopes, and the member must
// hold both API permissions. Never combine the scopes of unrelated keys.
async function mailCapable(db: SupabaseClient, ids: string[]): Promise<Set<string>> {
  if (!ids.length) return new Set();
  const [role, overrides, keys] = await Promise.all([
    db.from('role_permissions').select('permission_key').eq('role', 'agent').eq('access_channel', 'api').in('permission_key', REQUIRED),
    db.from('team_member_permissions').select('member_id, permission_key, effect').in('member_id', ids).eq('access_channel', 'api').in('permission_key', REQUIRED),
    db.from('api_keys').select('team_member_id, scopes, expires_at, permissions').in('team_member_id', ids).is('revoked_at', null).is('disabled_at', null),
  ]);
  if (role.error || overrides.error || keys.error) throw role.error ?? overrides.error ?? keys.error;
  const live = new Set((keys.data ?? []).filter((key) => key.permissions !== 'read_only'
    && (!key.expires_at || Date.parse(key.expires_at) > Date.now())
    && Array.isArray(key.scopes) && !key.scopes.includes('agents.host')
    && REQUIRED.every((permission) => key.scopes.includes(permission))).map((key) => key.team_member_id));
  return new Set(ids.filter((id) => live.has(id) && REQUIRED.every((permission) => {
    const changes = (overrides.data ?? []).filter((row) => row.member_id === id && row.permission_key === permission);
    return changes.length ? changes.every((row) => row.effect === 'allow') : role.data?.some((row) => row.permission_key === permission);
  })));
}

function linked(agent: Candidate, inbox: Links): InboxSortingState {
  if (agent.state === 'off' || (agent.selection && !agent.selection.has(inbox.id))) return 'off';
  if (!inbox.readers.includes(agent.agent_id)) return 'missing_access';
  if (!inbox.handlers.includes(agent.agent_id)) return 'missing_handler';
  return agent.state;
}

function personalReport(inboxes: Links[], agent?: Candidate): PersonalInboxSorting {
  return {
    agent_id: agent?.agent_id ?? null, name: agent?.name ?? null, enabled: !!agent && agent.state !== 'off',
    inboxes: inboxes.map((inbox) => ({
      inbox_id: inbox.id, state: agent ? linked(agent, inbox) : 'no_assistant',
      ...(agent?.selection ? { selected: agent.selection.has(inbox.id) } : {}),
    })),
  };
}

async function readLinks(db: SupabaseClient, inboxes: Inbox[]): Promise<Links[]> {
  if (!inboxes.length) return [];
  // On Your inbox these rows have just been read. Use the same snapshot
  // for the settings and the status, including any recent access edits.
  if (inboxes.every((inbox) => inbox.handlers && inbox.access_member_ids)) {
    return inboxes.map((inbox) => ({
      id: inbox.id,
      handlers: [inbox.handler_member_id, ...(inbox.handlers ?? []).map((row) => row.member_id)].filter((id): id is string => !!id),
      group: !!inbox.handlers?.some((row) => row.group_id),
      readers: inbox.access_member_ids ?? [],
    }));
  }
  const ids = inboxes.map((row) => row.id);
  const [handlers, grants] = await Promise.all([
    inboxHandlerRows(db, ids),
    comms(db).from('inbox_access').select('inbox_id, member_id').in('inbox_id', ids),
  ]);
  if (grants.error) throw grants.error;
  return inboxes.map((inbox) => {
    const rows = handlers.filter((row) => row.inbox_id === inbox.id);
    return {
      id: inbox.id,
      handlers: [inbox.handler_member_id, ...rows.map((row) => row.handler_member_id)].filter((id): id is string => !!id),
      group: rows.some((row) => !!row.handler_group_id),
      readers: (grants.data ?? []).filter((row) => row.inbox_id === inbox.id).map((row) => row.member_id as string),
    };
  });
}

/** Reuse the already resolved assistant and its health. No chat delivery or alerts from an inbox read. */
export async function assistantSorting(db: SupabaseClient, ids: string[], agent: { id: string; name: string }, enabled: boolean, working: boolean): Promise<PersonalInboxSorting | undefined> {
  try {
    const [links, capable, selection] = await Promise.all([
      enabled ? readLinks(db, ids.map((id) => ({ id, handler_member_id: null }))) : ids.map(id => ({ id, handlers: [], readers: [], group: false })),
      enabled && ids.length ? mailCapable(db, [agent.id]) : new Set<string>(),
      assistantInboxSelection(db, agent.id),
    ]);
    return personalReport(links, {
      agent_id: agent.id, name: agent.name, personal: true, selection,
      state: !enabled ? 'off' : working && capable.has(agent.id) ? 'configured' : 'unavailable',
    });
  } catch {
    return undefined;
  }
}

/** A group or someone else's personal handler cannot be diagnosed by this viewer. */
function summaryState(inbox: Links, agents: Candidate[], mine: boolean, personal?: Candidate): InboxSortingState {
  const assigned = agents.filter((agent) => inbox.handlers.includes(agent.agent_id) && (!agent.personal || mine));
  if (assigned.some((agent) => linked(agent, inbox) === 'configured')) return 'configured';
  if (inbox.group) return 'unknown';
  if (mine && personal && (assigned.includes(personal) || !assigned.length)) return linked(personal, inbox);
  if (assigned.length) return assigned.some((agent) => linked(agent, inbox) === 'unavailable') ? 'unavailable' : 'missing_access';
  if (inbox.handlers.length) return 'unknown';
  return mine ? 'no_assistant' : 'no_handler';
}

/** Batched display hints for session reads. Omit hints if the installation lacks a required table or column. */
export async function inboxSortingReport(ctx: InboxContext, inboxes: Inbox[], mode: 'summary' | 'personal' | 'shared'): Promise<Report> {
  if (ctx.scopes || ctx.access.role === 'agent') return {};
  if (!isModuleEnabled(ctx.access, 'agents') || !isModuleEnabled(ctx.access, 'inbox')) {
    return mode === 'summary' ? {} : { sorting_agents: [] };
  }
  try {
    const mine = mode === 'personal' || inboxes.some((row) => row.owner_member_id === ctx.memberId);
    const links = mode === 'shared' ? [] : await readLinks(ctx.service, inboxes);
    const handlerIds = [...new Set(links.flatMap((row) => row.handlers))];
    const columns = 'id, name, status, suspended_by, suspended_at, delegate_of, assistant_template, created_at';
    let query = ctx.service.from('team_members').select(columns).eq('role', 'agent').order('created_at').order('id');
    if (mode === 'summary') {
      if (mine && handlerIds.length) query = query.or(`delegate_of.eq.${ctx.memberId},id.in.(${handlerIds.join(',')})`);
      else if (mine) query = query.eq('delegate_of', ctx.memberId);
      else if (handlerIds.length) query = query.in('id', handlerIds);
      else return { states: new Map(links.map((row) => [row.id, row.group ? 'unknown' : 'no_handler'])) };
    } else {
      query = mine ? query.or(`delegate_of.is.null,delegate_of.eq.${ctx.memberId}`) : query.is('delegate_of', null);
    }
    const { data, error } = await query;
    if (error) throw error;
    const rows = (data ?? []) as Agent[];
    const own = rows.filter((row) => mine && row.delegate_of === ctx.memberId);
    const assistant = own.find((row) => row.assistant_template === 'personal-assistant') ?? own[0];
    const agents = rows.filter((row) => !row.delegate_of || row === assistant);
    const { statesOf, readPreferences } = await import('@/lib/api/assistant');
    const [health, capable, preferences, selection] = await Promise.all([
      agents.length ? statesOf(ctx.service, agents) : new Map(),
      mailCapable(ctx.service, agents.map((agent) => agent.id)),
      assistant ? readPreferences(ctx.service, assistant.id) : null,
      assistant ? assistantInboxSelection(ctx.service, assistant.id, ctx.memberId) : null,
    ]);
    if (assistant && preferences) {
      const rights = await assistantCapabilities(ctx.service, assistant.id, ctx.access, {
        switches: preferences.switches, running: health.get(assistant.id)?.state === 'working',
      });
      if (!rights.configurable.includes('sort_inbox')) capable.delete(assistant.id);
    }
    const candidates: Candidate[] = agents.map((agent) => ({
      agent_id: agent.id, name: agent.name, personal: !!agent.delegate_of, selection: agent.delegate_of ? selection : null,
      state: agent.delegate_of && !preferences?.switches.sort_inbox ? 'off'
        : agent.status === 'active' && health.get(agent.id)?.state === 'working' && capable.has(agent.id) ? 'configured' : 'unavailable',
    }));
    const personal = candidates.find((agent) => agent.personal);
    if (mode === 'summary') return { states: new Map(links.map((row, index) => [
      row.id, summaryState(row, candidates, inboxes[index].owner_member_id === ctx.memberId, personal),
    ])) };
    return {
      sorting_agents: candidates.map(({ agent_id, name, state }) => ({ agent_id, name, state })),
      ...(mine ? { inbox_sorting: personalReport(links, personal) } : {}),
    };
  } catch {
    return {};
  }
}
