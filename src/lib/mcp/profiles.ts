import { z } from 'zod';
import { AGENT_PROFILE_VALUE, defineAgentProfiles, mergeAgentProfiles, type AgentProfileDefinition } from '@/lib/extensions/agent-profiles';
import customProfiles from '@/custom/agent-profiles';

/**
 * Agent profiles decide which MCP tools an agent member sees: a registry of
 * core's profiles, then the install's own (src/custom/agent-profiles.ts),
 * then an Owner's own as rows (pm.mcp_profile_rows, merged on the server by
 * lib/api/agent-registries.ts). The key's scopes and the member's
 * permissions still filter every list, and every call still runs through
 * withApi, so a profile can only narrow what a key could do.
 *
 * Core keeps generic, which sees every tool its keys allow, and six lean
 * ones that see only what one role uses, so each turn sends the model a
 * fraction of the tool schemas (faster, cheaper turns; the token budget per
 * profile is checked in scripts/verify-mcp.ts). The personal-assistant and
 * builder templates start new agents on lean-assistant and lean-builder;
 * existing agents keep theirs until an Owner picks another. None of them
 * lists the chat, claim, typing, event or heartbeat plumbing: the agent
 * runtime does that over REST, outside the model's tools (bookkeeper keeps
 * heartbeat: an external agent sends its own). The fleet's role profiles
 * (coordinator, builder, auditor, reviewer) are no longer core's: an install
 * that used them has them as rows with the same tool set. Stored values
 * never change: a profile is renamed only by adding a new one.
 *
 * A stored value no registry knows (a profile that was removed or archived)
 * sees only pm_guide until an Owner picks another: it never falls back to
 * more tools.
 */
export const CORE_AGENT_PROFILES: AgentProfileDefinition[] = defineAgentProfiles([
  {
    value: 'generic',
    label: 'Generic',
    description: 'The standard tool set, for new agents and other MCP clients.',
  },
  {
    value: 'lean-assistant',
    label: 'Lean assistant',
    description: "A person's own assistant. Starts with everyday work and chat. Other tools, including invoice drafts, depend on the person's settings and permissions.",
    // This is the shared base. Only personal callers get the additional
    // action tools in assistant-support.ts, filtered again on every request.
    tools: [
      'search_workspace', 'search_tasks', 'get_task', 'create_task', 'update_task', 'add_task_comment',
      'add_subtask', 'update_subtask',
      'list_reminders', 'add_reminder', 'update_reminder',
      'list_notifications', 'mark_notifications_done',
      'ask_human', 'get_question', 'cancel_question',
      'list_inbox_threads', 'get_inbox_thread', 'list_reply_drafts', 'write_reply_draft',
      // Sort my inbox: a person can switch it on, so the assistant must be able to sort.
      'get_triage_queue', 'get_email_triage_context', 'submit_triage_plan',
      'get_chat_message', 'reply_in_chat', 'list_chat_messages', 'send_chat_message',
      'search_context', 'add_context',
    ],
  },
  {
    value: 'lean-coordinator',
    label: 'Lean coordinator',
    description: 'Runs projects: their context, tasks and people, hands work to agents, decides approvals and follows runs. Fewer tools, faster turns.',
    tools: [
      'list_projects', 'get_project', 'get_project_context', 'add_project_context', 'add_project_member',
      'search_tasks', 'get_task', 'create_task', 'update_task', 'add_task_comment', 'delegate_task',
      'list_team',
      'list_questions', 'answer_question', 'get_approval', 'ask_human', 'get_question', 'cancel_question',
      'list_runs', 'get_run',
      'notify_owner', 'search_context',
    ],
  },
  {
    value: 'lean-builder',
    label: 'Lean builder',
    description: 'Works assigned tasks: starts and claims them, reads its files, checks off criteria and subtasks, runs the task timer, records runs and hands finished work to review. Fewer tools, faster turns.',
    tools: [
      'next_task', 'start_task', 'claim_task', 'extend_claim', 'release_task',
      'get_task_brief', 'get_task', 'update_task', 'create_task', 'add_task_comment', 'list_task_comments',
      'add_acceptance_criterion', 'update_acceptance_criterion', 'add_subtask', 'update_subtask',
      'list_task_files', 'get_task_file_link',
      'task_timer', 'hand_off_task',
      // Runs show on the Runs page and as a task's latest run; approvals are how a builder waits on a person for a risky step.
      'start_run', 'update_run', 'finish_run', 'request_approval', 'get_approval',
      'ask_human', 'get_question', 'cancel_question', 'search_context',
    ],
  },
  {
    value: 'lean-reviewer',
    label: 'Lean reviewer',
    description: 'Reviews finished work: lists what waits, reads the task and its history, records the verdict and decides approvals. Fewer tools, faster turns.',
    tools: [
      'list_review_targets', 'record_verdict',
      'get_task_brief', 'get_task', 'list_task_comments', 'add_task_comment', 'list_task_reviews',
      'get_project_context',
      'list_questions', 'answer_question', 'ask_human', 'get_question', 'cancel_question', 'search_context',
    ],
  },
  {
    value: 'lean-auditor',
    label: 'Lean auditor',
    description: 'Audits projects without changing them: reads projects, goals, tasks and their history, then proposes tasks for a person to approve and tells people what it found. Fewer tools, faster turns.',
    tools: [
      'list_projects', 'get_project', 'get_project_context', 'list_project_goals', 'list_initiatives', 'get_initiative',
      'search_tasks', 'get_task', 'get_task_brief', 'list_task_comments', 'get_audit_history',
      // Suggestions are its only project writes and wait for a person, so an auditor never changes a project itself.
      'list_task_suggestions', 'get_task_suggestion', 'create_task_suggestion', 'update_task_suggestion',
      'notify_owner', 'ask_human', 'get_question', 'cancel_question', 'search_context',
    ],
  },
  {
    value: 'lean-bookkeeper',
    label: 'Lean bookkeeper',
    description: 'Works in another system (an accounting app): checks its status, records runs and usage, beats, and asks people before actions they must allow. Fewer tools, faster turns.',
    tools: [
      'get_my_status', 'heartbeat', 'start_run', 'update_run', 'finish_run', 'log_activity',
      'request_approval', 'get_approval', 'ask_human', 'get_question', 'cancel_question', 'search_context',
    ],
  },
]);

