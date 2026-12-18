import { afterResponseOrNow } from '@/lib/api/after-response';
import { finishEmailSetupRequests } from './email-setup-request';
import { inboxSortingReport } from './inbox-sorting-status';
import { comms } from '@/lib/communications/db';
import { promises as dns } from 'node:dns';
import { randomBytes } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { accessAllows } from '@/lib/api/access';
import { configuredRelay, EXAMPLE_RELAY_ERROR, isExampleDomain, RELAY_REQUIRED } from './email/relay';
import { domainOf, isHostname, normalizeAddress, validateClientSenderAddress } from './email/addresses';
import { mergeClientSenders, type ProjectContactAddress } from './mapping';
import { isPublicEmailDomain, validateClientDomain } from './email/public-domains';
import { assertId, holdsEmailSetup, inboxAllows, InboxError, inboxReaches, managesInboxesForRead, ownAddresses, type InboxContext } from './inbox-service';
import { ownerColumnRead, ownersReadPersonalInboxes } from './inbox-visibility';
import { addedByUpdateCount, assertNotAddingSelf, membersOf } from './inbox-members';
import { DEFAULT_COLUMNS, inboxDefaults, inboxHandlerRows, isMissingSchema, NO_DEFAULTS, readDefaults, type InboxDefaults } from './inbox-handlers';
import { losingAccess, losingWords, makePersonalState, type InboxReaderLink, type MakePersonalState } from './make-personal';
import { insertAuditRows } from '@/lib/api/audit';
import { auditDoorFields, type AuditDoor } from '@/lib/api/audit-door';
import type { InboxSettingsRequest, MyInboxRequest, UpdateMyInboxRequest, ProjectAddressPatch, ProjectAddressRequest, YourAddressPatch, YourAddressRequest } from './schemas';
import type {
  AgentReadableType, ClientEmailDomain, ClientSenderAddress, ClientSenderAddressList, InboxHandler, InboxSettings, InboxSettingsList, MxStatus, MyInboxList, PersonalInboxHealth,
  ProjectEmailAddress, ProjectEmailAddressList, OwnDomain, UnlistedAddress, UnlistedDomain, YourAddress, YourAddressList,
} from './inbox-types';

/**
 * Settings > Email inboxes, and the sender domains and addresses on a project. Inboxes
 * are enabled or disabled, never deleted here: a message's inbox is ON DELETE
 * RESTRICT, and retention removes files before rows. Changing an inbox's
 * routing local part or domain clears verified_at (the database does it), so
 * the forwarder must be verified again.
 *
 * Shared inboxes (no owner) are managed with inbound_email.manage. A personal
 * inbox is its owner's (inbound_email.personal): they connect it, pick its
 * agent and choose who else reads it, and may remove it while it holds no
 * mail. Managing inboxes sees only that it exists and how it is doing, and
 * may turn it off or on (when someone leaves), never change it.
 */

type Row = Record<string, unknown>;

/** Before the 1.6.0 migration there is no owner_member_id: every inbox reads as shared (ownerColumnRead). */
const LEGACY_INBOX_COLUMNS = 'id, name, address, routing_local_part, routing_domain, routing_address, handler_member_id, enabled, retention_days, max_attachment_mb, agent_readable_types, summary_interval_minutes, filter_auto_mail, aliases, triage_mode, verification_code, verified_at, last_received_at, last_error, last_error_at, created_at';
const INBOX_COLUMNS = `${LEGACY_INBOX_COLUMNS}, owner_member_id`;

/** One inbox with its settings, or null; tolerant of a database not yet migrated to 1.6.0. */
async function inboxRow(service: SupabaseClient, id: string): Promise<Row | null> {
  return ownerColumnRead<Row | null>(
    () => comms(service).from('inboxes').select(INBOX_COLUMNS).eq('id', id).maybeSingle(),
    () => comms(service).from('inboxes').select(LEGACY_INBOX_COLUMNS).eq('id', id).maybeSingle(),
  );
}

// Each check reads the request's channel (inboxAllows): the app's grants in
// the app, the member's API grants (and the key's scope, where a key carries
// it) through /api/v1.
function requireManage(ctx: InboxContext) {
  if (!inboxAllows(ctx, 'inbound_email.manage')) throw new InboxError(403, 'Managing inboxes needs permission to manage email inboxes.', 'manage_inboxes');
}

/** Reading Settings > Email: a member who manages inboxes; a key with inbound_email.read is enough, as before 20261204700000. */
function requireManageRead(ctx: InboxContext) {
  if (!managesInboxesForRead(ctx)) throw new InboxError(403, 'Managing inboxes needs permission to manage email inboxes.', 'manage_inboxes');
}

/** Connecting your own inbox: a person (never an agent) with inbound_email.personal. */
function requirePersonal(ctx: InboxContext) {
  // inbound_email.personal is an app permission on either channel (inbox-service.ts).
  if (ctx.access.role === 'agent' || !accessAllows(ctx.access, 'inbound_email.personal', 'app')) {
    throw new InboxError(403, 'Connecting your own inbox needs permission to connect your own inbox.', 'personal_inbox');
  }
}

/**
 * Apply automatically is a person's choice, never an agent's: an agent may
 * send the value back unchanged (a whole form read and sent back), never a
 * different one. Who the person must be is the caller's check: a personal
 * inbox's owner (updateMyInbox), or whoever manages a shared one (updateInbox).
 */
function assertCanSetAutoApply(ctx: InboxContext, before: Pick<InboxSettings, 'auto_apply'>, value: boolean | undefined) {
  if (value === undefined || value === before.auto_apply) return;
  if (ctx.access.role === 'agent') {
    throw new InboxError(403, 'Only a person turns Apply automatically on or off, never an agent.', 'people_only');
  }
}

async function saveAutoApply(ctx: InboxContext, id: string, before: Pick<InboxSettings, 'auto_apply'>, value: boolean | undefined) {
  if (value === undefined || value === before.auto_apply) return;
  const { error } = await comms(ctx.service).from('inboxes').update({ auto_apply: value }).eq('id', id);
  if (error) {
    if (isMissingSchema(error)) throw new InboxError(409, 'Apply automatically needs the 20261202100000_suggestions_first migration first.');
    throw error;
  }
}

const PERSONAL_INBOX_LOCKED = "This is someone's personal inbox. Only they change it; you can turn it off or on.";

async function many<T extends Row>(query: PromiseLike<{ data: unknown; error: unknown }>): Promise<T[]> {
  const { data, error } = await query;
  if (error) throw error;
  return (data ?? []) as T[];
}

export async function relayDomain(service: SupabaseClient): Promise<{ id: unknown; domain: string } | null> {
  const { data, error } = await service.from('business_settings').select('id, inbound_email_domain').limit(1).maybeSingle();
  if (error) throw error;
  return data ? { id: data.id, domain: configuredRelay(data.inbound_email_domain as string) } : null;
}

async function requireRelay(service: SupabaseClient): Promise<string> {
  const domain = (await relayDomain(service))?.domain;
  if (!domain) throw new InboxError(422, RELAY_REQUIRED);
  return domain;
}

async function messageCount(service: SupabaseClient, inboxId: string): Promise<number> {
  const { count, error } = await comms(service).from('messages').select('id', { count: 'exact', head: true }).eq('inbox_id', inboxId);
  if (error) throw error;
  return count ?? 0;
}

async function projectAddressCount(service: SupabaseClient, inboxId: string): Promise<number> {
  const { count, error } = await comms(service).from('endpoints').select('id', { count: 'exact', head: true }).eq('inbox_id', inboxId);
  if (error) throw error;
  return count ?? 0;
}

/** What an inbox has beside its row: its handlers, its defaults and Apply automatically. */
interface InboxExtras {
  handlers: InboxHandler[];
  defaults: InboxDefaults;
  autoApply: boolean;
}

const NO_EXTRAS: InboxExtras = { handlers: [], defaults: NO_DEFAULTS, autoApply: false };

/** Each inbox's handlers (primary first) and defaults; none before the migration. */
async function inboxExtras(service: SupabaseClient, ids: string[]): Promise<Map<string, InboxExtras>> {
  const out = new Map<string, InboxExtras>();
  if (ids.length === 0) return out;
  const [handlers, defaults, autoApply] = await Promise.all([
    inboxHandlerRows(service, ids),
    comms(service).from('inboxes').select(`id, ${DEFAULT_COLUMNS}`).in('id', ids),
    // Read apart, so a database without the column (before 20261202100000) still lists its defaults.
    comms(service).from('inboxes').select('id, auto_apply').in('id', ids),
  ]);
  if (defaults.error && !isMissingSchema(defaults.error)) throw defaults.error;
  if (autoApply.error && !isMissingSchema(autoApply.error)) throw autoApply.error;
  const defaultsById = new Map(((defaults.error ? [] : defaults.data ?? []) as Row[]).map((row) => [row.id as string, readDefaults(row)]));
  const autoApplied = new Set(((autoApply.error ? [] : autoApply.data ?? []) as Row[]).filter((row) => row.auto_apply === true).map((row) => row.id as string));
  for (const id of ids) {
    out.set(id, {
      handlers: handlers.filter((row) => row.inbox_id === id)
        .map((row) => ({ member_id: row.handler_member_id, group_id: row.handler_group_id, is_primary: row.is_primary })),
      defaults: defaultsById.get(id) ?? NO_DEFAULTS,
      autoApply: autoApplied.has(id),
    });
  }
  return out;
}

