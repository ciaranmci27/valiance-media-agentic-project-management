import 'server-only';
import type { SupabaseClient } from '@supabase/supabase-js';
import { actionRules } from '@/lib/assistant-actions';
import { resolveAgentProfile } from '@/lib/api/agent-registries';
import { assistantRouteActions } from '@/lib/api/assistant-routes';
import type { AgentProfileDefinition } from '@/lib/extensions/agent-profiles';
import type { PmTool } from './core';
import { agentProfileDefinition, profileSeesTool } from './profiles';
import { PM_TOOLS } from './tools';

// Tools that actually implement each personal action. A prerequisite alone
// is no evidence of support (e.g. get_earned_work cannot read an invoice).
// Assignment is an optional field on both task writes. Chat bytes are REST.
const actionTools: Record<string, string[]> = {
  'team.read': ['list_team'],
  'projects.read': ['list_projects', 'get_project', 'list_my_projects'],
  'projects.edit': ['create_project', 'update_project'],
  'sections.read': ['list_initiatives', 'get_initiative'],
  'sections.edit': ['create_initiative', 'update_initiative'],
  'entries.read': ['list_initiative_entries', 'get_initiative'],
  'entries.edit': ['add_initiative_entry', 'update_initiative_entry'],
  'goals.read': ['list_project_goals'],
  'goals.edit': ['create_project_goal', 'update_project_goal'],
  'project_context.read': ['get_project_context', 'search_project_context'],
  'project_context.write': ['add_project_context'],
  'tasks.read': ['search_tasks', 'get_task', 'get_task_brief'],
  'tasks.create': ['create_task', 'create_task_from_email'],
  'tasks.edit': ['update_task', 'add_acceptance_criterion', 'update_acceptance_criterion'],
  'tasks.assign': ['create_task', 'update_task', 'delegate_task'],
  'subtasks.edit': ['add_subtask', 'update_subtask', 'reorder_subtasks', 'set_task_parent'],
  'recurring.edit': ['set_task_repeat'],
  'templates.read': ['list_task_templates', 'get_task_template', 'preview_task_template_run', 'list_task_template_versions', 'get_task_template_version'],
  'templates.edit': ['create_task_template', 'update_task_template', 'restore_task_template_version'],
  'schedules.read': ['list_schedules', 'get_schedule', 'list_schedule_occurrences', 'get_task_repeat'],
  'schedules.edit': ['create_template_schedule', 'update_schedule', 'plan_project_schedule'],
  'files.read': ['list_task_files', 'get_task_file_link', 'list_entity_files', 'get_entity_file'],
  'files.upload': ['add_task_file'],
  'comments.read': ['list_task_comments', 'get_task', 'get_task_brief'],
  'comments.create': ['add_task_comment'],
  'questions.read': ['list_questions', 'get_question', 'get_approval', 'get_task', 'get_task_brief'],
  'reminders.read': ['list_reminders'],
  'reminders.create': ['add_reminder'],
  'reminders.edit': ['update_reminder'],
  'memory.read': ['list_context', 'search_context'],
  'memory.write': ['add_context'],
  'time.read': ['list_time_entries'],
  'time.edit': ['update_time_entry', 'timer'],
  'timers.manage': ['timer'],
  'inbox.read': ['list_inbox', 'get_email', 'list_inbox_threads', 'get_inbox_thread'],
  'inbox.triage': ['submit_triage_plan'],
  'inbox.drafts': ['write_reply_draft'],
  'communications.read': ['list_client_communications'],
  'communications.send': ['send_client_notification'],
  'portal.read': ['list_portal_updates'],
  'portal.publish': ['post_portal_update'],
  'contacts.read': ['list_contacts', 'get_contact', 'list_project_contacts'],
  'contacts.edit': ['create_contact', 'update_contact'],
  'leads.read': ['list_leads', 'get_lead', 'list_lead_interactions'],
  'leads.edit': ['log_lead_interaction', 'create_lead', 'update_lead'],
  'leads.convert': ['convert_lead'],
  'proposals.read': ['list_lead_proposals'],
  'proposals.edit': ['create_lead_proposal', 'update_lead_proposal'],
  'invoices.read': ['list_invoices', 'list_project_invoices', 'get_invoice', 'list_invoice_payments', 'get_unbilled_hours'],
  'invoices.notices': ['list_billing_draft_notices'],
  'invoices.draft': ['prepare_invoice_draft', 'edit_invoice_draft'],
  'retainers.read': ['list_retainers'],
  'reports.read': ['get_earned_work'],
  // The stock runtime downloads attachments from the private message over REST.
  'chat.attachments.read': ['get_chat_message'],
};

