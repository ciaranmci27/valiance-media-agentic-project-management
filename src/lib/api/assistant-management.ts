import { createHash } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import { isModuleEnabled, type AccessContext } from '@/lib/access-control';
import { ASSISTANT_SWITCHES, SWITCH_WORDS, readSwitches, type AssistantSwitch } from '@/lib/assistant';
import { actionRules, assistantPolicy, type AssistantPolicyInput } from '@/lib/assistant-actions';
import { featureHref, type DelegationSummary, type FeatureHelp, type FeatureMode, type FeatureOption, type PersonalOptions } from '@/lib/assistant-management';
import { moduleOfPermission, MODULES, type ModuleId } from '@/lib/modules/registry';
import { resolveMemberAccess } from './access';
import { findPersonalAgent, readStylePreferences, updateMyAssistant } from './assistant';
import { assistantViews, type keyAssistantPolicy } from './assistant-access';
import { assistantKeyManagement } from './assistant-connections';
import {
  actionAddition, delegatedSettings, delegationDefaults, delegationRows, policyMode, restrictions, withDelegation,
  type Addition, type Delegation,
} from './assistant-delegation';
import { insertAuditRows } from './audit';
import { conflict, forbidden, notFound } from './errors';
import { successorPaused } from './key-manage';
import { upsertNotification } from './notifications';
import { assertPersonCaller } from './people-only';
import { readAll } from './read-all';
import { withRequestMemo } from './request-memo';

const changed = () => conflict('Assistant access changed. Refresh to review the current choices.');
const unavailable = () => forbidden('This option is unavailable for this assistant.');
const known = (s: string): s is AssistantSwitch => ASSISTANT_SWITCHES.some(k => k === s);
const settings = z.string().refine(s => known(s) && delegatedSettings.includes(s));

export const accessChoiceSchema = z.object({
  action: z.enum(['adopt', 'enable', 'request', 'disable']),
  agent_id: z.uuid(), version: z.string().length(64), setting: z.string().refine(s => s === 'manual' || known(s)),
}).strict();

export const accessDecisionSchema = z.union([
  z.object({ id: z.uuid(), decision: z.enum(['approve', 'decline', 'revoke']) }).strict(),
  z.object({ setting: settings, mode: z.enum(['allow', 'ask', 'off']) }).strict(),
]);

function guard(person: AccessContext, owner = false) {
  assertPersonCaller(person);
  if (!isModuleEnabled(person, 'agents') || person.status !== 'active' || person.role === 'guest'
    || (owner && person.role !== 'owner')) throw unavailable();
}

function visible(person: AccessContext, setting: AssistantSwitch) {
  const on = (m: ModuleId | 'core'): boolean => m === 'core' || (isModuleEnabled(person, m) && MODULES[m].dependsOn.every(on));
  return Object.values(actionRules).some(rule => rule.setting === setting && rule.any.some(p => on(moduleOfPermission(p))));
}

function prerequisites(ids: string[]) {
  const all = new Set(ids);
  for (const id of all) for (const dep of actionRules[id].requires) all.add(dep);
  return [...all];
}

function includesFor(setting: AssistantSwitch, ids: string[]) {
  // Requested reply drafts never turn on automatic sorting.
  return [...new Set(ids.map(id => actionRules[id].setting))].filter(s => s !== setting
    && !(s === 'sort_inbox' && setting === 'draft_replies'));
}

type Proposal = { option: FeatureOption; additions: Addition[]; previous?: Delegation; approved: boolean };

function sameApproval(previous: Delegation | undefined, additions: Addition[]) {
  return !!previous && (previous.state === 'approved' || previous.state === 'enabled')
    && previous.additions.length === additions.length
    && additions.every(a => previous.additions.some(b => a.id === b.id && a.member === b.member && a.permission === b.permission));
}

type Available = Pick<ReturnType<typeof assistantPolicy>, 'configurable' | 'eligible'>;