function present(row: Row, access: string[], messages: number, projectAddresses: number, extras: InboxExtras = NO_EXTRAS): InboxSettings {
  return {
    id: row.id as string,
    name: row.name as string,
    address: row.address as string,
    routing_local_part: row.routing_local_part as string,
    routing_domain: row.routing_domain as string,
    routing_address: row.routing_address as string,
    handler_member_id: (row.handler_member_id as string | null) ?? null,
    enabled: Boolean(row.enabled),
    retention_days: Number(row.retention_days),
    max_attachment_mb: Number(row.max_attachment_mb),
    agent_readable_types: ((row.agent_readable_types as string[] | null) ?? []) as AgentReadableType[],
    summary_interval_minutes: Number(row.summary_interval_minutes),
    filter_auto_mail: Boolean(row.filter_auto_mail),
    aliases: (row.aliases as string[] | null) ?? [],
    triage_mode: ((row.triage_mode as string | null) ?? 'legacy') as InboxSettings['triage_mode'],
    auto_apply: extras.autoApply,
    verification_code: row.verification_code as string,
    verified_at: (row.verified_at as string | null) ?? null,
    last_received_at: (row.last_received_at as string | null) ?? null,
    last_error: (row.last_error as string | null) ?? null,
    last_error_at: (row.last_error_at as string | null) ?? null,
    access_member_ids: access,
    message_count: messages,
    project_address_count: projectAddresses,
    created_at: row.created_at as string,
    owner_member_id: (row.owner_member_id as string | null) ?? null,
    handlers: extras.handlers,
    ...extras.defaults,
  };
}

/** What managing inboxes sees of someone's personal inbox: that it exists and how it is doing. */
function presentHealth(row: Row, ownerName: string | null, messages: number): PersonalInboxHealth {
  const ownerId = row.owner_member_id as string;
  return {
    id: row.id as string,
    name: row.name as string,
    address: row.address as string,
    owner: { id: ownerId, name: ownerName ?? 'A former teammate' },
    needs_repair: isExampleDomain(row.routing_domain as string),
    enabled: Boolean(row.enabled),
    verified_at: (row.verified_at as string | null) ?? null,
    last_received_at: (row.last_received_at as string | null) ?? null,
    last_error: (row.last_error as string | null) ?? null,
    last_error_at: (row.last_error_at as string | null) ?? null,
    message_count: messages,
    created_at: row.created_at as string,
  };
}

export async function listInboxSettings(ctx: InboxContext): Promise<InboxSettingsList> {
  requireManageRead(ctx);
  const [relay, rows, access, ownersRead, sorting] = await Promise.all([
    relayDomain(ctx.service),
    ownerColumnRead<Row[]>(
      () => comms(ctx.service).from('inboxes').select(INBOX_COLUMNS).order('created_at'),
      () => comms(ctx.service).from('inboxes').select(LEGACY_INBOX_COLUMNS).order('created_at'),
    ).then((rows) => rows ?? []),
    many<{ inbox_id: string; member_id: string }>(comms(ctx.service).from('inbox_access').select('inbox_id, member_id')),
    ownersReadPersonalInboxes(ctx.service),
    inboxSortingReport(ctx, [], 'shared'),
  ]);
  const shared = rows.filter((row) => !row.owner_member_id);
  // Someone's personal inbox (even that it exists) is for Owners alone in Settings, never an Admin who manages shared ones.
  const personal = ctx.access.role === 'owner' ? rows.filter((row) => row.owner_member_id) : [];
  const [counts, addressCounts, personalCounts, owners, extras, members, makePersonal] = await Promise.all([
    Promise.all(shared.map((inbox) => messageCount(ctx.service, inbox.id as string))),
    Promise.all(shared.map((inbox) => projectAddressCount(ctx.service, inbox.id as string))),
    Promise.all(personal.map((inbox) => messageCount(ctx.service, inbox.id as string))),
    personal.length
      ? many<{ id: string; name: string }>(ctx.service.from('team_members').select('id, name').in('id', [...new Set(personal.map((row) => row.owner_member_id as string))]))
      : Promise.resolve([]),
    inboxExtras(ctx.service, shared.map((inbox) => inbox.id as string)),
    // Who reads each one, in one batch: the overview counts them without a read per inbox.
    membersOf(ctx.service, shared.map((inbox) => inbox.id as string)),
    makePersonalStates(ctx, shared.map((inbox) => inbox.id as string)),
  ]);
  const ownerName = new Map(owners.map((row) => [row.id, row.name]));
  return {
    relay_domain: relay?.domain ?? '',
    ...sorting,
    inboxes: shared.map((inbox, index) => withMakePersonal(present(
      inbox,
      access.filter((row) => row.inbox_id === inbox.id).map((row) => row.member_id),
      counts[index],
      addressCounts[index],
      extras.get(inbox.id as string),
    ), makePersonal)),
    personal: personal.map((inbox, index) => presentHealth(inbox, ownerName.get(inbox.owner_member_id as string) ?? null, personalCounts[index])),
    owners_read_personal: ownersRead,
    members: Object.fromEntries(members),
    // Owners review who the update added; nobody else changes it alone.
    ...(ctx.access.role === 'owner' ? { added_by_update: await addedByUpdateCount(ctx.service) } : {}),
  };
}

async function validate(ctx: InboxContext, input: InboxSettingsRequest, inboxId: string | null = null) {
  const address = normalizeAddress(input.address);
  if (!address) throw new InboxError(422, 'Enter the public address people write to, such as hello@yourdomain.com.');
  if (input.routing_domain && !isHostname(input.routing_domain)) throw new InboxError(422, 'Enter a routing domain such as relay.yourdomain.com.');
  const memberIds = [...new Set([...input.access_member_ids, ...(input.handler_member_id ? [input.handler_member_id] : [])])];
  // Managing is not reading: only an Owner puts themselves in a shared inbox,
  // as a reader, its main handler, another handler or through a handler group.
  await assertNotAddingSelf(ctx, inboxId, {
    memberIds: [...memberIds, ...(input.handlers ?? []).map((handler) => handler.member_id).filter((id): id is string => !!id)],
    groupIds: (input.handlers ?? []).map((handler) => handler.group_id).filter((id): id is string => !!id),
  });
  if (memberIds.length) {
    const found = await many<{ id: string }>(ctx.service.from('team_members').select('id').in('id', memberIds));
    if (found.length !== memberIds.length) throw new InboxError(422, 'Every person with access must be a team member');
  }
  let aliases: string[] | undefined;
  if (input.aliases) {
    aliases = [];
    for (const value of input.aliases) {
      const alias = normalizeAddress(value);
      if (!alias) throw new InboxError(422, `"${value}" is not an email address.`);
      if (alias !== address && !aliases.includes(alias)) aliases.push(alias);
    }
  }
  return { address, memberIds, aliases };
}

/**
 * Who always reads an inbox because they handle it: its member handlers.
 * Saving who else reads it never takes their access away. A handler group's
 * members read it through the group (pm.can_read_inbox and
 * inbox-visibility.ts), so they get no grant here and lose it on leaving.
 */
async function handlerReaders(service: SupabaseClient, inboxId: string): Promise<string[]> {
  const handlers = await inboxHandlerRows(service, [inboxId]);
  return [...new Set(handlers.map((row) => row.handler_member_id).filter((id): id is string => !!id))];
}

async function setAccess(ctx: InboxContext, inboxId: string, requested: string[]) {
  const memberIds = [...new Set([...requested, ...await handlerReaders(ctx.service, inboxId)])];
  const current = (await many<{ member_id: string }>(comms(ctx.service).from('inbox_access').select('member_id').eq('inbox_id', inboxId)))
    .map((row) => row.member_id);
  const removed = current.filter((id) => !memberIds.includes(id));
  const added = memberIds.filter((id) => !current.includes(id));
  if (removed.length) {
    const { error } = await comms(ctx.service).from('inbox_access').delete().eq('inbox_id', inboxId).in('member_id', removed);
    if (error) throw error;
  }
  if (added.length) {
    const { error } = await comms(ctx.service).from('inbox_access').insert(added.map((member_id) => ({ inbox_id: inboxId, member_id, created_by: ctx.memberId })));
    if (error) throw error;
  }
  // Its members were reviewed: the "added so nobody lost access" mark goes.
  if (removed.length || added.length) {
    const { error } = await comms(ctx.service).from('inbox_access').update({ added_by_migration: false }).eq('inbox_id', inboxId).eq('added_by_migration', true);
    if (error && !isMissingSchema(error)) throw error;
  }
}

/**
 * The defaults a request sets (only the fields it sends), checked: real
 * members, live groups and projects, one of each pair. Who gets an inbox's
 * decisions is the Owner's choice: anyone else sending it unchanged is
 * fine (the form sends what it loaded), changing it is 403.
 */
