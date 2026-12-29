'use client';

import { memo, type ComponentType } from 'react';
import { Check, CircleHelp, Clock, Flame, FolderCheck, Mail, Paperclip, Reply, ShieldAlert, Video } from 'lucide-react';
import { useApproved } from '@/components/inbox/assistant';
import { Avatar } from '@/components/ui/Avatar';
import { IconButton } from '@/components/ui/IconButton';
import { Pill, type PillTone } from '@/components/ui/Pill';
import { SelectCheckbox } from '@/components/ui/SelectionBar';
import { Tooltip } from '@/components/ui/Tooltip';
import type { InboxThreadSummary } from '@/lib/communications/inbox-types';
import { rowWaiting } from '@/lib/communications/inbox-optimistic';
import { waitsOnYou } from '@/lib/communications/inbox-view';
import { warmRead } from '@/lib/query-cache';
import { inboxThreadRead, useIntent } from '@/lib/reads';
import { formatFull } from '@/lib/time-format';
import { ApprovedNote, PlanPeek } from './PlanPeek';
import { meetingLine, quietLine, rowPill, shortAgo, type PillKind, type RowPill, type SortIssue } from './row-words';

/** What a row can ask of the list. The same functions for the list's whole life, so a row never renders for them. */
export interface RowHandlers {
  open: (id: string) => void;
  done: (id: string) => void;
  toggle: (id: string, range?: boolean) => void;
  /** Ticks this row and starts selecting. */
  startWith: (id: string) => void;
}

interface InboxRowProps {
  thread: InboxThreadSummary;
  active: boolean;
  checked: boolean;
  selecting: boolean;
  searching: boolean;
  /** Set when nobody sorts its inbox. */
  issue: SortIssue;
  /** Null on no project, and inside a project, where naming it says nothing. */
  projectName: string | null;
  projectColor: string | undefined;
  isDemo: boolean;
  on: RowHandlers;
}

const PILL: Record<Exclude<PillKind, 'plan'>, { tone: PillTone; icon: ComponentType }> = {
  question: { tone: 'waiting', icon: CircleHelp },
  reply: { tone: 'waiting', icon: Reply },
  reply_needed: { tone: 'waiting', icon: Reply },
  unread: { tone: 'waiting', icon: Clock },
  project: { tone: 'info', icon: FolderCheck },
  sorting: { tone: 'neutral', icon: CircleHelp },
};

const COUNT = 'inline-flex flex-shrink-0 items-center gap-1 text-[11px] font-normal tabular-nums text-zinc-400';

