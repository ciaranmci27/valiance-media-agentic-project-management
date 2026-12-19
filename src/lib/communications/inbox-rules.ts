import { z } from 'zod';
import { RULE_ACTIONS } from './sorting';
import { describeRule, liveRuleFor, liveRulesForKey, readRules, ruleInboxOf, ruleTarget, RULE_COLUMNS, scopeFields, senderRuleSchema, switchOffRules, type SenderRuleRow } from './sender-rules';
import { assertCanManageInboxes, assertId, holdsEmailSetup, InboxError, loadTriageableThread, managesInboxesForRead, many, one, type InboxContext } from './inbox-service';
import { actingForOf, triageableInboxIdsFor } from './inbox-visibility';
import { domainOf, organizationalDomain } from './email/addresses';
import { forgetStoredAnswers } from './requeued';
import { comms } from '@/lib/communications/db';

/**
 * Sender rules from the Inbox (session routes): list them, make one (from a
 * thread, optionally filtering that thread's open mail from the sender at
 * once), change what one does, switch one off or back on. A person's rule
 * replaces any rule for the same sender and topic in the same scope (the
 * workspace, or one inbox), the agent's included; a person's workspace rule
 * also switches off the agents' rules for them in every inbox.
 */

export interface InboxSenderRule extends SenderRuleRow {
  label: string;
  created_by_name: string | null;
  /** The inbox an inbox's rule is for, by name; null for a workspace rule. */
  inbox_name?: string | null;
}

export const createSenderRuleSchema = senderRuleSchema.extend({
  // Filter the open mail from this sender in this thread now, too.
  thread_id: z.string().uuid().nullable().default(null),
});
export type CreateSenderRuleRequest = z.infer<typeof createSenderRuleSchema>;

export const updateSenderRuleSchema = z.object({
  action: z.enum(RULE_ACTIONS).optional(),
  enabled: z.boolean().optional(),
}).strict().refine((body) => body.action !== undefined || body.enabled !== undefined, { message: 'Nothing to change' });
export type UpdateSenderRuleRequest = z.infer<typeof updateSenderRuleSchema>;

/** Move to Inbox: the filtered email to move (the app and the API). */
export const moveToInboxSchema = z.object({ message_id: z.string().uuid() }).strict();

async function present(ctx: InboxContext, rules: SenderRuleRow[]): Promise<InboxSenderRule[]> {
  const ids = [...new Set(rules.map((rule) => rule.created_by).filter((id): id is string => !!id))];
  const inboxIds = [...new Set(rules.map(ruleInboxOf).filter((id): id is string => !!id))];
  const [people, inboxes] = await Promise.all([
    ids.length ? many<{ id: string; name: string }>(ctx.service.from('team_members').select('id, name').in('id', ids)) : Promise.resolve([]),
    inboxIds.length ? many<{ id: string; name: string }>(comms(ctx.service).from('inboxes').select('id, name').in('id', inboxIds)) : Promise.resolve([]),
  ]);
  const names = new Map(people.map((person) => [person.id, person.name]));
  const inboxNames = new Map(inboxes.map((inbox) => [inbox.id, inbox.name]));
  return rules.map((rule) => {
    const inboxId = ruleInboxOf(rule);
    return {
      ...rule,
      scope: inboxId ? 'inbox' as const : 'workspace' as const,
      inbox_id: inboxId,
      inbox_name: inboxId ? inboxNames.get(inboxId) ?? null : null,
      label: describeRule(rule),
      created_by_name: rule.created_by ? names.get(rule.created_by) ?? null : null,
    };
  });
}

/** The inbox a person's new rule is for (null: the workspace); a named inbox must exist. */
async function personRuleInbox(ctx: InboxContext, request: CreateSenderRuleRequest): Promise<string | null> {
  if (request.scope === 'workspace' || (!request.scope && !request.inbox_id)) {
    if (request.inbox_id) throw new InboxError(422, 'A rule for every inbox names no inbox.');
    return null;
  }
  if (!request.inbox_id) throw new InboxError(422, 'Choose the inbox this rule is for.');
  const inbox = await one<{ id: string }>(comms(ctx.service).from('inboxes').select('id').eq('id', assertId(request.inbox_id, 'inbox_id')).maybeSingle());
  if (!inbox) throw new InboxError(404, 'Inbox not found');
  return inbox.id;
}

