'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { CheckSquare, ChevronDown, ChevronRight, FolderKanban, Search, X } from 'lucide-react';
import { contextLabel, plainPreview, type AppChatAgent, type AppChatContext, type AppChatSettingsView, type AppChatSummary } from '@/lib/chat/app-chat';
import { loadRead, setReadData, useRead } from '@/lib/query-cache';
import { appChatSettingsRead } from '@/lib/reads';
import { workspaceApi } from '@/lib/agent-workspace';
import { AI_SECTION_HREFS } from '@/lib/ai-home';
import { ProviderLogo } from '@/components/ui/ProviderLogo';
import { toast } from '@/components/ui/Toast';
import { formatAgo } from '@/lib/time-format';
import { AgentAvatar } from '@/components/agent/AgentAvatar';
import { GroupLabel } from '@/components/ui/GroupLabel';
import { RowActionsMenu, type RowAction } from '@/components/ui/RowActionsMenu';
import { Tooltip } from '@/components/ui/Tooltip';
import { ICONS } from '@/lib/icons';
import { agentLine, agentRole, chatPresence } from './chat-ui';

/**
 * Who to ask, as the Ask panel's first screen: your assistant first (or a
 * way to set one up), then each company agent you may message, each with its
 * face, name, what it does, how it is, the last message with it and a dot
 * for answers you have not read. Arrow keys move, Enter opens. Shown when
 * Ask opens with no conversation this session, from a task's Ask AI, and
 * from the conversation header (the agent's name is the switcher).
 */
export function AgentChooser({ chats, selected, context, onClearContext, onPick }: {
  chats: AppChatSummary[];
  /** The agent to start on (the one you were talking to). */
  selected: string | null;
  context: AppChatContext | null;
  onClearContext?: () => void;
  onPick: (agentId: string) => void;
}) {
  const [query, setQuery] = useState('');
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return q ? chats.filter((chat) => chat.agent.name.toLowerCase().includes(q) || (chat.agent.role ?? '').toLowerCase().includes(q)) : chats;
  }, [chats, query]);
  const assistants = shown.filter((chat) => chat.agent.kind === 'assistant');
  const company = shown.filter((chat) => chat.agent.kind === 'company');
  const hasAssistant = chats.some((chat) => chat.agent.kind === 'assistant');
  const list = useRef<HTMLDivElement>(null);

  // Focus starts on the agent you were talking to, else the first.
  useEffect(() => {
    const root = list.current;
    if (!root) return;
    const start = (selected && root.querySelector<HTMLElement>(`[data-agent="${selected}"]`)) || root.querySelector<HTMLElement>('[data-agent]');
    start?.focus({ preventScroll: false });
  }, [selected, chats.length]);

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    const items = [...(list.current?.querySelectorAll<HTMLElement>('[data-agent]') ?? [])];
    if (!items.length) return;
    event.preventDefault();
    const at = items.indexOf(document.activeElement as HTMLElement);
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1
      : event.key === 'ArrowDown' ? Math.min(items.length - 1, at + 1) : Math.max(0, at - 1);
    items[next]?.focus();
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      {(context || chats.length > 8) && (
        <div className="flex flex-shrink-0 flex-col gap-2 border-b border-white/[0.06] px-4 py-3 sm:px-5">
          {context && (
            <span className="inline-flex max-w-full items-center gap-1.5 self-start rounded-md bg-white/[0.04] py-0.5 pl-1.5 pr-0.5 text-xs font-medium text-zinc-300 ring-1 ring-inset ring-white/[0.07]">
              {context.kind === 'task' ? <CheckSquare size={12} aria-hidden="true" className="flex-shrink-0 text-zinc-400" /> : <FolderKanban size={12} aria-hidden="true" className="flex-shrink-0 text-zinc-400" />}
              <span className="truncate">{contextLabel(context)}</span>
              {onClearContext && (
                <button type="button" onClick={onClearContext} aria-label={`Stop asking about ${context.name}`} className="rounded p-0.5 text-zinc-500 hover:bg-white/[0.06] hover:text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500">
                  <X size={12} aria-hidden="true" />
                </button>
              )}
            </span>
          )}
          {chats.length > 8 && (
            <label className="flex items-center gap-2 rounded-input border border-input-border bg-input-bg px-2.5 py-[5px] text-xs text-input-text focus-within:border-input-border-focus">
              <Search size={13} className="text-zinc-500" aria-hidden="true" />
              <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Find an agent" aria-label="Find an agent"
                className="min-w-0 flex-1 bg-transparent outline-none placeholder:text-input-text-placeholder" />
            </label>
          )}
        </div>
      )}
      <div ref={list} onKeyDown={onKeyDown} className="min-h-0 flex-1 overflow-y-auto py-2" role="list" aria-label="Who to ask">
        {(assistants.length > 0 || (!hasAssistant && !query)) && <GroupLabel className="px-4 pb-1 pt-2 sm:px-5">Your assistant</GroupLabel>}
        {assistants.map((chat) => <ChooserRow key={chat.agent.id} chat={chat} current={chat.agent.id === selected} onPick={onPick} />)}
        {!hasAssistant && !query && (
          <Link href="/assistant" className="flex items-center gap-3 px-4 py-3 text-left transition-colors hover:bg-white/[0.04] focus:outline-none focus-visible:bg-white/[0.06] sm:px-5">
            <span className="flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-full bg-white/[0.05] text-brand-300 ring-1 ring-inset ring-white/[0.08]">
              <ICONS.ai size={18} aria-hidden="true" />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block text-sm font-medium text-zinc-100">Set up your assistant</span>
              <span className="block truncate text-xs text-zinc-400">Your own AI that remembers, reminds and answers about your work</span>
            </span>
            <ChevronRight size={16} className="flex-shrink-0 text-zinc-500" aria-hidden="true" />
          </Link>
        )}
        {company.length > 0 && <GroupLabel className="px-4 pb-1 pt-4 sm:px-5">Company AI</GroupLabel>}
        {company.map((chat) => <ChooserRow key={chat.agent.id} chat={chat} current={chat.agent.id === selected} onPick={onPick} />)}
        {shown.length === 0 && query && <p className="px-5 py-3 text-xs text-zinc-400">No agent by that name</p>}
      </div>
    </div>
  );
}

