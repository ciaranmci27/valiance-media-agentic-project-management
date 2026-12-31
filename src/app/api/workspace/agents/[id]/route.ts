import { agentDetail, patchAgent } from '@/lib/api/agent-workspace';
import { deleteAgent } from '@/lib/api/agent-retire';
import { insertAuditRows } from '@/lib/api/audit';
import { forbidden } from '@/lib/api/errors';
import { readWorkspaceBody, workspaceRoute } from '@/lib/api/workspace-route';
import { patchAgentSchema } from '@/lib/schemas/agent-workspaces';

export const dynamic = 'force-dynamic';

type Params = { params: Promise<{ id: string }> };

/**
 * One agent as the viewer may see it: who it is, rules, health, current run,
 * its assignments on projects the viewer reaches, owners, keys (never a
 * secret; with api_keys.manage_all), webhooks (with webhooks.manage),
 * template_key, can_manage and omitted. Any signed-in member but a guest.
 */
export async function GET(request: Request, { params }: Params) {
  return workspaceRoute(request, async ({ service, caller, access }) => {
    if (access.role === 'guest') throw forbidden('Guests do not see the agents');
    return agentDetail(service, caller, (await params).id);
  });
}

/**
 * Changes an agent: name, title, description, avatar_url, agent_role and
 * rules (self_assign, close_policy, create_policy, escalate_to) for an Owner,
 * team.manage or one of its owners; owner_ids for an Owner or one of its
 * owners, and owner_group_ids likewise; limits for a workspace Owner; paused
 * for whoever may manage it; chat (people can chat with it) for a workspace
 * Owner. Answers { agent, rules, owners, owner_groups } (and limits or chat
 * when they changed).
 */
export async function PATCH(request: Request, { params }: Params) {
  return workspaceRoute(request, async ({ service, caller }) => {
    const body = await readWorkspaceBody(request, patchAgentSchema);
    const { agent, rules, owners, owner_groups, limits, chat } = await patchAgent(service, caller, (await params).id, body);
    return { agent, rules, owners, owner_groups, ...(limits !== undefined ? { limits } : {}), ...(chat !== undefined ? { chat } : {}) };
  });
}

/**
 * Delete permanently on an agent's page: an Owner's, only for an agent with
 * no history (409 has_history otherwise; lib/api/agent-retire.ts). Answers
 * { deleted: true, agent: { id, name } }.
 */
export async function DELETE(request: Request, { params }: Params) {
  return workspaceRoute(request, async ({ service, caller, memberId }) => {
    const id = (await params).id;
    const { before, answer } = await deleteAgent(service, caller, id);
    const { error } = await insertAuditRows(service, {
      method: 'DELETE', endpoint: `/api/workspace/agents/${id}`, entity_type: 'team_member', entity_id: id,
      api_key_id: null, team_member_id: memberId, before_snapshot: before, status_code: 200, via: 'app',
    });
    if (error) console.error('[agents] delete audit write failed', error);
    return answer;
  }, { noStore: true });
}