function featureChoices(input: AssistantPolicyInput, installed: Available | undefined, active: boolean,
  manual: boolean, bound: Delegation[], modes: Map<string, FeatureMode>, denied: Set<string>) {
  const { agent, person } = input;
  const supported = input.supported ?? [];
  const adopted = manual && bound.some(row => row.setting === 'manual' && row.state === 'enabled');
  const proposals = new Map<AssistantSwitch, Proposal>();
  const original = assistantPolicy(input);
  const extra = supported.flatMap(id => {
    const add = actionAddition(agent, id);
    return add && !original.eligible.includes(id) && !denied.has(add.permission) ? [add] : [];
  });
  const possible = withDelegation(input, extra);
  for (const setting of delegatedSettings) {
    if (!visible(person, setting)) continue;
    const result = possible.eligible.filter(id => actionRules[id].setting === setting && actionRules[id].requires.every(dep => possible.eligible.includes(dep)));
    if (!result.length) continue;
    if (setting === 'sort_inbox' && !result.includes('inbox.triage')) continue;
    const ids = prerequisites(result);
    const additions = extra.filter(a => ids.includes(a.id));
    const includes = includesFor(setting, ids);
    const previous = bound.find(row => row.setting === setting);
    const approved = sameApproval(previous, additions) && previous?.source === 'owner' && !!previous.decided_by;
    const policy = [setting, ...additions.map(a => actionRules[a.id].setting)].map(s => policyMode(modes, s));
    const existing = installed?.configurable.includes(setting);
    const mailbox = (setting === 'sort_inbox' || setting === 'draft_replies');
    const option: FeatureOption = { setting, actions: result, includes, action: 'enable', reason: 'choice' };
    const ready = ids.every(id => installed?.eligible.includes(id));
    if (existing && ready) continue;
    if (!active || (additions.length && policy.includes('off'))) {
      option.action = 'repair';
      option.reason = 'restricted';
    } else if (additions.length && manual && !adopted) {
      option.action = 'connect';
      option.reason = 'manual';
    } else if (previous?.state === 'pending') {
      option.action = 'pending';
      option.reason = 'waiting';
    } else if (additions.length && !approved && person.role !== 'owner' && (manual || policy.some(mode => mode !== 'allow'))) {
      option.action = 'request';
      option.reason = previous?.state === 'denied' ? 'declined' : 'request';
    } else if (mailbox && ready) {
      option.action = 'connect';
      option.reason = 'mailbox';
    }
    proposals.set(setting, { option, additions, previous, approved });
  }
  return { proposals, adopted };
}

/** Build the preview and the change from the same live, person-bound decision.
 * A runtime report can remove a choice, never create a permission. */
