'use client';

import { useState } from 'react';
import { ExternalLink, MessagesSquare } from 'lucide-react';
import { Card } from '@/components/ui/Card';
import { Bone, SkeletonRows } from '@/components/ui/Skeleton';
import { EmptyState } from '@/components/ui/EmptyState';
import { Pill } from '@/components/ui/Pill';
import { Button } from '@/components/ui/Button';
import { ProviderLogo } from '@/components/ui/ProviderLogo';
import { ChatAccountRow, useUnlinkChatAccount } from '@/components/settings/LinkedAccountsSection';
import { useRead } from '@/lib/query-cache';
import { myIdentitiesRead } from '@/lib/reads';
import { chatAccountGroups, type ChatConnectionCard } from '@/lib/assistant';

// Also used by the sidebar's connection reminder.
export { linkedFor } from '@/lib/assistant';

const linkedAccountsAnchor = <span id="linked-accounts" className="block scroll-mt-6" aria-hidden="true" />;

/** The same account can reach several bots. Keep it visible once, even when its bot went away. */
export function AssistantChatCard({ connections, assistantName, isDemo, setup = false }: {
  connections: ChatConnectionCard[];
  assistantName: string;
  isDemo: boolean;
  setup?: boolean;
}) {
  const read = useRead(myIdentitiesRead(isDemo));
  const identities = read.data ?? [];
  const [open, setOpen] = useState<string | null>(null);
  const { ask, busy, dialog } = useUnlinkChatAccount();
  const heading = setup ? 'setup-chat-accounts' : 'chat-accounts';
  const { accounts, available } = chatAccountGroups(connections, identities, setup);

  if (!read.data && read.loading) return <ChatAccountsSkeleton id={heading} assistantName={assistantName} rows={connections.length} />;
  return (
    <Card fill={!setup} id={heading} title="Chat accounts" icon={<MessagesSquare />} description={`Talk to ${assistantName} in a connected chat app.`}
      className="scroll-mt-6 overflow-hidden wrap-anywhere" bodyClassName="">
      {!setup && linkedAccountsAnchor}
      {read.failed && !read.data ? (
        <EmptyState compact className="grow" variant="error" title="Could not load chat accounts" description="Check your connection and try again." onRetry={read.reload} />
      ) : !available.length && !accounts.length ? (
        <EmptyState compact className="grow" icon={<MessagesSquare />} title="No chat apps set up" description="You can chat in the app. An owner can connect a chat app in Setup." />
      ) : (
        <ul className={`${setup ? '' : 'card-scroll'} divide-y divide-white/[0.06] border-t border-white/[0.06]`}>
          {accounts.map(({ identity, connections: bots }) => (
            <li key={identity.id} className="px-4 py-3 lg:px-5">
              <ChatAccountRow identity={identity} connections={bots} onUnlink={() => ask(identity)} disabled={isDemo || busy} isDemo={isDemo} />
            </li>
          ))}
          {available.map((connection) => {
            const expanded = open === connection.id;
            const stepsId = `${heading}-steps-${connection.id}`;
            if (!connection.enabled) {
              return (
                <li key={connection.id} className="flex items-center gap-3 px-4 py-3 lg:px-5">
                  <ProviderLogo provider={connection.provider} label={connection.provider_label} size="md" tile decorative />
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium text-zinc-100">{connection.provider_label}</p>
                    <p className="text-xs text-zinc-500">Switched off here for now. Ask your admin.</p>
                  </div>
                  <Pill>Off</Pill>
                </li>
              );
            }
            return (
              <li key={connection.id} className="px-4 py-3 lg:px-5">
                <div className="flex flex-wrap items-center gap-3">
                  <ProviderLogo provider={connection.provider} label={connection.provider_label} size="md" tile decorative />
                  <div className="min-w-0 grow basis-24">
                    <p className="text-sm font-medium text-zinc-100">{connection.provider_label}</p>
                    <p className="truncate text-xs text-zinc-400">{connection.display_name}</p>
                  </div>
                  <Button size="sm" variant={expanded ? 'ghost' : 'secondary'} aria-expanded={expanded} aria-controls={stepsId}
                    onClick={() => setOpen(expanded ? null : connection.id)}>
                    {expanded ? 'Hide steps' : `Connect ${connection.provider_label}`}
                  </Button>
                </div>
                {expanded && (
                  <div id={stepsId} className="mt-3 rounded-lg bg-white/[0.04] px-3 py-3">
                    <ol className="list-decimal space-y-1.5 pl-4 text-sm text-zinc-300 marker:text-zinc-500">
                      {connection.provider === 'discord' ? (
                        <li>
                          In your Discord server, find {connection.bot_handle ? <span className="font-medium text-zinc-100">{connection.bot_handle}</span> : `the ${connection.display_name} bot`} in the member list and message it &ldquo;hi&rdquo;. You can only message it from a server you share with it.
                        </li>
                      ) : (
                        <li>
                          Open {connection.provider_label} and message {connection.bot_handle ? <span className="font-medium text-zinc-100">{connection.bot_handle}</span> : `the ${connection.display_name} bot`} &ldquo;hi&rdquo;.
                        </li>
                      )}
                      <li>Open the link it sends you, while signed in here.</li>
                    </ol>
                    {connection.open_url && !isDemo && (
                      <Button size="sm" className="mt-3" href={connection.open_url} target="_blank" rel="noreferrer"
                        icon={<ExternalLink size={13} aria-hidden="true" />}>
                        Open {connection.provider_label}
                      </Button>
                    )}
                    <p className="mt-2 text-xs text-zinc-500">The link works once and expires in 15 minutes. If it expires or never arrives, message the bot again.</p>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {dialog}
    </Card>
  );
}

export function ChatAccountsSkeleton({ id = 'chat-accounts', assistantName, rows = 2 }: { id?: string; assistantName?: string; rows?: number }) {
  return (
    <Card id={id} title="Chat accounts" icon={<MessagesSquare />} className="scroll-mt-6 overflow-hidden wrap-anywhere" bodyClassName=""
      description={assistantName ? `Talk to ${assistantName} in a connected chat app.` : <Bone className="h-4 w-60 max-w-full" />}>
      {id === 'chat-accounts' && linkedAccountsAnchor}
      <SkeletonRows label="Loading chat accounts" rows={Math.min(3, Math.max(1, rows))} leading="icon" action className="border-t border-white/[0.06]" />
    </Card>
  );
}
