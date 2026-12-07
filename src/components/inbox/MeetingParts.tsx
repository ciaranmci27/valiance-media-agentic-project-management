'use client';

import { Fragment, useMemo, useState } from 'react';
import Link from 'next/link';
import { Bell, CalendarClock, ChevronDown, CircleSlash, ExternalLink, Loader2, PenLine, Plus, RefreshCw, Users, X } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { TextInput } from '@/components/ui/inputs/TextInput';
import { DateInput } from '@/components/ui/inputs/DateInput';
import { useRead } from '@/lib/query-cache';
import { inboxFileTextRead } from '@/lib/reads';
import {
  MEETING_PACKAGE_LABELS, type InboxAttachment, type InboxMeeting, type InboxPlanItem, type MeetingPackageKind,
} from '@/lib/communications/inbox-types';
import { formatDay, formatMeetingTime } from './inbox-badges';
import { PLAIN_SUGGESTION_REASONS } from '@/lib/communications/triage-policy';
import { usePending } from '@/lib/action-outbox';
import { PendingFailure, PendingMark } from '@/components/ui/PendingMark';
import { SelectCheckbox } from '@/components/ui/SelectionBar';
import { taskPath } from '@/lib/task-path';

/** Guests shown before "Show all": a long list folds. */
const ATTENDEES_SHOWN = 4;

/**
 * Under a meeting's title: when it ran, who organized it, who was invited
 * (folded when long), its Google Doc, and, once someone said so, who marked
 * it nothing to do.
 */
export function MeetingDetails({ meeting }: { meeting: InboxMeeting }) {
  const [allAttendees, setAllAttendees] = useState(false);
  const when = formatMeetingTime(meeting.starts_at, meeting.ends_at);
  const organizer = meeting.organizer;
  const guests = meeting.attendees;
  const shown = allAttendees ? guests : guests.slice(0, ATTENDEES_SHOWN);
  return (
    <div className="mt-2 min-w-0 space-y-1.5 text-xs text-zinc-300">
      <p className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
        {when && (
          <span className="inline-flex min-w-0 items-center gap-1.5">
            <CalendarClock size={13} className="flex-shrink-0 text-zinc-400" aria-hidden="true" />
            <span><span className="sr-only">When: </span>{when}</span>
          </span>
        )}
        {organizer && (
          <span className="min-w-0 max-w-full break-words [overflow-wrap:anywhere]">
            <span className="text-zinc-400">Organizer </span>
            {organizer.name ? <>{organizer.name} <span className="text-zinc-400">{organizer.address}</span></> : organizer.address}
          </span>
        )}
        {meeting.doc_url && (
          <a
            href={meeting.doc_url}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 rounded font-medium text-brand-300 hover:text-brand-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
          >
            Open in Google Docs
            <ExternalLink size={11} aria-hidden="true" />
            <span className="sr-only">(opens in a new tab)</span>
          </a>
        )}
      </p>
      {guests.length > 0 && (
        <div className="flex min-w-0 items-start gap-1.5">
          <Users size={13} className="mt-px flex-shrink-0 text-zinc-400" aria-hidden="true" />
          <div className="min-w-0 flex-1 break-words [overflow-wrap:anywhere]">
            <span className="sr-only">{guests.length} {guests.length === 1 ? 'attendee' : 'attendees'}: </span>
            <ul className="inline" aria-label="Attendees">
              {shown.map((person, index) => (
                <li key={person.address} className="inline">
                  {person.name ? <>{person.name} <span className="text-zinc-400">{person.address}</span></> : person.address}
                  {index < shown.length - 1 && <span aria-hidden="true">, </span>}
                </li>
              ))}
            </ul>
            {guests.length > ATTENDEES_SHOWN && (
              <button
                type="button"
                onClick={() => setAllAttendees((value) => !value)}
                aria-expanded={allAttendees}
                className="ml-1.5 inline-flex items-center gap-0.5 rounded font-medium text-brand-300 hover:text-brand-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
              >
                {allAttendees ? 'Show fewer' : `Show ${guests.length - ATTENDEES_SHOWN} more`}
                <ChevronDown size={12} className={`transition-transform motion-reduce:transition-none ${allAttendees ? 'rotate-180' : ''}`} aria-hidden="true" />
              </button>
            )}
          </div>
        </div>
      )}
      {meeting.dismissed && (
        <p className="flex min-w-0 items-start gap-2 rounded-lg bg-white/[0.04] px-2.5 py-1.5" role="status">
          <CircleSlash size={13} className="mt-px flex-shrink-0 text-zinc-400" aria-hidden="true" />
          <span className="min-w-0 break-words">
            Marked nothing to do by {meeting.dismissed.by?.name ?? 'someone'} on {formatDay(meeting.dismissed.at)}
          </span>
        </p>
      )}
    </div>
  );
}

