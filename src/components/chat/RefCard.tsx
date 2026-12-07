'use client';

import { useRef } from 'react';
import { Calendar, ChevronRight } from 'lucide-react';
import type { AppChatRefItem } from '@/lib/chat/app-chat';
import { formatCalendarDay } from '@/lib/time-format';
import { Avatar } from '@/components/ui/Avatar';
import { Pill, type PillTone } from '@/components/ui/Pill';
import { RefIcon, refKindWord } from './RefPicker';

/**
 * The one compact row under an answer that names exactly one record (a task,
 * project or initiative): icon, name, status, assignee, due date and a
 * chevron, 40px, the whole row a button. A task or initiative opens beside
 * the chat; a project opens its preview. Two or more records get no row:
 * the ref links in the text are enough (where each opens: DESIGN.md Rule 1).
 */

const STATUS: Record<string, { label: string; tone: PillTone }> = {
  backlog: { label: 'Backlog', tone: 'neutral' },
  todo: { label: 'To do', tone: 'neutral' },
  in_progress: { label: 'In progress', tone: 'info' },
  in_review: { label: 'In review', tone: 'waiting' },
  done: { label: 'Done', tone: 'good' },
  active: { label: 'Active', tone: 'info' },
  completed: { label: 'Completed', tone: 'good' },
  archived: { label: 'Archived', tone: 'neutral' },
  planned: { label: 'Planned', tone: 'neutral' },
  paused: { label: 'Paused', tone: 'waiting' },
};

/** A record's status as its Pill: words and tone. */
export function refStatus(status: string | null): { label: string; tone: PillTone } | null {
  if (!status) return null;
  return STATUS[status] ?? { label: status.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase()), tone: 'neutral' };
}

export function RefCard({ item, onOpen }: { item: AppChatRefItem; /** Opens it; gets the row, for a preview anchored to it. */ onOpen?: (item: AppChatRefItem, anchor: HTMLElement) => void }) {
  const row = useRef<HTMLButtonElement>(null);
  const status = refStatus(item.status);
  return (
    <button
      ref={row}
      type="button"
      onClick={() => { if (row.current) onOpen?.(item, row.current); }}
      aria-label={`Open ${refKindWord(item.kind).toLowerCase()} ${item.name}`}
      className="flex h-10 w-full min-w-[240px] max-w-sm items-center gap-2 rounded-xl bg-white/[0.03] px-2.5 text-left ring-1 ring-inset ring-white/[0.07] transition-colors hover:bg-white/[0.06] focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
    >
      <RefIcon kind={item.kind} size={13} className="text-zinc-400" />
      <span className="min-w-0 flex-1 truncate text-sm font-medium text-zinc-100">{item.name}</span>
      {status && <Pill tone={status.tone} dot>{status.label}</Pill>}
      {item.assignee && <Avatar name={item.assignee.name} src={item.assignee.avatar ?? undefined} id={item.assignee.id} size="xs" />}
      {item.due_date && (
        <span className="inline-flex flex-shrink-0 items-center gap-1 text-[11px] tabular-nums text-zinc-400">
          <Calendar size={11} aria-hidden="true" />
          {formatCalendarDay(item.due_date)}
        </span>
      )}
      <ChevronRight size={14} aria-hidden="true" className="flex-shrink-0 text-zinc-500" />
    </button>
  );
}
