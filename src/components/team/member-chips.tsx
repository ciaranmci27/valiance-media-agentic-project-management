import { Bot, Crown, Shield, User, UserMinus, type LucideIcon } from 'lucide-react';
import { Pill, type PillTone } from '@/components/ui/Pill';
import type { TeamMember } from '@/lib/types';

type Role = TeamMember['role'];

const ROLE_ICONS: Record<Role, LucideIcon> = {
  owner: Crown,
  admin: Shield,
  member: User,
  guest: UserMinus,
  agent: Bot,
};

const ROLE_TONES: Record<Role, PillTone> = {
  owner: 'waiting',
  admin: 'info',
  member: 'neutral',
  guest: 'waiting',
  agent: 'info',
};

export const roleLabel = (role: Role) => role.charAt(0).toUpperCase() + role.slice(1);

/** A person's role as the Team page shows it: icon and name in a tinted pill. */
export function RoleChip({ role }: { role: Role }) {
  const Icon = ROLE_ICONS[role];
  return <Pill icon={<Icon />} tone={ROLE_TONES[role]}>{roleLabel(role)}</Pill>;
}

export function MemberStatusChip({ status, invited = false }: { status?: TeamMember['status']; invited?: boolean }) {
  if (status === 'suspended') return <Pill dot tone="problem">Suspended</Pill>;
  return invited ? <Pill dot tone="info">Invited</Pill> : <Pill dot tone="good">Active</Pill>;
}