/** A waiting suggestion, an email's or a meeting's: the plan item as the card shows it. */
export type MeetingSuggestion = InboxPlanItem;

/** What Change may edit before adding: a suggested task's title and due date, a reminder's title. */
export interface SuggestionEdits {
  title?: string;
  due_date?: string | null;
}

/** The line Nothing to do leaves, with its Undo while it is in reach. */
export interface SuggestionsOutcome {
  text: string;
  onUndo?: () => void;
  undoing: boolean;
}

/** The row's headline under its group: the title alone, without the "New task:" a group heading already says. */
function headline(item: MeetingSuggestion): string {
  if (item.type === 'create_task' || item.type === 'add_reminder') return item.title || item.label;
  // A task whose name is unknown keeps the whole label ("Comment on a task").
  if (item.type === 'comment') return item.label === 'Comment on a task' ? item.label : item.label.replace(/^Comment on /, '');
  return item.label;
}

/** A body longer than this folds to three lines with "Show more". */
const BODY_FOLD = 220;

/**
 * One suggestion waiting for an OK: what it is, why it waits, and Add,
 * Change (title and due date first) or Skip. Nothing exists until it is added.
 * Add and Skip act at once (the outbox saves them behind the scenes), so
 * nothing here locks or spins; a refusal shows under the row with Retry.
 * In select mode the row takes a checkbox and the bar acts for it.
 */
