import { NextResponse } from 'next/server';
import { accessAllows, requireSessionAccess, resolveProjectAccessLevels } from '@/lib/api/access';
import { plainDbError } from '@/lib/api/plain-error';
import { guestPeerIds, guestVisibleMember, isGuestReader } from '@/lib/team/guest-reach';

export async function GET() {
  const auth = await requireSessionAccess();
  if (auth.error) return auth.error;
  const { access, service, memberId } = auth.data;
  if (!accessAllows(access, 'team.read', 'app') && !accessAllows(access, 'team.manage', 'app')) {
    const { data } = await service
      .from('team_members')
      .select('*')
      .eq('id', memberId)
      .single();
    return NextResponse.json({ data: data ? [data] : [] });
  }

  const management = accessAllows(access, 'team.manage', 'app');
  const { data: everyone, error } = await service.from('team_members').select('*').order('name');
  if (error) return plainDbError(error);

  // A guest (a client) sees only the people on their projects, plus
  // themselves, and of the others only name, picture and kind
  // (lib/team/guest-reach): no email, title, role or reach.
  if (isGuestReader(access)) {
    const peers = await guestPeerIds(service, access);
    const self = (everyone || []).filter((member) => member.id === memberId);
    const selfAccess = (await resolveProjectAccessLevels(service, self)).get(memberId) ?? 'none';
    const directory = (everyone || []).filter((member) => peers.has(member.id))
      .map((member) => (member.id === memberId ? { ...member, project_access: selfAccess } : guestVisibleMember(member)));
    return NextResponse.json({ data: directory });
  }
  // A reach level only, never the permission list behind it.
  const projectAccess = await resolveProjectAccessLevels(service, everyone || []);
  const directory = (everyone || []).map((member) => {
    const entry = management || member.id === memberId ? member : {
      id: member.id,
      name: member.name,
      email: member.email,
      timezone: member.timezone,
      avatar: member.avatar,
      role: member.role,
      status: member.status,
    };
    return { ...entry, project_access: projectAccess.get(member.id) ?? 'none' };
  });
  return NextResponse.json({ data: directory });
}
