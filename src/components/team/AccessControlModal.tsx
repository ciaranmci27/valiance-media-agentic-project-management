'use client';

import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Check, X } from 'lucide-react';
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

// Presentational check box that matches the app Checkbox (sm) look. The permission
// rows are whole-row <button>s, so the indicator itself is non-interactive.
const BOX_BASE =
  'h-4 w-4 flex flex-shrink-0 items-center justify-center rounded-[5px] border transition-all duration-150';
// Explicit overrides: solid, bold ; they stand out from the inherited rows.
const boxCheck = (
  <span className={`${BOX_BASE} border-input-accent bg-input-accent text-input-accent-fg`}>
    <Check size={11} strokeWidth={3} />
  </span>
);
const boxDeny = (
  <span className={`${BOX_BASE} border-red-500 bg-red-500 text-white`}>
    <X size={11} strokeWidth={3} />
  </span>
);
const boxEmpty = <span className={`${BOX_BASE} border-input-border bg-input-bg`} />;
// Inherited: dashed "auto" box that mirrors the RESOLVED default ; a ghost check when
// the role default is on, empty when off ; so you can read the effective value at a glance.
const boxInherit = (inheritedOn: boolean) => (
  <span className={`${BOX_BASE} border-dashed border-input-border-hover bg-transparent`}>
    {inheritedOn ? <Check size={11} strokeWidth={3} className="text-zinc-400" /> : null}
  </span>
);