/** A rule for every inbox (the workspace's) is receiving setup: inbound_email.setup, Owners by default. */
function assertWorkspaceRules(ctx: InboxContext) {
  if (!holdsEmailSetup(ctx)) throw new InboxError(403, 'A rule for every inbox needs permission to set up receiving mail. Make it for this inbox instead.', 'email_setup');
}

/** Live rules first (newest first), then the switched-off ones. */
export async function listSenderRules(ctx: InboxContext): Promise<{ rules: InboxSenderRule[] }> {
  const setup = holdsEmailSetup(ctx);
  const manage = managesInboxesForRead(ctx);
  if (!manage && !setup) assertCanManageInboxes(ctx);
  const all = await readRules<SenderRuleRow>((columns) => comms(ctx.service).from('sender_rules').select(columns)
    .order('created_at', { ascending: false }).limit(500));
  // The workspace's own rules are receiving setup's (inbound_email.setup); a rule for one inbox is for whoever manages inboxes.
  const rows = all.filter((rule) => (ruleInboxOf(rule) === null ? setup : manage));
  const ordered = [...rows.filter((rule) => !rule.disabled_at), ...rows.filter((rule) => rule.disabled_at)];
  return { rules: await present(ctx, ordered) };
}

export async function createSenderRule(ctx: InboxContext, request: CreateSenderRuleRequest): Promise<{ rule: InboxSenderRule; filtered: number }> {
  // A rule for every inbox: receiving setup. A rule for one inbox: managing inboxes.
  if (request.scope === 'workspace' || (!request.scope && !request.inbox_id)) assertWorkspaceRules(ctx);
  else assertCanManageInboxes(ctx);
  const target = ruleTarget(request.match_kind, request.match_value);
  if (!target.ok) throw new InboxError(422, target.error);
  // Filtering the thread's open mail now acts on it: only in an inbox the
  // member may act on (never someone's personal inbox read under the Owners switch).
  const thread = request.thread_id ? await loadTriageableThread(ctx, request.thread_id) : null;
  const inboxId = await personRuleInbox(ctx, request);

  // The same sender, topic and scope: switched off and replaced, so the history shows both. A
  // person's workspace rule also switches off every agent's rule for them, in any inbox.
  const sameKey = await liveRulesForKey(ctx.service, request.match_kind, target.value, request.topic);
  await switchOffRules(ctx.service, sameKey
    .filter((rule) => ruleInboxOf(rule) === inboxId || (inboxId === null && rule.source === 'agent'))
    .map((rule) => rule.id), ctx.memberId);
  const rule = await one<SenderRuleRow & Record<string, unknown>>(comms(ctx.service).from('sender_rules').insert({
    match_kind: request.match_kind,
    match_value: target.value,
    topic: request.topic,
    action: request.action,
    source: 'person',
    reason: request.reason,
    created_by: ctx.memberId,
    ...scopeFields(inboxId),
  }).select(inboxId ? `${RULE_COLUMNS}, scope, inbox_id` : RULE_COLUMNS).single());
  if (!rule) throw new InboxError(500, 'Could not save the rule');

  let filtered = 0;
  // An inbox's rule filters only that inbox's thread.
  if (thread && request.action === 'ignore' && (!inboxId || thread.inbox_id === inboxId)) filtered = await filterThreadNow(ctx, thread.id, rule);
  return { rule: (await present(ctx, [rule]))[0], filtered };
}

