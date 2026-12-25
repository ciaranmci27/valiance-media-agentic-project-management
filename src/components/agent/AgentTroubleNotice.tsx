import { AlertTriangle } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { isAccountTrouble, troubleAction, troubleFix, troubleLine, type AgentTrouble } from '@/lib/agent-trouble';

/** Why a connected agent is not getting its work done, and the one thing to do: the same on every agent's Overview and in setup. */
export function AgentTroubleNotice({ trouble, name, canFix }: { trouble: AgentTrouble; name: string; canFix: boolean }) {
  const account = isAccountTrouble(trouble);
  const action = canFix ? troubleAction(trouble) : null;
  return (
    <div role="status" className="flex flex-wrap items-start gap-3 rounded-xl bg-amber-500/[0.14] px-4 py-3">
      <AlertTriangle size={16} className="mt-0.5 flex-shrink-0 text-amber-300" aria-hidden="true" />
      <div className="min-w-0 flex-1 basis-56 space-y-0.5">
        <p className="text-sm font-medium text-amber-300">{account ? `${name} can’t answer right now.` : `${name}’s jobs are failing.`}</p>
        <p className="text-sm text-zinc-200">{troubleLine(trouble)} {troubleFix(trouble, canFix)}</p>
        {!account && trouble.detail && <p className="wrap-anywhere text-xs text-zinc-400">Latest: {trouble.detail}</p>}
      </div>
      {action && (
        <Button size="sm" variant="secondary" href={action.href} className="max-sm:ml-7"
          {...(action.external ? { target: '_blank', rel: 'noreferrer' } : {})}>{action.label}</Button>
      )}
    </div>
  );
}
