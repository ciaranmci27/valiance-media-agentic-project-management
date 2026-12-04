import type { SupabaseClient } from '@supabase/supabase-js';
import { comms } from './db';
import { assertId, inboxAllows, InboxError, managesInboxesForRead, type InboxContext } from './inbox-service';
import { inboxHandlerRows, isMissingSchema } from './inbox-handlers';
import { grantedInboxIds, inboxOwnerOf } from './inbox-visibility';
import type { InboxMember, InboxMemberList, InboxMemberRole, InboxMembership, InboxMembershipList } from './inbox-types';
import type { InboxMemberRemoveRequest, InboxMemberRequest } from './schemas';

/**
 * Shared inboxes as groups (20261205200000_email_groups.sql): each has
 * members, people (inbox_access) and groups (inbox_group_access), and each
 * member is a Member (reads) or a Handler (also acts on its mail: an
 * inbox_handlers row). Managing inboxes chooses the members but does not make
 * you one: only an Owner adds themselves ("Add me"). Every change here is the
 * same in the app (/api/workspace/email-inboxes/{id}/members), the API
 * (/api/v1/inbox/inboxes/{id}/members) and MCP.
 */

type Row = Record<string, unknown>;

const SELF_ADD = 'Only an Owner adds themselves to a shared inbox. Ask an Owner to add you.';

function requireManage(ctx: InboxContext) {
  if (!inboxAllows(ctx, 'inbound_email.manage')) throw new InboxError(403, 'Choosing who is in a shared inbox needs permission to manage shared inboxes.', 'manage_inboxes');
}

async function requireShared(ctx: InboxContext, inboxId: string): Promise<string> {
  const id = assertId(inboxId, 'inbox id');
  const owner = await inboxOwnerOf(ctx.service, id);
  if (owner === undefined) throw new InboxError(404, 'Inbox not found');
  if (owner) throw new InboxError(409, "This is someone's personal inbox. Only they choose who reads it.", 'personal_inbox');
  return id;
}

async function rows<T>(query: PromiseLike<{ data: unknown; error: unknown }>, tolerateMissing = false): Promise<T[]> {
  const { data, error } = await query;
  if (error) {
    if (tolerateMissing && isMissingSchema(error)) return [];
    throw error;
  }
  return (data ?? []) as T[];
}

/** People rows, with added_by_migration where the database has it. */
async function accessRows(service: SupabaseClient, inboxIds: string[]): Promise<{ inbox_id: string; member_id: string; added_by_migration?: boolean }[]> {
  const first = await comms(service).from('inbox_access').select('inbox_id, member_id, added_by_migration').in('inbox_id', inboxIds);
  if (!first.error) return (first.data ?? []) as { inbox_id: string; member_id: string; added_by_migration?: boolean }[];
  if (!isMissingSchema(first.error)) throw first.error;
  return rows(comms(service).from('inbox_access').select('inbox_id, member_id').in('inbox_id', inboxIds));
}

