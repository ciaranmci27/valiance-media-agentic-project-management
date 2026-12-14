import { reasonWords, type AssistantState, type AssistantReason } from '@/lib/assistant';
import type { InboxSortingAgent, InboxSortingState } from '@/lib/communications/inbox-types';
import type { TeamMember } from '@/lib/types';

export type SortingAgents = readonly InboxSortingAgent[];
type Member = Pick<TeamMember, 'role' | 'agent_paused_at' | 'status'>;
type Assistant = { enabled: boolean; state: AssistantState; reason: AssistantReason | null };
const off = 'Sort my inbox is off.';
const unavailable = 'Sorting is unavailable. Check the agent’s connection and mail permissions.';

export function assistantIssue(assistant: Assistant, inboxState?: InboxSortingState, candidate?: InboxSortingAgent['state']): string | null {
  const reasons: string[] = [];
  if (!assistant.enabled || inboxState === 'off' || candidate === 'off') reasons.push(off);
  if (assistant.state === 'paused') reasons.push('Your assistant is paused.');
  if (assistant.state === 'getting_ready') reasons.push('Your assistant is still getting ready.');
  if (assistant.reason) reasons.push(reasonWords(assistant.reason));
  if (candidate === 'unavailable' && assistant.state === 'working') reasons.push(unavailable);
  if (inboxState === 'missing_access') reasons.push('Your assistant needs access to this inbox.');
  if (inboxState === 'missing_handler') reasons.push('Your assistant needs to be a handler for this inbox.');
  if (inboxState === 'unknown') reasons.push('We could not check sorting for this inbox.');
  if (!reasons.length && (assistant.state !== 'working' || (inboxState && inboxState !== 'configured'))) reasons.push(unavailable);
  return reasons.join(' ') || null;
}

export function agentIssue(member: Member, state?: SortingAgents[number]['state']): string | null {
  if (member.status === 'suspended') return 'This account is suspended.';
  if (member.role !== 'agent') return null;
  if (member.agent_paused_at) return 'This agent is paused.';
  if (state === 'off') return off;
  return state === 'unavailable' ? unavailable : null;
}

/** Older servers and demo data have no readiness list. Keep their active agents available. */
export function handlerIssue(member: Member & { id: string } | undefined, agents?: SortingAgents): string | null {
  if (!member) return 'This handler is no longer available.';
  const candidate = agents?.find(agent => agent.agent_id === member.id);
  return agentIssue(member, candidate?.state ?? (agents ? 'unavailable' : undefined));
}

export function handlerOption(member: TeamMember, agents?: SortingAgents) {
  const issue = handlerIssue(member, agents);
  return { value: member.id, label: member.name, detail: issue ?? undefined, disabled: !!issue };
}

/** No explicit choice means no change, including while the assistant read is unavailable. */
export function wizardHandler(current: string | null, assistant: string | null, choice: boolean | null, ready: boolean) {
  if (!assistant || !ready || choice === null) return current;
  return choice ? assistant : current === assistant ? null : current;
}
