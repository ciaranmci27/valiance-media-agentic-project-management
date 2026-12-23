import type { SupabaseClient } from '@supabase/supabase-js';
import { hasPermission, type AccessContext } from '@/lib/access-control';
import { ASSISTANT_SWITCHES, readSwitches, type AssistantCapabilities, type AssistantSwitches } from '@/lib/assistant';
import { missingAssistantColumns } from './assistant-schema';
import { delegatedCaller, delegatedFor, withDelegation } from './assistant-delegation';
import { actionRules, type AssistantAccess } from '@/lib/assistant-actions';
import { grantedInboxIds } from '@/lib/communications/inbox-visibility';
import { comms } from '@/lib/communications/db';
import { checkMemberAccess, resolveMemberAccess } from './access';
import { loadAgentStatus } from './agent-status';
import { assistantRefusedFields, assistantRouteActions, disabledAssistantPlanItems, isAssistantPlan } from './assistant-routes';
import { ApiError, forbidden } from './errors';
import { assertPersonCaller } from './people-only';
import { successorPaused } from './key-manage';
import { checkAssistantDelivery } from './assistant-delivery';

type Key = { id: string; scopes: string[]; readOnly: boolean };
type Report = { local_routines?: string[] | null; runtime: 'custom' | 'stock'; api_key_id: string; person_id: string; reported_at: string; actions: string[]; routines: string[] };
const MAX_REPORT_AGE = 48 * 60 * 60 * 1000;

type Reports = { rows: Report[]; hasLocalRoutines: boolean };

async function reportsFor(db: SupabaseClient, agentId: string): Promise<Reports> {
  const table = db.from('assistant_key_support');
  const fields = 'api_key_id, person_id, reported_at, actions, routines, runtime';
  const latest = await table.select(`${fields}, local_routines`).eq('agent_id', agentId);
  if (!latest.error) return { rows: latest.data, hasLocalRoutines: true };
  if (['42P01', 'PGRST205'].includes(latest.error.code)) return { rows: [], hasLocalRoutines: false };
  if (!missingAssistantColumns(latest.error)) throw latest.error;
  const installed = await table.select(fields).eq('agent_id', agentId);
  if (!installed.error) return { rows: installed.data, hasLocalRoutines: false };
  if (!missingAssistantColumns(installed.error)) throw installed.error;
  // Even before onboarding, an empty or expired declaration limits its key.
  const previous = await table.select('api_key_id, person_id, reported_at, actions').eq('agent_id', agentId);
  if (previous.error) throw previous.error;
  return { rows: previous.data.map(row => ({ ...row, runtime: 'custom', routines: [] })), hasLocalRoutines: false };
}

function support({ rows: reports }: Reports, keyId: string, personId: string) {
  const report = reports.find(row => row.api_key_id === keyId && row.person_id === personId);
  const age = report ? Date.now() - Date.parse(report.reported_at) : Infinity;
  const reported = !!report && age < MAX_REPORT_AGE;
  // After a runtime has registered, an old or rotated key cannot fall back
  // to the original tool set. A fresh declaration is required on the new key.
  return {
    supported: reported ? report.actions : reports.length ? [] : null, reported,
    local: report?.local_routines ?? null, reported_runtime: report?.runtime ?? null, supported_actions: report?.actions ?? [], supported_routines: report?.routines ?? [], support_refresh_due: !(age < MAX_REPORT_AGE / 2),
  };
}

async function settingsFor(db: SupabaseClient, agentId: string, personId?: string | null) {
  const { data, error } = await db.from('assistant_preferences').select('switches, updated_by')
    .eq('agent_id', agentId).maybeSingle();
  if (error) throw error;
  return switchesForPerson(data?.switches, data?.updated_by, personId);
}

export function switchesForPerson(stored: unknown, author?: string | null, person?: string | null) {
  const switches = readSwitches(stored);
  if (person && author !== person) {
    // Never carry an opt-in across a rebind. Retain opt-outs.
    const defaults = readSwitches(null);
    for (const key of ASSISTANT_SWITCHES) switches[key] &&= defaults[key];
  }
  return switches;
}

async function inboxReach(db: SupabaseClient, person: AccessContext, agentId: string, owned?: string[] | Promise<string[]>) {
  if (!hasPermission(person, 'inbound_email.personal') || (Array.isArray(owned) && !owned.length)) {
    return { hasInbox: false, sharedInbox: false };
  }
  const [ids, granted] = await Promise.all([
    owned ?? comms(db).from('inboxes').select('id').eq('owner_member_id', person.member_id)
      .then(({ data, error }) => {
        if (error) throw error;
        return (data ?? []).map(row => row.id as string);
      }),
    grantedInboxIds(db, agentId, person.member_id),
  ]);
  return { hasInbox: ids.length > 0, sharedInbox: ids.some(id => granted.has(id)) };
}

/** The signed-in view combines complete decisions per key. Never pool
 * scopes: two incomplete keys cannot add up to a working operation.
 * What the caller is still reading can be passed as a promise, so nothing
 * here waits for it first. */
