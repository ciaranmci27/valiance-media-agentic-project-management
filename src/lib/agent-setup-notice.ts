import { COMPANY_AI_SETUP_PATH } from '@/lib/setup/gate';
import { isModuleEnabled, type AccessContext } from '@/lib/access-control';
import { AI_HOME, aiHomeHref } from '@/lib/ai-home';
import type { AiServerHeartbeat } from '@/lib/ai-server';
import { chatBotName, chatProblemLine, troubleAction, troubleHolds, troubleLine, type ChatTrouble } from '@/lib/agent-trouble';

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

/** The same banner for chat bots that stopped receiving messages, for the people who were told. Its own page already shows the reason. */
export function chatBotNotice(bots: readonly ChatTrouble[], owner: boolean, pathname: string, tab: string | null, dismissed: string | null) {
  const mine = bots.filter((bot) => bot.mine);
  const since = mine.map((bot) => `${bot.connection_id}:${bot.since}`).sort().join();
  if (mine.length === 0 || since === dismissed || (pathname === AI_HOME && tab === (owner ? 'setup' : 'assistant'))) return null;
  const [bot] = mine;
  return {
    since,
    message: mine.length > 1 ? `${mine.length} chat bots aren’t receiving messages.`
      : `${chatBotName(bot)} isn’t receiving messages. ${chatProblemLine(bot.problem, bot.provider, bot.provider_label)}`,
    action: owner ? 'Fix it' : 'See what to do',
    href: owner ? aiHomeHref('setup', {}, 'chat-connections') : aiHomeHref('assistant'),
    external: false,
  };
}
