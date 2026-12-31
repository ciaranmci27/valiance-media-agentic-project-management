import { keyReplacements } from '@/lib/api/key-replace';
import { workspaceRoute } from '@/lib/api/workspace-route';

export const dynamic = 'force-dynamic';

/** Your own keys that are being replaced, by key id: the new secret nobody used yet, and the old one while it still works. */
export async function GET(request: Request) {
  return workspaceRoute(request, async ({ service, memberId }) => {
    const { data, error } = await service.from('api_keys').select('id').eq('team_member_id', memberId).is('revoked_at', null).neq('permissions', 'connection');
    if (error) throw error;
    return Object.fromEntries(await keyReplacements(service, ((data ?? []) as { id: string }[]).map((key) => key.id)));
  }, { noStore: true });
}
