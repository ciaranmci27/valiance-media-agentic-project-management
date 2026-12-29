'use client';

import { useState } from 'react';
import { Check, Pencil, Trash2, X } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { IconButton } from '@/components/ui/IconButton';
import { TimeInput } from '@/components/ui/inputs/TimeInput';
import { toast } from '@/components/ui/Toast';
import { useApp } from '@/lib/store';
import { formatTime } from '@/lib/time-format';
import { appTimeZone } from '@/lib/time-zone';
import { PHONE_QUERY, useMedia } from '@/lib/use-media';
import type { TimeEntry } from '@/lib/types';
import { useNow } from './Elapsed';
import { editedSegment, formatHM, timeOf, withSegments } from './time-form';

const hoursBetween = (from: string, to: string) => (Date.parse(to) - Date.parse(from)) / 3_600_000;

/** The stretch still running, counted by the minute. */
function SoFar({ start }: { start: string }) {
  const now = useNow(true, 30_000);
  return <>{formatHM(Math.max(now - Date.parse(start), 0) / 3_600_000)}</>;
}

/**
 * When an entry was worked, stretch by stretch, with the breaks between them.
 * A stretch's times are corrected here; one of several can be removed. The
 * one still running has a start only. `stacked` gives each stretch a line of
 * its own. On a phone each is a full-width line that opens to its times.
 */
export function SegmentList({ entry, canEdit, stacked = false }: { entry: TimeEntry; canEdit: boolean; stacked?: boolean }) {
  const { updateTimeEntry } = useApp();
  const zone = appTimeZone();
  const phone = useMedia(PHONE_QUERY);
  const [editing, setEditing] = useState<{ index: number; startTime: string; endTime: string } | null>(null);
  const [removing, setRemoving] = useState<number | null>(null);

  const save = () => {
    if (!editing || !entry.segments[editing.index]) return;
    const next = editedSegment(entry, editing.index, editing, zone);
    if ('error' in next) {
      toast('error', next.error);
      return;
    }
    setEditing(null);
    void updateTimeEntry(entry.id, next).then((saved) => { if (saved) toast('success', 'Times saved'); });
  };
  const remove = () => {
    if (removing === null) return;
    void updateTimeEntry(entry.id, withSegments(entry, entry.segments.filter((_, i) => i !== removing)))
      .then((saved) => { if (saved) toast('success', 'Stretch removed'); });
    setRemoving(null);
    setEditing(null);
  };

  const edit = (index: number) => {
    const segment = entry.segments[index];
    setEditing({ index, startTime: timeOf(segment.start, zone), endTime: segment.end ? timeOf(segment.end, zone) : '' });
  };
  const phoneRow = (segment: TimeEntry['segments'][number], i: number) => {
    const when = `${formatTime(segment.start, zone)} to ${segment.end ? formatTime(segment.end, zone) : 'now'}`;
    if (editing?.index === i) {
      return (
        <li key={i} className="space-y-2 p-2.5">
          <div className="flex items-center gap-2 text-sm">
            <div className="min-w-0 flex-1"><TimeInput value={editing.startTime} onChange={(startTime) => setEditing({ ...editing, startTime })} /></div>
            <span>to</span>
            <div className="min-w-0 flex-1">
              {segment.end ? <TimeInput value={editing.endTime} onChange={(endTime) => setEditing({ ...editing, endTime })} /> : 'now'}
            </div>
          </div>
          <div className="flex items-center gap-2">
            {segment.end && entry.segments.length > 1 && <Button variant="ghost" className="h-9" onClick={() => setRemoving(i)}>Remove</Button>}
            <Button variant="ghost" className="ml-auto h-9" onClick={() => setEditing(null)}>Cancel</Button>
            <Button className="h-9" onClick={save}>Save</Button>
          </div>
        </li>
      );
    }
    const line = (
      <>
        <span className="min-w-0 flex-1 truncate text-zinc-200">{when}</span>
        <span>{segment.end ? formatHM(hoursBetween(segment.start, segment.end)) : <SoFar start={segment.start} />}</span>
      </>
    );
    return (
      <li key={i} className="tabular-nums">
        {canEdit ? (
          <button
            type="button"
            aria-label={`${segment.end ? 'Edit times' : 'Edit start'}, ${when}`}
            onClick={() => edit(i)}
            className="flex min-h-10 w-full items-center gap-2.5 px-3 text-left transition-colors hover:bg-white/[0.04] focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand-500"
          >
            {line}
            <Pencil size={13} className="flex-shrink-0 text-zinc-500" aria-hidden="true" />
          </button>
        ) : <div className="flex min-h-10 items-center gap-2.5 px-3">{line}</div>}
      </li>
    );
  };

  return (
    <>
      <ul className={`text-xs text-zinc-400 ${phone ? 'divide-y divide-white/[0.06] overflow-hidden rounded-lg bg-white/[0.04]' : stacked ? 'space-y-0.5' : 'flex flex-wrap items-center gap-x-4 gap-y-1'}`} aria-label="Worked">
        {phone ? entry.segments.map(phoneRow) : entry.segments.map((segment, i) => {
          const next = entry.segments[i + 1];
          const pause = segment.end && next ? hoursBetween(segment.end, next.start) : 0;
          if (editing?.index === i) {
            return (
              <li key={i} className="flex items-center gap-1.5">
                <div className="w-32"><TimeInput value={editing.startTime} onChange={(startTime) => setEditing({ ...editing, startTime })} /></div>
                <span>to</span>
                {segment.end
                  ? <div className="w-32"><TimeInput value={editing.endTime} onChange={(endTime) => setEditing({ ...editing, endTime })} /></div>
                  : <span>now</span>}
                <IconButton size="sm" icon={<Check />} label="Save times" onClick={save} />
                <IconButton size="sm" icon={<X />} label="Cancel" onClick={() => setEditing(null)} />
              </li>
            );
          }
          return (
            <li key={i} className="flex min-h-7 items-center gap-1 tabular-nums">
              {stacked && (segment.end || entry.segments.length > 1) ? (
                <>
                  <span className="w-40 text-zinc-300">{formatTime(segment.start, zone)} to {segment.end ? formatTime(segment.end, zone) : 'now'}</span>
                  <span className="w-16">{segment.end && formatHM(hoursBetween(segment.start, segment.end))}</span>
                </>
              ) : segment.end === null && entry.segments.length === 1
                ? <span>Started {formatTime(segment.start, zone)}</span>
                : <span>{formatTime(segment.start, zone)} to {segment.end ? formatTime(segment.end, zone) : 'now'}{segment.end && `, ${formatHM(hoursBetween(segment.start, segment.end))}`}</span>}
              {canEdit && (
                <IconButton
                  size="sm" icon={<Pencil />} label={segment.end ? 'Edit times' : 'Edit start'}
                  onClick={() => edit(i)}
                />
              )}
              {canEdit && segment.end && entry.segments.length > 1 && (
                <IconButton size="sm" tone="danger" icon={<Trash2 />} label="Remove stretch" onClick={() => setRemoving(i)} />
              )}
              {!stacked && pause >= 1 / 60 && <span className="text-zinc-500">then a {formatHM(pause)} break</span>}
            </li>
          );
        })}
      </ul>
      <ConfirmDialog
        isOpen={removing !== null}
        onClose={() => setRemoving(null)}
        onConfirm={remove}
        title="Remove stretch?"
        message="The entry gets shorter by the time worked in it."
        confirmLabel="Remove"
        variant="danger"
      />
    </>
  );
}