async function defaultsPatch(ctx: InboxContext, input: InboxSettingsRequest, current: InboxDefaults | null): Promise<Partial<InboxDefaults>> {
  const patch: Partial<InboxDefaults> = {};
  for (const key of ['default_assignee_member_id', 'default_assignee_group_id', 'default_project_id', 'decision_member_id', 'decision_group_id'] as const) {
    if (input[key] !== undefined) patch[key] = input[key];
  }
  if (ctx.access.role !== 'owner') {
    for (const key of ['decision_member_id', 'decision_group_id'] as const) {
      if (patch[key] === undefined) continue;
      if (patch[key] !== (current?.[key] ?? null)) throw new InboxError(403, 'Only an Owner chooses who gets the decisions of an inbox.');
      delete patch[key];
    }
  }
  // Choosing one of a pair clears the other.
  if (patch.default_assignee_member_id && patch.default_assignee_group_id) throw new InboxError(422, 'New work goes to one person or one group, not both.');
  if (patch.default_assignee_member_id) patch.default_assignee_group_id = null;
  if (patch.default_assignee_group_id) patch.default_assignee_member_id = null;
  if (patch.decision_member_id && patch.decision_group_id) throw new InboxError(422, 'Decisions go to one person or one group, not both.');
  if (patch.decision_member_id) patch.decision_group_id = null;
  if (patch.decision_group_id) patch.decision_member_id = null;
  const members = [...new Set([patch.default_assignee_member_id, patch.decision_member_id].filter((id): id is string => !!id))];
  const groups = [...new Set([patch.default_assignee_group_id, patch.decision_group_id].filter((id): id is string => !!id))];
  if (members.length) {
    const found = await many<{ id: string }>(ctx.service.from('team_members').select('id').in('id', members).eq('status', 'active'));
    if (found.length !== members.length) throw new InboxError(422, 'Choose someone active on the team.');
  }
  if (groups.length) {
    const found = await many<{ id: string }>(ctx.service.from('groups').select('id').in('id', groups).is('deleted_at', null));
    if (found.length !== groups.length) throw new InboxError(422, 'Choose a group that exists.');
  }
  if (patch.default_project_id) {
    const found = await many<{ id: string }>(ctx.service.from('projects').select('id').eq('id', patch.default_project_id).is('deleted_at', null));
    if (!found.length) throw new InboxError(422, 'Choose a project that exists.');
  }
  return patch;
}

/**
 * The handlers beside the primary, as the request lists them (left out, they
 * stay). The primary is handler_member_id, set with the inbox; listing it
 * again changes nothing. Removing a member handler leaves the access it was
 * given; removing a group ends its members' access through it.
 */
async function saveHandlers(ctx: InboxContext, inboxId: string, input: InboxSettingsRequest): Promise<void> {
  if (!input.handlers) return;
  const wanted = input.handlers.filter((handler) => handler.group_id || handler.member_id !== input.handler_member_id);
  const memberIds = [...new Set(wanted.map((h) => h.member_id).filter((id): id is string => !!id))];
  const groupIds = [...new Set(wanted.map((h) => h.group_id).filter((id): id is string => !!id))];
  if (memberIds.length) {
    const found = await many<{ id: string }>(ctx.service.from('team_members').select('id').in('id', memberIds).eq('status', 'active'));
    if (found.length !== memberIds.length) throw new InboxError(422, 'Every handler must be someone active on the team.');
  }
  if (groupIds.length) {
    const found = await many<{ id: string }>(ctx.service.from('groups').select('id').in('id', groupIds).is('deleted_at', null));
    if (found.length !== groupIds.length) throw new InboxError(422, 'Every handler group must exist.');
  }
  const current = (await inboxHandlerRows(ctx.service, [inboxId])).filter((row) => !row.is_primary);
  const gone = current.filter((row) => (row.handler_member_id ? !memberIds.includes(row.handler_member_id) : !groupIds.includes(row.handler_group_id as string)));
  if (gone.length) {
    const { error } = await comms(ctx.service).from('inbox_handlers').delete().in('id', gone.map((row) => row.id));
    if (error) throw error;
  }
  const added = [
    ...memberIds.filter((id) => !current.some((row) => row.handler_member_id === id)).map((id) => ({ inbox_id: inboxId, handler_member_id: id, created_by: ctx.memberId })),
    ...groupIds.filter((id) => !current.some((row) => row.handler_group_id === id)).map((id) => ({ inbox_id: inboxId, handler_group_id: id, created_by: ctx.memberId })),
  ];
  if (added.length) {
    const { error } = await comms(ctx.service).from('inbox_handlers').insert(added);
    if (error) throw error;
  }
}

/**
 * Handlers and defaults, after the inbox row (whose handler_member_id sets
 * the primary). Before the migration, a save that sets no defaults and no
 * other handlers (what the form sends for an inbox that has none) changes
 * nothing, so inboxes still save.
 */
async function saveHandlersAndDefaults(ctx: InboxContext, inboxId: string, input: InboxSettingsRequest, patch: Partial<InboxDefaults>): Promise<void> {
  await saveHandlers(ctx, inboxId, input);
  if (Object.keys(patch).length) {
    const { error } = await comms(ctx.service).from('inboxes').update(patch).eq('id', inboxId);
    if (error && !(isMissingSchema(error) && Object.values(patch).every((value) => value === null))) friendly(error);
  }
}

function friendly(error: unknown): never {
  const value = error as { code?: string; message?: string };
  if (value?.code === '23505') {
    // email_routing_address_guard: the address belongs to the other table.
    if (value.message?.includes('EMAIL_ROUTING_ADDRESS_TAKEN')) {
      throw new InboxError(409, value.message.includes('project email address')
        ? 'A project email address already uses that relay address.'
        : 'An inbox already uses that relay address.');
    }
    if (value.message?.includes('email_project_addresses_routing_address_key')) throw new InboxError(409, 'Another project email address already uses that relay address.');
    if (value.message?.includes('routing_address')) throw new InboxError(409, 'Another inbox already uses that relay address.');
    throw new InboxError(409, 'That value is already in use.');
  }
  if (value?.code === '23514') throw new InboxError(422, 'One of the values is not allowed. Check the address, relay address and limits.');
  throw error;
}

async function inboxById(ctx: InboxContext, id: string, owner: { shared: true } | { memberId: string } | null = null): Promise<InboxSettings> {
  const data = await inboxRow(ctx.service, id);
  if (!data) throw new InboxError(404, 'Inbox not found');
  const ownerId = (data.owner_member_id as string | null | undefined) ?? null;
  if (owner && 'shared' in owner && ownerId) throw new InboxError(403, PERSONAL_INBOX_LOCKED);
  // Someone else's personal inbox looks like no inbox at all.
  if (owner && 'memberId' in owner && ownerId !== owner.memberId) throw new InboxError(404, 'Inbox not found');
  const access = (await many<{ member_id: string }>(comms(ctx.service).from('inbox_access').select('member_id').eq('inbox_id', id))).map((row) => row.member_id);
  const [messages, projectAddresses, extras, makePersonal] = await Promise.all([
    messageCount(ctx.service, id), projectAddressCount(ctx.service, id), inboxExtras(ctx.service, [id]),
    ownerId ? Promise.resolve(new Map<string, MakePersonalState>()) : makePersonalStates(ctx, [id]),
  ]);
  return withMakePersonal(present(data as Row, access, messages, projectAddresses, extras.get(id)), makePersonal);
}

export async function createInbox(ctx: InboxContext, input: InboxSettingsRequest): Promise<InboxSettings> {
  requireManage(ctx);
  assertCanSetAutoApply(ctx, { auto_apply: false }, input.auto_apply);
  const { address, memberIds, aliases } = await validate(ctx, input);
  const patch = await defaultsPatch(ctx, input, null);
  if (input.routing_domain && isExampleDomain(input.routing_domain)) throw new InboxError(422, EXAMPLE_RELAY_ERROR);
  const relay = await requireRelay(ctx.service);
  const { data, error } = await comms(ctx.service).from('inboxes').insert({
    name: input.name,
    address,
    // Resolve the workspace default before writing so the database placeholder is never used.
    routing_local_part: input.routing_local_part || '',
    routing_domain: input.routing_domain || relay,
    handler_member_id: input.handler_member_id,
    enabled: input.enabled,
    retention_days: input.retention_days,
    max_attachment_mb: input.max_attachment_mb,
    agent_readable_types: input.agent_readable_types,
    summary_interval_minutes: input.summary_interval_minutes,
    filter_auto_mail: input.filter_auto_mail,
    ...(aliases ? { aliases } : {}),
    ...(input.triage_mode ? { triage_mode: input.triage_mode } : {}),
    created_by: ctx.memberId,
  }).select('id').single();
  if (error) friendly(error);
  const id = (data as { id: string }).id;
  await saveAutoApply(ctx, id, { auto_apply: false }, input.auto_apply);
  await saveHandlersAndDefaults(ctx, id, input, patch);
  await setAccess(ctx, id, memberIds);
  return inboxById(ctx, id);
}

export async function updateInbox(ctx: InboxContext, inboxId: string, input: InboxSettingsRequest): Promise<InboxSettings> {
  requireManage(ctx);
  const id = assertId(inboxId, 'inbox id');
  const before = await inboxById(ctx, id, { shared: true });
  assertCanSetAutoApply(ctx, before, input.auto_apply);
  const { address, memberIds, aliases } = await validate(ctx, input, id);
  const patch = await defaultsPatch(ctx, input, await inboxDefaults(ctx.service, id));
  // A legacy inbox can still be paused before setup. Never assign another placeholder.
  if (input.routing_domain && isExampleDomain(input.routing_domain) && input.routing_domain !== before.routing_domain) {
    throw new InboxError(422, EXAMPLE_RELAY_ERROR);
  }
  const { error } = await comms(ctx.service).from('inboxes').update({
    name: input.name,
    address,
    routing_local_part: input.routing_local_part || '',
    routing_domain: input.routing_domain || await requireRelay(ctx.service),
    handler_member_id: input.handler_member_id,
    enabled: input.enabled,
    retention_days: input.retention_days,
    max_attachment_mb: input.max_attachment_mb,
    agent_readable_types: input.agent_readable_types,
    summary_interval_minutes: input.summary_interval_minutes,
    filter_auto_mail: input.filter_auto_mail,
    ...(aliases ? { aliases } : {}),
    ...(input.triage_mode ? { triage_mode: input.triage_mode } : {}),
  }).eq('id', id);
  if (error) friendly(error);
  await saveAutoApply(ctx, id, before, input.auto_apply);
  await saveHandlersAndDefaults(ctx, id, input, patch);
  await setAccess(ctx, id, memberIds);
  return inboxById(ctx, id);
}