/** The open mail in one thread from the rule's sender (and topic) is filtered now, as if it had just arrived. */
async function filterThreadNow(ctx: InboxContext, threadId: string, rule: SenderRuleRow): Promise<number> {
  const messages = await many<{ id: string; topic: string | null; routing_basis: string; original_from_address: string | null }>(comms(ctx.service).from('messages')
    // Sender rules sort email; a meeting (sent in by a teammate) is never filtered by one.
    .select('id, topic, routing_basis, original_from_address').eq('thread_id', threadId).eq('channel', 'email').in('status', ['new', 'needs_human']));
  if (messages.length === 0) return 0;
  const fromRows = await many<{ message_id: string; address: string }>(comms(ctx.service).from('participants')
    .select('message_id, address').eq('kind', 'from').in('message_id', messages.map((message) => message.id)));
  // A teammate's forward is sorted by the person it came from, so it is matched by them too.
  const senders = messages.map((message) => ({
    message_id: message.id,
    address: message.routing_basis === 'forwarded_original' && message.original_from_address
      ? message.original_from_address
      : fromRows.find((row) => row.message_id === message.id)?.address ?? '',
  }));
  const matches = (address: string) => {
    if (rule.match_kind === 'address') return address === rule.match_value;
    const domain = domainOf(address);
    return domain === rule.match_value || organizationalDomain(domain) === rule.match_value || domain.endsWith(`.${rule.match_value}`);
  };
  const ids = messages
    .filter((message) => (!rule.topic || message.topic === rule.topic) && senders.some((row) => row.message_id === message.id && matches(row.address)))
    .map((message) => message.id);
  if (ids.length === 0) return 0;
  const { error } = await comms(ctx.service).from('messages').update({
    status: 'ignored',
    sort_action: 'ignore',
    sort_reason: `Filtered by the rule for ${describeRule(rule).replace(/^./, (first) => first.toLowerCase())}.`,
    sender_rule_id: rule.id,
  }).in('id', ids).in('status', ['new', 'needs_human']);
  if (error) throw error;
  return ids.length;
}

/**
 * A pitch the agent filtered was not one. The email goes back to the agent
 * to read in full (New, and marked always so it is not filtered again), and
 * its sender is always read in full from now on: a rule for that exact
 * address, never a whole domain. Someone who cannot manage rules moves only
 * this email.
 */
export async function moveToInbox(ctx: InboxContext, threadId: string, messageId: string): Promise<{ message_id: string; rule: InboxSenderRule | null }> {
  const thread = await loadTriageableThread(ctx, threadId);
  const message = await one<{ id: string; status: string; routing_basis: string; original_from_address: string | null }>(comms(ctx.service).from('messages')
    .select('id, status, routing_basis, original_from_address').eq('id', assertId(messageId, 'message_id')).eq('thread_id', thread.id).maybeSingle());
  if (!message) throw new InboxError(404, 'Message not found');
  if (message.status !== 'ignored') throw new InboxError(409, 'It is already in the Inbox');
  const from = await one<{ address: string }>(comms(ctx.service).from('participants').select('address').eq('message_id', message.id).eq('kind', 'from').maybeSingle());
  const sender = (message.routing_basis === 'forwarded_original' && message.original_from_address) || from?.address || '';

  let rule: InboxSenderRule | null = null;
  // A rule for every inbox is receiving setup's (inbound_email.setup); anyone else moves only this email.
  if (sender && holdsEmailSetup(ctx)) {
    const existing = await liveRuleFor(ctx.service, 'address', sender, null);
    rule = existing?.action === 'always'
      ? (await present(ctx, [existing]))[0]
      : (await createSenderRule(ctx, { match_kind: 'address', match_value: sender, topic: null, action: 'always', reason: 'Moved to the Inbox from Filtered.', thread_id: null })).rule;
  }
  const { error } = await comms(ctx.service).from('messages').update({
    status: 'new',
    reviewed_at: null,
    reviewed_by: null,
    sort_action: 'always',
    sort_reason: 'Moved to the Inbox: read in full.',
    ...(rule ? { sender_rule_id: rule.id } : {}),
  }).eq('id', message.id).eq('status', 'ignored');
  if (error) throw error;
  await forgetStoredAnswers(ctx.service, message.id);
  return { message_id: message.id, rule };
}

/**
 * An agent changing a rule through its key: only a rule agents made, never a
 * person's (a person's decision about a sender stands, as on POST
 * /api/v1/inbox/sender-rules) nor one a person switched off; a rule for one
 * inbox only where it acts on that inbox, and an agent acting for a person
 * (a personal agent) never the workspace's.
 */