export async function assistantViews(db: SupabaseClient, agentId: string, person: AccessContext,
  options: { running?: boolean | Promise<boolean>; prospectiveInbox?: boolean; inboxIds?: string[] | Promise<string[]>; switches?: AssistantSwitches | Promise<AssistantSwitches> } = {}) {
  const [agent, reports, keys, running, workspace, reach, switches, forKey] = await Promise.all([
    checkMemberAccess(db, agentId), reportsFor(db, agentId),
    db.from('api_keys').select('id, scopes, permissions, expires_at')
      .eq('team_member_id', agentId).is('revoked_at', null).is('disabled_at', null).is('paused_at', null),
    options.running ?? loadAgentStatus(db, agentId, { notify: false }).then(status => status.can_start_work),
    db.from('business_settings').select('api_enabled').limit(1).maybeSingle(),
    options.prospectiveInbox ? { hasInbox: true, sharedInbox: true } : inboxReach(db, person, agentId, options.inboxIds),
    // The person is who the agent must work for, checked below before any of this is used.
    options.switches ?? settingsFor(db, agentId, person.member_id), delegatedFor(db, agentId, person.member_id),
  ]);
  if (workspace.error) throw workspace.error;
  if (keys.error) throw keys.error;
  if (!agent || agent.principal_id !== person.member_id) throw forbidden('Assistant access changed.');
  const candidates = workspace.data?.api_enabled === false ? [] : (keys.data ?? []);
  const check = await Promise.all(candidates.map(async key => !key.expires_at
    || (Date.parse(key.expires_at) > Date.now() && !await successorPaused(db, key.id))));
  const live = candidates.filter((key, index) => check[index] && !key.scopes?.includes('agents.host'));
  const views = live.map(key => {
    const report = support(reports, key.id, person.member_id);
    return {
      keyId: key.id as string, local_routines: report.reported ? report.local : null, runtime: report.reported ? report.reported_runtime : null, support_reported: report.reported, supported_actions: report.supported_actions, supported_routines: report.reported ? report.supported_routines : [],
      canSignal: key.scopes?.includes('inbound_email.signal') && hasPermission(agent, 'inbound_email.signal', 'api'),
      ...withDelegation({
        person, agent: { ...agent, status: 'active' }, switches, ...reach, running: running && agent.status === 'active',
        scopes: key.scopes ?? [], readOnly: key.permissions === 'read_only', supported: report.supported,
      }, forKey(key.id, agent)),
    };
  });
  return { views, switches };
}

export async function assistantCapabilities(db: SupabaseClient, agentId: string, person: AccessContext,
  options: Parameters<typeof assistantViews>[3] = {}): Promise<AssistantCapabilities> {
  const { views, switches } = await assistantViews(db, agentId, person, options);
  const configurable = ASSISTANT_SWITCHES.filter(s => views.some(view => view.configurable.includes(s)));
  const defaults = readSwitches(null);
  return {
    configurable, enabled: ASSISTANT_SWITCHES.filter(s => views.some(view => view.enabled.includes(s))),
    revocable: ASSISTANT_SWITCHES.filter(s => switches[s] && !defaults[s] && !configurable.includes(s)),
    actions: [...new Set(views.flatMap(view => view.actions))], inboxSetup: views.some(view => view.inboxSetup),
  };
}

/** Per-request state only. The same projection drives discovery and the
 * execution gate, including queued replays before any idempotency answer. */
export async function keyAssistantPolicy(db: SupabaseClient, agent: AccessContext, key: Key,
  options: { running?: boolean; checkInbox?: boolean } = {}) {
  if (!agent.principal_id || agent.role !== 'agent') throw forbidden('A personal assistant key is required.');
  const [person, reports, switches, running] = await Promise.all([
    resolveMemberAccess(db, agent.principal_id), reportsFor(db, agent.member_id), settingsFor(db, agent.member_id, agent.principal_id),
    options.running ?? loadAgentStatus(db, agent.member_id, { notify: false }).then(status => status.can_start_work),
  ]);
  if (!person || person.status !== 'active') throw forbidden('Assistant access changed.');
  const { supported, reported, local, reported_runtime, supported_actions, supported_routines, support_refresh_due } = support(reports, key.id, person.member_id);
  const [reach, forKey] = await Promise.all([
    inboxReach(db, person, agent.member_id, options.checkInbox === false ? [] : undefined),
    delegatedFor(db, agent.member_id, person.member_id),
  ]);
  const additions = !key.readOnly && reported ? forKey(key.id, agent) : [];
  const capabilities = withDelegation({ agent, person, scopes: key.scopes, readOnly: key.readOnly, switches, ...reach, running, supported }, additions);
  const access: AssistantAccess = {
    version: 1, person_id: person.member_id, support_reported: reported, reported_runtime, supported_actions, supported_routines, support_refresh_due,
    ...(reports.hasLocalRoutines ? {
      local_routines: local ?? (reported_runtime === 'custom' ? supported_routines : []),
      local_routines_reported: local !== null,
    } : {}),
    ...(capabilities.inboxPlanActions.length ? { inbox_plan_actions: capabilities.inboxPlanActions } : {}),
    actions: capabilities.actions.map(id => ({ id, approval: actionRules[id].approval })),
  };
  return { access, capabilities, switches, additions, person, reach,
    caller: delegatedCaller(agent, key.scopes, additions, capabilities.actions) };
}

