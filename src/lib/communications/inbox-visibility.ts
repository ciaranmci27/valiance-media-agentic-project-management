import type { SupabaseClient } from '@supabase/supabase-js';
import { hasPermission, isModuleEnabled, type AccessChannel, type AccessContext } from '@/lib/access-control';
import { comms } from '@/lib/communications/db';

/**
 * Who reads an inbox, for server code that uses the service client. The same
 * rule as communications.can_read_inbox() in the database (every RLS policy
 * on email goes through it), so the app, the API and the database agree:
 *
 * - A shared inbox (no owner): read by its members only, like a group:
 *   people (inbox_access) and the people in a live member group
 *   (inbox_group_access), with inbound_email.read or inbound_email.manage.
 *   Managing inboxes creates them and chooses their members but does not read
 *   them (20261205200000_email_groups.sql); an Owner adds themselves. Through
 *   the API a key's grants count as they are; the route checks the key's own
 *   inbound_email scope.
 * - A personal inbox (owner_member_id set): its owner, and the people and
 *   agents it was shared with, while the Inbox module is on. An Owner who
 *   manages inboxes reads it only while business_settings.owners_read_personal_inboxes
 *   is on (since 20261205200000 Admins manage shared inboxes by default; the
 *   switch stays an Owners' one).
 * - A member of a group that handles an inbox reads it as if granted, while
 *   they are in the group, the group is live and it still handles the inbox
 *   (derived here, never copied into inbox_access, so leaving ends it).
 * - An agent acting for a person (a personal agent: access.principal_id) reads
 *   only that person's own personal inboxes it was shared with ("Sort my
 *   inbox"), never a shared inbox, so it never reads more than its person. A
 *   company agent acting for a person reads the inbox of the one conversation
 *   that person asked it about (access.asked_conversation, already checked for
 *   both of them), and of it only that conversation (assistant-mail.ts).
 */

export interface InboxReadRow {
  id: string;
  owner_member_id: string | null;
}

export interface InboxReader {
  memberId: string;
  /** The Inbox module is on. */
  moduleOn: boolean;
  /** inbound_email.manage on the reader's channel. */
  manage: boolean;
  /** Grants to shared inboxes count: inbound_email.read in the app, always through the API. */
  sharedGrants: boolean;
  /** business_settings.owners_read_personal_inboxes. */
  ownersReadPersonal: boolean;
  /** The reader is a workspace Owner: only Owners read personal inboxes under the workspace switch. */
  owner?: boolean;
  /**
   * Before 20261205200000_email_groups.sql (the new code on an older
   * database): managing inboxes still reads every shared one, as it did, until
   * the migration makes those readers members.
   */
  manageReadsShared?: boolean;
  /** The inboxes the reader was granted (inbox_access), and those a live group they are in handles. */
  granted: ReadonlySet<string>;
  /** A personal agent: only this person's personal inboxes it was granted. */
  onlyOwnedBy?: string | null;
  /** Acting for a person: the inbox of the one conversation they asked about. */
  asked?: string | null;
}

/** The person whose own inboxes alone an agent acting for them may reach, or null. */
export const actingForOf = (access: AccessContext): string | null => (access.role === 'agent' && access.principal_id ? access.principal_id : null);

/** The inbox of the one conversation a person asked about, to read, and to act on when both of them may. */
export const askedInboxOf = (access: AccessContext): { reads: string | null; triages: string | null } => {
  const asked = access.asked_conversation;
  return { reads: asked?.inbox_id ?? null, triages: asked?.triage ? asked.inbox_id : null };
};

/** The one rule, as a pure function. */
export function readsInbox(inbox: InboxReadRow, reader: InboxReader): boolean {
  if (!reader.moduleOn) return false;
  if (reader.onlyOwnedBy) return reader.asked === inbox.id || inbox.owner_member_id === reader.onlyOwnedBy && reader.granted.has(inbox.id);
  if (!inbox.owner_member_id) return (reader.granted.has(inbox.id) && (reader.sharedGrants || reader.manage)) || (!!reader.manageReadsShared && reader.manage);
  return inbox.owner_member_id === reader.memberId
    || reader.granted.has(inbox.id)
    || (reader.manage && reader.ownersReadPersonal && (reader.owner ?? true));
}