/** Every listed inbox's members: people then groups, handlers first, then by name. */
export async function membersOf(service: SupabaseClient, inboxIds: string[]): Promise<Map<string, InboxMember[]>> {
  const out = new Map<string, InboxMember[]>(inboxIds.map((id) => [id, []]));
  if (inboxIds.length === 0) return out;
  const [people, groups, handlers, primaries] = await Promise.all([
    accessRows(service, inboxIds),
    rows<{ inbox_id: string; group_id: string }>(comms(service).from('inbox_group_access').select('inbox_id, group_id').in('inbox_id', inboxIds), true),
    inboxHandlerRows(service, inboxIds),
    rows<{ id: string; handler_member_id: string | null }>(comms(service).from('inboxes').select('id, handler_member_id').in('id', inboxIds)),
  ]);
  const memberIds = [...new Set([...people.map((row) => row.member_id), ...handlers.map((row) => row.handler_member_id).filter((id): id is string => !!id)])];
  const groupIds = [...new Set([...groups.map((row) => row.group_id), ...handlers.map((row) => row.handler_group_id).filter((id): id is string => !!id)])];
  const [memberRows, groupRows] = await Promise.all([
    memberIds.length ? rows<{ id: string; name: string; role: string }>(service.from('team_members').select('id, name, role').in('id', memberIds)) : Promise.resolve([]),
    groupIds.length ? rows<{ id: string; name: string }>(service.from('groups').select('id, name').in('id', groupIds).is('deleted_at', null)) : Promise.resolve([]),
  ]);
  const memberById = new Map(memberRows.map((row) => [row.id, row]));
  const groupById = new Map(groupRows.map((row) => [row.id, row]));
  const primaryOf = new Map(primaries.map((row) => [row.id, row.handler_member_id]));
  for (const inboxId of inboxIds) {
    const own = handlers.filter((row) => row.inbox_id === inboxId);
    const handlerPeople = new Set(own.map((row) => row.handler_member_id).filter((id): id is string => !!id));
    const handlerGroups = new Set(own.map((row) => row.handler_group_id).filter((id): id is string => !!id));
    const list: InboxMember[] = [];
    const flagged = new Map(people.filter((row) => row.inbox_id === inboxId).map((row) => [row.member_id, !!row.added_by_migration]));
    for (const id of new Set([...flagged.keys(), ...handlerPeople])) {
      const member = memberById.get(id);
      if (!member) continue;
      list.push({
        kind: 'person',
        id,
        name: member.name,
        role: handlerPeople.has(id) ? 'handler' : 'member',
        ...(member.role === 'agent' ? { is_agent: true } : {}),
        ...(primaryOf.get(inboxId) === id ? { is_primary: true } : {}),
        ...(flagged.get(id) ? { added_by_update: true } : {}),
      });
    }
    const memberGroups = new Set(groups.filter((row) => row.inbox_id === inboxId).map((row) => row.group_id));
    for (const id of new Set([...memberGroups, ...handlerGroups])) {
      const group = groupById.get(id);
      if (!group) continue;
      list.push({ kind: 'group', id, name: group.name, role: handlerGroups.has(id) ? 'handler' : 'member' });
    }
    list.sort((a, b) => (a.kind === b.kind ? 0 : a.kind === 'person' ? -1 : 1)
      || (a.role === b.role ? 0 : a.role === 'handler' ? -1 : 1)
      || a.name.localeCompare(b.name));
    out.set(inboxId, list);
  }
  return out;
}

/**
 * Managing is not reading: someone who is not an Owner, and not in the inbox
 * already, never puts themselves in it, by name (a member or a handler) or
 * through a group they are in (a member group or a handler group). inboxId
 * null: a new inbox, which nobody is in yet.
 */
export async function assertNotAddingSelf(ctx: InboxContext, inboxId: string | null, { memberIds = [], groupIds = [] }: { memberIds?: string[]; groupIds?: string[] }): Promise<void> {
  if (ctx.access.role === 'owner') return;
  const named = memberIds.includes(ctx.memberId);
  let viaGroup = false;
  if (!named && groupIds.length) {
    const mine = await rows<{ group_id: string }>(ctx.service.from('group_members').select('group_id').eq('member_id', ctx.memberId).in('group_id', groupIds), true);
    viaGroup = mine.length > 0;
  }
  if (!named && !viaGroup) return;
  if (inboxId && (await grantedInboxIds(ctx.service, ctx.memberId)).has(inboxId)) return;
  throw new InboxError(403, viaGroup ? 'Only an Owner adds a group they are in to a shared inbox. Ask an Owner to add it.' : SELF_ADD, 'self_add');
}

/** Whether the caller is in the inbox: a person member, in a member or handler group, or a handler. */
async function isIn(ctx: InboxContext, inboxId: string): Promise<boolean> {
  return (await grantedInboxIds(ctx.service, ctx.memberId)).has(inboxId);
}

/** A shared inbox's members: for whoever manages inboxes, and for its own members. */
export async function listInboxMembers(ctx: InboxContext, inboxId: string): Promise<InboxMemberList> {
  const id = await requireShared(ctx, inboxId);
  if (!managesInboxesForRead(ctx) && !(await isIn(ctx, id))) throw new InboxError(404, 'Inbox not found');
  return { inbox_id: id, members: (await membersOf(ctx.service, [id])).get(id) ?? [] };
}

