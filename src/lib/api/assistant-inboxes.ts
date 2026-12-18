import { createHash } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import { hasPermission, isModuleEnabled, type AccessContext } from '@/lib/access-control';
import { comms } from '@/lib/communications/db';
import { mailState } from '@/lib/email-home';
import { isMissingColumn, ownersReadPersonalInboxes } from '@/lib/communications/inbox-visibility';
import { findPersonalAgent, readAssistantSettings } from './assistant';
import { assistantCapabilities, switchesForPerson } from './assistant-access';
import { insertAuditRows } from './audit';
import { ApiError, conflict, forbidden, moduleOff, notFound } from './errors';
import { assertPersonCaller } from './people-only';

export const chooseAssistantInboxesSchema = z.object({
  agent_id: z.string().uuid(),
  inbox_ids: z.array(z.string().uuid()).max(1000),
  version: z.string().length(64),
}).strict();

const denied = () => forbidden('Choose your own personal inboxes only.');
const changed = () => conflict('Inbox settings changed. Refresh and try again.');
const pending = () => new ApiError(503, 'SERVICE_UNAVAILABLE', 'Mailbox choices need the latest database update.', { reason: 'migration_pending' });

async function current(db: SupabaseClient, memberId: string, access: AccessContext) {
  assertPersonCaller(access);
  if (!isModuleEnabled(access, 'agents')) throw moduleOff('agents');
  if (!isModuleEnabled(access, 'inbox')) throw moduleOff('inbox');
  if (memberId !== access.member_id || access.role === 'guest' || !hasPermission(access, 'inbound_email.personal')) throw denied();
  const agent = await findPersonalAgent(db, memberId);
  if (!agent) throw notFound('Assistant');
  const agentId = agent.id as string;
  const [prefs, owned, grants, handlers, owners, settings, rights] = await Promise.all([
    db.from('assistant_preferences').select('inbox_ids, inbox_person_id, updated_at, switches, updated_by').eq('agent_id', agentId).maybeSingle(),
    comms(db).from('inboxes').select('id, name, address, enabled, routing_address, last_received_at, verified_at, last_error, last_error_at', { count: 'exact' })
      .eq('owner_member_id', memberId).order('created_at').order('id'),
    comms(db).from('inbox_access').select('inbox_id').eq('member_id', agentId),
    comms(db).from('inbox_handlers').select('inbox_id').eq('handler_member_id', agentId),
    ownersReadPersonalInboxes(db), readAssistantSettings(db),
    assistantCapabilities(db, agentId, access, { running: false, prospectiveInbox: true }),
  ]);
  if (isMissingColumn(prefs.error)) throw pending();
  for (const result of [prefs, owned, grants, handlers]) if (result.error) throw result.error;
  const rows = owned.data ?? [];
  if (owned.count !== rows.length || rows.length > 1000) throw new ApiError(503, 'SERVICE_UNAVAILABLE', 'Could not load all your inboxes. Try again.');
  const sorting = switchesForPerson(prefs.data?.switches, prefs.data?.updated_by, memberId).sort_inbox;
  const legacy = prefs.data?.inbox_ids == null;
  const selection = new Set<string>(prefs.data?.inbox_person_id === memberId ? prefs.data.inbox_ids : []);
  const granted = new Set((grants.data ?? []).map(row => row.inbox_id));
  const handling = new Set((handlers.data ?? []).map(row => row.inbox_id));
  const previous = rows.filter(row => granted.has(row.id)).map(row => row.id as string).sort();
  const updated = prefs.data?.updated_at ?? null;
  const version = createHash('sha256').update(JSON.stringify([agentId, updated, previous, rows.map(row => [row.id, row.address, row.enabled])])).digest('hex');
  const canShare = settings.enabled && (rights.configurable.includes('sort_inbox') || rights.configurable.includes('draft_replies'));
  const inboxes = rows.map(row => {
    const selected = legacy ? granted.has(row.id) : selection.has(row.id);
    return {
      id: row.id as string, name: row.name as string, address: row.address as string,
      enabled: row.enabled === true, state: mailState(row), received_at: row.last_received_at as string | null,
      selected, shared: selected && granted.has(row.id), handler: handling.has(row.id),
    };
  });
  return {
    previous, updated,
    view: { agent_id: agentId, version, legacy, can_share: canShare, owners_read_personal: owners, sorting, inboxes },
  };
}

export async function assistantInboxes(db: SupabaseClient, memberId: string, access: AccessContext) {
  return (await current(db, memberId, access)).view;
}
export type AssistantInboxView = Awaited<ReturnType<typeof assistantInboxes>>;

export async function chooseAssistantInboxes(db: SupabaseClient, memberId: string, access: AccessContext, input: z.infer<typeof chooseAssistantInboxesSchema>) {
  const { view, updated, previous } = await current(db, memberId, access);
  if (view.agent_id !== input.agent_id || view.version !== input.version) throw changed();
  const ids = new Set(input.inbox_ids);
  if (ids.size !== input.inbox_ids.length || view.inboxes.filter(row => ids.has(row.id)).length !== ids.size) throw denied();
  if (view.inboxes.some(row => ids.has(row.id) && !row.shared && (!row.enabled || !view.can_share))) {
    throw forbidden('Sharing is unavailable for this inbox. You can still remove access.');
  }
  const { error } = await db.rpc('set_assistant_inboxes', {
    p_agent_id: view.agent_id, p_person_id: memberId, p_inbox_ids: input.inbox_ids,
    p_expected_at: updated, p_previous: previous, p_sort: null,
  });
  if (error?.message === 'ASSISTANT_INBOX_DENIED') throw denied();
  if (error?.message === 'ASSISTANT_INBOX_CHANGED' || error?.code === '23505') throw changed();
  if (error && ['42883', 'PGRST202'].includes(error.code)) throw pending();
  if (error) throw error;
  const { error: auditError } = await insertAuditRows(db, {
    method: 'PATCH', endpoint: '/api/workspace/assistant/inboxes', via: 'app', entity_type: 'team_member',
    entity_id: view.agent_id, team_member_id: memberId, request_body: { shared: ids.size }, status_code: 200,
  });
  if (auditError) console.error('[assistant] inbox audit write failed', auditError.code);
  return assistantInboxes(db, memberId, access);
}
