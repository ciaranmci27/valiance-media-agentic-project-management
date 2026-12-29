/**
 * Who "Ask" opens a chat with on a conversation: the agent that read it, else
 * the one the inbox belongs to. Named only for a person who may write to it,
 * by the rules the chat itself applies (lib/chat/app.ts): their own personal
 * assistant, or a company agent they may reach that may act for people.
 */
import { accessAllows, resolveMemberAccess } from '@/lib/api/access';
import { gateAgentWork } from '@/lib/api/agent-access';
import { ApiError } from '@/lib/api/errors';
import { many, type InboxContext } from './inbox-service';

type Agent = { id: string; name: string; status: string; delegate_of: string | null };

async function mayChat(ctx: InboxContext, agent: Agent): Promise<boolean> {
  if (agent.delegate_of) return agent.delegate_of === ctx.memberId;
  if (agent.status === 'suspended') return false;
  const access = await resolveMemberAccess(ctx.service, agent.id);
  if (!access || !accessAllows(access, 'agents.act_for', 'api')) return false;
  try {
    await gateAgentWork(ctx.service, { agentId: agent.id, personId: ctx.memberId, byAgentId: null, entry: 'chat', target: '', ask: false });
    return true;
  } catch (error) {
    if (error instanceof ApiError && error.statusCode === 403) return false;
    throw error;
  }
}

/** The first of these members that is an agent this person may chat with; null when there is nobody to ask. */
export async function agentToAsk(ctx: InboxContext, memberIds: (string | null | undefined)[]): Promise<{ id: string; name: string } | null> {
  const wanted = [...new Set(memberIds.filter((id): id is string => !!id))];
  if (!wanted.length || ctx.access.role === 'agent') return null;
  const agents = await many<Agent>(ctx.service.from('team_members').select('id, name, status, delegate_of').in('id', wanted).eq('role', 'agent'));
  for (const id of wanted) {
    const agent = agents.find((row) => row.id === id);
    if (agent && await mayChat(ctx, agent)) return { id: agent.id, name: agent.name };
  }
  return null;
}