async function snapshot(db: SupabaseClient, person: AccessContext) {
  guard(person);
  const agentId = (await findPersonalAgent(db, person.member_id))?.id as string | undefined;
  if (!agentId) throw notFound('Assistant');
  const [agent, pref, keys, views, modes, rows, denied, kind, workspace] = await Promise.all([
    resolveMemberAccess(db, agentId), readStylePreferences(db, agentId, false, person.member_id),
    db.from('api_keys').select('id, scopes, permissions, created_by_key_id, expires_at, paused_at, disabled_at, rotated_from')
      .eq('team_member_id', agentId).is('revoked_at', null).order('created_at', { ascending: false }).order('id').limit(50),
    assistantViews(db, agentId, person, { running: true }), delegationDefaults(db), delegationRows(db, agentId),
    restrictions(db, agentId, person.member_id), assistantKeyManagement(db, agentId),
    db.from('business_settings').select('assistants_enabled, api_enabled').limit(1).maybeSingle(),
  ]);
  if (keys.error || workspace.error) throw keys.error ?? workspace.error;
  if (!agent || agent.principal_id !== person.member_id) throw changed();
  const candidates = (keys.data ?? []).filter(key => !key.expires_at || Date.parse(key.expires_at) > Date.now());
  const replaced = new Set(candidates.map(key => key.rotated_from).filter(Boolean));
  const current = candidates.filter(key => !replaced.has(key.id));
  // Never guess which independent installation the person intends to extend.
  const selected = current.length === 1 && (keys.data?.length ?? 0) < 50 && (kind === 'managed' || candidates.length === 1)
    ? current[0] : undefined;
  const installed = views.views.find(v => v.keyId === selected?.id);
  const manual = kind === 'manual';
  const active = !!(workspace.data?.assistants_enabled && workspace.data.api_enabled !== false
    && agent.status === 'active' && selected?.permissions === 'scoped' && !selected.paused_at && !selected.disabled_at
    && installed?.support_reported && installed.supported_actions.length && (!manual || !selected.created_by_key_id)
    && !await successorPaused(db, selected.id));
  const bound = rows.filter(r => r.person_id === person.member_id && r.api_key_id === selected?.id);
  const switches = pref.preferences.switches;
  const supported = installed?.support_reported ? installed.supported_actions : [];
  const input = {
    agent, person, hasInbox: true, sharedInbox: true, scopes: (selected?.scopes ?? []) as string[], readOnly: false,
    supported, switches, running: true,
  };
  const { proposals, adopted } = featureChoices(input, installed, active, manual, bound, modes, denied);
  const adoption = manual && !adopted && active && [...proposals.values()].some(p => p.option.reason === 'manual');
  const version = createHash('sha256').update(JSON.stringify([
    agentId, selected?.id, selected?.scopes, supported, switches, pref.updated, active, kind, rows, [...modes], [...proposals],
  ])).digest('hex');
  const view: PersonalOptions = { agent_id: agentId, adoption, adopted, version, options: [...proposals.values()].map(p => p.option) };
  return { selected, view, pref, proposals, active, manual, rows, installed };
}

export async function readPersonalOptions(db: SupabaseClient, person: AccessContext) {
  return (await snapshot(db, person)).view;
}

async function audit(db: SupabaseClient, actor: string, id: string, endpoint: string, body: object) {
  const { error } = await insertAuditRows(db, {
    via: 'app', method: 'POST', endpoint, team_member_id: actor, entity_type: 'team_member',
    entity_id: id, request_body: body, status_code: 200,
  });
  if (error) console.error('[assistant] access audit unavailable', error.code);
}

async function notice(db: SupabaseClient, recipient: string, id: string, title: string, link: string) {
  try {
    await upsertNotification(db, { userId: recipient, title, message: null, link, entityType: 'member', entityId: id, category: 'assistant_access' });
  } catch {
    // The durable decision remains visible on both setup pages.
    console.error('[assistant] access notification unavailable');
  }
}

export async function chooseFeature(db: SupabaseClient, person: AccessContext, choice: z.infer<typeof accessChoiceSchema>) {
  const { selected, view, pref, proposals, rows, active } = await snapshot(db, person);
  if (choice.agent_id !== view.agent_id || choice.version !== view.version) throw changed();
  const { action, setting } = choice;
  if (action === 'disable' && known(setting)) {
    await updateMyAssistant(db, person.member_id, person, { switches: { [setting]: false } });
    return withRequestMemo(() => readPersonalOptions(db, person));
  }
  if (!selected || !active) throw unavailable();
  const old = rows.find(row => row.setting === setting);
  const proposal = known(setting) ? proposals.get(setting) : undefined;
  const adopting = action === 'adopt' && setting === 'manual' && view.adoption;
  const enabling = action === 'enable';
  if (!adopting && (!proposal || !['request', 'enable'].includes(action) || proposal.option.action !== action)) throw unavailable();
  const grantedBy = proposal?.approved ? proposal.previous?.decided_by : person.role === 'owner' ? person.member_id : null;
  const switches = enabling && proposal ? readSwitches({
    ...pref.preferences.switches,
    // Sharing a mailbox and starting sorting are separate, explicit choices.
    ...Object.fromEntries([setting, ...proposal.option.includes].filter(s => s !== 'sort_inbox').map(s => [s, true])),
  }) : null;
  const { error, data: id } = await db.rpc('choose_assistant_access', {
    p_agent: view.agent_id, p_person: person.member_id, p_key: selected.id, p_setting: setting,
    p_expected: old?.id ?? null, p_before: old?.state ?? null, p_seen: pref.updated ?? null,
    p_state: action === 'request' ? 'pending' : 'enabled', p_source: adopting ? 'manual' : grantedBy || action === 'request' ? 'owner' : 'policy',
    p_additions: proposal?.additions ?? [], p_owner: grantedBy ?? null,
    p_switches: switches, p_scopes: selected.scopes,
  });
  if (error) throw error;
  if (!id) throw changed();
  await audit(db, person.member_id, view.agent_id, '/api/workspace/assistant/access', { action, setting });
  if (action === 'request' && known(setting)) {
    const owners = await db.from('team_members').select('id').eq('role','owner').eq('status','active');
    for (const owner of owners.data ?? []) await notice(db, owner.id, view.agent_id, 'Assistant access requested for ' + SWITCH_WORDS[setting].label.toLowerCase(), '/ai?tab=setup#assistant-access');
  }
  return withRequestMemo(() => readPersonalOptions(db, person));
}