export function SuggestionRow({ item, onAdd, onSkip, busy, showProject, select, className = 'rounded-lg bg-white/[0.03] px-3 py-2.5' }: {
  item: MeetingSuggestion;
  onAdd?: (item: MeetingSuggestion, edits?: SuggestionEdits) => Promise<boolean>;
  onSkip?: (item: MeetingSuggestion) => Promise<void>;
  /** Something card-wide runs (Nothing to do): its buttons wait. */
  busy: boolean;
  showProject: boolean;
  /** Select mode: its checkbox, and a Shift+click for a range. */
  select?: { checked: boolean; onToggle: (range: boolean) => void };
  /** The row's own surface; inside a divided list it takes only padding. */
  className?: string;
}) {
  const changeable = !!onAdd && (item.type === 'create_task' || item.type === 'add_reminder');
  const [changing, setChanging] = useState(false);
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState(item.title ?? '');
  const [due, setDue] = useState(item.due_date ?? '');
  const [saving, setSaving] = useState(false);
  const pending = usePending(item.id);
  const spinner = <Loader2 size={12} className="animate-spin motion-reduce:animate-none" aria-hidden="true" />;
  const addChanged = () => {
    const edits: SuggestionEdits = {};
    if (title.trim() && title.trim() !== (item.title ?? '')) edits.title = title.trim();
    if (item.type === 'create_task' && (due || null) !== (item.due_date ?? null)) edits.due_date = due || null;
    // A failed add keeps the editor open with the edits, to try again.
    setSaving(true);
    void onAdd?.(item, edits).then((added) => { setSaving(false); if (added) setChanging(false); });
  };
  const name = headline(item);
  // Why it waits, when that says more than "a suggestion" (money, an unknown sender, a person set it).
  const reason = item.decision_reason && !PLAIN_SUGGESTION_REASONS.includes(item.decision_reason) ? item.decision_reason : null;
  // A comment's task opens where it lives, so the person can read it before adding to it.
  const taskHref = item.type === 'comment' && item.task_id && item.project_id ? taskPath(item.task_id) : null;
  const long = (item.body?.length ?? 0) > BODY_FOLD;
  // A group's piece sits a step in, under its parent, and says whose piece it is; who it is suggested for shows too.
  const indent = item.parent_item_id ? 'ml-5' : '';
  const meta = [
    item.parent_title ? `Subtask of ${item.parent_title}` : null,
    item.suggested_assignee ? `For: ${item.suggested_assignee.name}` : null,
    showProject ? item.project_name : null,
  ].filter(Boolean).join(' · ');
  return (
    <li className={`min-w-0 ${className} ${select?.checked ? 'bg-brand-500/[0.06]' : ''}`}>
      <div className={`flex flex-wrap items-start gap-x-3 gap-y-2 ${indent}`}>
        {select && <SelectCheckbox className="mt-0.5" checked={select.checked} label={item.label} onToggle={select.onToggle} />}
        {/* Phones: the text takes the whole row and the buttons wrap under it. */}
        <div className={`min-w-0 ${select ? 'flex-1' : 'basis-full sm:flex-1 sm:basis-0'}`}>
          <p className="break-words text-sm font-medium text-zinc-100 [overflow-wrap:anywhere]">
            {taskHref ? (
              <Link href={taskHref} className="rounded underline decoration-white/20 underline-offset-2 hover:text-brand-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500">
                {name}
              </Link>
            ) : name}
            {item.type === 'create_task' && item.due_date && (
              <span className="ml-2 inline-flex items-center gap-1 whitespace-nowrap rounded-md bg-white/[0.06] px-1.5 py-px align-middle text-[11px] font-normal text-zinc-300">
                <CalendarClock size={11} aria-hidden="true" />
                Due {formatDay(`${item.due_date}T12:00:00`)}
              </span>
            )}
            {item.type === 'add_reminder' && item.remind_on && (
              <span className="ml-2 inline-flex items-center gap-1 whitespace-nowrap rounded-md bg-white/[0.06] px-1.5 py-px align-middle text-[11px] font-normal text-zinc-300">
                <Bell size={11} aria-hidden="true" />
                {formatDay(`${item.remind_on}T12:00:00`)}
              </span>
            )}
          </p>
          {meta && <p className="mt-0.5 break-words text-[11px] text-zinc-400">{meta}</p>}
          {reason && <p className="mt-1 break-words text-xs text-zinc-300 [overflow-wrap:anywhere]">{reason}</p>}
          {item.body && (
            <div className="mt-1">
              <p className={`whitespace-pre-line break-words text-xs leading-relaxed text-zinc-300 [overflow-wrap:anywhere] ${long && !open ? 'line-clamp-3' : ''}`}>
                {item.body}
              </p>
              {long && (
                <button type="button" onClick={() => setOpen((value) => !value)} aria-expanded={open}
                  className="mt-0.5 rounded text-[11px] font-medium text-brand-300 hover:text-brand-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500">
                  {open ? 'Show less' : 'Show more'}
                </button>
              )}
            </div>
          )}
          {item.evidence && (
            <p className="mt-1 break-words text-[11px] italic text-zinc-400 [overflow-wrap:anywhere]">
              <span className="not-italic text-zinc-500">Said: </span>{item.evidence}
            </p>
          )}
        </div>
        {select && <span className="ml-auto flex-shrink-0"><PendingMark pending={pending} /></span>}
        {(onAdd || onSkip) && !changing && !select && (
          <span className="ml-auto flex flex-shrink-0 items-center gap-1">
            <PendingMark pending={pending} />
            {changeable && (
              <Button size="sm" variant="ghost" disabled={busy} onClick={() => setChanging(true)} aria-label={`Change: ${item.label}`}
                icon={<PenLine size={12} aria-hidden="true" />}>
                Change
              </Button>
            )}
            {onSkip && (
              <Button size="sm" variant="ghost" disabled={busy} onClick={() => void onSkip(item)} aria-label={`Skip: ${item.label}`}
                icon={<X size={12} aria-hidden="true" />}>
                Skip
              </Button>
            )}
            {onAdd && (
              <Button size="sm" disabled={busy} onClick={() => void onAdd(item)} aria-label={`Add: ${item.label}`}
                icon={<Plus size={12} aria-hidden="true" />}>
                Add
              </Button>
            )}
          </span>
        )}
      </div>
      {changing && (
        <div className={`mt-2.5 space-y-2.5 border-t border-white/[0.06] pt-2.5 ${indent}`}>
          <div className={`grid gap-2.5 ${item.type === 'create_task' ? 'sm:grid-cols-[minmax(0,1fr)_11rem]' : ''}`}>
            <TextInput label="Title" size="sm" value={title} onChange={setTitle} maxLength={500} autoFocus />
            {item.type === 'create_task' && <DateInput label="Due" size="sm" value={due} onChange={setDue} clearable />}
          </div>
          <div className="flex justify-end gap-1.5">
            <Button size="sm" variant="ghost" disabled={busy || saving} onClick={() => setChanging(false)}>Cancel</Button>
            <Button size="sm" disabled={busy || saving || !title.trim()} onClick={addChanged} icon={saving ? spinner : <Plus size={12} aria-hidden="true" />}>
              Add
            </Button>
          </div>
        </div>
      )}
      <PendingFailure pending={pending} className="mt-2" />
    </li>
  );
}