function ChooserRow({ chat, current, onPick }: { chat: AppChatSummary; current: boolean; onPick: (id: string) => void }) {
  const { agent, last_message: last, unread } = chat;
  return (
    <div role="listitem">
      <button
        type="button"
        data-agent={agent.id}
        onClick={() => onPick(agent.id)}
        aria-current={current ? 'true' : undefined}
        className={`flex w-full items-center gap-3 px-4 py-3 text-left transition-colors focus:outline-none focus-visible:bg-white/[0.08] sm:px-5 ${current ? 'bg-white/[0.05] shadow-none! backdrop-blur-none!' : 'hover:bg-white/[0.04]'}`}
      >
        <AgentAvatar id={agent.id} name={agent.name} src={agent.avatar} tone={agent.avatar_tone} size="md" {...chatPresence(agent)} />
        <span className="min-w-0 flex-1">
          <span className="flex items-baseline gap-2">
            <span className={`truncate text-sm ${unread ? 'font-semibold text-white' : 'font-medium text-zinc-100'}`}>{agent.name}</span>
            {last && <time dateTime={last.at} className="ml-auto flex-shrink-0 text-[11px] tabular-nums text-zinc-500">{formatAgo(last.at)}</time>}
          </span>
          <span className="block truncate text-xs text-zinc-400">{agentLine(agent)}</span>
          {last && <ChatPreview chat={chat} className="mt-0.5 block truncate text-xs text-zinc-500" />}
        </span>
        {unread > 0 && <span className="h-2 w-2 flex-shrink-0 rounded-full bg-brand-400" aria-label={`${unread} unread`} />}
      </button>
    </div>
  );
}

/** The last message with an agent in one line, or, while it works on yours, the typing dots alone (the words for screen readers). */
export function ChatPreview({ chat, className }: { chat: AppChatSummary; className?: string }) {
  const { agent, last_message: last } = chat;
  if (agent.state === 'working') {
    return (
      <span className={`${className ?? ''} inline-flex items-center gap-1.5`}>
        <span className="inline-flex items-center gap-0.5" aria-hidden="true">
          <span className="typing-dot h-1 w-1 rounded-full bg-current" />
          <span className="typing-dot h-1 w-1 rounded-full bg-current" />
          <span className="typing-dot h-1 w-1 rounded-full bg-current" />
        </span>
        <span className="sr-only">Working on your message</span>
      </span>
    );
  }
  if (!last) return null;
  const waiting = last.from === 'me' && last.status === 'waiting';
  return (
    <span className={className}>
      {waiting && <span className="text-zinc-300">Waiting · </span>}
      {last.from === 'me' ? 'You: ' : ''}{plainPreview(last.text)}
    </span>
  );
}

