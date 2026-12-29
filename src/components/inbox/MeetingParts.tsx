'use client';

import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { CalendarClock, ChevronDown, ExternalLink, FileText } from 'lucide-react';
import { useRead } from '@/lib/query-cache';
import { inboxFileTextRead } from '@/lib/reads';
import { ICONS } from '@/lib/icons';
import type { InboxMeeting, InboxMessage, InboxThreadDetail, MeetingPackageKind } from '@/lib/communications/inbox-types';
import { Avatar } from '@/components/ui/Avatar';
import { Fold } from '@/components/ui/Fold';
import { EmptyState } from '@/components/ui/EmptyState';
import { Bone, Skeleton } from '@/components/projects/TabLayout';
import { meetingLine } from './list/row-words';
import { mailTime } from './MessageCard';
import { FOCUS, FOLD_LINE, LINK } from './thread-parts';
import { meetingNoteLines, parseNotes, parseTranscript } from './thread/meeting-text';
import { useReading } from './thread/Reading';

/** What was said before "Read the whole transcript". */
const FIRST_LINES = 6;
/** Past this the page shows the start; the file under Attachments has every word. */
const READ_CHARS = 400_000;
/** The fold's own time, before anything inside it can be scrolled to. */
const FOLD_MS = 240;

/** One package's words: its file, or the message itself when they came in it (and always in demo mode, which keeps no files). */
function usePackageWords(message: InboxMessage | null, isDemo: boolean): { text: string | null; cut: boolean; failed: boolean; loading: boolean; reload: () => void; note: string[] } {
  const file = message?.attachments.find((attachment) => attachment.kind === 'text' && attachment.available) ?? null;
  const read = useRead(file && !isDemo ? inboxFileTextRead(file.id) : null);
  const own = useMemo(() => meetingNoteLines(message?.text_body ?? message?.new_text ?? null), [message?.text_body, message?.new_text]);
  const fromFile = !!file && !isDemo;
  const text = fromFile ? read.data ?? null : own.join('\n') || null;
  return {
    text: text && text.slice(0, READ_CHARS),
    cut: (text?.length ?? 0) > READ_CHARS,
    failed: fromFile && read.failed,
    loading: fromFile && read.data === undefined && !read.failed,
    reload: read.reload,
    // Beside a file, the message says what it is: why there is no transcript, the organizer's own description.
    note: fromFile ? own : [],
  };
}

/** The newest package of a kind: a transcript that was sent again replaces the first one. */
const packageOf = (messages: readonly InboxMessage[], kind: MeetingPackageKind) =>
  [...messages].reverse().find((message) => (message.meeting_package ?? 'transcript') === kind) ?? null;

/**
 * A meeting, read as one thing however many emails brought it: when it was
 * and who was there on a line, Gemini's notes, and the transcript, folded
 * until somebody wants it. `find` opens the transcript at those words.
 */
export function MeetingBody({ detail, isDemo, find }: {
  detail: InboxThreadDetail;
  isDemo: boolean;
  /** Words to bring into view; a new object each time it is asked. */
  find: { words: string } | null;
}) {
  const notes = packageOf(detail.messages, 'notes');
  const transcript = packageOf(detail.messages, 'transcript');
  const notesWords = usePackageWords(notes, isDemo);
  const spoken = usePackageWords(transcript, isDemo);
  const sentBy = [...new Set(detail.messages.map((message) => message.from?.name || message.from?.address).filter(Boolean))].join(', ');
  return (
    <article aria-label={`Meeting: ${detail.meeting?.title ?? detail.subject}`} className="@container pb-1 lg:px-1">
      {detail.meeting && <MeetingDetails meeting={detail.meeting} sentBy={sentBy} notes={[...notesWords.note, ...spoken.note]} />}
      {notes && (
        <section id={`email-${notes.id}`} aria-label="Meeting notes" className={transcript ? 'mb-3 border-b border-white/[0.06] pb-3' : ''}>
          <header className="flex items-center gap-3">
            <Tile><ICONS.ai size={14} aria-hidden="true" /></Tile>
            <h3 className="text-sm font-semibold text-white">Notes</h3>
            <span className="text-xs text-zinc-400">by Gemini</span>
            <time dateTime={notes.received_at} className="ml-auto text-xs tabular-nums text-zinc-400">{mailTime(notes.received_at)}</time>
          </header>
          <div className="mt-2 sm:pl-10">
            <PackageState words={notesWords} noun="notes">{(text) => <Notes id={notes.id} text={text} />}</PackageState>
            {notesWords.cut && <CutShort />}
          </div>
        </section>
      )}
      {transcript && <Transcript message={transcript} words={spoken} startOpen={!notes} find={find} />}
    </article>
  );
}

