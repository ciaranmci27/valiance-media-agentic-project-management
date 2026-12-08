'use client';

import { Fragment, useId, useMemo, useRef, useState } from 'react';
import { CalendarClock, ChevronDown, CircleSlash, Users } from 'lucide-react';
import { useRead } from '@/lib/query-cache';
import { inboxFileTextRead } from '@/lib/reads';
import {
  MEETING_PACKAGE_LABELS, type InboxAttachment, type InboxMeeting, type MeetingPackageKind,
} from '@/lib/communications/inbox-types';
import { formatDay, formatMeetingTime } from './inbox-badges';
import { meetingLine } from './thread-parts';
import { EmptyState } from '@/components/ui/EmptyState';
import { Bone, Skeleton } from '@/components/projects/TabLayout';

/** Guests shown before "Show more": a long list folds. */
const ATTENDEES_SHOWN = 4;

/**
 * A meeting's details under its title, folded to one line ("Tue, Nov 11,
 * 3:00 PM, 45 min, 4 people") that opens to when it ran, who organized it,
 * who was invited (folded again when long) and, once someone said so, who
 * marked it nothing to do. Its Google Doc sits in the title row.
 */
export function MeetingDetails({ meeting }: { meeting: InboxMeeting }) {
  const [open, setOpen] = useState(false);
  const [allAttendees, setAllAttendees] = useState(false);
  const panelId = useId();
  const line = meetingLine(meeting);
  const when = formatMeetingTime(meeting.starts_at, meeting.ends_at);
  const organizer = meeting.organizer;
  const guests = meeting.attendees;
  const shown = allAttendees ? guests : guests.slice(0, ATTENDEES_SHOWN);
  if (!line && !organizer && !meeting.dismissed) return null;
  return (
    <div className="mt-1.5 min-w-0 text-xs text-zinc-300">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        aria-controls={panelId}
        className="inline-flex max-w-full items-center gap-1.5 rounded text-left transition-colors hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
      >
        <CalendarClock size={13} className="flex-shrink-0 text-zinc-400" aria-hidden="true" />
        <span className="min-w-0 truncate"><span className="sr-only">Meeting details: </span>{line ?? 'Meeting details'}</span>
        <ChevronDown size={12} className={`flex-shrink-0 text-zinc-400 transition-transform motion-reduce:transition-none ${open ? 'rotate-180' : ''}`} aria-hidden="true" />
      </button>
      {open && (
        <div id={panelId} className="mt-1.5 min-w-0 space-y-1.5 pl-[1.1875rem]">
          {when && <p><span className="text-zinc-400">When </span>{when}</p>}
          {organizer && (
            <p className="min-w-0 break-words [overflow-wrap:anywhere]">
              <span className="text-zinc-400">Organizer </span>
              {organizer.name ? <>{organizer.name} <span className="text-zinc-400">{organizer.address}</span></> : organizer.address}
            </p>
          )}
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
            <p className="flex min-w-0 items-start gap-1.5">
              <CircleSlash size={13} className="mt-px flex-shrink-0 text-zinc-400" aria-hidden="true" />
              <span className="min-w-0 break-words">
                Marked nothing to do by {meeting.dismissed.by?.name ?? 'someone'} on {formatDay(meeting.dismissed.at)}
              </span>
            </p>
          )}
        </div>
      )}
    </div>
  );
}

/** The line Nothing to do leaves, with its Undo while it is in reach. */
export interface SuggestionsOutcome {
  text: string;
  onUndo?: () => void;
  undoing: boolean;
}

/** Speaker lines in a transcript: "Dana Lee: words" (a short name, then the words). */
const SPEAKER_LINE = /^([^:\n]{1,60}?):\s+(.+)$/;
/** Past this the reader shows the start and points at the file for the rest. */
const READER_CHARS = 400_000;
/** Lines shown before "Read the whole transcript". */
const PREVIEW_LINES = 12;

/**
 * A meeting package's words, read in place in the app's own type (never
 * monospace), each speaker's name set apart from what they said. It starts
 * with its first lines, so the suggestions under it stay in reach, and
 * opens to flow with the page: never a scroll box inside the scrolling
 * thread. The whole file stays a click away in the list under it.
 */
export function TranscriptReader({ attachment, kind }: { attachment: InboxAttachment; kind: MeetingPackageKind }) {
  const read = useRead(attachment.available ? inboxFileTextRead(attachment.id) : null);
  const [whole, setWhole] = useState(false);
  const topRef = useRef<HTMLDivElement>(null);
  const label = MEETING_PACKAGE_LABELS[kind];
  const lines = useMemo(() => {
    const text = read.data ?? '';
    return text.slice(0, READER_CHARS).replace(/\r\n?/g, '\n').split('\n');
  }, [read.data]);
  if (!attachment.available) return null;
  if (read.failed) {
    return (
      <EmptyState compact variant="error" title={`Could not load the ${label.toLowerCase()}`} description="The file is listed below." onRetry={read.reload}
        className="rounded-lg bg-white/[0.03]" />
    );
  }
  if (read.data === undefined) {
    return (
      <Skeleton label={`Loading the ${label.toLowerCase()}`} className="space-y-2 rounded-lg bg-white/[0.03] p-3">
        {['w-[90%]', 'w-3/4', 'w-[85%]', 'w-3/5'].map((width) => <Bone key={width} className={`h-3 ${width}`} />)}
      </Skeleton>
    );
  }
  const cut = (read.data?.length ?? 0) > READER_CHARS;
  const folds = lines.length > PREVIEW_LINES;
  const shown = whole || !folds ? lines : lines.slice(0, PREVIEW_LINES);
  const noun = kind === 'transcript' ? 'transcript' : 'notes';
  return (
    <div ref={topRef} className="min-w-0 space-y-1.5">
      <div role="region" aria-label={label} className="rounded-lg bg-white/[0.03] px-3.5 py-3 text-sm leading-relaxed text-zinc-200">
        {shown.map((line, index) => {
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
        {!whole && folds && <p className="mt-1 text-zinc-400" aria-hidden="true">...</p>}
        {whole && cut && <p className="mt-3 text-xs text-zinc-400">That is the first part. Download the file below to read the rest.</p>}
      </div>
      {folds && (
        <button
          type="button"
          onClick={() => {
            // Folding a long read brings its start back into view, so the page never lands somewhere else.
            if (whole) topRef.current?.scrollIntoView({ block: 'nearest' });
            setWhole((value) => !value);
          }}
          aria-expanded={whole}
          className="inline-flex items-center gap-1 rounded text-xs font-medium text-brand-300 hover:text-brand-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
        >
          {whole ? `Show the start of the ${noun} only` : `Read the whole ${noun}`}
          <ChevronDown size={12} className={`transition-transform motion-reduce:transition-none ${whole ? 'rotate-180' : ''}`} aria-hidden="true" />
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