/** One conversation in the list. Memoised: typing in search or ticking a row leaves the others alone. */
export const InboxRow = memo(function InboxRow({ thread, active, checked, selecting, searching, issue, projectName, projectColor, isDemo, on }: InboxRowProps) {
  // Pointing at a row warms its conversation, so it (and its plan) opens with its words.
  const intent = useIntent();
  const approved = useApproved(thread.id);
  const waiting = waitsOnYou(rowWaiting(thread));
  const pill = rowPill(thread, waiting, issue);
  const quiet = quietLine(thread, !waiting && approved === null, searching);
  const name = thread.meeting ? thread.meeting.title || 'Untitled meeting' : thread.sender?.name || thread.sender?.address || 'Unknown sender';
  const what = thread.meeting ? name : thread.subject || name;
  const open = () => on.open(thread.id);
  const press = () => (selecting ? on.toggle(thread.id) : open());
  return (
    <li
      data-thread-id={thread.id}
      className={`group relative flex items-start gap-1 rounded-xl transition-colors ${
        checked ? 'bg-brand-500/[0.08]'
          : active ? 'bg-white/[0.07] shadow-[inset_0_1px_0_rgba(255,255,255,0.06)] ring-1 ring-inset ring-white/[0.08]'
            : 'hover:bg-white/[0.035]'
      }`}
    >
      {/* The face, or its checkbox while selecting; pointing at the row or reaching it by keyboard shows the checkbox too. */}
      <span className="relative flex h-11 w-10 flex-shrink-0 items-center justify-center pl-2 pt-1">
        {selecting ? (
          <SelectCheckbox className="relative z-[1]" checked={checked} label={what} onToggle={(range) => on.toggle(thread.id, range)} />
        ) : (
          <>
            <span className="group-hover:invisible group-has-[:focus-visible]:invisible [@media(hover:none)]:visible!">
              {thread.meeting
                ? <span className="flex h-6 w-6 items-center justify-center rounded-full bg-white/[0.08] text-zinc-200"><Video size={13} aria-hidden="true" /><span className="sr-only">Meeting</span></span>
                : <Avatar name={name} size="sm" />}
            </span>
            <span className="absolute inset-0 z-[1] flex items-center justify-center pl-2 pt-1 opacity-0 group-hover:opacity-100 group-has-[:focus-visible]:opacity-100 [@media(hover:none)]:hidden">
              <SelectCheckbox checked={false} label={what} onToggle={() => on.startWith(thread.id)} />
            </span>
          </>
        )}
      </span>
      <div className="min-w-0 flex-1 pb-2.5 pl-1 pr-3">
        <button
          type="button"
          data-row-open=""
          onClick={press}
          {...intent(() => void warmRead(inboxThreadRead(thread.id, isDemo)))}
          aria-current={active ? 'true' : undefined}
          // Its click area is the whole row; what else can be pressed sits above it.
          className="block w-full min-w-0 pt-2.5 text-left after:absolute after:inset-0 after:rounded-xl focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-brand-500"
        >
          <span className="flex items-baseline justify-between gap-2">
            <span className={`flex min-w-0 items-center gap-1.5 text-sm ${waiting ? 'font-semibold text-white' : 'font-medium text-zinc-300'}`}>
              <span className="truncate">{name}</span>
              {thread.impostor && waiting && (
                <Tooltip inline content={<span className="block max-w-xs whitespace-normal">{thread.impostor.label}. {thread.impostor.reason}</span>}>
                  <span className="relative z-[1] inline-flex align-middle text-amber-300"><ShieldAlert size={13} aria-hidden="true" /><span className="sr-only">{thread.impostor.label}</span></span>
                </Tooltip>
              )}
              {thread.urgent && waiting && <span className="flex flex-shrink-0 text-red-300"><Flame size={13} aria-hidden="true" /><span className="sr-only">Urgent</span></span>}
              {!thread.meeting && thread.message_count > 1 && (
                <span className={COUNT}><Mail size={11} aria-hidden="true" />{thread.message_count}<span className="sr-only"> emails</span></span>
              )}
              {!thread.meeting && thread.attachment_count > 0 && (
                <span className={COUNT}><Paperclip size={11} aria-hidden="true" />{thread.attachment_count}<span className="sr-only"> {thread.attachment_count === 1 ? 'attachment' : 'attachments'}</span></span>
              )}
              {waiting && <span className="sr-only">, waits on you</span>}
            </span>
            <time dateTime={thread.last_message_at} className="flex-shrink-0 text-xs tabular-nums text-zinc-400">
              {shortAgo(thread.last_message_at)}
              <span className="sr-only">, {formatFull(thread.last_message_at)}</span>
            </time>
          </span>
          <span className={`mt-0.5 block truncate text-sm ${waiting ? 'text-zinc-200' : 'text-zinc-400'}`}>
            {thread.meeting ? meetingLine(thread.meeting.starts_at, thread.meeting.ends_at) : thread.subject || '(no subject)'}
          </span>
          {quiet && <span className="mt-0.5 block truncate text-xs text-zinc-400">{quiet}</span>}
        </button>
        {(pill || approved !== null) && (
          <span className="mt-1.5 flex min-w-0 items-center gap-2 pr-6">
            {pill?.kind === 'plan' ? <PlanPeek thread={thread} label={pill.label} isDemo={isDemo} onOpen={open} />
              : pill ? <StatusPill pill={pill} onPress={press} />
                : <ApprovedNote thread={thread} count={approved!} isDemo={isDemo} onOpen={open} />}
            {projectName && (
              <span className="flex min-w-0 items-center gap-1.5 text-[11px] text-zinc-400">
                <span className="h-1.5 w-1.5 flex-shrink-0 rounded-full" style={{ backgroundColor: projectColor ?? 'currentColor' }} aria-hidden="true" />
                <span className="truncate">{projectName}</span>
              </span>
            )}
          </span>
        )}
      </div>
      {!selecting && waiting && thread.can_triage !== false && (
        <span className="absolute bottom-1.5 right-1.5 z-[1] opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100 [@media(hover:none)]:hidden">
          <IconButton size="sm" label={`Done: ${name}`} icon={<Check />} onClick={() => on.done(thread.id)} />
        </span>
      )}
    </li>
  );
});

function StatusPill({ pill, onPress }: { pill: RowPill; onPress: () => void }) {
  const { tone, icon: Icon } = PILL[pill.kind as Exclude<PillKind, 'plan'>];
  const face = <Pill tone={tone} icon={<Icon />}>{pill.label}{pill.hint && <span className="sr-only">. {pill.hint}</span>}</Pill>;
  if (!pill.hint) return face;
  return (
    <Tooltip content={<span className="block max-w-xs whitespace-normal">{pill.hint}</span>}>
      {/* Above the row's click area so its hint shows; a press still goes to the row. */}
      <span className="relative z-[1] flex flex-shrink-0 cursor-pointer" onClick={onPress}>{face}</span>
    </Tooltip>
  );
}
