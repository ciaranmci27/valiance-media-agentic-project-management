'use client';

import { useMemo } from 'react';
import { useRouter } from 'next/navigation';
import { Calendar, ExternalLink } from 'lucide-react';
import type { AppChatRefItem } from '@/lib/chat/app-chat';
import { openLink, openRecord } from '@/lib/panels';
import { taskPath } from '@/lib/task-path';
import { formatCalendarDay } from '@/lib/time-format';
import { Avatar } from '@/components/ui/Avatar';
import { Button } from '@/components/ui/Button';
import { Pill } from '@/components/ui/Pill';
import { Popover } from '@/components/ui/Popover';
import { RefIcon, refKindWord } from './RefPicker';
import { refStatus } from './RefCard';

/**
 * A record named in a conversation, previewed (where it opens: DESIGN.md
 * Rule 1): on hover or keyboard focus of its ref link, and as the popover a project or person
 * opens with (they have no side panel). Kind and name, status, project,
 * assignee, due date, and one line of actions: Open (a task or initiative
 * opens beside the chat, never navigating away), or Open project / Open
 * profile, and Open in new tab.
 */

/** Where a record lives as a link (a task's own address; the rest as the server gave them). */
export const refHref = (item: Pick<AppChatRefItem, 'kind' | 'id' | 'path'>) => (item.kind === 'task' ? taskPath(item.id) : item.path);

/** Opens a task or initiative beside the conversation; false for a project or person (they open as a preview). */
export function openRefRecord(item: Pick<AppChatRefItem, 'kind' | 'id'>): boolean {
  if (item.kind === 'task') { openLink(taskPath(item.id)); return true; }
  if (item.kind === 'initiative') { openRecord({ kind: 'initiative', id: item.id }); return true; }
  return false;
}

export function RefPreview({ item, anchor, onClose, onPointerEnter, onPointerLeave }: {
  item: AppChatRefItem;
  anchor: HTMLElement;
  onClose: () => void;
  /** Hover previews stay open while the pointer is over them. */
  onPointerEnter?: () => void;
  onPointerLeave?: () => void;
}) {
  const router = useRouter();
  const anchorRef = useMemo(() => ({ current: anchor }), [anchor]);
  const status = refStatus(item.status);
  const href = refHref(item);
  const record = item.kind === 'task' || item.kind === 'initiative';
  const open = () => {
    onClose();
    if (!openRefRecord(item)) router.push(href);
  };
  return (
    <Popover anchorRef={anchorRef} open onClose={onClose} align="start" width={320} className="rounded-lg border border-white/10 bg-surface-overlay p-4 shadow-[var(--shadow-overlay)]">
      <div onPointerEnter={onPointerEnter} onPointerLeave={onPointerLeave} role="group" aria-label={`${refKindWord(item.kind)}: ${item.name}`}>
        <p className="flex items-center gap-1.5 text-[11px] text-zinc-400">
          <RefIcon kind={item.kind} size={12} />
          {refKindWord(item.kind)}
        </p>
        {item.kind === 'person' ? (
          <div className="mt-1.5 flex items-center gap-2.5">
            <Avatar name={item.name} src={item.avatar ?? undefined} id={item.id} size="md" />
            <div className="min-w-0">
              <p className="truncate text-sm font-semibold text-white">{item.name}</p>
              {item.meta && <p className="truncate text-xs text-zinc-400">{item.meta}</p>}
            </div>
          </div>
        ) : (
          <>
            <p className="mt-1 line-clamp-2 text-sm font-semibold text-white">{item.name}</p>
            <div className="mt-2 flex flex-wrap items-center gap-x-2.5 gap-y-1.5 text-xs text-zinc-400">
              {status && <Pill tone={status.tone} dot>{status.label}</Pill>}
              {item.meta && <span className="min-w-0 truncate">{item.meta}</span>}
              {item.assignee && (
                <span className="inline-flex min-w-0 items-center gap-1.5">
                  <Avatar name={item.assignee.name} src={item.assignee.avatar ?? undefined} id={item.assignee.id} size="xs" />
                  <span className="truncate">{item.assignee.name}</span>
                </span>
              )}
              {item.due_date && (
                <span className="inline-flex items-center gap-1 tabular-nums">
                  <Calendar size={12} aria-hidden="true" />
                  {formatCalendarDay(item.due_date)}
                </span>
              )}
            </div>
          </>
        )}
        <div className="mt-3 flex items-center gap-2">
          <Button variant="primary" size="sm" onClick={open}>
            {record ? 'Open' : item.kind === 'project' ? 'Open project' : 'Open profile'}
          </Button>
          <Button
            variant="ghost"
            size="sm"
            icon={<ExternalLink size={13} aria-hidden="true" />}
            onClick={() => { onClose(); window.open(href, '_blank', 'noopener'); }}
          >
            Open in new tab
          </Button>
        </div>
      </div>
    </Popover>
  );
}
