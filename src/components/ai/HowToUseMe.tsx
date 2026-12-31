'use client';

import type { ReactNode } from 'react';
import { Check, ExternalLink, Minus, Send } from 'lucide-react';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Pill } from '@/components/ui/Pill';
import { ProviderLogo } from '@/components/ui/ProviderLogo';
import { useAuth } from '@/lib/auth-context';
import type { profileChat } from '@/components/agent/profile/profile-state';
import { Bone, Skeleton } from '@/components/projects/TabLayout';
import { Toggle } from '@/components/ui/inputs/Toggle';
import { CHAT_SWITCH_LABEL } from '@/lib/agent-chat';
import { ICONS } from '@/lib/icons';
import { askWithText } from './assistant/assistant-setup-client';
import { openAsk } from '@/lib/chat/app-chat-client';

/** A chat app the agent can be reached on. */
export interface HowToUseMeChannel {
  /** The provider id ProviderLogo knows: telegram, slack, discord. */
  provider: string;
  /** Its name for people: "Telegram". */
  label: string;
  /** The bot's handle there ("@AcmeBot"), when it has one. */
  handle?: string | null;
  /** A link that opens a chat with it, when the provider has one. */
  openUrl?: string | null;
  /** The viewer's own account there is linked, so it answers them (shows a check). Left out: not said. */
  linked?: boolean;
  /** One quiet line under it ("Mention it in #support"). */
  note?: string | null;
}

export interface HowToUseMeProps {
  /** The agent: its id opens its in-app chat. */
  agent: { id: string; name: string };
  /** A person's own assistant or a company agent: both show the robot. */
  kind?: 'assistant' | 'agent';
  /** What it does, short plain lines ("Turns what you ask for into tasks"). */
  does: string[];
  /** What it does not do, as the end of "It won't ..." ("Send an email without you"). */
  doesNot?: string[];
  /** Things to ask it; the first three show. Each opens the in-app chat with the words typed in. */
  examples: string[];
  /** Chat apps it answers on. */
  channels?: HowToUseMeChannel[];
  chat: ReturnType<typeof profileChat>;
  onRetry: () => void;
  onRepair: () => void;
  /** Turns chat on, for an Owner, while it is off. */
  onTurnOn?: () => void;
  /** Opens who can use it, for whoever may change that. */
  onAccess?: () => void;
  /** Called after an example is tapped (the assistant wizard marks its "Try it" step). */
  onTry?: (example: string) => void;
  /** Default "How to use <name>". */
  title?: string;
  /** Beside the title (a "Setup 5 of 5" pill). */
  afterTitle?: ReactNode;
  /** The card header's action slot. */
  action?: ReactNode;
  id?: string;
}

/**
 * "How to use me": one card for any agent, a person's own assistant or a
 * company agent. What it does and does not do, how to reach it (in the app,
 * when available; each chat app with its handle and a link), and three things to
 * ask it, each opening the in-app chat with the words already typed. Plain
 * words only: no keys, scopes or ids.
 */