const Tile = ({ children }: { children: ReactNode }) => <span className="flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-full bg-white/[0.06] text-zinc-300">{children}</span>;
const CutShort = () => <p className="mt-2 text-xs text-zinc-400">This is the first part. The whole file is in Attachments.</p>;

/** Loading, failed or there: the words take their place without a jump. */
function PackageState({ words, noun, children }: { words: ReturnType<typeof usePackageWords>; noun: string; children: (text: string) => ReactNode }) {
  if (words.failed) return <EmptyState compact variant="error" title={`Could not load the ${noun}`} description="The file is in Attachments." onRetry={words.reload} />;
  if (words.loading) {
    return (
      <Skeleton label={`Loading the ${noun}`} className="space-y-2 py-1">
        {['w-[90%]', 'w-3/4', 'w-[85%]', 'w-3/5'].map((width) => <Bone key={width} className={`h-3 ${width}`} />)}
      </Skeleton>
    );
  }
  return words.text ? children(words.text) : <p className="text-sm text-zinc-400">The {noun} came without any words.</p>;
}

/** When, how long and who, on one line that opens to everybody's address. The Google Doc is a tap away. */
function MeetingDetails({ meeting, sentBy, notes }: { meeting: InboxMeeting; sentBy: string; notes: string[] }) {
  const [open, setOpen] = useState(false);
  const people = meeting.attendees;
  const line = meetingLine(meeting.starts_at, meeting.ends_at);
  const count = `${people.length} ${people.length === 1 ? 'person' : 'people'}`;
  const isOrganizer = (address: string) => meeting.organizer?.address.toLowerCase() === address.toLowerCase();
  return (
    <div className="mb-3 border-b border-white/[0.06] pb-3">
      <div className="flex items-center gap-3">
        <button type="button" onClick={() => setOpen((value) => !value)} aria-expanded={open} aria-label={`Meeting details: ${line}, ${count}`}
          className={`-mx-2 -my-1 flex min-w-0 items-center gap-2 rounded-lg px-2 py-1 text-left text-sm text-zinc-300 hover:bg-white/[0.04] hover:text-white ${FOCUS}`}>
          <CalendarClock size={15} className="flex-shrink-0 text-zinc-400" aria-hidden="true" />
          <span className="truncate">{line}</span>
          <span className="flex flex-shrink-0 -space-x-1 @max-[300px]:hidden" aria-hidden="true">
            {people.slice(0, 4).map((person) => <span key={person.address} className="rounded-full ring-2 ring-surface"><Avatar name={person.name || person.address} size="xs" /></span>)}
          </span>
          <ChevronDown size={14} className={`flex-shrink-0 text-zinc-500 transition-transform motion-reduce:transition-none ${open ? 'rotate-180' : ''}`} aria-hidden="true" />
        </button>
        {meeting.doc_url && (
          <a href={meeting.doc_url} target="_blank" rel="noopener noreferrer" aria-label="Open in Google Docs (opens in a new tab)" className={`ml-auto inline-flex flex-shrink-0 items-center gap-1 text-xs ${LINK}`}>
            <span className="@max-[460px]:hidden">Open in Google Docs</span>
            <span className="@min-[460px]:hidden">Doc</span>
            <ExternalLink size={12} aria-hidden="true" />
          </a>
        )}
      </div>
      <Fold open={open}>
        <ul className="space-y-1.5 pt-3 sm:pl-6" aria-label="People">
          {people.map((person) => (
            <li key={person.address} className="flex min-w-0 items-center gap-2 text-xs">
              <Avatar name={person.name || person.address} size="xs" />
              {person.name && <span className="min-w-0 max-w-[50%] flex-shrink-0 truncate font-medium text-zinc-200">{person.name}</span>}
              <span className="truncate text-zinc-400">{person.address}{isOrganizer(person.address) ? ' · organizer' : ''}</span>
            </li>
          ))}
        </ul>
        {notes.map((note) => <p key={note} className="break-words pt-2 text-xs text-zinc-400 [overflow-wrap:anywhere] sm:pl-6">{note}</p>)}
        {sentBy && <p className="pt-2 text-xs text-zinc-400 sm:pl-6">Sent in by {sentBy}</p>}
      </Fold>
    </div>
  );
}

