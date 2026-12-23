'use client';

import { inLane } from '@/lib/instant-save';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Checkbox } from '@/components/ui/inputs/Checkbox';
import { EmptyState } from '@/components/ui/EmptyState';
import { SkeletonRows } from '@/components/ui/Skeleton';
import Modal from '@/components/ui/Modal';
import {
  KEY_ONLY_PERMISSIONS,
  PERMISSION_GROUPS,
  accessChannelsFor,
  isModuleEnabled,
  permissionOffered,
  type AccessChannel,
  type PermissionEffect,
  type PermissionKey,
  type TeamRole,
} from '@/lib/access-control';
import type { RolePermission, TeamMember, TeamMemberPermission } from '@/lib/types';
import { toast } from '@/components/ui/Toast';
import { Select } from '@/components/ui/inputs/Select';
import { Avatar } from '@/components/ui/Avatar';
import { useAuth } from '@/lib/auth-context';
import { MODULE_IDS, moduleOfPermission } from '@/lib/modules/registry';
import { NEVER_AGENT_SCOPES } from '@/lib/agents-ui';

type AccessData = {
  role_permissions: RolePermission[];
  member_permissions: TeamMemberPermission[];
};
/**
 * Whose access this edits. Team edits people's (Admins, Members, Guests); an
 * agent's page (Access, "What it may do") opens the same editor for agents:
 * the defaults every agent gets and one agent's exceptions. A person never
 * shows among agents, nor an agent among people.
 */
export type AccessKind = 'people' | 'agents';
const EDITABLE_ROLES: Record<AccessKind, TeamRole[]> = { people: ['admin', 'member', 'guest'], agents: ['agent'] };

interface AccessProps {
  isOpen: boolean;
  onClose: () => void;
  team: TeamMember[];
  initialMemberId?: string | null;
  kind?: AccessKind;
}

export function AccessControlModal(props: AccessProps) {
  if (!props.isOpen) return null;
  return <AccessEditor key={`${props.kind}:${props.initialMemberId}`} {...props} />;
}