/** Someone reviewed this inbox's members: the "added so nobody lost access" mark goes. */
async function clearUpdateMarks(service: SupabaseClient, inboxId: string) {
  const { error } = await comms(service).from('inbox_access').update({ added_by_migration: false }).eq('inbox_id', inboxId).eq('added_by_migration', true);
  if (error && !isMissingSchema(error)) throw error;
}

/** Add a person (or agent) or a group, or change their role. */
export async function setInboxMember(ctx: InboxContext, inboxId: string, input: InboxMemberRequest): Promise<InboxMemberList> {
  requireManage(ctx);
  const id = await requireShared(ctx, inboxId);
  const role: InboxMemberRole = input.role ?? 'member';
  if (input.member_id) {
    const memberId = assertId(input.member_id, 'member_id');
    await assertNotAddingSelf(ctx, id, { memberIds: [memberId] });
    const found = await rows<{ id: string }>(ctx.service.from('team_members').select('id').eq('id', memberId).eq('status', 'active'));
    if (!found.length) throw new InboxError(422, 'Choose someone active on the team.');
    const { error } = await comms(ctx.service).from('inbox_access')
      .upsert({ inbox_id: id, member_id: memberId, created_by: ctx.memberId }, { onConflict: 'inbox_id,member_id', ignoreDuplicates: true });
    if (error) throw error;
    const current = (await inboxHandlerRows(ctx.service, [id])).filter((row) => row.handler_member_id === memberId);
    if (role === 'handler' && current.length === 0) {
      const { error: handlerError } = await comms(ctx.service).from('inbox_handlers').insert({ inbox_id: id, handler_member_id: memberId, created_by: ctx.memberId });
      if (handlerError) throw handlerError;
    }
    if (role === 'member' && current.length) await dropPersonHandler(ctx.service, id, memberId, current.some((row) => row.is_primary));
  } else {
    const groupId = assertId(input.group_id, 'group_id');
    const found = await rows<{ id: string }>(ctx.service.from('groups').select('id').eq('id', groupId).is('deleted_at', null));
    if (!found.length) throw new InboxError(422, 'Choose a group that exists.');
    await assertNotAddingSelf(ctx, id, { groupIds: [groupId] });
    const { error } = await comms(ctx.service).from('inbox_group_access')
      .upsert({ inbox_id: id, group_id: groupId, created_by: ctx.memberId }, { onConflict: 'inbox_id,group_id', ignoreDuplicates: true });
    if (error) {
      if (isMissingSchema(error)) throw new InboxError(409, 'Groups as members need the 20261205200000_email_groups migration first.');
      throw error;
    }
    const current = (await inboxHandlerRows(ctx.service, [id])).filter((row) => row.handler_group_id === groupId);
    if (role === 'handler' && current.length === 0) {
      const { error: handlerError } = await comms(ctx.service).from('inbox_handlers').insert({ inbox_id: id, handler_group_id: groupId, created_by: ctx.memberId });
      if (handlerError) throw handlerError;
    }
    if (role === 'member' && current.length) {
      const { error: dropError } = await comms(ctx.service).from('inbox_handlers').delete().eq('inbox_id', id).eq('handler_group_id', groupId);
      if (dropError) throw dropError;
    }
  }
  await clearUpdateMarks(ctx.service, id);
  return listInboxMembers(ctx, id);
}

/** A person stops handling: their handler row goes, and the primary moves off them. */
async function dropPersonHandler(service: SupabaseClient, inboxId: string, memberId: string, primary: boolean) {
  if (primary) {
    const { error } = await comms(service).from('inboxes').update({ handler_member_id: null }).eq('id', inboxId);
    if (error) throw error;
  }
  const { error } = await comms(service).from('inbox_handlers').delete().eq('inbox_id', inboxId).eq('handler_member_id', memberId);
  if (error) throw error;
}

