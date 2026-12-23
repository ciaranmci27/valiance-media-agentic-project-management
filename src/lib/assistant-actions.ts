import {
  hasPermission, isModuleEnabled, KEY_ONLY_PERMISSIONS, PERMISSION_IMPLIED_BY, type AccessContext, type PermissionKey,
} from './access-control';
import { MODULES, moduleOfPermission, type ModuleId } from './modules/registry';
import { ASSISTANT_SWITCHES, DEFAULT_SWITCHES, INBOX_PLAN_OPTIONS, type AssistantCapabilities, type AssistantSwitch, type AssistantSwitches } from './assistant';

export type AssistantApproval = 'none' | 'policy' | 'always';
type Rule = {
  setting: AssistantSwitch; approval: AssistantApproval; any: PermissionKey[]; requires: string[];
  /** A feature the action needs besides its permissions' own. */
  module?: ModuleId;
};

const read = (setting: AssistantSwitch, any: PermissionKey[], ...requires: string[]): Rule =>
  ({ setting, approval: 'none', any, requires });
const write = (setting: AssistantSwitch, any: PermissionKey[], ...requires: string[]): Rule =>
  ({ setting, approval: 'policy', any, requires });
const approval = (setting: AssistantSwitch, any: PermissionKey[], ...requires: string[]): Rule =>
  ({ setting, approval: 'always', any, requires });

// An action is a ceiling on existing routes. Route, project, inbox, record
// and approval checks still apply. Empty permission lists are the personal
// memory exception, where /context accepts any valid scope and checks ownership.
export const actionRules: Record<string, Rule> = {
  'team.read': read('read_team', ['team.read']),
  'projects.read': read('read_work', ['projects.read']),
  'projects.edit': write('edit_work', ['projects.manage']),
  'sections.read': read('read_work', ['projects.read']),
  'sections.edit': write('edit_work', ['initiatives.manage']),
  'entries.read': read('read_work', ['initiatives.read']),
  'entries.edit': write('edit_work', ['initiatives.read']),
  'goals.read': read('read_work', ['goals.read']),
  'goals.edit': write('edit_work', ['goals.manage']),
  'project_context.read': read('read_work', ['project_context.read']),
  'project_context.write': write('edit_work', ['project_context.manage']),
  'tasks.read': read('read_work', ['tasks.read']),
  'tasks.create': write('create_tasks', ['tasks.create']),
  'tasks.edit': write('edit_tasks', ['tasks.manage_assigned']),
  'tasks.assign': write('assign_tasks', ['tasks.create', 'tasks.manage_assigned']),
  'subtasks.edit': write('edit_tasks', ['tasks.manage_assigned']),
  'recurring.edit': write('manage_schedules', ['tasks.manage_assigned'], 'tasks.create'),
  'templates.read': read('read_work', ['tasks.create', 'templates.manage']),
  'templates.edit': write('manage_schedules', ['templates.manage', 'projects.manage'], 'templates.read'),
  'schedules.read': read('read_work', ['tasks.read', 'tasks.create', 'templates.manage']),
  'schedules.edit': write('manage_schedules', ['tasks.create'], 'tasks.create'),
  'files.read': read('read_work', ['files.read']),
  'files.upload': write('share_files', ['files.upload']),
  'comments.read': read('read_work', ['tasks.read']),
  'comments.create': write('post_comments', ['tasks.read']),
  'questions.read': read('read_work', ['tasks.read', 'questions.ask']),
  'reminders.read': read('read_work', ['reminders.manage_own']),
  'reminders.create': write('remind_me', ['reminders.manage_own']),
  'reminders.edit': write('remind_me', ['reminders.manage_own']),
  'memory.read': read('remember', []),
  'memory.write': write('remember', []),
  'time.read': read('read_time', ['time.manage_own', 'time.read_all', 'time.manage_all']),
  'time.edit': write('track_time', ['time.manage_own', 'time.manage_all']),
  'timers.manage': write('track_time', ['time.manage_own', 'time.manage_all']),
  'inbox.read': read('sort_inbox', ['inbound_email.read']),
  'inbox.triage': write('sort_inbox', ['inbound_email.triage'], 'inbox.read'),
  'inbox.drafts': write('draft_replies', ['inbound_email.triage'], 'inbox.read'),
  // Client email always goes to a client contact, so without Contacts there is none to read or send.
  'communications.read': { ...read('read_history', ['communications.read']), module: 'contacts' },
  'communications.send': { ...approval('send_updates', ['communications.manage'], 'projects.read', 'contacts.read'), module: 'contacts' },
  'portal.read': read('read_portal', ['portal.read'], 'files.read'),
  'portal.publish': approval('publish_portal', ['portal.manage'], 'projects.read'),
  'contacts.read': read('read_clients', ['contacts.read']),
  'contacts.edit': write('edit_clients', ['contacts.manage']),
  'leads.read': read('read_sales', ['leads.read']),
  'leads.edit': write('edit_sales', ['leads.manage']),
  'leads.convert': write('edit_sales', ['leads.manage'], 'projects.edit', 'contacts.edit'),
  'proposals.read': read('read_sales', ['leads.read']),
  'proposals.edit': write('edit_sales', ['leads.manage']),
  'invoices.read': read('read_billing', ['invoices.read']),
  'invoices.notices': write('read_billing', ['invoices.read'], 'invoices.read'),
  'invoices.draft': approval('draft_invoices', ['invoices.draft'], 'invoices.read'),
  'retainers.read': read('read_billing', ['invoices.read'], 'invoices.read'),
  'reports.read': read('read_reports', ['invoices.read'], 'invoices.read'),
  'chat.attachments.read': read('read_attachments', ['notifications.manage_own']),
};

