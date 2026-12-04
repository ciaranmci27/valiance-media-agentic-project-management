import { insertAuditRows } from '@/lib/api/audit';
import { retireAgent } from '@/lib/api/agent-retire';
import { workspaceRoute } from '@/lib/api/workspace-route';

export const dynamic = 'force-dynamic';

type Params = { params: Promise<{ id: string }> };

/** Retire on an agent's page: an Owner's (lib/api/agent-retire.ts). Answers as POST /api/v1/agents/:id/retire. */
export async function POST(request: Request, { params }: Params) {
  return workspaceRoute(request, async ({ service, caller, memberId }) => {
    const id = (await params).id;
    const { before, after, answer } = await retireAgent(service, caller, id);
    if (!answer.already_retired) {
      const { error } = await insertAuditRows(service, {
        method: 'POST', endpoint: `/api/workspace/agents/${id}/retire`, entity_type: 'team_member', entity_id: id,
        api_key_id: null, team_member_id: memberId, before_snapshot: before, after_snapshot: { ...after, retire: answer }, status_code: 200, via: 'app',
      });
      if (error) console.error('[agents] retire audit write failed', error);
    }
    return answer;
  }, { noStore: true });
}
