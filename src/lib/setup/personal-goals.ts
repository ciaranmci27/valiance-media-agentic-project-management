import { hasPermission, isModuleEnabled, KEY_ONLY_PERMISSIONS, PERMISSION_IMPLIED_BY, type AccessContext } from '@/lib/access-control';
import { normalizeModules } from '@/lib/modules/registry';
import { aiHomeHref } from '@/lib/ai-home';
import type { AssistantCapabilities } from '@/lib/assistant';
import { actionRules } from '@/lib/assistant-actions';
import { featureHref, type PersonalOptions } from '@/lib/assistant-management';

const topics = [
  ['tasks.read', 'Find my next task'],
  ['tasks.create', 'Turn requests into tasks'],
  ['reminders.create', 'Keep track of reminders'],
  ['inbox.triage', 'Sort my inbox'],
  ['inbox.drafts', 'Draft email replies'],
  ['projects.read', 'Look up projects'],
  ['team.read', 'Look up teammates'],
  ['invoices.read', 'Check invoices'],
  ['invoices.draft', 'Prepare invoice drafts'],
  ['reports.read', 'Check billing reports'],
  ['contacts.read', 'Find client contacts'],
] as const;

type Goal = { value: string; label: string; href: string; action: 'review' | 'request' | 'enable' | 'connect' };

/** The server decides eligibility. Also hide stale suggestions as soon as the member's access changes. */
function visible(access: AccessContext, id: string): boolean {
  if (id.startsWith('inbox.')) return hasPermission(access, 'inbound_email.personal');
  if (id === 'invoices.draft') return hasPermission(access, 'invoices.manage') && hasPermission(access, 'invoices.manage', 'api');
  return actionRules[id].any.some(permission => [permission, ...(PERMISSION_IMPLIED_BY[permission] ?? [])].some(p =>
    (KEY_ONLY_PERMISSIONS.has(p) || hasPermission(access, p)) && hasPermission(access, p, 'api')));
}

export function canChoosePersonalGoals(access: AccessContext | null): access is AccessContext {
  return !!access && access.status === 'active' && isModuleEnabled(access, 'agents') && access.role !== 'agent' && access.role !== 'guest';
}

/** Goal selection is navigation only. Neither a saved preference nor a removal-only control proves access. */
export function personalGoals(access: AccessContext | null, agentId: string, caps: AssistantCapabilities | undefined, data?: PersonalOptions) {
  const goals: Goal[] = [];
  if (!canChoosePersonalGoals(access)) return goals;
  const member = access.modules ? { ...access, modules: normalizeModules(access.modules) } : access;
  const offers = data?.agent_id === agentId ? data.options : [];
  for (const [id, label] of topics) {
    if (!visible(member, id)) continue;
    const { setting } = actionRules[id];
    const option = offers.find(row => row.setting === setting && row.actions.includes(id));
    // A single offer may include an already-usable task lookup alongside
    // a new project lookup. Don't suggest expanding access for the former.
    const direct = caps?.configurable.includes(setting) && (caps.actions.includes(id) || (!option && setting !== 'read_work'));
    if (direct) {
      goals.push({ value: id, label, href: aiHomeHref('assistant', { view: 'settings' }, 'assistant-switch-' + setting), action: 'review' });
    } else if (option && (option.action === 'enable' || option.action === 'request' || (option.action === 'connect' && option.reason === 'mailbox'))) {
      goals.push({ value: id, label, href: featureHref(id), action: option.action });
    } else if (!option && id === 'inbox.triage' && caps?.inboxSetup) {
      goals.push({ value: id, label, href: aiHomeHref('assistant', { view: 'settings' }, 'sort-inbox'), action: 'connect' });
    }
  }
  // When this shared switch is off its exact topics are unknown. Don't
  // advertise a project lookup to someone who may have only file access.
  if (caps?.configurable.includes('read_work') && !caps.enabled.includes('read_work')
    && !goals.some(goal => actionRules[goal.value].setting === 'read_work')
    && Object.keys(actionRules).some(id => actionRules[id].setting === 'read_work' && visible(member, id))) {
    goals.push({ value: 'read_work', label: 'Review work access', action: 'review',
      href: aiHomeHref('assistant', { view: 'settings' }, 'assistant-switch-read_work') });
  }
  return goals;
}