/** A job cannot move to a different person or borrow a different live key. */
export async function assistantJobCaller(db: SupabaseClient, agentId: string, actions: string[],
  keyId?: string | null, personId?: string | null, purpose?: 'plan' | 'share-photo') {
  const agent = await resolveMemberAccess(db, agentId);
  if (agent && !agent.principal_id && !keyId && !personId) return;
  const unavailable = () => forbidden('This assistant can no longer run the job.', { reason: 'assistant_switch_off' });
  if (!agent || !keyId || !personId || agent.principal_id !== personId || !actions.length) throw unavailable();
  const { data: key, error } = await db.from('api_keys').select('id, scopes, permissions, expires_at')
    .eq('id', keyId).eq('team_member_id', agentId).is('revoked_at', null)
    .is('disabled_at', null).is('paused_at', null).maybeSingle();
  if (error) throw error;
  if (!key || (key.expires_at && !(Date.parse(key.expires_at) > Date.now()))) throw unavailable();
  const workspace = await db.from('business_settings').select('api_enabled').limit(1).maybeSingle();
  if (workspace.error) throw workspace.error;
  if (workspace.data?.api_enabled === false || (key.expires_at && await successorPaused(db, key.id))) throw unavailable();
  const { capabilities, additions, access } = await keyAssistantPolicy(db, agent, {
    id: key.id, scopes: key.scopes ?? [], readOnly: key.permissions === 'read_only',
  }, { checkInbox: actions.some(action => action.startsWith('inbox.')) });
  // A private transfer needs a current installation report even when
  // an older installation could already read and upload files separately.
  if (purpose === 'share-photo' && (key.permissions !== 'scoped' || !access.support_reported)) throw unavailable();
  const allowed = purpose === 'plan' ? [...capabilities.actions, ...capabilities.inboxPlanActions] : capabilities.actions;
  if (!actions.every(action => allowed.includes(action) && actionRules[action].approval !== 'always')) throw unavailable();
  return delegatedCaller(agent, key.scopes, additions, actions);
}

export async function requireAssistantJob(...args: Parameters<typeof assistantJobCaller>) {
  return (await assistantJobCaller(...args))?.scopes;
}

/** Names the fields to leave out when they alone are why (their names only, never what was sent). */
function routeUnavailable(request: { method: string; path: string; body: unknown }) {
  const fields = assistantRefusedFields(request.method, request.path, request.body);
  return forbidden(fields.length
    ? `This operation is unavailable to a personal assistant with ${fields.join(', ')} as sent. Leave ${fields.length > 1 ? 'them' : 'it'} out, or ask your person to do it.`
    : 'This operation is unavailable to a personal assistant.', { reason: 'assistant_action_unavailable', ...(fields.length ? { fields } : {}) });
}

export async function requireAssistantRoute(db: SupabaseClient, agent: AccessContext, key: Key,
  request: { method: string; path: string; body: unknown; running: boolean }) {
  if (/^\/api\/v1\/(?:chat\/app(?:[/?]|$)|me\/assistant(?:[/?]|$)|inbox\/threads\/[^/]+\/handled(?:[/?]|$))/.test(request.path)) {
    assertPersonCaller(agent);
  }
  const required = assistantRouteActions(request.method, request.path, request.body);
  if (!required) throw routeUnavailable(request);
  if (!required.length) return null;
  const { capabilities, switches } = await keyAssistantPolicy(db, agent, key, {
    running: request.running, checkInbox: required.some(id => id.startsWith('inbox.') || id.startsWith('files.')),
  });
  const effective = assistantRouteActions(request.method, request.path, request.body, capabilities.actions);
  if (!effective) throw routeUnavailable(request);
  const supplemental = isAssistantPlan(request.method, request.path) ? capabilities.inboxPlanActions : [];
  const items = disabledAssistantPlanItems(request.method, request.path, request.body, switches, supplemental);
  if (items.length && capabilities.actions.includes('inbox.triage')) {
    throw new ApiError(422, 'VALIDATION_ERROR', 'Some items cannot be used as they are. Nothing was recorded.', { reason: 'invalid_items', items });
  }
  const missing = effective.filter(id => !capabilities.actions.includes(id) && !supplemental.includes(id));
  // Respect explicit choices on a compound operation even if the runtime
  // also lacks a prerequisite, such as reading a template before running it.
  const disabled = missing.map(id => actionRules[id]?.setting).find(setting => setting && !switches[setting]);
  if (disabled) throw forbidden('This action is turned off in your assistant settings.', {
    reason: 'assistant_switch_off', switch: disabled,
  });
  if (missing.length) throw forbidden('This action is unavailable. Refresh your assistant status.', {
    reason: 'assistant_action_unavailable', action: missing[0],
  });
  if (required.some(id => id === 'communications.send' || id === 'portal.publish')) {
    await checkAssistantDelivery(db, request.path, request.body);
  }
  return { actions: capabilities.actions, requireApproval: required.some(id => actionRules[id].approval === 'always') };
}