function AccessEditor({ team, initialMemberId, kind = 'people', onClose }: AccessProps) {
  const editableRoles = EDITABLE_ROLES[kind];
  const [data, setData] = useState<AccessData>({ role_permissions: [], member_permissions: [] });
  // Permissions of a switched-off module are held by nobody, so the editor
  // leaves them out. Each row saves on its own, so a stored grant or exception
  // for a hidden permission is never touched and comes back with its module.
  const { access } = useAuth();
  const permissionShown = (key: PermissionKey) => {
    const mod = moduleOfPermission(key);
    return mod === 'core' || isModuleEnabled(access, mod);
  };
  const someModulesOff = MODULE_IDS.some((mod) => !isModuleEnabled(access, mod));
  const [targetType, setTargetType] = useState<'role' | 'member'>(initialMemberId ? 'member' : 'role');
  const [role, setRole] = useState<TeamRole>(editableRoles.includes('member') ? 'member' : editableRoles[0]);
  const [chosenMember, setMemberId] = useState(initialMemberId);
  const [preferredChannel, setChannel] = useState<AccessChannel>('app');
  const [readState, setReadState] = useState<'loading' | 'ready' | 'failed'>('loading');
  const [attempt, setAttempt] = useState(0);
  const pending = useRef(new Map<string, number>());
  const changes = useRef(0);
  const [saving, setSaving] = useState(new Set<string>());
  const needsRefresh = useRef(false);

  // Every agent, personal assistants too (marked), so an Owner sees and sets their exceptions as Team let them.
  const members = useMemo(() => team.filter((member) => (kind === 'agents'
    ? member.role === 'agent'
    : member.role !== 'owner' && member.role !== 'agent')), [team, kind]);
  const personOf = (member: TeamMember) => (member.delegate_of ? team.find((m) => m.id === member.delegate_of)?.name ?? null : null);
  const memberId = chosenMember ?? members[0]?.id ?? '';
  const reload = () => {
    setReadState('loading');
    setAttempt(n => n + 1);
  };
  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const response = await fetch('/api/workspace/access', { cache: 'no-store', signal: controller.signal });
        const payload = await response.json();
        if (!response.ok || !Array.isArray(payload.data?.role_permissions) || !Array.isArray(payload.data?.member_permissions)) {
          throw new Error('Could not read access');
        }
        if (controller.signal.aborted) return;
        setData(payload.data);
        setReadState('ready');
      } catch {
        if (!controller.signal.aborted) setReadState('failed');
      }
    }
    void load();
    return () => controller.abort();
  }, [attempt]);

  const selectedMember = members.find(member => member.id === memberId);
  const subjectRole: TeamRole = targetType === 'role' ? role : (selectedMember?.role ?? 'member');
  const channels = accessChannelsFor(subjectRole);
  const channel = channels.includes(preferredChannel) ? preferredChannel : channels[0];
  const cellKey = (permission: PermissionKey) =>
    `${targetType}:${targetType === 'role' ? role : memberId}:${channel}:${permission}`;

  // Apply a single permission change functionally so rapid, concurrent edits to
  // different permissions never clobber each other (used for both the optimistic
  // write and the revert-on-error). Only the affected cell waits for its write.
  const applyRole = (current: AccessData, permission: PermissionKey, on: boolean): AccessData => ({
    ...current,
    role_permissions: [
      ...current.role_permissions.filter(
        (row) =>
          !(
            row.role === role &&
            row.permission_key === permission &&
            row.access_channel === channel
          ),
      ),
      ...(on
        ? [{ role, permission_key: permission, access_channel: channel } as RolePermission]
        : []),
    ],
  });
  const applyMember = (
    current: AccessData,
    permission: PermissionKey,
    effect: PermissionEffect | null,
  ): AccessData => ({
    ...current,
    member_permissions: [
      ...current.member_permissions.filter(
        (row) =>
          !(
            row.member_id === memberId &&
            row.permission_key === permission &&
            row.access_channel === channel
          ),
      ),
      ...(effect
        ? [
            {
              member_id: memberId,
              permission_key: permission,
              access_channel: channel,
              effect,
            } as TeamMemberPermission,
          ]
        : []),
    ],
  });

  const update = async (permission: PermissionKey, value: boolean | PermissionEffect | null) => {
    const key = cellKey(permission);
    if (readState !== 'ready' || (targetType === 'member' && !selectedMember)) return;
    const change = ++changes.current;
    pending.current.set(key, change);
    setSaving(new Set(pending.current.keys()));
    const priorRole = roleHas(permission);
    const priorMember = memberOverride(permission);
    if (targetType === 'role') setData((current) => applyRole(current, permission, Boolean(value)));
    else setData((current) => applyMember(current, permission, value as PermissionEffect | null));
    try {
      // In the order they were made: the last choice for a permission is the one that stays.
      const response = await inLane('access-grid', () => fetch('/api/workspace/access', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(
          targetType === 'role'
            ? {
                target: 'role',
                role,
                permission_key: permission,
                access_channel: channel,
                enabled: value,
              }
            : {
                target: 'member',
                member_id: memberId,
                permission_key: permission,
                access_channel: channel,
                effect: value,
              },
        ),
      }));
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error || 'Permission update failed');
    } catch (error) {
      // Revert only this permission (functional, so other in-flight edits survive).
      needsRefresh.current = true;
      // A newer choice for it is already on its way.
      if (pending.current.get(key) !== change) return;
      if (targetType === 'role') setData((current) => applyRole(current, permission, priorRole));
      else setData((current) => applyMember(current, permission, priorMember));
      toast('error', error instanceof Error ? error.message : 'Permission update failed');
    } finally {
      if (pending.current.get(key) === change) pending.current.delete(key);
      setSaving(new Set(pending.current.keys()));
      if (needsRefresh.current && !pending.current.size) {
        needsRefresh.current = false;
        reload();
      }
    }
  };

  const roleHas = (permission: PermissionKey, targetRole = role) =>
    data.role_permissions.some(
      (row) =>
        row.role === targetRole &&
        row.permission_key === permission &&
        row.access_channel === channel,
    );
  const memberOverride = (permission: PermissionKey) =>
    data.member_permissions.find(
      (row) =>
        row.member_id === memberId &&
        row.permission_key === permission &&
        row.access_channel === channel,
    )?.effect || null;
  return (
    <Modal isOpen preventDismiss={saving.size > 0} onClose={onClose} title={kind === 'agents' ? 'Agent permissions' : 'Roles & permissions'} size="4xl">
      <div className="space-y-5">
        <div className="seg-track flex w-full">
          <button
            type="button"
            className={`seg-item flex-1 ${targetType === 'role' ? 'is-active' : ''}`}
            aria-pressed={targetType === 'role'}
            onClick={() => setTargetType('role')}
          >
            {kind === 'agents' ? 'Every agent' : 'Role defaults'}
          </button>
          <button
            type="button"
            className={`seg-item flex-1 ${targetType === 'member' ? 'is-active' : ''}`}
            aria-pressed={targetType === 'member'}
            onClick={() => setTargetType('member')}
          >
            {kind === 'agents' ? 'One agent' : 'Individual access'}
          </button>
        </div>
        <div className="flex flex-wrap items-end gap-3">
          <div className="min-w-48 flex-1">
            {targetType === 'role' && editableRoles.length === 1 ? (
              <p className="flex h-[38px] items-center text-sm text-zinc-300">What every agent may do unless one is given an exception</p>
            ) : targetType === 'role' ? (
              <Select
                label="Role"
                value={role}
                onChange={(value) => setRole(value as TeamRole)}
                options={editableRoles.map((item) => ({
                  value: item,
                  label: item[0].toUpperCase() + item.slice(1),
                }))}
              />
            ) : (
              <Select
                label={kind === 'agents' ? 'Agent' : 'Team member'}
                value={memberId}
                onChange={setMemberId}
                options={members.map((member) => ({
                  value: member.id,
                  label: kind !== 'agents' ? `${member.name} · ${member.role}`
                    : member.delegate_of ? `${member.name} · ${personOf(member) ? `${personOf(member)}'s assistant` : 'personal assistant'}` : member.name,
                  icon: <Avatar name={member.name} src={member.avatar} size="xs" />,
                }))}
              />
            )}
          </div>
          {channels.length > 1 ? (
            <div role="group" aria-label="Where it applies" className="flex h-[38px] rounded-lg border border-white/[0.08] p-1">
              <button
                type="button"
                aria-pressed={channel === 'app'}
                className={`h-full rounded-md px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 focus-visible:ring-offset-1 ${channel === 'app' ? 'bg-brand-600 text-white' : 'text-zinc-300'}`}
                onClick={() => setChannel('app')}
              >
                App
              </button>
              <button
                type="button"
                aria-pressed={channel === 'api'}
                className={`h-full rounded-md px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 focus-visible:ring-offset-1 ${channel === 'api' ? 'bg-brand-600 text-white' : 'text-zinc-300'}`}
                onClick={() => setChannel('api')}
              >
                API
              </button>
            </div>
          ) : (
            <p className="flex h-[38px] items-center rounded-lg bg-white/[0.04] px-3 text-sm text-zinc-300">API only</p>
          )}
        </div>
        <p className="text-xs text-zinc-400">
          {channels.length === 1
            ? 'Agents never sign in, so only what their keys may do is set here.'
            : channel === 'app'
              ? 'App: what they can do signed in. API: what their API keys and connected AI tools may do.'
              : 'API: what their API keys and connected AI tools may do. A key also does only what is ticked on it. "Keys only" ones mean nothing in the app.'}
        </p>
        {targetType === 'role' ? (
          <p className="text-xs text-zinc-400">
            {kind === 'agents'
              ? 'These defaults apply to every agent. An agent also does only what its key allows.'
              : 'These defaults apply to everyone with the selected role. Owners always have full access.'}
          </p>
        ) : (
          <p className="text-xs text-zinc-400">
            Choose Inherit to follow the role default, or choose Allow or Deny for {selectedMember?.name || 'this member'}.
          </p>
        )}
        {readState === 'loading' ? (
          <SkeletonRows label="Loading permissions" rows={6} action />
        ) : readState === 'failed' ? (
          <EmptyState variant="error" title="Could not load permissions" onRetry={reload} />
        ) : targetType === 'member' && !selectedMember ? (
          <EmptyState title={kind === 'agents' ? 'No agent selected' : 'No team member selected'} />
        ) : (
          <div className="grid md:grid-cols-2 gap-4">
            {PERMISSION_GROUPS.map((group) => ({
              ...group,
              // Only where the server honours it: App for app checks, API for
              // API scopes, never what nothing reads, and nothing an agent cannot use for one.
              permissions: group.permissions.filter((permission) =>
                permissionShown(permission.key) && permissionOffered(permission.key, channel, subjectRole, NEVER_AGENT_SCOPES)
                  // Only an Owner gives or takes away Manage access (the server says the same).
                  && (permission.key !== 'access.manage' || access?.role === 'owner'),
              ),
            }))
              .filter((group) => group.permissions.length > 0)
              .map((group) => (
                <div
                  key={group.id}
                  className="rounded-xl border border-white/[0.08] overflow-hidden"
                >
                  <div className="px-4 py-3 bg-white/[0.03] border-b border-white/[0.06]">
                    <h3 className="text-sm font-semibold text-white">{group.label}</h3>
                  </div>
                  <div className="divide-y divide-white/[0.06]">
                    {group.permissions.map((permission) => {
                      const isMember = targetType === 'member';
                      const override = memberOverride(permission.key);
                      const roleOn = roleHas(permission.key);
                      const inherited =
                        isMember && selectedMember
                          ? roleHas(permission.key, selectedMember.role as TeamRole)
                          : false;

                      const busy = saving.has(cellKey(permission.key));
                      const label = (
                        <span className="block text-sm font-medium text-zinc-100">
                          {permission.label}
                          {channel === 'api' && KEY_ONLY_PERMISSIONS.has(permission.key) && ' (keys only)'}
                        </span>
                      );
                      const description = (
                        <span className="block text-xs text-zinc-400">
                          {permission.description}
                          <code className="mt-0.5 block break-all font-mono text-[11px] text-zinc-500">{permission.key}</code>
                        </span>
                      );
                      return (
                        <div key={permission.key} aria-busy={busy} className="space-y-2 px-4 py-3">
                          {isMember ? (
                            <>
                              {label}
                              {description}
                              <Select
                                size="sm"
                                ariaLabel={permission.label}
                                value={override ?? 'inherit'}
                                options={[
                                  { value: 'inherit', label: `Inherit (${inherited ? 'on' : 'off'})` },
                                  { value: 'allow', label: 'Allow' },
                                  { value: 'deny', label: 'Deny' },
                                ]}
                                onChange={value => void update(permission.key, value === 'inherit' ? null : value as PermissionEffect)}
                              />
                            </>
                          ) : (
                            <Checkbox label={label} description={description} checked={roleOn}
                              onChange={checked => void update(permission.key, checked)} />
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              ))}
          </div>
        )}
        {readState === 'ready' && someModulesOff && (
          <p className="text-xs text-zinc-500">Permissions for switched-off features are hidden.</p>
        )}
      </div>
    </Modal>
  );
}
