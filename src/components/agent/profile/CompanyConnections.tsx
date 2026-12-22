'use client';

import { MessagesSquare, MessageCircle } from 'lucide-react';
import { Card, CardRow } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import { Pill } from '@/components/ui/Pill';
import { ProviderLogo } from '@/components/ui/ProviderLogo';
import { SkeletonRows } from '@/components/ui/Skeleton';
import { openAsk } from '@/lib/chat/app-chat-client';
import { useRead } from '@/lib/query-cache';
import { chatConnectionsReadFor } from '@/lib/reads';
import { aiHomeHref } from '@/lib/ai-home';
import type { profileChat } from './profile-state';

export function CompanyConnections({ agentId, name, owner, unavailable, loading, isDemo, chat, retry, onRepair }: {
  agentId: string; name: string; owner: boolean; unavailable: boolean; loading: boolean; isDemo: boolean;
  chat: ReturnType<typeof profileChat>; retry: () => void; onRepair: () => void;
}) {
  const apps = useRead(owner && !loading ? chatConnectionsReadFor(isDemo) : null);
  const linked = apps.data?.filter(app => app.kind === 'company' && app.agents.some(agent => agent.id === agentId));
  return (
    <div className="@container">
      <CardRow className={owner ? '@[44rem]:grid-cols-2' : ''}>
        <Card title="Chat in PM" icon={<MessageCircle />}
          action={!loading && !unavailable && chat.status === 'ready' &&
            <Button size="sm" onClick={() => openAsk({ agentId, context: null })}>Chat</Button>}>
          {unavailable ? <p className="text-sm text-zinc-400">Chat is unavailable while this agent is inactive.</p>
            : loading || chat.status === 'loading' ? <SkeletonRows rows={1} label="Checking chat access" />
            : chat.status === 'failed' ? <EmptyState compact variant="error" title={chat.words} onRetry={retry} />
            : <div className="space-y-3 text-sm text-zinc-300">
              <p>{chat.status === 'ready' ? `Talk to ${name} here without connecting another app.` : chat.words}</p>
              {chat.status === 'unavailable' && chat.repair && <Button size="sm" variant="secondary" onClick={onRepair}>Review connection</Button>}
            </div>}
        </Card>
        {owner && <Card title="Chat apps" icon={<MessagesSquare />}
          action={<Button size="sm" variant="secondary" href={aiHomeHref('setup', {}, 'chat-connections')}>Manage apps</Button>}>
          {apps.failed ? <EmptyState compact variant="error" title="Could not load chat apps" onRetry={apps.reload} />
            : !linked ? <SkeletonRows label="Loading chat apps" rows={2} />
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
        </Card>}
      </CardRow>
    </div>
  );
}
