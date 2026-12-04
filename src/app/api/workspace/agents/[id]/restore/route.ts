import { insertAuditRows } from '@/lib/api/audit';
import { restoreAgent } from '@/lib/api/agent-retire';
import { workspaceRoute } from '@/lib/api/workspace-route';

export const dynamic = 'force-dynamic';

type Params = { params: Promise<{ id: string }> };

/** Restore on a retired agent's page: an Owner's (lib/api/agent-retire.ts). Answers { agent }. */
export async function POST(request: Request, { params }: Params) {
  return workspaceRoute(request, async ({ service, caller, memberId }) => {
    const id = (await params).id;
    const { before, after } = await restoreAgent(service, caller, id);
    const { error } = await insertAuditRows(service, {
      method: 'POST', endpoint: `/api/workspace/agents/${id}/restore`, entity_type: 'team_member', entity_id: id,
      api_key_id: null, team_member_id: memberId, before_snapshot: before, after_snapshot: after, status_code: 200, via: 'app',
    });
    if (error) console.error('[agents] restore audit write failed', error);
    return { agent: after };
  }, { noStore: true });
}
