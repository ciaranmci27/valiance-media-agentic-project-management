import { hasPermission, isModuleEnabled, type AccessContext } from '@/lib/access-control';
import { budgetAlertsEnabled } from '@/lib/api/budget-alerts';

/** The project page already checks project access. Alert automation both edits the portal and sends email. */
export function portalActions(access: AccessContext | null | undefined) {
  const publish = hasPermission(access, 'portal.manage');
  const send = hasPermission(access, 'communications.manage') && isModuleEnabled(access, 'portal') && isModuleEnabled(access, 'contacts');
  return { publish, send, automate: publish && send && budgetAlertsEnabled(access) };
}
