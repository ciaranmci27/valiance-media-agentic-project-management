'use client';

import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { ArrowLeft, Search, Settings2 } from 'lucide-react';
import { useRead, loadRead, warmRead } from '@/lib/query-cache';
import { appChatSettingsRead, appChatThreadRead, appChatsOpenAgent, appChatsRead } from '@/lib/reads';
import { workspaceApi } from '@/lib/agent-workspace';
import { formatAgo } from '@/lib/time-format';
import { chatProviderLabel } from '@/lib/chat/types';
import { plainPreview, type AppChatSearchHit, type AppChatSettingsView, type AppChatSummary } from '@/lib/chat/app-chat';
import { Header } from '@/components/layout/Header';
import { AgentAvatar } from '@/components/agent/AgentAvatar';
import { EmptyState } from '@/components/ui/EmptyState';
import { GroupLabel } from '@/components/ui/GroupLabel';
import { IconButton } from '@/components/ui/IconButton';
import { Popover } from '@/components/ui/Popover';
import { ProviderLogo } from '@/components/ui/ProviderLogo';
import { TextInput } from '@/components/ui/inputs/TextInput';
import { Toggle } from '@/components/ui/Toggle';
import { Tooltip } from '@/components/ui/Tooltip';
import { PanelDock, useDockSlot } from '@/components/ui/panel-stack';
import { closeRecord } from '@/lib/panels';
import { toast } from '@/components/ui/Toast';
import { ICONS } from '@/lib/icons';
import { ChatThread } from './ChatThread';
import { ChatPreview } from './AgentChooser';
import { agentLine, chatPresence } from './chat-ui';
import { isMacPlatform, readLast } from './AskPanel';

/**
 * AI > Chats (/ai/chat): every conversation with an agent in one place. The
 * list on the left (your assistant first, then whoever you talked to last:
 * the last message, when, its channel, a dot for unread answers) with search
 * across your messages; the conversation on the right, the same thread as
 * the Ask panel. On a phone the list, then the conversation with a way back.
 * ?agent= names the open one, so a link opens it; ?agent=..&task=.. opens a
 * task beside it.
 *
 * From 1280px a task or initiative opened from the conversation docks as a
 * third column inside the card (PanelDock: not modal, keep typing about it),
 * and the list folds to a rail of avatars until it closes; narrower, it
 * opens over the conversation in the panel stack. Picking another chat
 * closes it. Ctrl/Cmd+F with nothing else focused searches the open
 * conversation (inside the conversation, the thread hears it itself).
 */
const WIDE = '(min-width: 1024px)';

