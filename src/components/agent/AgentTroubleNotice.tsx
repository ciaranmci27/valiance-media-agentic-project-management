import { AlertTriangle } from 'lucide-react';
import type { ReactNode } from 'react';
import { Button } from '@/components/ui/Button';
import { chatBotName, chatProblemFix, chatProblemLine, isAccountTrouble, troubleAction, troubleFix, troubleLine, type AgentTrouble } from '@/lib/agent-trouble';
import { aiHomeHref } from '@/lib/ai-home';
import { useChatTroubles } from '@/lib/use-agent-troubles';

function Notice({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  return (
    <div role="status" className="flex flex-wrap items-start gap-3 rounded-xl bg-amber-500/[0.14] px-4 py-3">
      <AlertTriangle size={16} className="mt-0.5 flex-shrink-0 text-amber-300" aria-hidden="true" />
      <div className="min-w-0 flex-1 basis-56 space-y-0.5">
        <p className="wrap-anywhere text-sm font-medium text-amber-300">{title}</p>
        {children}
      </div>
      {action}
    </div>
  );
}

/** Why a connected agent is not getting its work done, and the one thing to do: the same on every agent's Overview and in setup. */
export function AgentTroubleNotice({ trouble, name, canFix, onKeys }: { trouble: AgentTrouble; name: string; canFix: boolean; /** Opens its keys, where a key that stopped is replaced. */ onKeys?: () => void }) {
  const failing = trouble.kind === 'failing';
  const once = failing && trouble.jobs === 1;
  const title = isAccountTrouble(trouble) ? `${name} can’t answer right now.` : !failing ? `${name} can’t connect.` : once ? `${name}’s last job failed.` : `${name}’s jobs are failing.`;
  const action = canFix ? troubleAction(trouble) : null;
  return (
    <Notice title={title} action={canFix && onKeys && trouble.kind === 'key_refused' ? <Button size="sm" variant="secondary" className="max-sm:ml-7" onClick={onKeys}>See its keys</Button> : action && (
      <Button size="sm" variant="secondary" href={action.href} className="max-sm:ml-7"
        {...(action.external ? { target: '_blank', rel: 'noreferrer' } : {})}>{action.label}</Button>
    )}>
      <p className="text-sm text-zinc-200">{once ? '' : `${troubleLine(trouble)} `}{troubleFix(trouble, canFix)}</p>
      {failing && trouble.detail && <p className="wrap-anywhere text-xs text-zinc-400">Latest: {trouble.detail}</p>}
    </Notice>
  );
}

/** The chat bots an agent answers in that stopped receiving messages, each with its reason and fix. Nothing while they all work. */
export function ChatBotNotices({ agentId, owner, className = '' }: { agentId: string; owner: boolean; className?: string }) {
  const bots = useChatTroubles().filter((bot) => bot.agent_ids.includes(agentId));
  if (bots.length === 0) return null;
  return (
    <div className={`space-y-3 ${className}`}>
      {bots.map((bot) => (
        <Notice key={bot.connection_id} title={`${chatBotName(bot)} isn’t receiving messages.`} action={owner && (
          <Button size="sm" variant="secondary" href={aiHomeHref('setup', {}, 'chat-connections')} className="max-sm:ml-7">Open chat apps</Button>
        )}>
          <p className="text-sm text-zinc-200">{chatProblemLine(bot.problem, bot.provider, bot.provider_label)} {chatProblemFix(bot.problem, bot.provider, owner)}</p>
        </Notice>
      ))}
    </div>
  );
}
