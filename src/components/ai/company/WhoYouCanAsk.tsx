'use client';

import Link from 'next/link';
import { useMemo, useState } from 'react';
import { hasPermission } from '@/lib/access-control';
import { memberPageHref } from '@/lib/ai-home';
import { useAuth } from '@/lib/auth-context';
import { useDemo } from '@/lib/demo-context';
import { useRead } from '@/lib/query-cache';
import { appChatsRead } from '@/lib/reads';
import { openAsk } from '@/lib/chat/app-chat-client';
import { ICONS } from '@/lib/icons';
import { AgentAvatar } from '@/components/agent/AgentAvatar';
import { agentLine, chatPresence } from '@/components/chat/chat-ui';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { EmptyState } from '@/components/ui/EmptyState';
import { ShowMore, SHOW_MORE_STEP } from '@/components/ui/ShowMore';

/**
 * Company agents for someone who does not manage agents:
 * the company agents this person may message (the same list as the Ask
 * panel's chooser, so it is exactly who they can reach), each with what it
 * does and how it is right now, and Message, which opens the in-app chat
 * with it. The card says who runs company AI (`runBy`), so anyone knows
 * who to ask for more.
 */
export function WhoYouCanAsk({ runBy }: { runBy: string }) {
  const { isDemoMode } = useDemo();
  const { access } = useAuth();
  const canOpenProfile = access?.role !== 'guest' && (hasPermission(access, 'team.read') || hasPermission(access, 'team.manage'));
  const chats = useRead(appChatsRead(isDemoMode));
  const [shown, setShown] = useState(SHOW_MORE_STEP);
  const agents = useMemo(() => (chats.data ?? []).filter((chat) => chat.agent.kind === 'company').map((chat) => chat.agent), [chats.data]);
  const Bot = ICONS.agent;
  const Chats = ICONS.chats;

  let body;
  if (chats.failed && !chats.data) {
    body = <EmptyState variant="error" compact title="Could not load your agents" description="Check your connection and try again." onRetry={chats.reload} />;
  } else if (!chats.data) {
    body = (
      <ul className="divide-y divide-white/[0.06] border-t border-white/[0.06]" aria-busy="true">
        <span className="sr-only" role="status">Loading agents</span>
        {[0, 1].map((i) => (
          <li key={i} className="flex items-center gap-3 px-4 py-3 lg:px-5" aria-hidden="true">
            <span className="h-8 w-8 animate-pulse rounded-full bg-white/[0.05] motion-reduce:animate-none" />
            <span className="h-3 w-40 animate-pulse rounded bg-white/[0.05] motion-reduce:animate-none" />
          </li>
        ))}
      </ul>
    );
  } else if (agents.length === 0) {
    body = <EmptyState compact icon={<Bot />} title="No agent you can message yet" description="When a company agent is opened to you, it shows here with a Message button." />;
  } else {
    body = (
      <>
        <ul className="divide-y divide-white/[0.06] border-t border-white/[0.06]">
          {agents.slice(0, shown).map((agent) => (
            <li key={agent.id} className="flex items-center gap-3 px-4 py-3 lg:px-5">
              <AgentAvatar id={agent.id} name={agent.name} src={agent.avatar} tone={agent.avatar_tone} size="sm" {...chatPresence(agent)} />
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium text-white">
                  {canOpenProfile ? (
                    <Link href={memberPageHref({ id: agent.id, role: 'agent' }, { agentsOn: true, manageAgents: false })}
                      prefetch={false} className="hover:underline focus-visible:underline">{agent.name}</Link>
                  ) : agent.name}
                </p>
                <p className="truncate text-xs text-zinc-400">{agentLine(agent)}</p>
              </div>
              <Button size="sm" variant="secondary" icon={<Chats size={14} aria-hidden="true" />} aria-label={`Message ${agent.name}`}
                onClick={() => openAsk({ agentId: agent.id })}>
                Message
              </Button>
            </li>
          ))}
        </ul>
        <ShowMore shown={Math.min(shown, agents.length)} total={agents.length} onMore={() => setShown(shown + SHOW_MORE_STEP)} noun="agents" className="border-t border-white/[0.06]" />
      </>
    );
  }

  return (
    <Card title="Company agents" icon={<Bot />} id="who-you-can-ask" description={runBy}
      afterTitle={agents.length > 0 ? <span className="text-xs font-normal tabular-nums text-zinc-500">{agents.length}</span> : undefined}
      bodyClassName="pb-1">
      {body}
    </Card>
  );
}