// Show what the defaults would allow if an installed feature needed its
// permissions. No teammate, individual overrides, mailbox or key is loaded.
function exampleAccess(modules: AccessContext['modules'], modes: Map<string, FeatureMode>,
  app: AccessContext['app_permissions'], api: AccessContext['api_permissions']) {
  const person: AccessContext = { member_id: 'example', role: 'member', status: 'active',
    app_permissions: app, api_permissions: api, project_ids: [], modules };
  const agent: AccessContext = { ...person, member_id: 'example-assistant', role: 'agent',
    principal_id: person.member_id, app_permissions: [], api_permissions: [] };
  const { proposals } = featureChoices({ person, agent, scopes: ['tasks.read'], switches: readSwitches(null),
    readOnly: false, supported: Object.keys(actionRules), running: true, hasInbox: true, sharedInbox: true },
  undefined, true, false, [], modes, new Set());
  const preview: DelegationSummary['preview']['member'] = {};
  for (const [setting, { option }] of proposals) {
    if (option.action === 'enable' || option.action === 'request') preview[setting] = option.action;
  }
  return preview;
}

export async function reviewFeatures(db: SupabaseClient, owner: AccessContext): Promise<DelegationSummary> {
  guard(owner, true);
  const [modes, role, rows] = await Promise.all([
    delegationDefaults(db),
    db.from('role_permissions').select('permission_key, access_channel').eq('role', 'member'),
    readAll<Delegation>((from, to) => db.from('assistant_delegations').select('*').in('state', ['pending','approved','enabled'])
      .neq('setting','manual').order('changed_at').order('id').range(from, to)),
  ]);
  if (role.error) throw role.error;
  const permissions = (channel: string) => (role.data ?? []).filter(row => row.access_channel === channel).map(row => row.permission_key);
  const names = new Map<string, string>();
  const ids = [...new Set(rows.flatMap(r => [r.agent_id, r.person_id]))];
  for (let i = 0; i < ids.length; i += 100) {
    const { data, error } = await db.from('team_members').select('id,name').in('id', ids.slice(i,i+100));
    if (error) throw error;
    for (const member of data ?? []) names.set(member.id,member.name);
  }
  return {
    preview: {
      member: exampleAccess(owner.modules, modes, permissions('app'), permissions('api')),
      limited: exampleAccess(owner.modules, modes, ['tasks.read'], ['tasks.read']),
    },
    defaults: delegatedSettings.filter(setting => visible(owner, setting)).map(setting => ({ setting, mode: policyMode(modes, setting) })),
    requests: rows.flatMap(row => {
      if (!known(row.setting) || !visible(owner, row.setting) || row.state === 'closed' || row.state === 'denied') return [];
      const includes = includesFor(row.setting, row.additions.map(a => a.id));
      return [{ id: row.id, agent: names.get(row.agent_id) ?? 'Assistant', person: names.get(row.person_id) ?? 'Team member',
        state: row.state, setting: row.setting, includes }];
    }),
  };
}