/** Offboarding: someone's personal inbox turned off (or back on). Nothing else about it changes. */
export async function setPersonalInboxEnabled(ctx: InboxContext, inboxId: string, enabled: boolean): Promise<PersonalInboxHealth> {
  requireManage(ctx);
  // Offboarding someone's inbox is an Owner's (20261205200000_email_groups.sql), as is seeing it.
  if (ctx.access.role !== 'owner') throw new InboxError(403, "Only an Owner turns someone's personal inbox off or on.", 'owner_only');
  const id = assertId(inboxId, 'inbox id');
  const row = await inboxRow(ctx.service, id);
  if (!row) throw new InboxError(404, 'Inbox not found');
  if (!row.owner_member_id) throw new InboxError(409, 'This is a shared inbox. Change it from its own settings.');
  const { error: updateError } = await comms(ctx.service).from('inboxes').update({ enabled }).eq('id', id);
  if (updateError) throw updateError;
  const [{ data: owner }, messages] = await Promise.all([
    ctx.service.from('team_members').select('name').eq('id', row.owner_member_id as string).maybeSingle(),
    messageCount(ctx.service, id),
  ]);
  return presentHealth({ ...row, enabled }, (owner as { name?: string } | null)?.name ?? null, messages);
}

/**
 * The workspace switch: may Owners read personal inboxes. Only an Owner
 * changes it (the database guards the column the same way), never an Admin
 * who manages the rest of the business settings.
 */
export async function setOwnersReadPersonal(ctx: InboxContext, value: boolean): Promise<{ owners_read_personal: boolean }> {
  if (ctx.access.role !== 'owner') throw new InboxError(403, 'Only an Owner changes this.');
  const current = await relayDomain(ctx.service);
  if (!current) throw new InboxError(404, 'Business settings not found');
  const { error } = await ctx.service.from('business_settings').update({ owners_read_personal_inboxes: value }).eq('id', current.id as string);
  if (error) throw error;
  return { owners_read_personal: value };
}

// -- Make a shared inbox someone's personal inbox -------------------------------

/**
 * Everyone who reads each shared inbox, for Make it personal: its people and
 * agents (inbox_access), its handlers, and the people in its live member and
 * handler groups (make-personal.ts; pm.make_inbox_personal reads the same).
 */
async function inboxReaderLinks(service: SupabaseClient, inboxIds: string[]): Promise<Map<string, InboxReaderLink[]>> {
  const out = new Map<string, InboxReaderLink[]>(inboxIds.map((id) => [id, []]));
  if (inboxIds.length === 0) return out;
  const [access, handlers, groupAccess, primaries] = await Promise.all([
    many<{ inbox_id: string; member_id: string }>(comms(service).from('inbox_access').select('inbox_id, member_id').in('inbox_id', inboxIds)),
    inboxHandlerRows(service, inboxIds),
    comms(service).from('inbox_group_access').select('inbox_id, group_id').in('inbox_id', inboxIds).then(({ data, error }) => {
      if (error && !isMissingSchema(error)) throw error;
      return ((error ? [] : data ?? []) as { inbox_id: string; group_id: string }[]);
    }),
    many<{ id: string; handler_member_id: string | null }>(comms(service).from('inboxes').select('id, handler_member_id').in('id', inboxIds)),
  ]);
  const groupIds = [...new Set([...groupAccess.map((row) => row.group_id), ...handlers.map((row) => row.handler_group_id).filter((id): id is string => !!id)])];
  const [groups, groupMembers] = groupIds.length
    ? await Promise.all([
      many<{ id: string; name: string }>(service.from('groups').select('id, name').in('id', groupIds).is('deleted_at', null)),
      many<{ group_id: string; member_id: string }>(service.from('group_members').select('group_id, member_id').in('group_id', groupIds)),
    ])
    : [[], []];
  const groupById = new Map(groups.map((row) => [row.id, row]));
  const liveMembers = groupMembers.filter((row) => groupById.has(row.group_id));
  const memberIds = [...new Set([
    ...access.map((row) => row.member_id),
    ...handlers.map((row) => row.handler_member_id).filter((id): id is string => !!id),
    ...primaries.map((row) => row.handler_member_id).filter((id): id is string => !!id),
    ...liveMembers.map((row) => row.member_id),
  ])];
  const members = memberIds.length
    ? await many<{ id: string; name: string; role: string; delegate_of: string | null }>(service.from('team_members').select('id, name, role, delegate_of').in('id', memberIds))
    : [];
  const memberById = new Map(members.map((row) => [row.id, row]));
  const link = (memberId: string, group: { id: string; name: string } | null): InboxReaderLink | null => {
    const member = memberById.get(memberId);
    return member ? { member_id: member.id, name: member.name, is_agent: member.role === 'agent', works_for: member.delegate_of ?? null, group } : null;
  };
  for (const inboxId of inboxIds) {
    const byName = new Set([
      ...access.filter((row) => row.inbox_id === inboxId).map((row) => row.member_id),
      ...handlers.filter((row) => row.inbox_id === inboxId && row.handler_member_id).map((row) => row.handler_member_id as string),
      ...primaries.filter((row) => row.id === inboxId && row.handler_member_id).map((row) => row.handler_member_id as string),
    ]);
    const viaGroups = new Set([
      ...groupAccess.filter((row) => row.inbox_id === inboxId).map((row) => row.group_id),
      ...handlers.filter((row) => row.inbox_id === inboxId && row.handler_group_id).map((row) => row.handler_group_id as string),
    ]);
    const links = [
      ...[...byName].map((memberId) => link(memberId, null)),
      ...liveMembers.filter((row) => viaGroups.has(row.group_id)).map((row) => link(row.member_id, groupById.get(row.group_id) ?? null)),
    ].filter((row): row is InboxReaderLink => !!row);
    out.set(inboxId, links);
  }
  return out;
}

/** Whose personal inbox each shared inbox can become: an Owner's to see, as only an Owner makes one personal. */
async function makePersonalStates(ctx: InboxContext, inboxIds: string[]): Promise<Map<string, MakePersonalState>> {
  if (ctx.access.role !== 'owner' || inboxIds.length === 0) return new Map();
  let readers: Map<string, InboxReaderLink[]>;
  try {
    readers = await inboxReaderLinks(ctx.service, inboxIds);
  } catch (error) {
    // An older database (no personal agents yet, team_members.delegate_of): nothing is offered, the list still loads.
    if (isMissingSchema(error)) return new Map();
    throw error;
  }
  return new Map(inboxIds.map((id) => [id, makePersonalState(readers.get(id) ?? [], ctx.memberId)]));
}

function withMakePersonal(inbox: InboxSettings, states: Map<string, MakePersonalState>): InboxSettings {
  const state = states.get(inbox.id);
  return state ? { ...inbox, make_personal: state } : inbox;
}

/** The database's refusal of pm.make_inbox_personal, in the app's words. */
function makePersonalRefusal(error: { code?: string; message?: string }, inboxName: string): never {
  const message = error.message ?? '';
  if (message.includes('INBOX_NOT_FOUND')) throw new InboxError(404, 'Inbox not found');
  if (message.includes('INBOX_ALREADY_PERSONAL')) throw new InboxError(409, "It is someone's personal inbox already.", 'already_personal');
  if (message.includes('INBOX_PERSON_INVALID')) throw new InboxError(422, 'A personal inbox belongs to someone active on the team, never an agent or a guest.', 'person_invalid');
  if (message.includes('INBOX_READERS_WOULD_LOSE_ACCESS')) {
    throw new InboxError(409, `Someone was just added to ${inboxName} and would lose access. Check who reads it and try again.`, 'would_lose_access');
  }
  // The new code before its migration (20261212000000_inbox_make_personal.sql).
  if (error.code === '42883' || error.code === 'PGRST202') throw new InboxError(409, 'Making an inbox personal needs the 20261212000000_inbox_make_personal migration first.');
  throw error;
}

/**
 * An Owner makes a shared inbox someone's personal inbox: a company agent
 * that becomes that person's assistant reads only their personal inboxes,
 * so the shared inbox only the two of them read becomes the person's own.
 * Allowed only while everyone who reads it is that person or one of their own
 * agents (409 would_lose_access names the others). Its mail, addresses and
 * switches stay; the routing only a shared inbox uses (default assignee,
 * default project, who gets its decisions) goes, as on a personal inbox made
 * fresh. It cannot be undone from the app. Answers its health, as Settings
 * shows someone's personal inbox.
 */