export function AccessControlModal({
  isOpen,
  onClose,
  team,
  initialMemberId = null,
  kind = 'people',
}: {
  isOpen: boolean;
  onClose: () => void;
  team: TeamMember[];
  initialMemberId?: string | null;
  kind?: AccessKind;
}) {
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
  const [targetType, setTargetType] = useState<'role' | 'member'>('role');
  const [role, setRole] = useState<TeamRole>(editableRoles.includes('member') ? 'member' : editableRoles[0]);
  const [memberId, setMemberId] = useState('');
  const [channel, setChannel] = useState<AccessChannel>('app');
  const [loading, setLoading] = useState(false);

  // Every agent, personal assistants too (marked), so an Owner sees and sets their exceptions as Team let them.
  const members = useMemo(() => team.filter((member) => (kind === 'agents'
    ? member.role === 'agent'
    : member.role !== 'owner' && member.role !== 'agent')), [team, kind]);
  const personOf = (member: TeamMember) => (member.delegate_of ? team.find((m) => m.id === member.delegate_of)?.name ?? null : null);
  const load = useCallback(async () => {
    setLoading(true);
    try {
      const response = await fetch('/api/workspace/access', { cache: 'no-store' });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error || 'Failed to load permissions');
      setData(payload.data);
      setMemberId((current) => {
        if (initialMemberId && members.some((member) => member.id === initialMemberId))
          return initialMemberId;
        return current && members.some((member) => member.id === current)
          ? current
          : members[0]?.id || '';
      });
    } catch (error) {
      toast('error', error instanceof Error ? error.message : 'Failed to load permissions');
    } finally {
      setLoading(false);
    }
  }, [initialMemberId, members]);
  useEffect(() => {
    if (!isOpen) return;
    if (initialMemberId && members.some((member) => member.id === initialMemberId)) {
      setTargetType('member');
      setMemberId(initialMemberId);
    } else {
      setTargetType('role');
    }
    void load();
  }, [initialMemberId, isOpen, load, members]);

  // Apply a single permission change functionally so rapid, concurrent edits to
  // different permissions never clobber each other (used for both the optimistic
  // write and the revert-on-error). Each click fires its own request immediately ;
  // nothing is blocked while another save is in flight.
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
    const priorRole = roleHas(permission);
    const priorMember = memberOverride(permission);
    if (targetType === 'role') setData((current) => applyRole(current, permission, Boolean(value)));
    else setData((current) => applyMember(current, permission, value as PermissionEffect | null));
    try {
      const response = await fetch('/api/workspace/access', {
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
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error || 'Permission update failed');
    } catch (error) {
      // Revert only this permission (functional, so other in-flight edits survive).
      if (targetType === 'role') setData((current) => applyRole(current, permission, priorRole));
      else setData((current) => applyMember(current, permission, priorMember));
      toast('error', error instanceof Error ? error.message : 'Permission update failed');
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
  const selectedMember = members.find((member) => member.id === memberId);
  // Whose permissions these are: the role picked, or the member's role. An
  // agent never signs in, so it has only the API channel.
  const subjectRole: TeamRole = targetType === 'role' ? role : ((selectedMember?.role as TeamRole | undefined) ?? 'member');
  const channels = accessChannelsFor(subjectRole);
  const shownChannel: AccessChannel = channels.includes(channel) ? channel : channels[0];
  useEffect(() => {
    if (shownChannel !== channel) setChannel(shownChannel);
  }, [shownChannel, channel]);

  return (
    <Modal isOpen={isOpen} onClose={onClose} title={kind === 'agents' ? 'Agent permissions' : 'Roles & permissions'} size="4xl">
      <div className="space-y-5">
        <div className="seg-track flex w-full">
          <button
            type="button"
            className={`seg-item flex-1 ${targetType === 'role' ? 'is-active' : ''}`}
            onClick={() => setTargetType('role')}
          >
            {kind === 'agents' ? 'Every agent' : 'Role defaults'}
          </button>
          <button
            type="button"
            className={`seg-item flex-1 ${targetType === 'member' ? 'is-active' : ''}`}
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
                aria-pressed={shownChannel === 'app'}
                className={`h-full rounded-md px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 focus-visible:ring-offset-1 ${shownChannel === 'app' ? 'bg-brand-600 text-white' : 'text-zinc-300'}`}
                onClick={() => setChannel('app')}
              >
                App
              </button>
              <button
                type="button"
                aria-pressed={shownChannel === 'api'}
                className={`h-full rounded-md px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 focus-visible:ring-offset-1 ${shownChannel === 'api' ? 'bg-brand-600 text-white' : 'text-zinc-300'}`}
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
            : shownChannel === 'app'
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
            Exceptions for {selectedMember?.name || 'this member'}. A dashed box follows the{' '}
            {kind === 'agents' ? 'every-agent' : selectedMember?.role || 'role'} default. Click a row to cycle Inherit, Allow and Deny.
          </p>
        )}
        {loading ? (
          <div className="py-10 text-center text-sm text-zinc-400">Loading access policy</div>
        ) : (
          <div className="grid md:grid-cols-2 gap-4">
            {PERMISSION_GROUPS.map((group) => ({
              ...group,
              // Only where the server honours it: App for app checks, API for
              // API scopes, never what nothing reads, and nothing an agent cannot use for one.
              permissions: group.permissions.filter((permission) =>
                permissionShown(permission.key) && permissionOffered(permission.key, shownChannel, subjectRole, NEVER_AGENT_SCOPES)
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

                      // Whole-row click: role tab toggles on/off; member tab cycles Inherit → Allow → Deny.
                      const onRowClick = () => {
                        if (isMember) {
                          const next: PermissionEffect | null =
                            override === null ? 'allow' : override === 'allow' ? 'deny' : null;
                          void update(permission.key, next);
                        } else {
                          void update(permission.key, !roleOn);
                        }
                      };

                      let box: ReactNode;
                      let tag: ReactNode = null;
                      if (isMember) {
                        box =
                          override === 'allow'
                            ? boxCheck
                            : override === 'deny'
                              ? boxDeny
                              : boxInherit(inherited);
                        tag = (
                          <span
                            className={`text-[11px] font-medium tabular-nums ${override === 'allow' ? 'text-brand-300' : override === 'deny' ? 'text-red-400' : 'text-zinc-500'}`}
                          >
                            {override === 'allow'
                              ? 'Allow'
                              : override === 'deny'
                                ? 'Deny'
                                : `Inherit (${inherited ? 'on' : 'off'})`}
                          </span>
                        );
                      } else {
                        box = roleOn ? boxCheck : boxEmpty;
                      }

                      const stateLabel = isMember
                        ? override === 'allow'
                          ? 'Allowed'
                          : override === 'deny'
                            ? 'Denied'
                            : `inheriting the role default (${inherited ? 'on' : 'off'})`
                        : roleOn
                          ? 'enabled'
                          : 'disabled';

                      return (
                        <button
                          type="button"
                          key={permission.key}
                          onClick={onRowClick}
                          aria-label={`${permission.label}: ${stateLabel}. ${isMember ? 'Click to cycle Inherit, Allow, Deny.' : 'Click to toggle.'}`}
                          className="w-full px-4 py-3 flex gap-3 justify-between items-center text-left transition-colors hover:bg-white/[0.03] focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand-500"
                        >
                          <div className="min-w-0">
                            <p className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-sm font-medium text-zinc-100">
                              {permission.label}
                              {shownChannel === 'api' && KEY_ONLY_PERMISSIONS.has(permission.key) && (
                                <span className="rounded bg-white/[0.06] px-1.5 py-0.5 text-[11px] font-medium text-zinc-300">Keys only</span>
                              )}
                            </p>
                            <p className="text-xs text-zinc-400 mt-0.5">{permission.description}</p>
                            <code className="mt-0.5 block break-all font-mono text-[11px] text-zinc-500">{permission.key}</code>
                          </div>
                          <div className="flex items-center gap-2 flex-shrink-0">
                            {tag}
                            {box}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))}
          </div>
        )}
        {!loading && someModulesOff && (
          <p className="text-xs text-zinc-500">Permissions for switched-off features are hidden.</p>
        )}
      </div>
    </Modal>
  );
}
