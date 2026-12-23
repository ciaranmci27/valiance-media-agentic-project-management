'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Plus, UserPlus, Users, X } from 'lucide-react';
import { handlerIssue, type SortingAgents } from './handler-readiness';
import { Avatar } from '@/components/ui/Avatar';
import { Button } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import { IconButton } from '@/components/ui/IconButton';
import { Pill } from '@/components/ui/Pill';
import { Select, type SelectOption } from '@/components/ui/inputs/Select';
import { UndoLine } from '@/components/ui/UndoLine';
import { toast } from '@/components/ui/Toast';
import { useInstantSave } from '@/components/ui/useInstantSave';
import { useApp } from '@/lib/store';
import { useAuth } from '@/lib/auth-context';
import { useDemo } from '@/lib/demo-context';
import { inLane } from '@/lib/instant-save';
import { useRead } from '@/lib/query-cache';
import { allGroupsRead } from '@/lib/reads';
import { announceInboxChange, inboxSettingsClient } from '@/lib/communications/inbox-client';
import type { InboxMember, InboxMemberRole } from '@/lib/communications/inbox-types';

/**
 * A shared inbox's members, like a group's: people and groups, each a Member
 * (reads it) or a Handler (also sorts and acts on its mail). Changes save at
 * once; a removal leaves one Undo line. Managing inboxes is not reading
 * them, so only an Owner gets "Add me".
 */

export const ROLE_OPTIONS: SelectOption[] = [
  { value: 'member', label: 'Reads it', detail: 'Sees its mail' },
  { value: 'handler', label: 'Sorts it', detail: 'Reads it, files it and acts on its mail' },
];

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