export interface AssistantAccess {
  version: 1;
  person_id: string;
  support_reported: boolean;
  support_refresh_due: boolean;
  supported_actions: string[];
  local_routines?: string[];
  local_routines_reported?: boolean;
  supported_routines?: string[];
  reported_runtime?: 'stock' | 'custom' | null;
  inbox_plan_actions?: string[];
  actions: { id: string; approval: AssistantApproval }[];
}

export interface AssistantPolicyInput {
  agent: AccessContext;
  person: AccessContext;
  switches: AssistantSwitches;
  hasInbox: boolean;
  /** Access granted independently of the sorting preference, including a primary handler. */
  sharedInbox?: boolean;
  running: boolean;
  scopes: string[];
  /** Extra permissions have exactly one action and never imply another. */
  delegated?: { id: string; permission: PermissionKey }[];
  readOnly: boolean;
  /** Null only for legacy installations. Empty denies every action. */
  supported: string[] | null;
}

// Capabilities the original personal assistant already provided. New tools
// and sensitive writes must first be reported by the installed runtime.
const legacyActions = new Set([
  'tasks.read', 'tasks.create', 'tasks.edit', 'comments.read', 'subtasks.edit', 'questions.read',
  'projects.read', 'reminders.read', 'reminders.create', 'reminders.edit', 'files.read',
  'inbox.read', 'inbox.triage', 'inbox.drafts', 'memory.read', 'memory.write',
  'invoices.read', 'invoices.notices', 'chat.attachments.read', 'project_context.read',
  'time.read', 'contacts.read', 'leads.read',
  'comments.create', 'files.upload', 'time.edit', 'timers.manage',
]);

function available(access: AccessContext, moduleId: ModuleId): boolean {
  return isModuleEnabled(access, moduleId) && MODULES[moduleId].dependsOn.every(dep => available(access, dep));
}

/** Whether the workspace uses what an action is about. Says nothing about permission. */
export function actionInWorkspace(access: AccessContext, id: string): boolean {
  const { any, module } = actionRules[id];
  return (!module || available(access, module)) && any.some(permission => {
    const own = moduleOfPermission(permission);
    return own === 'core' || available(access, own);
  });
}