/** Inside a conversation, the panel's title: the agent's name is the switcher ("Alexa" with a chevron opens the chooser), its role under it. */
export function AgentSwitcher({ agent, headingId, onSwitch, othersUnread }: {
  agent: AppChatAgent | null;
  headingId: string;
  onSwitch: () => void;
  othersUnread: boolean;
}) {
  return (
    <div className="flex min-w-0 flex-1 items-center gap-2.5">
      {agent ? (
        <AgentAvatar id={agent.id} name={agent.name} src={agent.avatar} tone={agent.avatar_tone} size="sm" {...chatPresence(agent)} />
      ) : (
        <span className="h-7 w-7 flex-shrink-0 animate-pulse rounded-full bg-white/[0.06]" aria-hidden="true" />
      )}
      <span className="flex min-w-0 flex-1 flex-col items-start">
        <button
          type="button"
          onClick={onSwitch}
          aria-label={agent ? `${agent.name}. Switch to another agent${othersUnread ? ', another agent has unread answers' : ''}` : 'Switch agent'}
          className="group -mx-1 flex min-w-0 max-w-full items-center gap-1 rounded-md px-1 text-left transition-colors hover:bg-white/[0.05] focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
        >
          <span id={headingId} className="truncate text-base font-semibold leading-snug text-white">{agent?.name ?? 'Ask'}</span>
          <span className="relative inline-flex flex-shrink-0">
            <ChevronDown size={16} aria-hidden="true" className="text-zinc-400 transition-colors group-hover:text-zinc-100" />
            {othersUnread && <span className="absolute -right-0.5 -top-0.5 h-2 w-2 rounded-full bg-brand-400 ring-2 ring-[var(--color-surface-raised)]" aria-hidden="true" />}
          </span>
        </button>
        {agent && <span className="max-w-full truncate text-xs text-zinc-400">{agentRole(agent)}</span>}
      </span>
    </div>
  );
}

/**
 * The More menu's away setting: "Answers to Telegram when away", a check
 * item that saves at once (shown on, put back with a toast if saving fails).
 * With no chat app linked it reads "Get answers on Telegram" and goes to
 * Chat accounts. Null until the setting has loaded.
 */
export function useAwayAction(): RowAction | null {
  const router = useRouter();
  const { data: settings } = useRead(appChatSettingsRead);
  const saving = useRef(false);
  if (!settings) return null;
  const channel = settings.away_channel;
  if (!channel) {
    return {
      label: 'Get answers on Telegram',
      icon: <ProviderLogo provider="telegram" size="sm" decorative />,
      divider: true,
      onClick: () => router.push(AI_SECTION_HREFS['chat-accounts']),
    };
  }
  const on = settings.away_forward;
  return {
    label: `Answers to ${channel.label} when away`,
    description: 'After a minute away. Only the answer, never your message.',
    icon: <ProviderLogo provider={channel.provider} size="sm" decorative />,
    divider: true,
    checked: on,
    onClick: () => {
      if (saving.current) return;
      saving.current = true;
      const put = (value: boolean) => setReadData(appChatSettingsRead, (current) => ({ ...(current ?? settings), away_forward: value }));
      put(!on);
      workspaceApi<AppChatSettingsView>('/api/workspace/app-chat/settings', { method: 'PATCH', body: { away_forward: !on } })
        .then(() => loadRead(appChatSettingsRead, { force: true }).catch(() => {}))
        .catch((error) => {
          put(on);
          toast('error', error instanceof Error ? error.message : 'Could not save');
        })
        .finally(() => { saving.current = false; });
    },
  };
}

/**
 * A conversation header's More menu (the horizontal dots, the same
 * RowActionsMenu as the message box's +): Search this conversation,
 * Open or Exit full screen, then the away setting (`useAwayAction`).
 * The header keeps at most two buttons: this and Close (the Ask panel),
 * or this alone (AI > Chats).
 */
export function ChatHeaderMenu({ actions }: { actions: RowAction[] }) {
  const Icon = ICONS.more;
  if (!actions.length) return null;
  return (
    <Tooltip content="More" position="bottom">
      <RowActionsMenu
        actions={actions}
        label="More for this conversation"
        icon={<Icon size={18} aria-hidden="true" />}
        triggerClassName="inline-flex h-8 w-8 flex-shrink-0 items-center justify-center p-0!"
      />
    </Tooltip>
  );
}