const personalTools = new Set([
  ...Object.values(actionTools).flat(),
  'get_task_template_schema', 'get_initiative_template', 'validate_task_template', 'run_task_template', 'reflow_template_run',
  'list_all_template_runs', 'get_template_run', 'change_template_run', 'list_template_run_changes', 'undo_template_run_change',
  'list_delay_reasons', 'report_task_delay', 'list_task_delays',
  'draft_template_run', 'get_template_run_draft', 'list_template_run_drafts', 'list_template_runs',
  'pause_schedule', 'resume_schedule', 'get_task_schedule_history',
  'attach_chat_file', 'get_assistant_receipt', 'withdraw_request', 'list_inbox_questions', 'list_sender_rules', 'list_inbox_senders',
  'add_sender_rule', 'update_sender_rule', 'label_email_attachment',
  'get_inbox_signal', 'get_triage_queue', 'get_email_triage_context', 'get_email_attachment_link', 'list_reply_drafts',
  'mark_billing_draft_notices_relayed',
]);

const stock = agentProfileDefinition('lean-assistant');

// Only a standing personal assistant using the built-in profile gets the
// additional tools. A company key acting for someone keeps its own list.
export function assistantProfileSeesTool(profile: string, name: string, definition = agentProfileDefinition(profile)) {
  // The private file reader consumes bytes in the current turn. Do not
  // offer a reusable download URL to the standard assistant.
  if (profile === 'lean-assistant' && definition === stock &&
      (name === 'get_task_file_link' || name === 'get_email_attachment_link')) return false;
  return profileSeesTool(profile, name, definition)
    || (profile === 'lean-assistant' && definition === stock && personalTools.has(name));
}

export function assistantRoutesAllow(tool: PmTool, actions: string[]) {
  if (tool.name === 'get_assistant_receipt' && !actions.includes('invoices.draft')
    && !['files.read', 'files.upload', 'chat.attachments.read'].every(action => actions.includes(action))) return false;
  // This wrapper always supplies parent_task_id. Other task edits may omit it.
  const body = tool.name === 'set_task_parent' ? { parent_task_id: null }
    : tool.name === 'attach_chat_file' && actions.includes('projects.read') ? { project_id: true } : undefined;
  return tool.routes.length > 0 && tool.routes.every(route => {
    const required = assistantRouteActions(route.method, route.path, body, actions);
    return required && required.every(id => actions.includes(id));
  });
}

const routines = [
  { id: 'triage', actions: ['inbox.read', 'inbox.triage'], tools: ['get_triage_queue', 'submit_triage_plan'] },
  // With sorting off the same routine can still fill requested drafts.
  { id: 'triage', actions: ['inbox.drafts'], tools: ['list_reply_drafts', 'get_email', 'write_reply_draft'] },
  { id: 'email-summary', actions: ['inbox.read'], tools: ['list_inbox_threads'] },
  { id: 'open-asks', actions: ['tasks.read', 'comments.read', 'questions.read'], tools: ['search_tasks', 'list_questions'] },
  { id: 'invoice-drafts', actions: ['invoices.read', 'invoices.notices'], tools: ['list_billing_draft_notices'] },
];

const catalog = new Map(PM_TOOLS.filter(tool => !tool.deprecated && !tool.peopleOnly).map(tool => [tool.name, tool]));

function installedTool(definition: AgentProfileDefinition | null, name: string, actions: string[]) {
  const tool = catalog.get(name);
  return !!definition && !!tool && (!tool.profiles || tool.profiles.includes(definition.value))
    && assistantProfileSeesTool(definition.value, name, definition) && assistantRoutesAllow(tool, actions);
}

function supportFor(definition: AgentProfileDefinition | null) {
  let actions = Object.keys(actionTools).filter(id => actionRules[id]);
  const installed = (name: string) => installedTool(definition, name, actions);
  // Removing one tool can leave another without a required action. Repeat
  // until every remaining action has both its tool and all its prerequisites.
  for (;;) {
    const next = actions.filter(id => actionRules[id].requires.every(other => actions.includes(other))
      && actionTools[id].some(installed));
    if (next.length === actions.length) break;
    actions = next;
  }
  const available = routines.filter(routine => routine.actions.every(id => actions.includes(id))
    && routine.tools.every(installed)).map(routine => routine.id);
  return {
    mcp_actions: actions.sort(),
    mcp_routines: [...new Set(available)].sort(),
  };
}

async function currentProfile(service: SupabaseClient, memberId: string) {
  const { data, error } = await service.from('team_members').select('agent_profile').eq('id', memberId).maybeSingle();
  if (error) throw error;
  return data?.agent_profile ? resolveAgentProfile(service, data.agent_profile) : null;
}

/** The stock runtime's installation ceiling, independent of grants and
 * settings. Read again on every status check so profile edits take effect. */
export async function assistantMcpSupport(service: SupabaseClient, memberId: string) {
  return supportFor(await currentProfile(service, memberId));
}

/** The trial uses this exact tool. Another task read cannot substitute. */
export async function hasPilotSearch(service: SupabaseClient, memberId: string) {
  return installedTool(await currentProfile(service, memberId), 'search_tasks', ['tasks.read']);
}