export async function makeInboxPersonal(ctx: InboxContext, inboxId: string, personId: string, door?: AuditDoor): Promise<PersonalInboxHealth> {
  requireManage(ctx);
  if (ctx.access.role !== 'owner') throw new InboxError(403, "Only an Owner makes a shared inbox someone's personal inbox.", 'owner_only');
  const id = assertId(inboxId, 'inbox id');
  const person = assertId(personId, 'person_id');
  const row = await inboxRow(ctx.service, id);
  if (!row) throw new InboxError(404, 'Inbox not found');
  if (row.owner_member_id) throw new InboxError(409, "It is someone's personal inbox already.", 'already_personal');
  const { data: who, error: whoError } = await ctx.service.from('team_members').select('id, name, role, status').eq('id', person).maybeSingle();
  if (whoError) throw whoError;
  const target = who as { id: string; name: string; role: string; status: string | null } | null;
  if (!target) throw new InboxError(422, 'Choose someone on the team.', 'person_not_found');
  if (target.role === 'agent') throw new InboxError(422, 'A personal inbox belongs to a person, never an agent.', 'person_is_agent');
  if (target.role === 'guest') throw new InboxError(422, 'A personal inbox belongs to someone on the team, never a guest.', 'person_is_guest');
  if ((target.status ?? 'active') !== 'active') throw new InboxError(422, `${target.name} is suspended.`, 'person_suspended');
  const readers = (await inboxReaderLinks(ctx.service, [id])).get(id) ?? [];
  const losing = losingAccess(readers, person);
  if (losing.length) {
    throw new InboxError(409, `${losingWords(losing)} would lose access. Take them out of ${row.name as string} first: only ${target.name} and ${target.name}'s own agents may read it.`, 'would_lose_access');
  }
  const { data, error } = await comms(ctx.service).rpc('make_inbox_personal', { p_inbox_id: id, p_person_id: person });
  if (error) makePersonalRefusal(error as { code?: string; message?: string }, row.name as string);
  const result = (data ?? {}) as { agent_ids?: string[] };
  const { error: auditError } = await insertAuditRows(ctx.service, {
    method: 'POST', ...auditDoorFields(door, `/api/workspace/email-inboxes/${id}/make-personal`), entity_type: 'inbox', entity_id: id, team_member_id: ctx.memberId,
    before_snapshot: { owner_member_id: null }, after_snapshot: { owner_member_id: person, agent_ids: result.agent_ids ?? [] }, status_code: 200,
  });
  if (auditError) console.error('[inbox] make personal audit write failed', auditError);
  return presentHealth({ ...row, owner_member_id: person }, target.name, await messageCount(ctx.service, id));
}

// -- Your own inbox ------------------------------------------------------------

/** The person's own personal inboxes, in full, and whether Owners may read them. */
export async function listMyInboxes(ctx: InboxContext): Promise<MyInboxList> {
  requirePersonal(ctx);
  const [relay, rows, ownersRead] = await Promise.all([
    relayDomain(ctx.service),
    // Not migrated yet: nobody has a personal inbox.
    ownerColumnRead<Row[]>(
      () => comms(ctx.service).from('inboxes').select(INBOX_COLUMNS).eq('owner_member_id', ctx.memberId).order('created_at'),
      () => ({ data: [], error: null }),
    ).then((rows) => rows ?? []),
    ownersReadPersonalInboxes(ctx.service),
  ]);
  const ids = rows.map((row) => row.id as string);
  const [access, counts, extras] = await Promise.all([
    ids.length ? many<{ inbox_id: string; member_id: string }>(comms(ctx.service).from('inbox_access').select('inbox_id, member_id').in('inbox_id', ids)) : Promise.resolve([]),
    Promise.all(ids.map((id) => messageCount(ctx.service, id))),
    inboxExtras(ctx.service, ids),
  ]);
  const inboxes = rows.map((row, index) => present(row, access.filter((grant) => grant.inbox_id === row.id).map((grant) => grant.member_id), counts[index], 0, extras.get(row.id as string)));
  return {
    ...await inboxSortingReport(ctx, inboxes, 'personal'),
    relay_domain: relay?.domain ?? '',
    inboxes,
    owners_read_personal: ownersRead,
  };
}

/** The checked values of your own inbox: the address, an agent (or nobody) to sort it, and who else reads it. */
async function validateMine(ctx: InboxContext, input: MyInboxRequest) {
  const address = normalizeAddress(input.address);
  if (!address) throw new InboxError(422, 'Enter your email address, such as you@yourdomain.com.');
  if (input.handler_member_id) {
    const { data, error } = await ctx.service.from('team_members').select('id, role, status').eq('id', input.handler_member_id).maybeSingle();
    if (error) throw error;
    const handler = data as { role: string; status: string } | null;
    if (!handler || handler.role !== 'agent' || handler.status !== 'active') throw new InboxError(422, 'Choose one of your agents to sort your mail, or nobody.');
  }
  const memberIds = [...new Set([...input.access_member_ids, ...(input.handler_member_id ? [input.handler_member_id] : [])])].filter((id) => id !== ctx.memberId);
  if (memberIds.length) {
    const found = await many<{ id: string }>(ctx.service.from('team_members').select('id').in('id', memberIds).eq('status', 'active'));
    if (found.length !== memberIds.length) throw new InboxError(422, 'Share your inbox only with people and agents on the team.');
  }
  return { address, memberIds };
}

export async function createMyInbox(ctx: InboxContext, input: MyInboxRequest): Promise<InboxSettings> {
  requirePersonal(ctx);
  const { address, memberIds } = await validateMine(ctx, input);
  const [relay, { data: me, error: meError }] = await Promise.all([
    requireRelay(ctx.service),
    ctx.service.from('team_members').select('name').eq('id', ctx.memberId).maybeSingle(),
  ]);
  if (meError) throw meError;
  const name = ((me as { name?: string } | null)?.name ?? '').trim().slice(0, 100) || address;
  const { data, error } = await comms(ctx.service).from('inboxes').insert({
    name,
    address,
    // The address's local part on the relay domain, as for a shared inbox.
    routing_local_part: '',
    routing_domain: relay,
    handler_member_id: input.handler_member_id,
    enabled: input.enabled,
    owner_member_id: ctx.memberId,
    created_by: ctx.memberId,
  }).select('id').single();
  if (error) friendly(error);
  const id = (data as { id: string }).id;
  await saveAutoApply(ctx, id, { auto_apply: false }, input.auto_apply);
  await setAccess(ctx, id, memberIds);
  return inboxById(ctx, id, { memberId: ctx.memberId });
}

export async function updateMyInbox(ctx: InboxContext, inboxId: string, input: UpdateMyInboxRequest): Promise<InboxSettings> {
  requirePersonal(ctx);
  const id = assertId(inboxId, 'inbox id');
  const before = await inboxById(ctx, id, { memberId: ctx.memberId });
  const repair = input.use_workspace_relay && isExampleDomain(before.routing_domain);
  const form = 'address' in input ? input : null;
  if (!form && !repair) return before;
  if (form) assertCanSetAutoApply(ctx, before, form.auto_apply);
  const values = form ? await validateMine(ctx, form) : null;
  let write = comms(ctx.service).from('inboxes').update({
    ...(form && values ? { address: values.address, handler_member_id: form.handler_member_id, enabled: form.enabled } : {}),
    ...(repair ? { routing_domain: await requireRelay(ctx.service) } : {}),
  }).eq('id', id).eq('owner_member_id', ctx.memberId);
  // Never move a route someone fixed while the request was in flight.
  if (repair) write = write.eq('routing_address', before.routing_address);
  const { data, error } = await write.select('id').maybeSingle();
  if (error) friendly(error);
  if (!data) throw new InboxError(409, 'This inbox changed. Refresh to check its forwarding address.');
  if (form && values) {
    await saveAutoApply(ctx, id, before, form.auto_apply);
    await setAccess(ctx, id, values.memberIds);
  }
  return inboxById(ctx, id, { memberId: ctx.memberId });
}

/** Removes your own inbox while it holds no mail (a setup started by mistake); otherwise turn it off. */
export async function removeMyInbox(ctx: InboxContext, inboxId: string): Promise<void> {
  requirePersonal(ctx);
  const id = assertId(inboxId, 'inbox id');
  const inbox = await inboxById(ctx, id, { memberId: ctx.memberId });
  if (inbox.message_count > 0) throw new InboxError(409, 'Your inbox holds mail, so it cannot be removed. Turn it off instead.');
  const { error } = await comms(ctx.service).from('inboxes').delete().eq('id', id).eq('owner_member_id', ctx.memberId);
  if (error) {
    if ((error as { code?: string }).code === '23503') throw new InboxError(409, 'Your inbox holds mail, so it cannot be removed. Turn it off instead.');
    throw error;
  }
}

/** The relay domain alone: for receiving setup (inbound_email.setup) as well as whoever manages inboxes. */
export async function getRelayDomain(ctx: InboxContext): Promise<{ relay_domain: string }> {
  if (!holdsEmailSetup(ctx)) requireManageRead(ctx);
  return { relay_domain: (await relayDomain(ctx.service))?.domain ?? '' };
}

export async function setRelayDomain(ctx: InboxContext, domain: string): Promise<{ relay_domain: string }> {
  // Receiving setup (Settings > Email > Mail server), not managing inboxes (20261205200000_email_groups.sql).
  if (!holdsEmailSetup(ctx)) throw new InboxError(403, 'Choosing the relay domain needs permission to set up receiving mail.', 'email_setup');
  const value = domain.trim().toLowerCase().replace(/\.$/, '');
  if (isExampleDomain(value)) throw new InboxError(422, EXAMPLE_RELAY_ERROR);
  if (!isHostname(value)) throw new InboxError(422, 'Enter a domain such as relay.yourdomain.com.');
  const current = await relayDomain(ctx.service);
  if (!current) throw new InboxError(404, 'Business settings not found');
  const { error } = await ctx.service.from('business_settings').update({ inbound_email_domain: value }).eq('id', current.id as string);
  if (error) friendly(error);
  // The domain is saved even if a notification fails. Retry pending requests on the next save.
  await afterResponseOrNow('Email setup notifications', () => finishEmailSetupRequests(ctx.service));
  return { relay_domain: value };
}