export function HowToUseMe({
  agent, kind = 'assistant', does, doesNot = [], examples, channels = [], chat, onRetry, onRepair, onTurnOn, onAccess, onTry, title, afterTitle, action, id,
}: HowToUseMeProps) {
  const chatWorks = chat.status === 'ready';
  const Icon = kind === 'assistant' ? ICONS.ai : ICONS.agent;
  const ChatIcon = ICONS.chats;

  return (
    <Card
      id={id}
      className="@container"
      title={title ?? `How to use ${agent.name}`}
      icon={<Icon size={16} />}
      afterTitle={afterTitle}
      action={action}
    >
      <div className="grid grid-cols-1 gap-6 wrap-anywhere @[38rem]:grid-cols-2">
        <div className="space-y-4">
          <div>
            <h3 className="text-xs font-medium text-zinc-400">What it does</h3>
            <ul className="mt-2 space-y-1.5">
              {does.map((line) => (
                <li key={line} className="flex items-start gap-2 text-sm text-zinc-200">
                  <Check size={14} className="mt-0.5 flex-shrink-0 text-emerald-400" aria-hidden="true" />
                  <span>{line}</span>
                </li>
              ))}
            </ul>
          </div>
          {doesNot.length > 0 && (
            <div>
              <h3 className="text-xs font-medium text-zinc-400">What it won&apos;t do</h3>
              <ul className="mt-2 space-y-1.5">
                {doesNot.map((line) => (
                  <li key={line} className="flex items-start gap-2 text-sm text-zinc-400">
                    <Minus size={14} className="mt-0.5 flex-shrink-0 text-zinc-500" aria-hidden="true" />
                    <span>{line}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>

        <div className="space-y-4">
          <div>
            <h3 className="text-xs font-medium text-zinc-400">Where to reach it</h3>
            <ul className="mt-2 divide-y divide-white/[0.04] rounded-lg bg-white/[0.03]">
              <li className="flex flex-wrap items-center gap-3 px-3 py-2.5">
                <span className="flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-lg bg-white/[0.06] text-zinc-300" aria-hidden="true">
                  <ChatIcon size={15} />
                </span>
                <div className="min-w-0 flex-1 basis-20">
                  <p className="text-sm font-medium text-zinc-100">In the app</p>
                  <p role={chat.status === 'loading' ? undefined : 'status'} className="text-xs text-zinc-400">{chat.words}</p>
                </div>
                {chat.status === 'loading' && (
                  <Skeleton label="Checking chat" className="shrink-0"><Bone className="h-7 w-20 rounded-lg" /></Skeleton>
                )}
                {chat.status === 'failed' && <Button size="sm" variant="secondary" onClick={onRetry}>Try again</Button>}
                {chat.status === 'unavailable' && chat.repair && <Button size="sm" variant="secondary" onClick={onRepair}>Open Settings</Button>}
                {chat.status === 'off' && chat.fix === 'settings' && <Button size="sm" variant="secondary" onClick={onRepair}>Open Settings</Button>}
                {chat.status === 'off' && chat.fix === 'switch' && onTurnOn && <Toggle size="sm" checked={false} onChange={onTurnOn} aria-label={CHAT_SWITCH_LABEL} />}
                {chat.status === 'missing' && onAccess && <Button size="sm" variant="secondary" onClick={onAccess}>Who can use it</Button>}
                {chatWorks && (
                  <Button size="sm" variant="secondary" onClick={() => openAsk({ agentId: agent.id, context: null })}>Chat now</Button>
                )}
              </li>
              {channels.map((channel) => (
                <li key={`${channel.provider}:${channel.handle ?? channel.label}`} className="flex flex-wrap items-center gap-3 px-3 py-2.5">
                  <ProviderLogo provider={channel.provider} label={channel.label} size="md" tile decorative
                    badge={channel.linked === undefined ? undefined : channel.linked ? 'done' : 'waiting'} />
                  <div className="min-w-0 flex-1 basis-20">
                    <p className="flex min-w-0 flex-wrap items-center gap-x-2 text-sm font-medium text-zinc-100">
                      <span>{channel.label}</span>
                      {channel.handle && <span className="truncate font-normal text-zinc-300">{channel.handle}</span>}
                    </p>
                    {(channel.note || channel.linked !== undefined) && (
                      <p className="truncate text-xs text-zinc-500">
                        {channel.note ?? (channel.linked ? 'Your account is linked' : 'Link your account to talk here')}
                      </p>
                    )}
                  </div>
                  {channel.linked && <Pill tone="good" icon={<Check size={11} aria-hidden="true" />}>Linked</Pill>}
                  {channel.openUrl && (
                    <Button size="sm" variant="ghost" href={channel.openUrl} target="_blank" rel="noreferrer"
                      icon={<ExternalLink size={13} aria-hidden="true" />} aria-label={`Open ${channel.label}`}>
                      Open
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          </div>

          <ExamplePrompts agentId={agent.id} examples={examples} chatWorks={chatWorks} onTry={onTry} />
        </div>
      </div>
    </Card>
  );
}

export function ExamplePrompts({ agentId, examples, chatWorks, onTry }: {
  agentId: string;
  examples: string[];
  chatWorks: boolean;
  onTry?: (example: string) => void;
}) {
  const { teamMemberId } = useAuth();
  const tries = examples.slice(0, 3);
  if (!tries.length) return null;
  return (
    <div>
      <h3 className="text-xs font-medium text-zinc-400">Try asking</h3>
      <ul className="mt-2 space-y-2">
        {tries.map((example) => (
          <li key={example}>
            {chatWorks ? (
              <button
                type="button"
                onClick={() => { askWithText(agentId, example, teamMemberId); onTry?.(example); }}
                className="group flex w-full items-center gap-3 rounded-lg bg-white/[0.04] px-3 py-2.5 text-left text-sm text-zinc-200 transition-colors hover:bg-white/[0.07] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
              >
                <span className="min-w-0 flex-1 basis-20">&ldquo;{example}&rdquo;</span>
                <Send size={14} className="flex-shrink-0 text-zinc-500 transition-colors group-hover:text-brand-300" aria-hidden="true" />
                <span className="sr-only">Opens the chat with this typed in</span>
              </button>
            ) : (
              <p className="rounded-lg bg-white/[0.04] px-3 py-2.5 text-sm text-zinc-300">&ldquo;{example}&rdquo;</p>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
