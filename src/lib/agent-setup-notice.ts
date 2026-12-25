import { COMPANY_AI_SETUP_PATH } from '@/lib/setup/gate';
import { isModuleEnabled, type AccessContext } from '@/lib/access-control';
import { AI_HOME, aiHomeHref } from '@/lib/ai-home';
import type { AiServerHeartbeat } from '@/lib/ai-server';
import { troubleAction, troubleHolds, troubleLine } from '@/lib/agent-trouble';

/** Only people who can open the workspace setup should read the server status. */
export function canWatchAiServer(access: AccessContext | null | undefined, memberId: string | null | undefined, demo: boolean) {
  return !demo && !!memberId && access?.role === 'owner' && access.status === 'active' && isModuleEnabled(access, 'agents');
}

/** Use the same confirmed outage as My Tasks: the server first, then its AI account. Setup already shows the diagnosis. */
export function agentSetupNotice(server: Pick<AiServerHeartbeat, 'down_since' | 'account'> | null | undefined, pathname: string, tab: string | null, dismissed: string | null) {
  const account = server?.account && troubleHolds(server.account) ? server.account : null;
  const action = !server?.down_since && account ? troubleAction(account) : null;
  const since = server?.down_since ?? account?.since;
  if (!since || since === dismissed || pathname === COMPANY_AI_SETUP_PATH || (pathname === AI_HOME && tab === 'setup')) return null;
  return { since, message: server?.down_since || !account ? 'AI agents aren’t responding.' : `AI agents can’t answer. ${troubleLine(account)}`,
    action: action?.label ?? 'Check setup', href: action?.href ?? (account && !server?.down_since ? aiHomeHref('setup') : COMPANY_AI_SETUP_PATH), external: !!action?.external };
}