export function ChatsPage() {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const agentParam = searchParams.get('agent');
  const { data: chats, loading, failed, reload } = useRead(appChatsRead(false));
  const list = useMemo(() => chats ?? [], [chats]);
  const [query, setQuery] = useState('');
  const [searchingThread, setSearchingThread] = useState(false);
  // The answer for the words it was asked for: older words' answers are never shown.
  const [found, setFound] = useState<{ q: string; hits: AppChatSearchHit[] } | null>(null);
  const term = query.trim();
  const hits = term.length < 2 ? null : found?.q === term ? found.hits : [];
  const searching = term.length >= 2 && found?.q !== term;

  // The named chat opens at once (its thread reads on its own); once the list is in, only one of yours.
  const selected = agentParam && (!chats || list.some((chat) => chat.agent.id === agentParam)) ? agentParam : null;
  // On a wide screen something is always open: the first chat when none is named.
  // Read at once (the page renders only in the browser, after sign-in), so a phone never paints the split first.
  const [wide, setWide] = useState(() => window.matchMedia(WIDE).matches);
  useEffect(() => {
    const media = window.matchMedia(WIDE);
    const update = () => setWide(media.matches);
    update();
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, []);
  const [last] = useState(() => readLast());
  // ?agent= and the last one opened win; else the server's pick (open_agent_id), else the first.
  const fallback = chats ? (list.find((chat) => chat.agent.id === last) ?? list.find((chat) => chat.agent.id === appChatsOpenAgent()) ?? list[0])?.agent.id ?? null : last;
  // A first visit (nothing named, nothing remembered) on a wide screen: the server's pick starts reading the
  // moment the list answers, not a render later.
  const firstVisit = useRef(!agentParam && !last && wide);
  useEffect(() => {
    if (!firstVisit.current) return;
    firstVisit.current = false;
    void warmRead(appChatsRead(false)).then((answer) => {
      const id = appChatsOpenAgent();
      if (answer && id) void warmRead(appChatThreadRead(id));
    });
  }, []);
  const open = selected ?? (wide ? fallback : null);
  const openChat = list.find((chat) => chat.agent.id === open) ?? null;
  const { data: openThread } = useRead(open ? appChatThreadRead(open) : null);
  const openAgent = openChat?.agent ?? openThread?.agent ?? null;

  const pick = (id: string | null) => {
    setSearchingThread(false);
    // The record beside a conversation belongs to it: another chat closes it.
    if (id !== open) closeRecord();
    const next = new URLSearchParams(searchParams.toString());
    if (id !== open) { next.delete('task'); next.delete('initiative'); }
    if (id) next.set('agent', id);
    else next.delete('agent');
    router.replace(next.toString() ? `${pathname}?${next}` : pathname, { scroll: false });
  };

  // A record docked beside the conversation folds the list to a rail.
  const docked = useDocked();
  const rail = docked && wide;
  const conversation = useRef<HTMLElement>(null);
  const [mac] = useState(() => isMacPlatform());

  // Ctrl/Cmd+F with nothing focused (the page body) searches the open conversation; focus inside it is the thread's own.
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey || event.key.toLowerCase() !== 'f' || event.defaultPrevented) return;
      const active = document.activeElement;
      if (active && active !== document.body && active !== document.documentElement) return;
      event.preventDefault();
      const field = conversation.current?.querySelector<HTMLInputElement>('[data-thread-search] input');
      if (field) field.focus();
      else setSearchingThread(true);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  // Escape closes the record docked beside the chat (the overlay stack has its own Escape; the dock sits outside it).
  useEffect(() => {
    if (!docked) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      if (document.querySelector('[aria-modal="true"]')) return;
      const dock = document.querySelector('[data-panel-dock]');
      if (!dock?.childElementCount) return;
      event.preventDefault();
      closeRecord();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [docked]);

  // Search across your messages, a moment after typing stops.
  useEffect(() => {
    if (term.length < 2) return;
    const timer = window.setTimeout(() => {
      workspaceApi<{ results: AppChatSearchHit[] }>(`/api/workspace/app-chat/search?q=${encodeURIComponent(term)}`)
        .then((data) => setFound({ q: term, hits: data.results }))
        .catch(() => setFound({ q: term, hits: [] }));
    }, 250);
    return () => window.clearTimeout(timer);
  }, [term]);

  return (
    <div className="animate-fadeIn flex h-[100dvh] min-h-0 flex-col">
      <Header title="Chats" subtitle={<span className="hidden sm:inline">Talk to your assistant and company AI. What you say in Telegram, Slack or Discord shows here too.</span>} />
      <div className="flex min-h-0 flex-1 flex-col p-4 lg:p-6">
        <div className="glass-card flex min-h-0 flex-1 overflow-hidden rounded-xl">
          {/* The list */}
          {rail && (
            <nav aria-label="Chats" className="flex w-16 flex-shrink-0 flex-col items-center gap-1 overflow-y-auto border-r border-white/[0.06] py-3">
              {list.map((chat) => <RailItem key={chat.agent.id} chat={chat} active={chat.agent.id === open} onOpen={() => pick(chat.agent.id)} />)}
            </nav>
          )}
          <section aria-label="Chats" className={`${open && !wide ? 'hidden' : 'flex'} ${rail ? '!hidden' : ''} w-full min-w-0 flex-col border-white/[0.06] lg:flex lg:w-[340px] lg:flex-shrink-0 lg:border-r`}>
            <div className="flex h-16 flex-shrink-0 items-center gap-2 border-b border-white/[0.06] px-3">
              <TextInput
                aria-label="Search your chats"
                placeholder="Search your chats"
                value={query}
                onChange={setQuery}
                leftIcon={Search}
                clearable
                size="sm"
                className="min-w-0 flex-1"
              />
              <AwaySettings />
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto">
              {hits !== null ? (
                <SearchResults hits={hits} searching={searching} onOpen={(id) => { pick(id); }} onClear={() => setQuery('')} />
              ) : loading ? (
                <ListSkeleton />
              ) : failed ? (
                <EmptyState variant="error" compact title="Your chats did not load" description="Check your connection and try again." onRetry={reload} />
              ) : list.length === 0 ? (
                <EmptyState compact icon={<ICONS.agent />} title="No AI to talk to yet" description="Once you have an assistant, or a company agent is shared with you, it shows here." />
              ) : (
                <ul className="divide-y divide-white/[0.05]">
                  {list.map((chat) => <ChatRow key={chat.agent.id} chat={chat} active={chat.agent.id === open} onOpen={() => pick(chat.agent.id)} />)}
                </ul>
              )}
            </div>
          </section>

          {/* The conversation */}
          <section ref={conversation} aria-label="Conversation" className={`${open ? 'flex' : 'hidden'} min-w-0 flex-1 flex-col lg:flex`}>
            {open ? (
              <>
                <div className="flex h-16 flex-shrink-0 items-center gap-3 border-b border-white/[0.06] px-4 sm:px-5">
                  {!wide && <IconButton icon={<ArrowLeft />} label="All chats" onClick={() => pick(null)} />}
                  {openAgent ? (
                    <>
                      <span className="flex flex-shrink-0">{/* The avatar aligns itself to the top; this box keeps it centred in the header. */}<AgentAvatar id={openAgent.id} name={openAgent.name} src={openAgent.avatar} tone={openAgent.avatar_tone} size="sm" {...chatPresence(openAgent)} /></span>
                      <div className="min-w-0 flex-1">
                        <h2 className="truncate text-base font-semibold leading-snug text-white">{openAgent.name}</h2>
                        <p className="truncate text-xs text-zinc-400">{agentLine(openAgent)}</p>
                      </div>
                      <Tooltip content={<span className="inline-flex items-center gap-2">Search this conversation <kbd className="font-sans text-zinc-400">{mac ? '⌘F' : 'Ctrl F'}</kbd></span>} position="bottom">
                        <IconButton icon={<Search />} label="Search this conversation" tooltip={false} aria-keyshortcuts={mac ? 'Meta+F' : 'Control+F'} active={searchingThread} onClick={() => setSearchingThread((value) => !value)} />
                      </Tooltip>
                    </>
                  ) : (
                    <div className="flex flex-1 items-center gap-3" aria-hidden="true">
                      <span className="h-7 w-7 animate-pulse rounded-full bg-white/[0.06]" />
                      <span className="h-4 w-32 animate-pulse rounded bg-white/[0.06]" />
                    </div>
                  )}
                </div>
                <div className="min-h-0 flex-1">
                  <ChatThread key={open} agentId={open} agentHint={openAgent} autoFocus={wide} searchOpen={searchingThread} onSearchOpen={() => setSearchingThread(true)} onSearchClose={() => setSearchingThread(false)} />
                </div>
              </>
            ) : !loading && list.length > 0 ? (
              <EmptyState icon={<ICONS.ai />} title="Pick a chat" description="Choose who to talk to from the list." className="m-auto" />
            ) : null}
          </section>
          {/* A task or initiative opened from the conversation, docked beside it (1280px and up). */}
          <PanelDock className="flex w-[480px] flex-shrink-0 flex-col border-l border-white/[0.06]" />
        </div>
      </div>
    </div>
  );
}

/** Whether a record is docked beside the conversation right now (the dock has something in it). */
function useDocked(): boolean {
  const slot = useDockSlot();
  const subscribe = useMemo(() => (notify: () => void) => {
    if (!slot) return () => {};
    const observer = new MutationObserver(notify);
    observer.observe(slot, { childList: true });
    return () => observer.disconnect();
  }, [slot]);
  return useSyncExternalStore(subscribe, () => !!slot && slot.childElementCount > 0, () => false);
}

/** One chat on the rail: its avatar, the unread dot, its name on hover. */
function RailItem({ chat, active, onOpen }: { chat: AppChatSummary; active: boolean; onOpen: () => void }) {
  const { agent, unread } = chat;
  return (
    <Tooltip content={agent.name} position="right">
      <button
        type="button"
        onClick={onOpen}
        aria-current={active ? 'true' : undefined}
        aria-label={unread ? `${agent.name}, ${unread} unread` : agent.name}
        className={`relative flex h-11 w-11 items-center justify-center rounded-xl transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 ${active ? 'bg-white/[0.08]' : 'hover:bg-white/[0.04]'}`}
      >
        <AgentAvatar id={agent.id} name={agent.name} src={agent.avatar} tone={agent.avatar_tone} size="md" {...chatPresence(agent)} />
        {unread > 0 && <span className="absolute right-1 top-1 h-2 w-2 rounded-full bg-brand-400 ring-2 ring-surface-overlay" aria-hidden="true" />}
      </button>
    </Tooltip>
  );
}

function ChatRow({ chat, active, onOpen }: { chat: AppChatSummary; active: boolean; onOpen: () => void }) {
  const { agent, last_message: last, unread } = chat;
  return (
    <li>
      <button
        type="button"
        onClick={onOpen}
        aria-current={active ? 'true' : undefined}
        className={`flex w-full items-center gap-3 px-4 py-3 text-left transition-colors focus:outline-none focus-visible:bg-white/[0.06] ${active ? 'bg-white/[0.06]' : 'hover:bg-white/[0.03]'}`}
      >
        <AgentAvatar id={agent.id} name={agent.name} src={agent.avatar} tone={agent.avatar_tone} size="md" {...chatPresence(agent)} />
        <span className="min-w-0 flex-1">
          <span className="flex items-baseline gap-2">
            <span className={`truncate text-sm ${unread ? 'font-semibold text-white' : 'font-medium text-zinc-100'}`}>{agent.name}</span>
            {last && <time dateTime={last.at} className="ml-auto flex-shrink-0 text-[11px] tabular-nums text-zinc-500">{formatAgo(last.at)}</time>}
          </span>
          <span className="mt-0.5 flex items-center gap-1.5">
            {last && last.provider !== 'app' && <ProviderLogo provider={last.provider} size="xs" label={`Via ${chatProviderLabel(last.provider)}`} />}
            {last || agent.state === 'working'
              ? <ChatPreview chat={chat} className={`min-w-0 flex-1 truncate text-xs ${unread ? 'text-zinc-200' : 'text-zinc-400'}`} />
              : <span className="min-w-0 flex-1 truncate text-xs text-zinc-400">{agentLine(agent)}</span>}
            {unread > 0 && <span className="h-2 w-2 flex-shrink-0 rounded-full bg-brand-400" aria-label={`${unread} unread`} />}
          </span>
        </span>
      </button>
    </li>
  );
}

function SearchResults({ hits, searching, onOpen, onClear }: { hits: AppChatSearchHit[]; searching: boolean; onOpen: (agentId: string) => void; onClear: () => void }) {
  if (!hits.length) {
    return searching ? <ListSkeleton /> : <EmptyState variant="filtered" compact title="Nothing matches" description="Try other words." onClearFilters={onClear} />;
  }
  return (
    <div className="py-2">
      <GroupLabel className="px-4 pb-1">Messages</GroupLabel>
      <ul className="divide-y divide-white/[0.05]">
        {hits.map(({ agent, message }) => (
          <li key={message.id}>
            <button type="button" onClick={() => onOpen(agent.id)} className="flex w-full items-start gap-3 px-4 py-3 text-left transition-colors hover:bg-white/[0.03] focus:outline-none focus-visible:bg-white/[0.06]">
              <AgentAvatar id={agent.id} name={agent.name} src={agent.avatar} size="sm" />
              <span className="min-w-0 flex-1">
                <span className="flex items-baseline gap-2">
                  <span className="truncate text-sm font-medium text-zinc-100">{agent.name}</span>
                  <time dateTime={message.at} className="ml-auto flex-shrink-0 text-[11px] tabular-nums text-zinc-500">{formatAgo(message.at)}</time>
                </span>
                <span className="mt-0.5 line-clamp-2 text-xs text-zinc-400">{message.from === 'me' ? 'You: ' : ''}{plainPreview(message.text)}</span>
              </span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

function ListSkeleton() {
  return (
    <div className="space-y-1 p-2" aria-hidden="true">
      {[0, 1, 2].map((i) => (
        <div key={i} className="flex items-center gap-3 px-2 py-2.5">
          <div className="h-10 w-10 animate-pulse rounded-full bg-white/[0.06]" />
          <div className="flex-1 space-y-1.5">
            <div className="h-3.5 w-28 animate-pulse rounded bg-white/[0.06]" />
            <div className="h-3 w-40 animate-pulse rounded bg-white/[0.05]" />
          </div>
        </div>
      ))}
    </div>
  );
}

/** "Also send answers to my Telegram when I'm away": a switch that saves at once. */
function AwaySettings() {
  const anchor = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const { data: settings } = useRead(open ? appChatSettingsRead : null);
  const [saving, setSaving] = useState(false);
  const channel = settings?.away_channel ?? null;
  const toggle = async (on: boolean) => {
    setSaving(true);
    try {
      await workspaceApi<AppChatSettingsView>('/api/workspace/app-chat/settings', { method: 'PATCH', body: { away_forward: on } });
      await loadRead(appChatSettingsRead, { force: true });
    } catch (error) {
      toast('error', error instanceof Error ? error.message : 'Could not save');
    } finally {
      setSaving(false);
    }
  };
  return (
    <>
      <IconButton ref={anchor} size="sm" icon={<Settings2 />} label="Chat settings" onClick={() => setOpen((value) => !value)} aria-expanded={open} />
      <Popover anchorRef={anchor} open={open} onClose={() => setOpen(false)} width={300} className="rounded-lg border border-white/10 bg-surface-overlay p-4 shadow-[var(--shadow-overlay)]">
        {settings ? (
          <div className="flex items-start gap-3">
            {channel && <ProviderLogo provider={channel.provider} size="md" decorative className="mt-0.5" />}
            <Toggle
              checked={settings.away_forward}
              onChange={(on) => void toggle(on)}
              disabled={saving || !channel}
              label={channel ? `Also send answers to my ${channel.label} when I'm away` : 'Also send answers to my chat app when I\'m away'}
              description={channel
                ? 'When you haven\'t had the chat open for a minute. Only the answer goes, never what you wrote.'
                : 'Link Telegram, Slack or Discord in AI > Your assistant first.'}
            />
          </div>
        ) : (
          <div className="h-10 animate-pulse rounded bg-white/[0.05]" aria-hidden="true" />
        )}
      </Popover>
    </>
  );
}