/** Gemini's notes with their headings bold again. */
function Notes({ id, text }: { id: string; text: string }) {
  const blocks = useMemo(() => parseNotes(text), [text]);
  return (
    <div data-words={id} className="max-w-[68ch] space-y-3 text-pretty break-words text-sm leading-relaxed text-zinc-200 selection:bg-brand-500/40 [overflow-wrap:anywhere]">
      {blocks.map((block, index) => (
        <div key={index}>
          {block.heading && <h4 className="font-semibold text-white">{block.heading}</h4>}
          {block.lines.map((line, at) => (
            <p key={at} className={line.bullet ? 'relative mt-1 pl-4 before:absolute before:left-1 before:content-["•"] before:text-zinc-500' : at ? 'mt-2' : ''}>
              {line.lead && <span className="font-semibold text-zinc-100">{line.lead}: </span>}{line.text}
            </p>
          ))}
        </div>
      ))}
    </div>
  );
}

/** What was said, folded to its first words, then its first lines, then all of it. */
function Transcript({ message, words, startOpen, find }: { message: InboxMessage; words: ReturnType<typeof usePackageWords>; startOpen: boolean; find: { words: string } | null }) {
  const reading = useReading();
  const [open, setOpen] = useState(startOpen);
  const [whole, setWhole] = useState(false);
  const top = useRef<HTMLElement>(null);
  const lines = useMemo(() => parseTranscript(words.text ?? ''), [words.text]);
  // Asked for by a plan line: it opens whole, and once its words are here they are brought into view.
  const [asked, setAsked] = useState(find);
  if (find !== asked) {
    setAsked(find);
    if (find) { setOpen(true); setWhole(true); }
  }
  const shownFor = useRef<{ words: string } | null>(null);
  useEffect(() => {
    if (!find || shownFor.current === find || words.loading) return;
    const timer = window.setTimeout(() => {
      shownFor.current = find;
      if (!reading?.show(find.words)) top.current?.scrollIntoView({ block: 'start' });
    }, FOLD_MS);
    return () => window.clearTimeout(timer);
  }, [find, words.loading, reading]);
  const first = lines.find((line) => line.who) ?? lines[0];
  const folds = lines.length > FIRST_LINES;
  return (
    <section ref={top} id={`email-${message.id}`} aria-label="Meeting transcript" className="scroll-mt-3">
      <button type="button" onClick={() => setOpen((value) => !value)} aria-expanded={open} className={FOLD_LINE}>
        <Tile><FileText size={14} aria-hidden="true" /></Tile>
        <span className="flex-shrink-0 text-sm font-semibold text-white">Transcript</span>
        <span className={`min-w-0 flex-1 truncate text-sm text-zinc-400 transition-opacity motion-reduce:transition-none ${open ? 'opacity-0' : ''}`} aria-hidden={open}>{first && `${first.who ? `${first.who}: ` : ''}${first.text}`}</span>
        <ChevronDown size={14} className={`flex-shrink-0 text-zinc-500 transition-transform motion-reduce:transition-none ${open ? 'rotate-180' : ''}`} aria-hidden="true" />
      </button>
      <Fold open={open}>
        <div className="pb-1 pt-2 sm:pl-10">
          <PackageState words={words} noun="transcript">{() => (
            <div data-words={message.id} className="max-w-[68ch] space-y-2 selection:bg-brand-500/40">
              {(whole ? lines : lines.slice(0, FIRST_LINES)).map((line, index) => (
                <p key={index} className="break-words text-sm leading-relaxed text-zinc-200 [overflow-wrap:anywhere]">
                  {line.who && <><span className="font-semibold text-white">{line.who}</span><span className="text-zinc-500">: </span></>}{line.text}
                </p>
              ))}
            </div>
          )}</PackageState>
          {whole && words.cut && <CutShort />}
          {folds && (
            <button
              type="button"
              onClick={() => {
                // Folding a long read brings its start back into view, so the page never lands somewhere else.
                if (whole) top.current?.scrollIntoView({ block: 'nearest' });
                setWhole((value) => !value);
              }}
              aria-expanded={whole}
              className={`mt-2.5 inline-flex items-center gap-1 text-xs ${LINK}`}
            >
              {whole ? 'Show less' : 'Read the whole transcript'}
              <ChevronDown size={12} className={`transition-transform motion-reduce:transition-none ${whole ? 'rotate-180' : ''}`} aria-hidden="true" />
            </button>
          )}
        </div>
      </Fold>
    </section>
  );
}
