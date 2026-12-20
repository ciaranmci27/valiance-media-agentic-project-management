import { isModuleEnabled, type AccessContext } from '@/lib/access-control';
import { AI_HOME, aiHomeHref } from '@/lib/ai-home';

/** Only people who can open the workspace setup should read the server status. */
export function canWatchAiServer(access: AccessContext | null | undefined, memberId: string | null | undefined, demo: boolean) {
  return !demo && !!memberId && access?.role === 'owner' && access.status === 'active' && isModuleEnabled(access, 'agents');
}

/** Use the same confirmed outage as My Tasks. Setup already shows the diagnosis. */
export function agentSetupNotice(since: string | null | undefined, pathname: string, tab: string | null, dismissed: string | null) {
  if (!since || since === dismissed || (pathname === AI_HOME && tab === 'setup')) return null;
  return { since, message: 'AI agents aren’t responding.', href: aiHomeHref('setup', {}, 'ai-server') };
}
