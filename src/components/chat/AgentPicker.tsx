'use client';

import { useMemo, useRef, useState } from 'react';
import { Check, ChevronDown, Search } from 'lucide-react';
import type { AppChatSummary } from '@/lib/chat/app-chat';
import { AgentAvatar } from '@/components/agent/AgentAvatar';
import { GroupLabel } from '@/components/ui/GroupLabel';
import { Popover } from '@/components/ui/Popover';
import { agentLine, presenceOfChat } from './chat-ui';

/**
 * Who you are talking to, as the Ask panel's title: the agent's face, name
 * and how it is, opening a list of everyone you may write to (your
 * assistant first, then company AI), each with its state and a dot when it
 * has answers you have not read. A search field past eight.
 */
export function AgentPicker({ chats, agentId, onPick, headingId }: {
  chats: AppChatSummary[];
  agentId: string | null;
  onPick: (agentId: string) => void;
  headingId: string;
}) {
  const anchor = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const current = chats.find((chat) => chat.agent.id === agentId)?.agent ?? null;
  const othersUnread = chats.some((chat) => chat.agent.id !== agentId && chat.unread > 0);
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return q ? chats.filter((chat) => chat.agent.name.toLowerCase().includes(q) || (chat.agent.role ?? '').toLowerCase().includes(q)) : chats;
  }, [chats, query]);
  const assistants = shown.filter((chat) => chat.agent.kind === 'assistant');
  const company = shown.filter((chat) => chat.agent.kind === 'company');

  return (
    <>
      <button
        ref={anchor}
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-haspopup="menu"
        aria-expanded={open}
        disabled={chats.length === 0}
        className="-ml-1.5 flex min-w-0 max-w-full items-center gap-2.5 rounded-lg px-1.5 py-1 text-left transition-colors hover:bg-white/[0.05] focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 disabled:cursor-default disabled:hover:bg-transparent"
      >
        {current ? (
          <AgentAvatar id={current.id} name={current.name} src={current.avatar} tone={current.avatar_tone} size="sm" presence={presenceOfChat(current)} label={current.state_words ?? 'Ready'} />
        ) : (
          <span className="h-7 w-7 flex-shrink-0 animate-pulse rounded-full bg-white/[0.06]" aria-hidden="true" />
        )}
        <span className="min-w-0">
          <span id={headingId} className="flex items-center gap-1 text-base font-semibold leading-snug text-white">
            <span className="truncate">{current?.name ?? 'Ask'}</span>
            {chats.length > 1 && <ChevronDown size={16} className="flex-shrink-0 text-zinc-400" aria-hidden="true" />}
            {othersUnread && <span className="ml-0.5 h-2 w-2 flex-shrink-0 rounded-full bg-brand-400" aria-label="Unread answers from another agent" />}
          </span>
          {current && <span className="block truncate text-xs text-zinc-400">{agentLine(current)}</span>}
        </span>
      </button>
      <Popover anchorRef={anchor} open={open} onClose={() => setOpen(false)} align="start" width={300}
        className="rounded-lg border border-white/10 bg-surface-overlay py-1 shadow-[var(--shadow-overlay)]">
        {chats.length > 8 && (
          <div className="px-2 pb-1 pt-1">
            <label className="flex items-center gap-2 rounded-input border border-input-border bg-input-bg px-2.5 py-[5px] text-xs text-input-text focus-within:border-input-border-focus">
              <Search size={13} className="text-zinc-500" aria-hidden="true" />
              <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Find an agent" aria-label="Find an agent"
                className="min-w-0 flex-1 bg-transparent outline-none placeholder:text-input-text-placeholder" autoFocus />
            </label>
          </div>
        )}
        {assistants.length > 0 && <Section label="Your assistant" chats={assistants} agentId={agentId} onPick={(id) => { onPick(id); setOpen(false); }} />}
        {company.length > 0 && <Section label="Company AI" chats={company} agentId={agentId} onPick={(id) => { onPick(id); setOpen(false); }} />}
        {shown.length === 0 && <p className="px-3 py-2 text-xs text-zinc-400">No agent by that name</p>}
      </Popover>
    </>
  );
}

function Section({ label, chats, agentId, onPick }: { label: string; chats: AppChatSummary[]; agentId: string | null; onPick: (id: string) => void }) {
  return (
    <div className="py-1">
      <GroupLabel className="px-3 pb-1 pt-1">{label}</GroupLabel>
      {chats.map(({ agent, unread }) => (
        <button
          key={agent.id}
          type="button"
          role="menuitemradio"
          aria-checked={agent.id === agentId}
          onClick={() => onPick(agent.id)}
          className="flex w-full items-center gap-2.5 px-3 py-2 text-left transition-colors hover:bg-white/[0.05] focus:outline-none focus-visible:bg-white/[0.06]"
        >
          <AgentAvatar id={agent.id} name={agent.name} src={agent.avatar} tone={agent.avatar_tone} size="sm" presence={presenceOfChat(agent)} label={agent.state_words ?? 'Ready'} />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-sm font-medium text-zinc-100">{agent.name}</span>
            <span className="block truncate text-xs text-zinc-400">{agentLine(agent)}</span>
          </span>
          {unread > 0 && <span className="h-2 w-2 flex-shrink-0 rounded-full bg-brand-400" aria-label={`${unread} unread`} />}
          {agent.id === agentId && <Check size={14} className="flex-shrink-0 text-brand-300" aria-hidden="true" />}
        </button>
      ))}
    </div>
  );
}