/** Is there an MX record for the routing domain? A server-side DNS lookup, never cached. */
export async function lookupMx(ctx: InboxContext, domainInput: string, resolve: (domain: string) => Promise<{ exchange: string; priority: number }[]> = dns.resolveMx): Promise<MxStatus> {
  if (!holdsEmailSetup(ctx)) requireManageRead(ctx);
  const domain = domainInput.trim().toLowerCase().replace(/\.$/, '');
  if (!isHostname(domain)) throw new InboxError(422, 'Enter a domain such as relay.yourdomain.com.');
  try {
    const records = await Promise.race([
      resolve(domain),
      new Promise<never>((_, reject) => setTimeout(() => reject(Object.assign(new Error('DNS lookup timed out'), { code: 'ETIMEOUT' })), 5000)),
    ]);
    const sorted = [...records].sort((a, b) => a.priority - b.priority);
    return { domain, found: sorted.length > 0, records: sorted, error: null };
  } catch (error) {
    const code = (error as { code?: string }).code;
    if (code === 'ENODATA' || code === 'ENOTFOUND' || code === 'NXDOMAIN') return { domain, found: false, records: [], error: null };
    return { domain, found: false, records: [], error: code === 'ETIMEOUT' ? 'The DNS lookup timed out' : 'The DNS lookup failed' };
  }
}

// -- Client email domains (on a project) -----------------------------------

function canReadDomains(ctx: InboxContext): boolean {
  return ['contacts.read', 'contacts.read_all', 'contacts.manage', 'inbound_email.read', 'inbound_email.manage']
    .some((key) => inboxAllows(ctx, key as Parameters<typeof inboxAllows>[1]));
}

function canManageDomains(ctx: InboxContext): boolean {
  return ctx.access.role !== 'agent'
    && (inboxAllows(ctx, 'contacts.manage') || inboxAllows(ctx, 'inbound_email.manage'));
}

function requireProject(ctx: InboxContext, projectId: string): string {
  const id = assertId(projectId, 'project id');
  if (!inboxReaches(ctx, id)) throw new InboxError(403, 'Project access denied');
  return id;
}

export async function listClientDomains(ctx: InboxContext, projectId: string): Promise<ClientEmailDomain[]> {
  const id = requireProject(ctx, projectId);
  if (!canReadDomains(ctx)) throw new InboxError(403, 'Forbidden');
  return many<ClientEmailDomain & Row>(comms(ctx.service).from('client_domains').select('id, domain, project_id, created_at').eq('project_id', id).order('domain'));
}

export async function addClientDomain(ctx: InboxContext, projectId: string, input: string): Promise<ClientEmailDomain> {
  const id = requireProject(ctx, projectId);
  if (!canManageDomains(ctx)) throw new InboxError(403, 'Forbidden');
  const valid = validateClientDomain(input);
  if (!valid.ok) throw new InboxError(422, valid.error);
  const existing = await many<{ id: string }>(comms(ctx.service).from('client_domains').select('id').eq('project_id', id).eq('domain', valid.domain));
  if (existing.length) throw new InboxError(409, `${valid.domain} is already on this project.`);
  const { data, error } = await comms(ctx.service).from('client_domains')
    .insert({ domain: valid.domain, project_id: id, created_by: ctx.memberId })
    .select('id, domain, project_id, created_at').single();
  if (error) friendly(error);
  return data as ClientEmailDomain;
}

export async function removeClientDomain(ctx: InboxContext, projectId: string, domainId: string): Promise<void> {
  const id = requireProject(ctx, projectId);
  if (!canManageDomains(ctx)) throw new InboxError(403, 'Forbidden');
  const target = assertId(domainId, 'domain id');
  const removed = await many<{ id: string }>(comms(ctx.service).from('client_domains').delete().eq('id', target).eq('project_id', id).select('id'));
  if (removed.length === 0) throw new InboxError(404, 'Domain not found');
}

// -- Client email addresses (on a project) ----------------------------------
// Who sends the project mail, one exact address at a time: every address of
// the project's contacts (read here, managed in Contacts) and client email
// addresses added on the project (communications.client_addresses, public email
// services included). The same people as client domains read and manage
// them; contact names and ids only reach members who can read contacts.

const SENDER_COLUMNS = 'id, address, project_id, created_at';

function canReadContacts(ctx: InboxContext): boolean {
  return ['contacts.read', 'contacts.read_all', 'contacts.manage']
    .some((key) => inboxAllows(ctx, key as Parameters<typeof inboxAllows>[1]));
}

/** Every address of every contact on the project. */
async function projectContactAddresses(service: SupabaseClient, projectId: string): Promise<ProjectContactAddress[]> {
  const links = await many<{ contact_id: string }>(service.from('project_contacts').select('contact_id').eq('project_id', projectId));
  const ids = [...new Set(links.map((link) => link.contact_id))];
  if (ids.length === 0) return [];
  const [emails, contacts] = await Promise.all([
    many<{ contact_id: string; email: string }>(service.from('contact_emails').select('contact_id, email').in('contact_id', ids)),
    many<{ id: string; name: string | null }>(service.from('contacts').select('id, name').in('id', ids).is('deleted_at', null)),
  ]);
  const nameOf = new Map(contacts.map((contact) => [contact.id, contact.name?.trim() || '']));
  // A contact in Trash no longer routes mail here, so its addresses are not listed.
  return emails
    .filter((row) => nameOf.has(row.contact_id))
    .map((row) => ({ address: row.email, contact_id: row.contact_id, contact_name: nameOf.get(row.contact_id) ?? '' }));
}

function presentSender(row: Row): ClientSenderAddress {
  return {
    address: row.address as string,
    source: 'manual',
    id: row.id as string,
    contact_id: null,
    contact_name: null,
    created_at: row.created_at as string,
  };
}

export async function listClientSenders(ctx: InboxContext, projectId: string): Promise<ClientSenderAddressList> {
  const id = requireProject(ctx, projectId);
  if (!canReadDomains(ctx)) throw new InboxError(403, 'Forbidden');
  const [manual, contactAddresses] = await Promise.all([
    many<{ id: string; address: string; created_at: string }>(comms(ctx.service).from('client_addresses').select(SENDER_COLUMNS).eq('project_id', id)),
    projectContactAddresses(ctx.service, id),
  ]);
  return { addresses: mergeClientSenders(contactAddresses, manual, canReadContacts(ctx)) };
}

export async function addClientSender(ctx: InboxContext, projectId: string, input: string): Promise<ClientSenderAddress> {
  const id = requireProject(ctx, projectId);
  if (!canManageDomains(ctx)) throw new InboxError(403, 'Forbidden');
  const valid = validateClientSenderAddress(input);
  if (!valid.ok) throw new InboxError(422, valid.error);
  if ((await ownAddresses(ctx.service)).has(valid.address)) {
    throw new InboxError(422, `${valid.address} is one of your own addresses, not a client's.`);
  }
  const [existing, contactAddresses] = await Promise.all([
    many<{ id: string }>(comms(ctx.service).from('client_addresses').select('id').eq('project_id', id).eq('address', valid.address)),
    projectContactAddresses(ctx.service, id),
  ]);
  if (existing.length) throw new InboxError(409, `${valid.address} is already on this project.`);
  if (contactAddresses.some((row) => row.address === valid.address)) {
    throw new InboxError(409, `${valid.address} belongs to a contact on this project, so it already routes here.`);
  }
  const { data, error } = await comms(ctx.service).from('client_addresses')
    .insert({ address: valid.address, project_id: id, created_by: ctx.memberId })
    .select(SENDER_COLUMNS).single();
  if (error) {
    if ((error as { code?: string }).code === '23505') throw new InboxError(409, `${valid.address} is already on this project.`);
    friendly(error);
  }
  return presentSender(data as Row);
}

export async function removeClientSender(ctx: InboxContext, projectId: string, senderId: string): Promise<void> {
  const id = requireProject(ctx, projectId);
  if (!canManageDomains(ctx)) throw new InboxError(403, 'Forbidden');
  const target = assertId(senderId, 'sender id');
  const removed = await many<{ id: string }>(comms(ctx.service).from('client_addresses').delete().eq('id', target).eq('project_id', id).select('id'));
  if (removed.length === 0) throw new InboxError(404, 'Address not found');
}

// -- Project email addresses (on a project) ---------------------------------
// The same people as client domains: whoever reads those reads these, and
// whoever manages those manages these.

const ADDRESS_COLUMNS = 'id, project_id, inbox_id, routing_local_part, routing_domain, routing_address, public_address, owner_member_id, enabled, last_received_at, created_at, updated_at';
const NEEDS_ROUTING = 'Enter the relay address, such as acme, or a public address to take it from.';

function presentAddress(row: Row): ProjectEmailAddress {
  return {
    id: row.id as string,
    project_id: row.project_id as string,
    inbox_id: row.inbox_id as string,
    routing_local_part: row.routing_local_part as string,
    routing_domain: row.routing_domain as string,
    routing_address: row.routing_address as string,
    public_address: (row.public_address as string | null) ?? null,
    owner_member_id: (row.owner_member_id as string | null) ?? null,
    enabled: Boolean(row.enabled),
    last_received_at: (row.last_received_at as string | null) ?? null,
    created_at: row.created_at as string,
    updated_at: row.updated_at as string,
  };
}

async function requireExistingProject(ctx: InboxContext, projectId: string): Promise<string> {
  const id = requireProject(ctx, projectId);
  const { data, error } = await ctx.service.from('projects').select('id').eq('id', id).is('deleted_at', null).maybeSingle();
  if (error) throw error;
  if (!data) throw new InboxError(404, 'Project not found');
  return id;
}