/**
 * A column the database does not have yet: the 1.6.0 code running before its
 * migration (20261121060000_personal_inboxes.sql) was applied. Postgres
 * answers 42703 for a column it does not know; PostgREST PGRST204 for one
 * missing from its schema cache.
 */
export function isMissingColumn(error: unknown): boolean {
  const code = (error as { code?: string } | null)?.code;
  return code === '42703' || code === 'PGRST204';
}

/**
 * A read that names owner_member_id (or owners_read_personal_inboxes). Before
 * the migration it runs `fallback` instead, where every inbox is shared, as
 * it was in 1.5.0, so the Inbox keeps working until db:migrate runs.
 */
export async function ownerColumnRead<T>(
  read: () => PromiseLike<{ data: unknown; error: unknown }>,
  fallback: () => PromiseLike<{ data: unknown; error: unknown }> | { data: unknown; error: null },
): Promise<T> {
  const first = await read();
  if (!first.error) return first.data as T;
  if (!isMissingColumn(first.error)) throw first.error;
  const second = await fallback();
  if (second.error) throw second.error;
  return second.data as T;
}

/** Whether Owners (anyone managing inboxes) may read personal inboxes. */
export async function ownersReadPersonalInboxes(db: SupabaseClient): Promise<boolean> {
  const data = await ownerColumnRead<{ owners_read_personal_inboxes?: boolean } | null>(
    () => db.from('business_settings').select('owners_read_personal_inboxes').limit(1).maybeSingle(),
    () => ({ data: null, error: null }),
  );
  return Boolean(data?.owners_read_personal_inboxes);
}

/** Every inbox with its owner, oldest first. */
export async function inboxOwners(db: SupabaseClient): Promise<InboxReadRow[]> {
  const rows = await ownerColumnRead<{ id: string; owner_member_id?: string | null }[] | null>(
    () => comms(db).from('inboxes').select('id, owner_member_id').order('created_at'),
    () => comms(db).from('inboxes').select('id').order('created_at'),
  );
  return (rows ?? []).map((row) => ({ id: row.id, owner_member_id: row.owner_member_id ?? null }));
}

/** One inbox's owner: a member id (personal), null (shared), or undefined when there is no such inbox. */
export async function inboxOwnerOf(db: SupabaseClient, inboxId: string): Promise<string | null | undefined> {
  const row = await ownerColumnRead<{ id: string; owner_member_id?: string | null } | null>(
    () => comms(db).from('inboxes').select('id, owner_member_id').eq('id', inboxId).maybeSingle(),
    () => comms(db).from('inboxes').select('id').eq('id', inboxId).maybeSingle(),
  );
  return row ? row.owner_member_id ?? null : undefined;
}

/** A table the database does not have yet (before 20261124001000_inbox_handlers.sql: groups, group handlers). */
const isMissingTable = (error: unknown) => ['42P01', 'PGRST205', '42703', 'PGRST204'].includes((error as { code?: string } | null)?.code ?? '');

/** Null is legacy sharing. Explicit consent also needs a current direct
 * grant. A stale share or a newly joined group cannot widen that choice. */
export async function assistantInboxSelection(db: SupabaseClient, agentId: string, personId?: string): Promise<Set<string> | null> {
  const { data, error } = await db.from('assistant_preferences').select('inbox_ids, inbox_person_id').eq('agent_id', agentId).maybeSingle();
  if (error && isMissingTable(error)) return null;
  if (error) throw error;
  if (data?.inbox_ids == null) return null;
  return new Set(personId && personId !== data.inbox_person_id ? [] : data.inbox_ids);
}

/**
 * How a member is linked to inboxes, in as few reads as possible: the ones
 * they are in (inbox_access, a live group that is a member, a live group that
 * handles it) and the ones they handle (as a handler, or through a live
 * handler group). Groups and member groups before their migrations read as none.
 */
