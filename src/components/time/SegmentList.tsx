'use client';

import { useState } from 'react';
import { Check, Pencil, Trash2, X } from 'lucide-react';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { IconButton } from '@/components/ui/IconButton';
import { TimeInput } from '@/components/ui/inputs/TimeInput';
import { toast } from '@/components/ui/Toast';
import { useApp } from '@/lib/store';
import { formatTime } from '@/lib/time-format';
import { appTimeZone } from '@/lib/time-zone';
import type { TimeEntry } from '@/lib/types';
import { editedSegment, formatHM, timeOf, withSegments } from './time-form';

const hoursBetween = (from: string, to: string) => (Date.parse(to) - Date.parse(from)) / 3_600_000;

/**
 * When an entry was worked, stretch by stretch, with the breaks between them.
 * A stretch's times are corrected here; one of several can be removed. The
 * one still running has a start only. `stacked` gives each stretch a line of
 * its own.
 */
export function SegmentList({ entry, canEdit, stacked = false }: { entry: TimeEntry; canEdit: boolean; stacked?: boolean }) {
  const { updateTimeEntry } = useApp();
  const zone = appTimeZone();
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
  };

  return (
    <>
      <ul className={`text-xs text-zinc-400 ${stacked ? 'space-y-0.5' : 'flex flex-wrap items-center gap-x-4 gap-y-1'}`} aria-label="Worked">
        {entry.segments.map((segment, i) => {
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
                  onClick={() => setEditing({ index: i, startTime: timeOf(segment.start, zone), endTime: segment.end ? timeOf(segment.end, zone) : '' })}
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
