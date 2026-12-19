import { withApi } from '@/lib/api/middleware';
import { created, paginated } from '@/lib/api/response';
import { createTeamMemberSchema } from '@/lib/schemas';
import { parsePagination, sanitizeSearch, readPage } from '@/lib/api/pagination';
import { logAudit } from '@/lib/api/audit';
import { forbidden } from '@/lib/api/errors';
import { accessAllows } from '@/lib/api/access';
import { canInviteRole } from '@/lib/team/invite-rules';
import { autoProvisionOnJoin } from '@/lib/api/personal-agents';
import { guestPeerIds, guestVisibleMember, isGuestReader } from '@/lib/team/guest-reach';

export const GET = withApi(async ({ supabase, searchParams, access, teamMemberId, principalPersonal }) => {
  const { page, limit, offset } = parsePagination(searchParams);
  const search = searchParams.get('search');
  // A guest (a client) lists only the people on their projects, by name,
  // picture and kind (lib/team/guest-reach), whatever their key carries.
  const guest = isGuestReader(access);

  const selection = !principalPersonal && !guest && accessAllows(access, 'team.manage', 'api')
    ? '*'
    : 'id, name, email, avatar, role, status, timezone, created_at, updated_at';
  let query = supabase.from('team_members').select(selection, { count: 'exact' });
  if (guest) query = query.in('id', [...await guestPeerIds(supabase, access)]);

  if (search) {
    const s = sanitizeSearch(search);
    query = guest ? query.ilike('name', `%${s}%`) : query.or(`name.ilike.%${s}%,email.ilike.%${s}%`);
  }

  const { data, count, error } = await readPage(query
    .order('created_at', { ascending: true })
    .order('id'), { offset, limit });

  if (error) throw error;
  const rows = ((data || []) as unknown as Array<{ id: string }>)
    .map((row) => (guest && row.id !== teamMemberId ? guestVisibleMember(row) : row));
  return paginated(rows, { page, limit, total: count || 0 });
}, { permission: 'team.read' });

export const POST = withApi(async ({ supabase, body, apiKeyId, teamMemberId, access }) => {
  const member = body as Record<string, unknown>;
  // An API key never makes an Owner. Admins and agents, as on the Team page,
  // are added only by an Owner.
  if (member.role === 'owner') throw forbidden('An API key cannot create an Owner', { reason: 'owner_protected' });
  if (!canInviteRole(access.role, String(member.role || 'member'))) {
    throw forbidden('Only an Owner can create an Admin or an agent', { reason: 'owner_only' });
  }
  const emailNotificationsEnabled = member.email_notifications_enabled;
  const emailNotificationPrefs = member.email_notification_prefs;
  const { data, error } = await supabase
    .from('team_members')
    .insert({
      name: member.name,
      email: member.email,
      avatar: member.avatar || '',
      role: member.role || 'member',
      timezone: member.timezone || 'UTC',
      ...(typeof emailNotificationsEnabled === 'boolean' ? { email_notifications_enabled: emailNotificationsEnabled } : {}),
      ...(emailNotificationPrefs && typeof emailNotificationPrefs === 'object' ? { email_notification_prefs: emailNotificationPrefs } : {}),
    })
    .select()
    .single();

  if (error) throw error;
  logAudit(supabase, { method: 'POST', endpoint: '/api/v1/team-members', entityType: 'team_member', entityId: data.id, apiKeyId, teamMemberId, requestBody: body, afterSnapshot: data, statusCode: 201 });
  // A person whose role has an assistant setup gets their personal agent now (never fails the add).
  if (data.role !== 'agent') await autoProvisionOnJoin(supabase, data.id, teamMemberId);
  return created(data);
}, { schema: createTeamMemberSchema, permission: 'team.manage' });
