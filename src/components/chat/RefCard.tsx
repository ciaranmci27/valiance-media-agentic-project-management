'use client';

import { useMemo } from 'react';
import { useRouter } from 'next/navigation';
import { Calendar } from 'lucide-react';
import type { AppChatRefItem } from '@/lib/chat/app-chat';
import { useChatRefItems } from '@/lib/chat/app-chat-client';
import { REF_CARDS_MAX, refIdsIn } from '@/lib/chat/compose';
import { formatCalendarDay } from '@/lib/time-format';
import { Avatar } from '@/components/ui/Avatar';
import { Button } from '@/components/ui/Button';
import { Pill, type PillTone } from '@/components/ui/Pill';
import { RefIcon, refKindWord } from './RefPicker';

/**
 * What an answer points at, as cards under it: a task, project or
 * initiative it links to or names by id, each with its status, assignee and
 * due date, and Open (a task opens in its project's side panel). At most
 * three, then "and N more". Only records the person can open: the rest show
 * no card. Questions and approvals keep their own card (QuestionCard).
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

export function RefCards({ text, skip, onOpen }: { text: string; /** Ids already shown another way (an open question). */ skip?: ReadonlySet<string>; onOpen?: () => void }) {
  const ids = useMemo(() => refIdsIn(text).filter((id) => !skip?.has(id)), [text, skip]);
  const items = useChatRefItems(ids);
  const found = ids.map((id) => items.get(id)).filter((item): item is AppChatRefItem => !!item && item.kind !== 'person');
  if (!found.length) return null;
  const shown = found.slice(0, REF_CARDS_MAX);
  const more = found.length - shown.length;
  return (
    <div className="flex w-full min-w-[240px] max-w-sm flex-col gap-1.5">
      {shown.map((item) => <RefCard key={`${item.kind}:${item.id}`} item={item} onOpen={onOpen} />)}
      {more > 0 && <p className="px-1 text-[11px] text-zinc-500">and {more} more</p>}
    </div>
  );
}

export function RefCard({ item, onOpen }: { item: AppChatRefItem; onOpen?: () => void }) {
  const router = useRouter();
  const status = item.status ? STATUS[item.status] ?? { label: item.status.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase()), tone: 'neutral' as const } : null;
  const open = () => { router.push(item.path); onOpen?.(); };
  return (
    <div className="flex items-start gap-2.5 rounded-xl bg-white/[0.03] p-3 ring-1 ring-inset ring-white/[0.07]">
      <span className="mt-0.5 flex h-6 w-6 flex-shrink-0 items-center justify-center rounded-md bg-white/[0.05] text-zinc-400" aria-label={refKindWord(item.kind)}>
        <RefIcon kind={item.kind} size={13} />
      </span>
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-medium text-zinc-100">{item.name}</p>
        <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-zinc-400">
          {status && <Pill tone={status.tone} dot>{status.label}</Pill>}
          {item.meta && <span className="truncate">{item.meta}</span>}
          {item.assignee && (
            <span className="inline-flex min-w-0 items-center gap-1">
              <Avatar name={item.assignee.name} src={item.assignee.avatar ?? undefined} id={item.assignee.id} size="xs" />
              <span className="truncate">{item.assignee.name}</span>
            </span>
          )}
          {item.due_date && (
            <span className="inline-flex items-center gap-1 tabular-nums">
              <Calendar size={11} aria-hidden="true" />
              {formatCalendarDay(item.due_date)}
            </span>
          )}
        </div>
      </div>
      <Button variant="ghost" size="sm" onClick={open} aria-label={`Open ${item.name}`}>Open</Button>
    </div>
  );
}