/** Take a person or group out of a shared inbox: they stop reading and handling it. */
export async function removeInboxMember(ctx: InboxContext, inboxId: string, input: InboxMemberRemoveRequest): Promise<InboxMemberList> {
  requireManage(ctx);
  const id = await requireShared(ctx, inboxId);
  if (input.member_id) {
    const memberId = assertId(input.member_id, 'member_id');
    const current = (await inboxHandlerRows(ctx.service, [id])).filter((row) => row.handler_member_id === memberId);
    if (current.length) await dropPersonHandler(ctx.service, id, memberId, current.some((row) => row.is_primary));
    const { error } = await comms(ctx.service).from('inbox_access').delete().eq('inbox_id', id).eq('member_id', memberId);
    if (error) throw error;
  } else {
    const groupId = assertId(input.group_id, 'group_id');
    const [{ error: handlerError }, { error }] = await Promise.all([
      comms(ctx.service).from('inbox_handlers').delete().eq('inbox_id', id).eq('handler_group_id', groupId),
      comms(ctx.service).from('inbox_group_access').delete().eq('inbox_id', id).eq('group_id', groupId),
    ]);
    if (handlerError) throw handlerError;
    if (error && !isMissingSchema(error)) throw error;
  }
  await clearUpdateMarks(ctx.service, id);
  return listInboxMembers(ctx, id);
}

/** "Add me": an Owner joins a shared inbox as a Member in one click (a role they already have stays). */
export async function addMeToInbox(ctx: InboxContext, inboxId: string): Promise<InboxMemberList> {
  if (ctx.access.role !== 'owner') throw new InboxError(403, SELF_ADD, 'self_add');
  requireManage(ctx);
  const id = await requireShared(ctx, inboxId);
  const handles = (await inboxHandlerRows(ctx.service, [id])).some((row) => row.handler_member_id === ctx.memberId);
  return setInboxMember(ctx, id, { member_id: ctx.memberId, role: handles ? 'handler' : 'member' });
}

/** Settings > Email, Shared inboxes you're in: each with who else is in it and who handles it. */
export async function myInboxMemberships(ctx: InboxContext): Promise<InboxMembershipList> {
  const granted = [...await grantedInboxIds(ctx.service, ctx.memberId)];
  if (granted.length === 0) return { inboxes: [] };
  const shared = await rows<Row>(comms(ctx.service).from('inboxes')
    .select('id, name, address, enabled, last_received_at, owner_member_id').in('id', granted).is('owner_member_id', null).order('name'));
  const members = await membersOf(ctx.service, shared.map((row) => row.id as string));
  const myGroups = new Set((await rows<{ group_id: string }>(ctx.service.from('group_members').select('group_id').eq('member_id', ctx.memberId))).map((row) => row.group_id));
  return {
    inboxes: shared.map((row): InboxMembership => {
      const list = members.get(row.id as string) ?? [];
      const mine = list.filter((m) => (m.kind === 'person' ? m.id === ctx.memberId : myGroups.has(m.id)));
      return {
        id: row.id as string,
        name: row.name as string,
        address: row.address as string,
        enabled: Boolean(row.enabled),
        role: mine.some((m) => m.role === 'handler') ? 'handler' : 'member',
        members: list,
        last_received_at: (row.last_received_at as string | null) ?? null,
      };
    }),
  };
}

/** How many people were added to shared inboxes so nobody lost access, and are still marked. */
export async function addedByUpdateCount(service: SupabaseClient): Promise<number> {
  const { data, error } = await comms(service).from('inbox_access').select('member_id').eq('added_by_migration', true);
  if (error) {
    if (isMissingSchema(error)) return 0;
    throw error;
  }
  return new Set(((data ?? []) as { member_id: string }[]).map((row) => row.member_id)).size;
}

/** Remove by id alone (a route's path): a team member's id, else a group's. */
export async function removeInboxMemberById(ctx: InboxContext, inboxId: string, targetId: string): Promise<InboxMemberList> {
  const id = assertId(targetId, 'member id');
  const person = await rows<{ id: string }>(ctx.service.from('team_members').select('id').eq('id', id));
  return removeInboxMember(ctx, inboxId, person.length ? { member_id: id } : { group_id: id });
}