/** Speaker lines in a transcript: "Dana Lee: words" (a short name, then the words). */
const SPEAKER_LINE = /^([^:\n]{1,60}?):\s+(.+)$/;
/** Past this the reader shows the start and points at the file for the rest. */
const READER_CHARS = 400_000;

/**
 * A meeting package's words, read in place: a scrolling panel in the app's
 * own type (never monospace), each speaker's name set apart from what they
 * said. The whole file stays a click away in the list under it.
 */
export function TranscriptReader({ attachment, kind }: { attachment: InboxAttachment; kind: MeetingPackageKind }) {
  const read = useRead(attachment.available ? inboxFileTextRead(attachment.id) : null);
  // Starts short so the suggestions under it stay in reach; opens to most of the screen to read it through.
  const [tall, setTall] = useState(false);
  const label = MEETING_PACKAGE_LABELS[kind];
  const lines = useMemo(() => {
    const text = read.data ?? '';
    return text.slice(0, READER_CHARS).replace(/\r\n?/g, '\n').split('\n');
  }, [read.data]);
  if (!attachment.available) return null;
  if (read.failed) {
    return (
      <div role="alert" className="flex flex-wrap items-center gap-2 rounded-lg bg-white/[0.03] px-3 py-2.5 text-xs text-zinc-300">
        <span className="min-w-0 flex-1">Could not load the {label.toLowerCase()}. The file is listed below.</span>
        <Button size="sm" variant="ghost" onClick={read.reload} icon={<RefreshCw size={12} aria-hidden="true" />}>Try again</Button>
      </div>
    );
  }
  if (read.data === undefined) {
    return (
      <div className="space-y-2 rounded-lg bg-white/[0.03] p-3" aria-busy="true" aria-label={`Loading the ${label.toLowerCase()}`}>
        {[0.9, 0.75, 0.85, 0.6].map((width, i) => (
          <div key={i} className="h-3 animate-pulse rounded bg-white/[0.06] motion-reduce:animate-none" style={{ width: `${width * 100}%` }} />
        ))}
      </div>
    );
  }
  const cut = (read.data?.length ?? 0) > READER_CHARS;
  return (
    <div className="min-w-0 space-y-1.5">
    <div
      role="region"
      aria-label={label}
      // Focusable so the keyboard can scroll it.
      tabIndex={0}
      className={`${tall ? 'max-h-[70vh]' : 'max-h-56'} overflow-y-auto rounded-lg bg-white/[0.03] px-3.5 py-3 text-sm leading-relaxed text-zinc-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500`}
    >
      {lines.map((line, index) => {
        if (!line.trim()) return <div key={index} className="h-2" aria-hidden="true" />;
        const speaker = SPEAKER_LINE.exec(line);
        return (
          <p key={index} className="break-words [overflow-wrap:anywhere]">
            {speaker ? (
              <Fragment>
                <span className="font-semibold text-white">{speaker[1]}</span>
                <span className="text-zinc-400">: </span>
                {speaker[2]}
              </Fragment>
            ) : line}
          </p>
        );
      })}
      {cut && <p className="mt-3 text-xs text-zinc-400">That is the first part. Download the file below to read the rest.</p>}
    </div>
    {lines.length > 12 && (
      <button type="button" onClick={() => setTall((value) => !value)} aria-expanded={tall}
        className="inline-flex items-center gap-1 rounded text-xs font-medium text-brand-300 hover:text-brand-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500">
        {tall ? 'Show less' : `Read the whole ${kind === 'transcript' ? 'transcript' : 'notes'}`}
        <ChevronDown size={12} className={`transition-transform motion-reduce:transition-none ${tall ? 'rotate-180' : ''}`} aria-hidden="true" />
      </button>
    )}
    </div>
  );
}

/**
 * The lines of a meeting message's text worth showing over the header: the
 * script's note on the package and the organizer's description. The rest
 * (subject, source, when, who, length, Doc) the header already shows.
 */
export function meetingNoteLines(text: string | null): string[] {
  if (!text) return [];
  const known = /^(Meeting transcript:|Meeting summary:|Source:|When:|Organizer:|Attendees:|Length:|Doc:)/;
  return text.split(/\r?\n/).map((line) => line.trim()).filter((line) => line && !known.test(line));
}
