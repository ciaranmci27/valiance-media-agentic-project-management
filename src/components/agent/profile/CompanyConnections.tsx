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
import type { AgentChatState } from '@/lib/agent-chat';
import { ChatSwitch } from './ChatSwitch';

/** Who may chat with it is one switch, for the app and every chat app it is linked to. An Owner's: only they change either. */
export function CompanyConnections({ agentId, name, isDemo, chat, onChat, onSettings }: {
  agentId: string; name: string; isDemo: boolean;
  chat: AgentChatState | null;
  onChat: (on: boolean) => void;
  onSettings: () => void;
}) {
  const apps = useRead(chatConnectionsReadFor(isDemo));
  const linked = apps.data?.filter(app => app.kind === 'company' && app.agents.some(agent => agent.id === agentId));
  return (
    <Card title="Chat" icon={<MessagesSquare />}
      action={<Button size="sm" variant="secondary" href={aiHomeHref('setup', {}, 'chat-connections')}>Manage apps</Button>}>
      {chat && <div className="mb-4 border-b border-white/[0.06] pb-4"><ChatSwitch chat={chat} onChange={onChat} onSettings={onSettings} /></div>}
      {apps.failed ? <EmptyState compact variant="error" title="Could not load chat apps" onRetry={apps.reload} />
        : !linked ? <SkeletonRows label="Loading chat apps" rows={1} />
        : !linked.length ? <p className="text-sm text-zinc-400">Not in a chat app yet. Link one in Setup to reach {name} there too.</p>
        : <ul className="divide-y divide-white/[0.06]">
          {linked.map(app => <li key={app.id} className="flex flex-wrap items-center gap-3 py-3 first:pt-0 last:pb-0">
            <ProviderLogo provider={app.provider} size={20} />
            <div className="min-w-0 flex-1 wrap-anywhere">
              <p className="text-sm font-medium text-zinc-200">{app.display_name || app.provider_label}</p>
              <p className="text-xs text-zinc-400">{app.agents.find(agent => agent.id === agentId)?.is_default ? 'Answers by default' : `Mention ${name} to ask for help`}</p>
            </div>
            <Pill tone={app.enabled && chat?.on !== false ? 'good' : 'neutral'}>{!app.enabled ? 'Off' : chat?.on === false ? 'Chat is off' : 'Enabled'}</Pill>
          </li>)}
        </ul>}
    </Card>
  );
}