/** The checked values of a create or an edit; fields left out stay as they are. */
async function addressValues(ctx: InboxContext, input: ProjectAddressPatch): Promise<Row> {
  const values: Row = {};
  if (input.inbox_id !== undefined) {
    // A personal inbox is its owner's: no project address delivers to it.
    const inboxId = input.inbox_id;
    const data = await ownerColumnRead<{ id: string } | null>(
      () => comms(ctx.service).from('inboxes').select('id').eq('id', inboxId).is('owner_member_id', null).maybeSingle(),
      () => comms(ctx.service).from('inboxes').select('id').eq('id', inboxId).maybeSingle(),
    );
    if (!data) throw new InboxError(422, 'Choose the inbox that receives this address.');
    values.inbox_id = input.inbox_id;
  }
  if (input.public_address !== undefined) {
    if (!input.public_address) values.public_address = null;
    else {
      const address = normalizeAddress(input.public_address);
      if (!address) throw new InboxError(422, 'Enter the public address in full, such as acme@yourdomain.com.');
      values.public_address = address;
    }
  }
  if (input.routing_local_part !== undefined) values.routing_local_part = input.routing_local_part;
  if (input.enabled !== undefined) values.enabled = input.enabled;
  return values;
}

export async function listProjectAddresses(ctx: InboxContext, projectId: string): Promise<ProjectEmailAddressList> {
  const id = requireProject(ctx, projectId);
  if (!canReadDomains(ctx)) throw new InboxError(403, 'Forbidden');
  const [relay, addresses, inboxes] = await Promise.all([
    relayDomain(ctx.service),
    many<Row>(comms(ctx.service).from('endpoints').select(ADDRESS_COLUMNS).eq('project_id', id).order('created_at')),
    many<{ id: string; name: string; address: string; enabled: boolean }>(comms(ctx.service).from('inboxes').select('id, name, address, enabled').order('created_at')),
  ]);
  return { relay_domain: relay?.domain ?? '', addresses: addresses.map(presentAddress), inboxes };
}

export async function addProjectAddress(ctx: InboxContext, projectId: string, input: ProjectAddressRequest): Promise<ProjectEmailAddress> {
  const id = requireProject(ctx, projectId);
  if (!canManageDomains(ctx)) throw new InboxError(403, 'Forbidden');
  await requireExistingProject(ctx, id);
  const values = await addressValues(ctx, input);
  if (!values.routing_local_part && !values.public_address) throw new InboxError(422, NEEDS_ROUTING);
  const { data, error } = await comms(ctx.service).from('endpoints').insert({
    ...values,
    project_id: id,
    routing_domain: await requireRelay(ctx.service),
    created_by: ctx.memberId,
  }).select(ADDRESS_COLUMNS).single();
  if (error) friendly(error);
  return presentAddress(data as Row);
}

/** Edits in place: a new routing address retires the old one at once. */
export async function updateProjectAddress(ctx: InboxContext, projectId: string, addressId: string, input: ProjectAddressPatch): Promise<ProjectEmailAddress> {
  const id = requireProject(ctx, projectId);
  if (!canManageDomains(ctx)) throw new InboxError(403, 'Forbidden');
  const target = assertId(addressId, 'address id');
  const { data: current, error: currentError } = await comms(ctx.service).from('endpoints')
    .select('public_address, routing_domain').eq('id', target).eq('project_id', id).maybeSingle();
  if (currentError) throw currentError;
  if (!current) throw new InboxError(404, 'Address not found');
  const values = await addressValues(ctx, input);
  // Editing the route can repair an old placeholder. Toggling the address never moves it.
  if (input.routing_local_part !== undefined && isExampleDomain(current.routing_domain as string)) {
    values.routing_domain = await requireRelay(ctx.service);
  }
  const publicAddress = values.public_address !== undefined ? values.public_address : current.public_address;
  if (values.routing_local_part === '' && !publicAddress) throw new InboxError(422, NEEDS_ROUTING);
  const { data, error } = await comms(ctx.service).from('endpoints').update(values)
    .eq('id', target).eq('project_id', id).select(ADDRESS_COLUMNS);
  if (error) friendly(error);
  const row = ((data ?? []) as Row[])[0];
  if (!row) throw new InboxError(404, 'Address not found');
  return presentAddress(row);
}

/** Threads it filed keep their project; only their link to the address goes. */
export async function removeProjectAddress(ctx: InboxContext, projectId: string, addressId: string): Promise<void> {
  const id = requireProject(ctx, projectId);
  if (!canManageDomains(ctx)) throw new InboxError(403, 'Forbidden');
  const target = assertId(addressId, 'address id');
  const removed = await many<{ id: string }>(comms(ctx.service).from('endpoints').delete().eq('id', target).eq('project_id', id).select('id'));
  if (removed.length === 0) throw new InboxError(404, 'Address not found');
}

// -- Your addresses (Settings > Email) -----------------------------------------
// Every address mail comes in on, with or without a project, whose it is and
// which inbox it delivers to; your domains (a catch-all); and addresses that
// are not yours. A project address here is the same row a project's
// Communication tab shows.

/** How far back unlisted addresses are looked for, and how many messages are read. */
const UNLISTED_DAYS = 60;
const UNLISTED_MESSAGES = 1000;
const UNLISTED_PER_DOMAIN = 25;

function presentYourAddress(row: Row): YourAddress {
  return {
    id: row.id as string,
    address: ((row.public_address as string | null) ?? (row.routing_address as string | null)) ?? '',
    project_id: (row.project_id as string | null) ?? null,
    owner_member_id: (row.owner_member_id as string | null) ?? null,
    routing_address: (row.routing_address as string | null) ?? null,
    inbox_id: row.inbox_id as string,
    enabled: Boolean(row.enabled),
    last_received_at: (row.last_received_at as string | null) ?? null,
  };
}

type InboxChoice = { id: string; name: string; address: string; routing_address: string; enabled: boolean; handler_member_id: string | null };

/** Shared inboxes only: a personal inbox is its owner's, so no address of the company's delivers to it. */
async function inboxChoices(service: SupabaseClient): Promise<InboxChoice[]> {
  const columns = 'id, name, address, routing_address, enabled, handler_member_id';
  return (await ownerColumnRead<InboxChoice[] | null>(
    () => comms(service).from('inboxes').select(columns).is('owner_member_id', null).order('created_at'),
    () => comms(service).from('inboxes').select(columns).order('created_at'),
  )) ?? [];
}

/**
 * Addresses mail was written to lately that nobody listed or dismissed, by
 * domain: on a domain of an address of yours with no project, or an inbox's.
 * Never a client's domain (owner@client.com sits there, its staff are not
 * yours), and nothing on a domain you already own (those are yours anyway).
 */
async function unlistedAddresses(service: SupabaseClient, rows: Row[], inboxes: InboxChoice[], ownDomains: string[]): Promise<UnlistedDomain[]> {
  const [relay, clientDomains, ignored] = await Promise.all([
    relayDomain(service),
    many<{ domain: string }>(comms(service).from('client_domains').select('domain')),
    many<{ address: string }>(comms(service).from('ignored_addresses').select('address')),
  ]);
  const ownDomainAddresses = rows
    .filter((row) => !row.project_id)
    .map((row) => row.public_address as string | null)
    .filter((value): value is string => !!value);
  const notOurs = new Set([relay?.domain ?? '', ...clientDomains.map((row) => row.domain), ...ownDomains]);
  // A public mail domain (gmail.com) is nobody's: its other users are not yours.
  const domains = new Set([...ownDomainAddresses, ...inboxes.map((row) => row.address)].map(domainOf)
    .filter((domain) => domain && !notOurs.has(domain) && !isPublicEmailDomain(domain)));
  if (domains.size === 0) return [];
  const since = new Date(Date.now() - UNLISTED_DAYS * 86_400_000).toISOString();
  const messages = await many<{ id: string; received_at: string; inbox_id: string }>(comms(service).from('messages')
    .select('id, received_at, inbox_id').gte('received_at', since).neq('status', 'receiving').order('received_at', { ascending: false }).limit(UNLISTED_MESSAGES));
  const own = await ownAddresses(service);
  const skip = new Set(ignored.map((row) => row.address));
  const byId = new Map(messages.map((message) => [message.id, message]));
  const found = new Map<string, UnlistedAddress>();
  for (let start = 0; start < messages.length; start += 200) {
    const ids = messages.slice(start, start + 200).map((message) => message.id);
    const recipients = await many<{ message_id: string; address: string }>(comms(service).from('participants')
      .select('message_id, address').in('kind', ['to', 'cc']).in('message_id', ids));
    for (const row of recipients) {
      const address = row.address.toLowerCase();
      if (own.has(address) || skip.has(address) || !domains.has(domainOf(address))) continue;
      const message = byId.get(row.message_id);
      const at = message?.received_at ?? '';
      const entry = found.get(address) ?? { address, messages: 0, last_seen: at, inbox_id: message?.inbox_id ?? '' };
      entry.messages++;
      // The inbox its latest mail arrived at: where it is added.
      if (at > entry.last_seen) { entry.last_seen = at; entry.inbox_id = message?.inbox_id ?? entry.inbox_id; }
      found.set(address, entry);
    }
  }
  const byDomain = new Map<string, UnlistedAddress[]>();
  for (const entry of found.values()) {
    const list = byDomain.get(domainOf(entry.address)) ?? [];
    list.push(entry);
    byDomain.set(domainOf(entry.address), list);
  }
  return [...byDomain.entries()]
    .map(([domain, list]) => ({ domain, addresses: list.sort((a, b) => b.last_seen.localeCompare(a.last_seen)).slice(0, UNLISTED_PER_DOMAIN) }))
    .sort((a, b) => b.addresses.length - a.addresses.length);
}