export async function decideFeature(db: SupabaseClient, owner: AccessContext, choice: z.infer<typeof accessDecisionSchema>) {
  guard(owner, true);
  if ('mode' in choice) {
    if (!known(choice.setting) || !delegatedSettings.includes(choice.setting) || !visible(owner, choice.setting)) throw unavailable();
    const { error } = await db.from('assistant_delegation_defaults').upsert({
      setting: choice.setting, mode: choice.mode, changed_by: owner.member_id, changed_at: new Date().toISOString(),
    }, { onConflict: 'setting' });
    if (error) throw error;
    await audit(db, owner.member_id, owner.member_id, '/api/workspace/assistants/access', choice);
  } else {
    const state = choice.decision === 'approve' ? 'approved' : choice.decision === 'decline' ? 'denied' : 'closed';
    const { data: request, error } = await db.from('assistant_delegations').select('*').eq('id',choice.id).maybeSingle();
    if (error) throw error;
    if (!request || !known(request.setting) || !visible(owner, request.setting)) throw changed();
    if (state === 'approved') {
      const person = await resolveMemberAccess(db, request.person_id);
      if (!person || person.status !== 'active') throw changed();
      const { proposals, active } = await snapshot(db, person);
      const proposal = proposals.get(request.setting);
      if (!active || proposal?.option.action !== 'pending' || proposal.previous?.id !== request.id
        || !sameApproval({ ...request, state: 'approved' }, proposal.additions)) throw changed();
    }
    const updated = await db.from('assistant_delegations').update({ state, decided_by: owner.member_id, changed_at: new Date().toISOString() })
      .eq('id',choice.id).in('state', state === 'closed' ? ['approved','enabled'] : ['pending']).select('id').maybeSingle();
    if (updated.error) throw updated.error;
    if (!updated.data) throw changed();
    const action = request.additions.find((a: Addition) => actionRules[a.id]?.setting === request.setting)?.id;
    const outcome = state === 'approved' ? 'approved' : state === 'denied' ? 'declined' : 'revoked';
    await audit(db, owner.member_id, request.agent_id, '/api/workspace/assistants/access', { ...choice, setting: request.setting });
    await notice(db, request.person_id, request.agent_id, SWITCH_WORDS[request.setting as AssistantSwitch].label + ' access ' + outcome,
      action ? featureHref(action) : '/ai?tab=assistant&view=settings');
  }
  return withRequestMemo(() => reviewFeatures(db, owner));
}

// Only this installation. Status never pools other keys, loads message text
// or re-resolves the person's dashboard. Settings recheck the chosen link.
export async function actionHelp(db: SupabaseClient, agent: AccessContext, key: { id: string; scopes: string[]; readOnly: boolean },
  policy: Awaited<ReturnType<typeof keyAssistantPolicy>>): Promise<FeatureHelp[]> {
  const { access, capabilities, switches, person, reach } = policy;
  if (!access.support_reported || !access.supported_actions.length || person.role === 'guest' || key.readOnly) return [];
  const [rows, modes, denied, management] = await Promise.all([
    delegationRows(db, agent.member_id), delegationDefaults(db), restrictions(db, agent.member_id, person.member_id),
    assistantKeyManagement(db, agent.member_id),
  ]);
  const bound = rows.filter(row => row.person_id === person.member_id && row.api_key_id === key.id);
  const { proposals } = featureChoices({ agent, person, switches, scopes: key.scopes, supported: access.supported_actions,
    readOnly: false, running: true, ...reach }, capabilities, true, management === 'manual', bound, modes, denied);
  return access.supported_actions.flatMap((id): FeatureHelp[] => {
    if (!Object.hasOwn(actionRules, id) || capabilities.actions.includes(id)) return [];
    const setting = actionRules[id].setting;
    const choice = proposals.get(setting)?.option;
    const available = capabilities.configurable.includes(setting) && capabilities.eligible.includes(id);
    const action = available && !switches[setting] ? 'enable'
      : choice?.actions.includes(id) ? choice.action : undefined;
    return action ? [{ id, action, href: featureHref(id) }] : [];
  });
}