export async function inboxLinks(db: SupabaseClient, memberId: string, { handles: wantHandles = true, personId }: { handles?: boolean; personId?: string | null } = {}): Promise<{ granted: Set<string>; handles: Set<string> }> {
  const [{ data: access, error: accessError }, { data: memberships, error: membershipError }, selection] = await Promise.all([
    comms(db).from('inbox_access').select('inbox_id').eq('member_id', memberId),
    db.from('group_members').select('group_id').eq('member_id', memberId),
    personId ? assistantInboxSelection(db, memberId, personId) : null,
  ]);
  if (accessError) throw accessError;
  const direct = ((access ?? []) as { inbox_id: string }[]).map((row) => row.inbox_id);
  if (selection) {
    // Personal agents always need triage permission. A handler role alone
    // is never authority for them.
    return { granted: new Set(direct.filter(id => selection.has(id))), handles: new Set() };
  }
  if (membershipError) {
    if (!isMissingTable(membershipError)) throw membershipError;
    // Before groups (and so before handler rows): the inbox's own handler column says who handles it.
    if (!wantHandles) return { granted: new Set(direct), handles: new Set() };
    const { data, error } = await comms(db).from('inboxes').select('id').eq('handler_member_id', memberId);
    if (error) throw error;
    return { granted: new Set(direct), handles: new Set(((data ?? []) as { id: string }[]).map((row) => row.id)) };
  }
  const groupIds = [...new Set(((memberships ?? []) as { group_id: string }[]).map((row) => row.group_id))];
  if (groupIds.length === 0 && !wantHandles) return { granted: new Set(direct), handles: new Set() };
  const filters = [`handler_member_id.eq.${memberId}`, ...(groupIds.length ? [`handler_group_id.in.(${groupIds.join(',')})`] : [])];
  const [live, handlers, groupAccess] = await Promise.all([
    groupIds.length ? db.from('groups').select('id').in('id', groupIds).is('deleted_at', null) : Promise.resolve({ data: [], error: null }),
    wantHandles
      ? comms(db).from('inbox_handlers').select('inbox_id, handler_member_id, handler_group_id').or(filters.join(','))
      : comms(db).from('inbox_handlers').select('inbox_id, handler_member_id, handler_group_id').in('handler_group_id', groupIds),
    groupIds.length ? comms(db).from('inbox_group_access').select('inbox_id, group_id').in('group_id', groupIds) : Promise.resolve({ data: [], error: null }),
  ]);
  if (live.error) throw live.error;
  if (handlers.error && !isMissingTable(handlers.error)) throw handlers.error;
  if (groupAccess.error && !isMissingTable(groupAccess.error)) throw groupAccess.error;
  const liveIds = new Set(((live.data ?? []) as { id: string }[]).map((row) => row.id));
  const handlerRows = (handlers.error ? [] : handlers.data ?? []) as { inbox_id: string; handler_member_id: string | null; handler_group_id: string | null }[];
  const viaHandlerGroups = handlerRows.filter((row) => row.handler_group_id && liveIds.has(row.handler_group_id)).map((row) => row.inbox_id);
  const viaMemberGroups = ((groupAccess.error ? [] : groupAccess.data ?? []) as { inbox_id: string; group_id: string }[])
    .filter((row) => liveIds.has(row.group_id)).map((row) => row.inbox_id);
  return {
    granted: new Set([...direct, ...viaHandlerGroups, ...viaMemberGroups]),
    handles: new Set([...handlerRows.filter((row) => row.handler_member_id === memberId).map((row) => row.inbox_id), ...viaHandlerGroups]),
  };
}

/** The inboxes the member is in: granted, through a member group, or through a handler group. */
export async function grantedInboxIds(db: SupabaseClient, memberId: string, personId?: string | null): Promise<Set<string>> {
  return (await inboxLinks(db, memberId, { handles: false, personId })).granted;
}

/** The members of the live groups that handle an inbox (they read it through the group). */
async function inboxGroupReaderIds(db: SupabaseClient, inboxId: string): Promise<string[]> {
  const { data: handlers, error } = await comms(db).from('inbox_handlers').select('handler_group_id').eq('inbox_id', inboxId).not('handler_group_id', 'is', null);
  if (error) {
    if (isMissingTable(error)) return [];
    throw error;
  }
  const groupIds = [...new Set(((handlers ?? []) as { handler_group_id: string }[]).map((row) => row.handler_group_id))];
  if (groupIds.length === 0) return [];
  const [{ data: live, error: liveError }, { data: members, error: membersError }] = await Promise.all([
    db.from('groups').select('id').in('id', groupIds).is('deleted_at', null),
    db.from('group_members').select('group_id, member_id').in('group_id', groupIds),
  ]);
  if (liveError) throw liveError;
  if (membersError) throw membersError;
  const liveIds = new Set(((live ?? []) as { id: string }[]).map((row) => row.id));
  return ((members ?? []) as { group_id: string; member_id: string }[]).filter((row) => liveIds.has(row.group_id)).map((row) => row.member_id);
}