export function InboxMembers({ inboxId, sortingAgents, onChange }: {
  sortingAgents?: SortingAgents;
  inboxId: string;
  /** After any change: the list as saved. */
  onChange?: (members: InboxMember[]) => void;
}) {
  const { isDemoMode } = useDemo();
  const { team } = useApp();
  const { access } = useAuth();
  const myId = access?.member_id ?? null;
  const isOwner = access?.role === 'owner';
  const client = useMemo(() => inboxSettingsClient(isDemoMode), [isDemoMode]);
  const groups = useRead(isDemoMode ? null : allGroupsRead(isDemoMode)).data ?? [];

  const [members, setMembers] = useState<InboxMember[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [pick, setPick] = useState('');
  const [pickRole, setPickRole] = useState<InboxMemberRole>('member');
  const [removed, setRemoved] = useState<InboxMember | null>(null);
  const onChangeRef = useRef(onChange);
  useEffect(() => { onChangeRef.current = onChange; }, [onChange]);

  const apply = useCallback((list: InboxMember[]) => {
    setMembers(list);
    onChangeRef.current?.(list);
  }, []);

  const load = useCallback(async () => {
    setFailed(false);
    try {
      apply((await client.members(inboxId)).members);
    } catch {
      setFailed(true);
    }
  }, [client, inboxId, apply]);

  useEffect(() => { void load(); }, [load]);

  // A role shows at once and saves behind the page. Adding and removing wait for their answer.
  // All in one line: each answer is the whole list, so an older one must never land last.
  const lane = `inbox-members:${inboxId}`;
  const roles = useInstantSave<InboxMemberRole>(lane, 'Could not change the members');
  const setRole = (member: InboxMember, role: InboxMemberRole) => roles.save(member.id, role, async () => {
    apply((await client.setMember(inboxId, member.kind === 'group' ? { group_id: member.id, role } : { member_id: member.id, role })).members);
    announceInboxChange();
  });

  /** One change at a time, so a double click never sends it twice. */
  const run = async (work: () => Promise<{ members: InboxMember[] }>, done?: string) => {
    if (busy) return false;
    setBusy(true);
    try {
      apply((await inLane(lane, work)).members);
      announceInboxChange();
      if (done) toast('success', done);
      return true;
    } catch (error) {
      toast('error', errorMessage(error, 'Could not change the members'));
      return false;
    } finally {
      setBusy(false);
    }
  };

  const inIt = new Set((members ?? []).map((m) => `${m.kind}:${m.id}`));
  const options: SelectOption[] = [
    ...team.filter((m) => m.status !== 'suspended' && m.role !== 'guest' && m.id !== myId && !inIt.has(`person:${m.id}`))
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((m) => ({ value: `person:${m.id}`, label: m.name, group: m.role === 'agent' ? 'Agents' : 'People', detail: m.role === 'agent' ? 'AI agent' : undefined })),
    ...groups.filter((g) => !inIt.has(`group:${g.id}`))
      .map((g) => ({ value: `group:${g.id}`, label: g.name, group: 'Groups', detail: `${g.member_count} ${g.member_count === 1 ? 'person' : 'people'}` })),
  ];
  const meIn = !!myId && inIt.has(`person:${myId}`);

  const picked = pick.startsWith('person:') ? team.find(member => member.id === pick.slice(7)) : undefined;
  const issueFor = (id: string) => handlerIssue(team.find(member => member.id === id), sortingAgents);
  const issue = picked?.role === 'agent' && pickRole === 'handler' ? issueFor(picked.id) : null;
  const rolesFor = (member: InboxMember) => {
    const reason = member.is_agent ? issueFor(member.id) : null;
    return reason ? ROLE_OPTIONS.map(option => option.value === 'handler'
      ? { ...option, detail: reason, disabled: true } : option) : ROLE_OPTIONS;
  };
  const add = async () => {
    if (!pick || issue) return;
    const [kind, id] = pick.split(':');
    const ok = await run(() => client.setMember(inboxId, kind === 'group' ? { group_id: id, role: pickRole } : { member_id: id, role: pickRole }));
    if (ok) { setPick(''); setPickRole('member'); }
  };

  const remove = async (member: InboxMember) => {
    const ok = await run(() => client.removeMember(inboxId, member.id));
    if (ok) setRemoved(member);
  };

  const undo = async () => {
    if (!removed) return;
    const target = removed;
    const ok = await run(() => client.setMember(inboxId, target.kind === 'group' ? { group_id: target.id, role: target.role } : { member_id: target.id, role: target.role }));
    if (ok) setRemoved(null);
  };

  if (failed) return <EmptyState variant="error" compact title="Couldn't load the members" description="Check your connection and try again." onRetry={() => void load()} />;
  if (!members) return <div aria-busy="true" aria-label="Loading members" className="h-24 rounded-lg bg-white/[0.03] motion-safe:animate-pulse" />;

  return (
    <div className="space-y-3">
      {members.length === 0 ? (
        <EmptyState compact icon={<Users />} title="Nobody is in it yet"
          description="Add the people or groups who should read this inbox. Only members read it." />
      ) : (
        <ul aria-label="Members" className="divide-y divide-white/[0.06] rounded-lg border border-white/[0.08]">
          {members.map((member) => (
            <li key={`${member.kind}:${member.id}`} className="flex flex-wrap items-center gap-3 px-3.5 py-2.5">
              {member.kind === 'group'
                ? <span className="flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-full bg-white/[0.06] text-zinc-300" aria-hidden="true"><Users size={16} /></span>
                : <Avatar name={member.name} id={member.id} size="sm" />}
              <div className="min-w-[9rem] flex-1">
                <p className="truncate text-sm font-medium text-white">
                  {member.name}{member.id === myId && <span className="font-normal text-zinc-400"> (you)</span>}
                </p>
                <p className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-zinc-400">
                  {member.kind === 'group' ? 'Group' : member.is_agent ? 'AI agent' : 'Person'}
                  {member.is_primary && <Pill tone="info">Main handler</Pill>}
                  {member.added_by_update && <Pill tone="waiting">Added so they kept access</Pill>}
                </p>
                {member.is_agent && member.role === 'handler' && issueFor(member.id) && (
                  <p className="mt-1 text-xs text-amber-300">{issueFor(member.id)}</p>
                )}
              </div>
              <div className="ml-auto flex items-center gap-1">
                <div className="w-32">
                  <Select size="sm" ariaLabel={`Role of ${member.name}`} value={roles.value(member.id, member.role)} options={rolesFor(member)} disabled={busy}
                    onChange={(value) => { if (value !== roles.value(member.id, member.role)) void setRole(member, value as InboxMemberRole); }} />
                </div>
                <IconButton icon={<X />} label={`Remove ${member.name}`} size="sm" tone="danger" disabled={busy} onClick={() => void remove(member)} />
              </div>
            </li>
          ))}
        </ul>
      )}

      {removed && <UndoLine onUndo={() => void undo()} busy={busy}>{removed.name} removed.</UndoLine>}

      <div className="flex flex-wrap items-end gap-3">
        <div className="min-w-[200px] flex-1">
          <Select size="sm" label="Add people or groups" visibleLabel="Add people or groups" searchable value={pick} onChange={setPick} options={options}
            placeholder={options.length ? 'Choose someone' : 'Everyone is in it'} disabled={busy || options.length === 0} />
        </div>
        <div className="w-32">
          <Select size="sm" label="As" value={pickRole} onChange={(value) => setPickRole(value as InboxMemberRole)} options={ROLE_OPTIONS} disabled={busy} />
        </div>
        <Button size="sm" variant="secondary" icon={<Plus size={14} aria-hidden="true" />} onClick={() => void add()} disabled={busy || !pick || !!issue}>Add</Button>
        {isOwner && myId && !meIn && (
          <Button size="sm" variant="ghost" icon={<UserPlus size={14} aria-hidden="true" />} disabled={busy}
            onClick={() => void run(() => client.addMe(inboxId, myId), 'You are in it now')}>Add me</Button>
        )}
      </div>
      {issue && <p role="status" className="text-sm text-amber-300">{issue} Choose another handler or add this agent as a reader.</p>}
    </div>
  );
}