/** Every profile in code: core's, then the install's. An Owner's rows are merged on the server. */
export const AGENT_PROFILES: AgentProfileDefinition[] = mergeAgentProfiles(CORE_AGENT_PROFILES, customProfiles);

/** A profile's value, as team_members.agent_profile stores it. */
export type AgentProfile = string;

export const AGENT_PROFILE_VALUES: readonly AgentProfile[] = AGENT_PROFILES.map((profile) => profile.value);

/** Whether a value names a profile in code (core's or the install's). Writes also accept an Owner's rows (assertKnownAgentProfile). */
export function isAgentProfile(value: unknown): value is AgentProfile {
  return typeof value === 'string' && AGENT_PROFILES.some((profile) => profile.value === value);
}

/**
 * A profile value on a write: its shape here. Whether a registry holds it
 * (code, or an Owner's rows) the server checks before it saves
 * (assertKnownAgentProfile in lib/api/agent-registries.ts).
 */
export const agentProfileSchema = z.string().regex(AGENT_PROFILE_VALUE, {
  error: () => 'agent_profile must be a profile value: lowercase letters, numbers and dashes, starting with a letter',
});

export function agentProfileDefinition(value: string, profiles: readonly AgentProfileDefinition[] = AGENT_PROFILES): AgentProfileDefinition | null {
  return profiles.find((profile) => profile.value === value) ?? null;
}

/**
 * Whether a profile sees a tool, before the key's scopes are asked. A
 * profile without a tool list sees them all; one with a list sees those; an
 * unknown value sees none (pm_guide is the caller's to add). definition,
 * when given (null for unknown), is what the server resolved, rows included;
 * left out, only code's profiles are asked.
 */
export function profileSeesTool(profile: AgentProfile, toolName: string, definition?: AgentProfileDefinition | null): boolean {
  const resolved = definition === undefined ? agentProfileDefinition(profile) : definition;
  if (!resolved) return false;
  return !resolved.tools || resolved.tools.includes(toolName);
}