/** The list; the scan for unlisted addresses only when asked for (the review on the addresses page). */
export async function listYourAddresses(ctx: InboxContext, { review = false }: { review?: boolean } = {}): Promise<YourAddressList> {
  requireManageRead(ctx);
  const [relay, rows, inboxes, domains] = await Promise.all([
    relayDomain(ctx.service),
    many<Row>(comms(ctx.service).from('endpoints').select(ADDRESS_COLUMNS).order('created_at')),
    inboxChoices(ctx.service),
    many<{ id: string; domain: string; created_at: string }>(comms(ctx.service).from('own_domains').select('id, domain, created_at').order('domain')),
  ]);
  return {
    addresses: rows.map(presentYourAddress),
    domains,
    inboxes: inboxes.map(({ id, name, routing_address, enabled, handler_member_id }) => ({ id, name, routing_address, enabled, handler_member_id })),
    unlisted: review ? await unlistedAddresses(ctx.service, rows, inboxes, domains.map((row) => row.domain)) : [],
    relay_domain: relay?.domain ?? '',
  };
}

/** The project, person and inbox an address may name: a live project, an active member, an inbox that exists. */
async function addressOwnership(ctx: InboxContext, input: { project_id?: string | null; owner_member_id?: string | null; inbox_id?: string }): Promise<Row> {
  const values: Row = {};
  if (input.project_id !== undefined) {
    if (input.project_id) {
      const { data, error } = await ctx.service.from('projects').select('id').eq('id', input.project_id).is('deleted_at', null).maybeSingle();
      if (error) throw error;
      if (!data) throw new InboxError(422, 'Choose a project that exists.');
    }
    values.project_id = input.project_id;
  }
  if (input.owner_member_id !== undefined) {
    if (input.owner_member_id) {
      const { data, error } = await ctx.service.from('team_members').select('id').eq('id', input.owner_member_id).eq('status', 'active').maybeSingle();
      if (error) throw error;
      if (!data) throw new InboxError(422, 'Choose someone on the team, or the company.');
    }
    values.owner_member_id = input.owner_member_id;
  }
  if (input.inbox_id !== undefined) {
    const inboxId = input.inbox_id;
    const data = await ownerColumnRead<{ id: string } | null>(
      () => comms(ctx.service).from('inboxes').select('id').eq('id', inboxId).is('owner_member_id', null).maybeSingle(),
      () => comms(ctx.service).from('inboxes').select('id').eq('id', inboxId).maybeSingle(),
    );
    if (!data) throw new InboxError(422, 'Choose the inbox this address delivers to.');
    values.inbox_id = input.inbox_id;
  }
  return values;
}

/** A relay address taken by another address or an inbox: the database's 23505 from either side. */
function routingTaken(error: unknown): boolean {
  const value = error as { code?: string; message?: string };
  return value?.code === '23505' && /routing_address|EMAIL_ROUTING_ADDRESS_TAKEN/.test(value.message ?? '');
}

/** The local part a project address takes from its public address, stepping around one that is taken. */
function relayLocalPart(address: string, attempt: number): string {
  const base = (address.split('@')[0] ?? '').replace(/[^a-z0-9._-]/g, '').replace(/^[._-]+|[._-]+$/g, '').slice(0, 58) || 'mail';
  return attempt === 0 ? base : `${base}-${randomBytes(2).toString('hex')}`;
}

/**
 * Writes an address that is getting a project, giving it a relay address of
 * its own: hello@ and hello@ on two domains, or hello@client.com beside the
 * inbox's hello@, step around each other with a short suffix.
 */
async function withRelayAddress(write: (localPart: string | undefined) => PromiseLike<{ data: unknown; error: unknown }>, address: string): Promise<unknown> {
  for (let attempt = 0; attempt < 4; attempt++) {
    const { data, error } = await write(attempt === 0 ? undefined : relayLocalPart(address, attempt));
    if (!error) return data;
    if (!routingTaken(error)) friendly(error);
  }
  throw new InboxError(409, 'Could not find a free relay address for it. Try again.');
}

export async function addYourAddress(ctx: InboxContext, input: YourAddressRequest): Promise<YourAddress> {
  requireManage(ctx);
  const address = normalizeAddress(input.address);
  if (!address) throw new InboxError(422, 'Enter the address in full, such as hello@yourdomain.com.');
  const [listed, inboxes] = await Promise.all([
    many<{ id: string }>(comms(ctx.service).from('endpoints').select('id').eq('public_address', address)),
    inboxChoices(ctx.service),
  ]);
  if (listed.length) throw new InboxError(409, `${address} is already one of your addresses.`);
  if (inboxes.some((row) => row.address === address || row.routing_address === address)) {
    throw new InboxError(409, `${address} is an inbox's own address.`);
  }
  const inboxId = input.inbox_id ?? (inboxes.find((row) => row.enabled) ?? inboxes[0])?.id;
  if (!inboxId) throw new InboxError(422, 'Set up an inbox first.');
  const ownership = await addressOwnership(ctx, { ...input, inbox_id: inboxId });
  const domain = input.project_id ? await requireRelay(ctx.service) : null;
  const insert = (localPart: string | undefined) => comms(ctx.service).from('endpoints').insert({
    ...ownership,
    public_address: address,
    // A project address takes the relay domain and its own local part
    // (endpoints_before_write); one with no project keeps none.
    routing_domain: domain,
    ...(localPart ? { routing_local_part: localPart } : {}),
    created_by: ctx.memberId,
  }).select(ADDRESS_COLUMNS).single();
  const data = input.project_id ? await withRelayAddress(insert, address) : await (async () => {
    const { data: row, error } = await insert(undefined);
    if (error) friendly(error);
    return row;
  })();
  // Listed now, so no longer dismissed.
  await comms(ctx.service).from('ignored_addresses').delete().eq('address', address);
  return presentYourAddress(data as Row);
}

/**
 * Giving an address a project gives it a relay address of its own (its
 * forwarder must point there for mail to be filed). Taking the project away
 * keeps that relay address, so mail still arrives, unfiled.
 */
export async function updateYourAddress(ctx: InboxContext, addressId: string, input: YourAddressPatch): Promise<YourAddress> {
  requireManage(ctx);
  const target = assertId(addressId, 'address id');
  const { data: current, error: currentError } = await comms(ctx.service).from('endpoints')
    .select('public_address, routing_address').eq('id', target).maybeSingle();
  if (currentError) throw currentError;
  if (!current) throw new InboxError(404, 'Address not found');
  const values = await addressOwnership(ctx, input);
  if (input.enabled !== undefined) values.enabled = input.enabled;
  const update = (localPart: string | undefined) => comms(ctx.service).from('endpoints')
    .update({ ...values, ...(localPart ? { routing_local_part: localPart } : {}) }).eq('id', target).select(ADDRESS_COLUMNS);
  const gainsRelay = !!input.project_id && !current.routing_address;
  if (gainsRelay) values.routing_domain = await requireRelay(ctx.service);
  const data = gainsRelay ? await withRelayAddress(update, (current.public_address as string | null) ?? '') : await (async () => {
    const { data: rows, error } = await update(undefined);
    if (error) friendly(error);
    return rows;
  })();
  const row = ((data ?? []) as Row[])[0];
  if (!row) throw new InboxError(404, 'Address not found');
  return presentYourAddress(row);
}

/** Threads it filed keep their project; only the address goes, and it is not suggested again. */
export async function removeYourAddress(ctx: InboxContext, addressId: string): Promise<void> {
  requireManage(ctx);
  const target = assertId(addressId, 'address id');
  const removed = await many<{ id: string; public_address: string | null }>(comms(ctx.service).from('endpoints').delete().eq('id', target).select('id, public_address'));
  if (removed.length === 0) throw new InboxError(404, 'Address not found');
  const address = removed[0].public_address;
  if (address) await ignoreAddress(ctx, address);
}

/** Not yours: never suggested again. */
export async function ignoreAddress(ctx: InboxContext, input: string): Promise<void> {
  requireManage(ctx);
  const address = normalizeAddress(input);
  if (!address) throw new InboxError(422, 'Enter the address in full.');
  const { error } = await comms(ctx.service).from('ignored_addresses')
    .upsert({ address, ignored_by: ctx.memberId }, { onConflict: 'address', ignoreDuplicates: true });
  if (error) throw error;
}

/** A domain of yours: mail to any address on it reads as written to you. */
export async function addOwnDomain(ctx: InboxContext, input: string): Promise<OwnDomain> {
  requireManage(ctx);
  const domain = input.trim().toLowerCase().replace(/^@/, '');
  if (!isHostname(domain)) throw new InboxError(422, 'Enter a domain such as yourdomain.com.');
  const valid = validateClientDomain(domain);
  if (!valid.ok) throw new InboxError(422, 'A public email domain (like gmail.com) cannot be yours.');
  const { data: client, error: clientError } = await comms(ctx.service).from('client_domains').select('id').eq('domain', domain).limit(1);
  if (clientError) throw clientError;
  if ((client ?? []).length) throw new InboxError(409, `${domain} is a client's domain on a project.`);
  const { data, error } = await comms(ctx.service).from('own_domains')
    .insert({ domain, created_by: ctx.memberId }).select('id, domain, created_at').single();
  if (error) {
    if ((error as { code?: string }).code === '23505') throw new InboxError(409, `${domain} is already one of your domains.`);
    friendly(error);
  }
  return data as OwnDomain;
}

export async function removeOwnDomain(ctx: InboxContext, domainId: string): Promise<void> {
  requireManage(ctx);
  const target = assertId(domainId, 'domain id');
  const removed = await many<{ id: string }>(comms(ctx.service).from('own_domains').delete().eq('id', target).select('id'));
  if (removed.length === 0) throw new InboxError(404, 'Domain not found');
}