/** The people in live groups that are members of an inbox. */
async function inboxMemberGroupReaderIds(db: SupabaseClient, inboxId: string): Promise<string[]> {
  const { data: rows, error } = await comms(db).from('inbox_group_access').select('group_id').eq('inbox_id', inboxId);
  if (error) {
    if (isMissingTable(error)) return [];
    throw error;
  }
  const groupIds = [...new Set(((rows ?? []) as { group_id: string }[]).map((row) => row.group_id))];
  if (groupIds.length === 0) return [];
  const [{ data: live, error: liveError }, { data: members, error: membersError }] = await Promise.all([
    db.from('groups').select('id').in('id', groupIds).is('deleted_at', null),
    db.from('group_members').select('group_id, member_id').in('group_id', groupIds),
  ]);
  if (liveError) throw liveError;
  if (membersError) throw membersError;
  const liveIds = new Set(((live ?? []) as { id: string }[]).map((row) => row.id));
  return ((members ?? []) as { group_id: string; member_id: string }[]).filter((row) => liveIds.has(row.group_id)).map((row) => row.member_id);
}

/** Whether shared inboxes are groups yet (20261205200000_email_groups.sql applied); once true it stays true. */
const groupsApplied = new WeakSet<SupabaseClient>();
export async function inboxGroupsApplied(db: SupabaseClient): Promise<boolean> {
  if (groupsApplied.has(db)) return true;
  const { error } = await comms(db).from('inbox_access').select('added_by_migration').limit(1);
  if (error) {
    if (isMissingColumn(error) || isMissingTable(error)) return false;
    throw error;
  }
  groupsApplied.add(db);
  return true;
}

/** The reader a member is on a channel, from their access. */
export async function inboxReader(db: SupabaseClient, memberId: string, access: AccessContext, channel: AccessChannel): Promise<InboxReader> {
  const manage = hasPermission(access, 'inbound_email.manage', channel);
  const [granted, ownersReadPersonal, applied] = await Promise.all([
    grantedInboxIds(db, memberId, actingForOf(access)),
    manage ? ownersReadPersonalInboxes(db) : Promise.resolve(false),
    manage ? inboxGroupsApplied(db) : Promise.resolve(true),
  ]);
  return {
    memberId,
    moduleOn: isModuleEnabled(access, 'inbox'),
    manage,
    sharedGrants: channel === 'api' || hasPermission(access, 'inbound_email.read', 'app'),
    ownersReadPersonal,
    owner: access.role === 'owner',
    manageReadsShared: !applied,
    granted,
    onlyOwnedBy: actingForOf(access),
    asked: askedInboxOf(access).reads,
  };
}

/** The inboxes a member reads on a channel, oldest first. */
export async function readableInboxIdsFor(db: SupabaseClient, memberId: string, access: AccessContext, channel: AccessChannel): Promise<string[]> {
  if (!isModuleEnabled(access, 'inbox')) return [];
  const [inboxes, reader] = await Promise.all([inboxOwners(db), inboxReader(db, memberId, access, channel)]);
  return inboxes.filter((inbox) => readsInbox(inbox, reader)).map((inbox) => inbox.id);
}

/**
 * Who acts on an inbox's mail (triage: file, mark handled, send back, accept
 * the agent's work), on top of reading it. Every triage write goes through
 * the server (the service client or a service-role function), so this is the
 * one place the rule lives; no RLS policy lets a person write triage:
 *
 * - A shared inbox: inbound_email.triage or inbound_email.manage, as before,
 *   and its Handlers (a handler member, or someone in a handler group):
 *   handling an inbox is acting on it.
 * - A personal inbox: its owner (with inbound_email.personal); a person or
 *   agent it was shared with only if they also hold inbound_email.triage.
 *   Managing inboxes reading under the workspace switch reads only, never acts.
 */
export interface InboxTriager {
  memberId: string;
  moduleOn: boolean;
  /** inbound_email.manage on the channel. */
  manage: boolean;
  /** inbound_email.triage on the channel. */
  triage: boolean;
  /** inbound_email.personal (an app permission: connecting your own inbox). */
  personal: boolean;
  granted: ReadonlySet<string>;
  /** The inboxes they handle (inbox_handlers, directly or through a live group). */
  handles?: ReadonlySet<string>;
  /** A personal agent: only this person's personal inboxes it was granted. */
  onlyOwnedBy?: string | null;
  /** Acting for a person: the inbox of the one conversation they asked about. */
  asked?: string | null;
}

