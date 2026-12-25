import Link from 'next/link';
import { useRead } from '@/lib/query-cache';
import { useDemo } from '@/lib/demo-context';
import { myAssistantRead } from '@/lib/reads';
import { agentPageHref, aiHomeHref } from '@/lib/ai-home';
import { hasPermission, isModuleEnabled } from '@/lib/access-control';
import { useAuth } from '@/lib/auth-context';

/** Keep mail delivery distinct from whether the selected agent can sort it. */
export function HandlerNotice({ issue, agentId, personal, embedded }: {
  issue: string;
  agentId?: string;
  personal?: boolean;
  embedded?: boolean;
}) {
  const { access } = useAuth();
  const { isDemoMode } = useDemo();
  const view = useRead(personal && isModuleEnabled(access, 'agents') ? myAssistantRead(isDemoMode) : null).data;
  if (personal && !view?.capabilities?.configurable.includes('sort_inbox')) return null;
  const href = !isModuleEnabled(access, 'agents') ? null
    : personal ? aiHomeHref('assistant', {}, 'sort-inbox')
    : agentId && hasPermission(access, 'agents.manage') ? agentPageHref(agentId, 'abilities') : null;
  return (
    <div role="status" className="space-y-1 rounded-lg bg-amber-500/[0.08] px-3 py-2 text-sm text-amber-300">
      <p>{issue}</p>
      {embedded ? <p>Continue to review sorting in the next step.</p>
        : href ? <Link className="rounded underline underline-offset-2 hover:text-white focus-visible:ring-2 focus-visible:ring-brand-400" href={href}>
          {personal ? 'Review assistant settings' : 'Review agent settings'}
        </Link>
        : <p>Choose another handler or ask an admin for help.</p>}
    </div>
  );
}
