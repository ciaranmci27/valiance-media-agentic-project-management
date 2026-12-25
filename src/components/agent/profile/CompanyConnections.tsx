'use client';

import { MessagesSquare } from 'lucide-react';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import { Pill } from '@/components/ui/Pill';
import { ProviderLogo } from '@/components/ui/ProviderLogo';
import { SkeletonRows } from '@/components/ui/Skeleton';
import { useRead } from '@/lib/query-cache';
import { chatConnectionsReadFor } from '@/lib/reads';
import { aiHomeHref } from '@/lib/ai-home';

/** The chat apps a company agent answers in. An Owner's: only they connect apps. Chat in PM is in the header. */
export function CompanyConnections({ agentId, name, isDemo }: { agentId: string; name: string; isDemo: boolean }) {
  const apps = useRead(chatConnectionsReadFor(isDemo));
  const linked = apps.data?.filter(app => app.kind === 'company' && app.agents.some(agent => agent.id === agentId));
  return (
    <Card title="Chat apps" icon={<MessagesSquare />}
      action={<Button size="sm" variant="secondary" href={aiHomeHref('setup', {}, 'chat-connections')}>Manage apps</Button>}>
      {apps.failed ? <EmptyState compact variant="error" title="Could not load chat apps" onRetry={apps.reload} />
        : !linked ? <SkeletonRows label="Loading chat apps" rows={1} />
        : !linked.length ? <p className="text-sm text-zinc-400">No chat apps are linked to {name}. Choose an app in Setup to make this agent available there.</p>
        : <ul className="divide-y divide-white/[0.06]">
          {linked.map(app => <li key={app.id} className="flex flex-wrap items-center gap-3 py-3 first:pt-0 last:pb-0">
            <ProviderLogo provider={app.provider} size={20} />
            <div className="min-w-0 flex-1 wrap-anywhere">
              <p className="text-sm font-medium text-zinc-200">{app.display_name || app.provider_label}</p>
              <p className="text-xs text-zinc-400">{app.agents.find(agent => agent.id === agentId)?.is_default ? 'Answers by default' : `Mention ${name} to ask for help`}</p>
            </div>
            <Pill tone={app.enabled ? 'good' : 'neutral'}>{app.enabled ? 'Enabled' : 'Off'}</Pill>
          </li>)}
        </ul>}
    </Card>
  );
}