export function triagesInbox(inbox: InboxReadRow, triager: InboxTriager): boolean {
  if (!triager.moduleOn) return false;
  if (triager.onlyOwnedBy) return triager.asked === inbox.id || inbox.owner_member_id === triager.onlyOwnedBy && triager.granted.has(inbox.id) && triager.triage;
  if (!inbox.owner_member_id) return triager.manage || triager.triage || !!triager.handles?.has(inbox.id);
  if (inbox.owner_member_id === triager.memberId) return triager.personal;
  return triager.granted.has(inbox.id) && triager.triage;
}

/** The triager a member is on a channel, from their access. */
export async function inboxTriager(db: SupabaseClient, memberId: string, access: AccessContext, channel: AccessChannel): Promise<InboxTriager> {
  return {
    memberId,
    moduleOn: isModuleEnabled(access, 'inbox'),
    manage: hasPermission(access, 'inbound_email.manage', channel),
    triage: hasPermission(access, 'inbound_email.triage', channel),
    personal: hasPermission(access, 'inbound_email.personal', 'app'),
    // Whoever triages or manages acts on every shared inbox they read; only someone without either needs their handler roles.
    ...await inboxLinks(db, memberId, { personId: actingForOf(access), handles: !(hasPermission(access, 'inbound_email.manage', channel) || hasPermission(access, 'inbound_email.triage', channel)) }),
    onlyOwnedBy: actingForOf(access),
    asked: askedInboxOf(access).triages,
  };
}

/** Whether a member may act on one inbox's mail (reading it is checked apart). */
export async function memberTriagesInbox(db: SupabaseClient, memberId: string, access: AccessContext, channel: AccessChannel, inboxId: string): Promise<boolean> {
  if (!isModuleEnabled(access, 'inbox')) return false;
  const [owner, triager] = await Promise.all([inboxOwnerOf(db, inboxId), inboxTriager(db, memberId, access, channel)]);
  return owner !== undefined && triagesInbox({ id: inboxId, owner_member_id: owner }, triager);
}

/** The inboxes a member both reads and acts on, on a channel, oldest first. */
export async function triageableInboxIdsFor(db: SupabaseClient, memberId: string, access: AccessContext, channel: AccessChannel): Promise<string[]> {
  if (!isModuleEnabled(access, 'inbox')) return [];
  const [inboxes, reader, triager] = await Promise.all([
    inboxOwners(db), inboxReader(db, memberId, access, channel), inboxTriager(db, memberId, access, channel),
  ]);
  return inboxes.filter((inbox) => readsInbox(inbox, reader) && triagesInbox(inbox, triager)).map((inbox) => inbox.id);
}

/**
 * The people (never agents) who read an inbox in the app: who to tell when
 * something in it waits on a person. A shared inbox: its members (people, and
 * the people in a member or handler group). A personal one: its
 * owner and the people granted it, never the Owners as such (under the workspace switch they read it, but
 * act on nothing, so nothing waits on them).
 */
export async function inboxPeopleIds(db: SupabaseClient, inboxId: string): Promise<string[]> {
  const [owner, { data: granted, error: grantError }, viaGroups, viaMemberGroups] = await Promise.all([
    inboxOwnerOf(db, inboxId).then((id) => id ?? null),
    comms(db).from('inbox_access').select('member_id').eq('inbox_id', inboxId),
    inboxGroupReaderIds(db, inboxId),
    inboxMemberGroupReaderIds(db, inboxId),
  ]);
  if (grantError) throw grantError;
  const ids = [...new Set([...((granted ?? []) as { member_id: string }[]).map((row) => row.member_id), ...viaGroups, ...viaMemberGroups, ...(owner ? [owner] : [])])];
  if (!ids.length) return [];
  const { data: people, error } = await db.from('team_members').select('id, role, status').in('id', ids);
  if (error) throw error;
  return ((people ?? []) as { id: string; role: string; status: string }[])
    .filter((member) => member.role !== 'agent' && member.status === 'active').map((member) => member.id);
}