export function assistantPolicy(input: AssistantPolicyInput): AssistantCapabilities & { inboxPlanActions: string[]; eligible: string[] } {
  const { agent, person, switches, scopes, supported } = input;
  const eligible = new Set<string>();
  const planEligible = new Set<string>();
  const inboxPlanActions: string[] = [];
  const actions: string[] = [];
  const configurable = new Set<AssistantSwitch>();
  const enabled = new Set<AssistantSwitch>();
  const active = agent.role === 'agent' && agent.principal_id === person.member_id && person.role !== 'agent'
    && person.status === 'active' && available(agent, 'agents') && available(person, 'agents');
  const supportedIds = supported === null ? legacyActions : new Set(supported);
  const allows = (id: string, permission: PermissionKey) => {
    const moduleId = moduleOfPermission(permission);
    if (moduleId !== 'core' && (!available(agent, moduleId) || !available(person, moduleId))) return false;
    const alternatives = [permission, ...PERMISSION_IMPLIED_BY[permission] ?? []];
    const added = !input.readOnly && !!supported && input.delegated?.some(a => a.id === id && a.permission === permission);
    if (!added && !alternatives.some(p => scopes.includes(p) && hasPermission(agent, p, 'api'))) return false;
    // A person owns the inbox. The assistant has its own limited API scopes
    // and still needs a current share of that particular inbox at execution.
    if (permission.startsWith('inbound_email.')) return hasPermission(person, 'inbound_email.personal');
    if (permission === 'invoices.draft') return hasPermission(person, 'invoices.manage') && hasPermission(person, 'invoices.manage', 'api');
    return alternatives.some(p => (KEY_ONLY_PERMISSIONS.has(p) || hasPermission(person, p)) && hasPermission(person, p, 'api'));
  };
  if (active && scopes.length) {
    for (const [id, rule] of Object.entries(actionRules)) {
      const planItem = INBOX_PLAN_OPTIONS.some(([action]) => action === id);
      if (!supportedIds.has(id) && !(planItem && supported === null)) continue;
      if (input.readOnly && rule.approval !== 'none') continue;
      if (rule.module && !(available(agent, rule.module) && available(person, rule.module))) continue;
      // Personal assistants cannot substitute their own lead assignments for
      // the person's reach. This mirrors listLeads and the lead route guard.
      if ((id.startsWith('leads.') || id.startsWith('proposals.')) &&
        !(hasPermission(agent, 'leads.read_all', 'api') && hasPermission(person, 'leads.read_all', 'api')
          && hasPermission(person, 'leads.read_all'))) continue;
      if (rule.any.length && !rule.any.some(p => allows(id, p))) continue;
      if (planItem) planEligible.add(id);
      if (supportedIds.has(id)) eligible.add(id);
    }
    for (const id of eligible) {
      const { setting, requires } = actionRules[id];
      const independentDraft = id === 'inbox.drafts' && input.sharedInbox === true;
      if (id.startsWith('inbox.') && (!input.hasInbox || !eligible.has('inbox.read') || (!independentDraft && !eligible.has('inbox.triage')))) continue;
      if (!requires.every(other => eligible.has(other) && (independentDraft || actionRules[other].setting === setting || switches[actionRules[other].setting]))) continue;
      configurable.add(setting);
      if (!input.running || agent.status !== 'active' || !switches[setting]) continue;
      if (id.startsWith('inbox.') && input.sharedInbox === false) continue;
      actions.push(id);
      enabled.add(setting);
    }
    if (switches.sort_inbox && configurable.has('sort_inbox') && eligible.has('inbox.triage')) {
      for (const [id, narrow, broad] of INBOX_PLAN_OPTIONS) {
        if (switches[broad] || !planEligible.has(id)) continue;
        if (id === 'files.upload' && (!eligible.has('files.read') || !switches.read_work)) continue;
        configurable.add(narrow);
        if (switches[narrow] && enabled.has('sort_inbox')) {
          enabled.add(narrow);
          inboxPlanActions.push(id);
        }
      }
    }
  }
  return {
    inboxPlanActions,
    eligible: [...eligible], configurable: [...configurable], enabled: [...enabled], actions,
    inboxSetup: !input.hasInbox && eligible.has('inbox.read') && eligible.has('inbox.triage'),
    revocable: ASSISTANT_SWITCHES.filter(key => !configurable.has(key) && switches[key] && !DEFAULT_SWITCHES[key]),
  };
}