async function assertAgentMayChange(ctx: InboxContext, rule: SenderRuleRow): Promise<void> {
  const inboxId = ruleInboxOf(rule);
  if (inboxId && !(await triageableInboxIdsFor(ctx.service, ctx.memberId, ctx.access, 'api')).includes(inboxId)) {
    throw new InboxError(404, 'Rule not found');
  }
  if (!inboxId && actingForOf(ctx.access)) throw new InboxError(403, "An assistant changes rules for its person's own inbox only", 'inbox_rule_only');
  const personRule = (message: string) => new InboxError(409, message, 'person_rule');
  if (rule.source === 'person') throw personRule(`${describeRule(rule)} is a person's decision; only a person changes it`);
  const off = await one<{ disabled_by: string | null }>(comms(ctx.service).from('sender_rules').select('disabled_by').eq('id', rule.id).maybeSingle());
  if (off?.disabled_by) {
    const switcher = await one<{ role: string }>(ctx.service.from('team_members').select('role').eq('id', off.disabled_by).maybeSingle());
    if (switcher && switcher.role !== 'agent') throw personRule(`A person switched off ${describeRule(rule).replace(/^./, (first) => first.toLowerCase())}; only a person changes it`);
  }
}

/**
 * Change what a rule does, or switch it off or back on. In the app (and for
 * a person's key) it takes managing inboxes, and a person who changes what
 * the rule does makes it theirs. An agent's key changes only agents' rules
 * (assertAgentMayChange), and the rule stays an agent's.
 */
export async function updateSenderRule(ctx: InboxContext, ruleId: string, request: UpdateSenderRuleRequest): Promise<{ rule: InboxSenderRule }> {
  const agent = !!ctx.scopes && ctx.access.role === 'agent';
  const rule = (await readRules<SenderRuleRow & Record<string, unknown>>((columns) => comms(ctx.service).from('sender_rules').select(columns).eq('id', ruleId)))[0];
  if (!agent && !rule) assertCanManageInboxes(ctx);
  if (!rule) throw new InboxError(404, 'Rule not found');
  if (agent) await assertAgentMayChange(ctx, rule);
  // A rule for every inbox: receiving setup. A rule for one inbox: managing inboxes.
  else if (ruleInboxOf(rule) === null) assertWorkspaceRules(ctx);
  else assertCanManageInboxes(ctx);
  const patch: Record<string, unknown> = {};
  if (request.action !== undefined) patch.action = request.action;
  if (request.enabled === false && !rule.disabled_at) {
    patch.disabled_at = new Date().toISOString();
    patch.disabled_by = ctx.memberId;
  }
  if (request.enabled === true && rule.disabled_at) {
    const live = await liveRuleFor(ctx.service, rule.match_kind, rule.match_value, rule.topic, ruleInboxOf(rule));
    if (live) throw new InboxError(409, `${describeRule(rule)} already has a rule. Change that one instead.`);
    patch.disabled_at = null;
    patch.disabled_by = null;
  }
  if (Object.keys(patch).length === 0) return { rule: (await present(ctx, [rule]))[0] };
  // A person who changes what the rule does makes it theirs; switching it off or on does not.
  if (!agent && request.action !== undefined && request.action !== rule.action) patch.source = 'person';
  let change = comms(ctx.service).from('sender_rules').update(patch).eq('id', rule.id);
  // A person taking over or switching off the rule wins a concurrent edit.
  if (agent) {
    change = change.eq('source', 'agent');
    change = rule.disabled_at ? change.eq('disabled_at', rule.disabled_at) : change.is('disabled_at', null);
  }
  const updated = await one<SenderRuleRow & Record<string, unknown>>(change
    .select(ruleInboxOf(rule) ? `${RULE_COLUMNS}, scope, inbox_id` : RULE_COLUMNS).maybeSingle());
  if (!updated && agent) throw new InboxError(409, 'A sender rule changed. Check the current rules first.', 'rule_changed');
  if (!updated) throw new InboxError(404, 'Rule not found');
  return { rule: (await present(ctx, [updated]))[0] };
}
