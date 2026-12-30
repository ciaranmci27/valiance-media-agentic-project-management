'use client';

import { useEffect, useRef, useState, type MouseEvent } from 'react';
import { ChevronDown, Pause, Play, Square } from 'lucide-react';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { ToolbarButton } from '@/components/projects/TabLayout';
import { Textarea } from '@/components/ui/inputs/Textarea';
import { useApp } from '@/lib/store';
import { formatTime } from '@/lib/time-format';
import { PHONE_QUERY, useMedia } from '@/lib/use-media';
import { isRunning } from '@/lib/time-entry-utils';
import type { TimeEntry } from '@/lib/types';
import { Elapsed, LongTimerLine } from './Elapsed';
import { useSecondTap } from './second-tap';
import { SegmentList } from './SegmentList';
import { StopAtModal } from './StopAtModal';
import { TaskLinks } from './TaskLinks';
import type { TaskChoice } from './time-form';
import { WorkTypeMenu, WorkTypeSwitch } from './WorkTypeSwitch';

const SAVE_AFTER_MS = 600;

/**
 * The Time tab's timer: what you are working on, its tasks and Start, or the
 * clock with Pause and Stop. One field holds the description before and
 * during, so words typed around a press stay where they are. On a phone the
 * clock leads with its two buttons beside it. Under it, when it started opens
 * to its parts and the kind of time is a menu; then the words, then the tasks.
 */
export function TimerRow({ projectId, timer, otherProject, taskOptions, hasTypes }: {
  projectId: string;
  /** The person's own open timer on this project. */
  timer: TimeEntry | undefined;
  /** Where another timer of theirs runs now, when starting here pauses it. */
  otherProject: string | null;
  taskOptions: (linked: string[]) => TaskChoice[];
  /** Billable or Non-billable is a choice here. */
  hasTypes: boolean;
}) {
  const { startTimer, pauseTimer, resumeTimer, stopTimer, updateTimeEntry } = useApp();
  // Words not handed to the entry yet; null while the field shows the entry's own.
  const [draft, setDraft] = useState<string | null>(null);
  const [newTaskIds, setNewTaskIds] = useState<string[]>([]);
  const [stoppingAt, setStoppingAt] = useState(false);
  const [partsOpen, setPartsOpen] = useState(false);
  const pending = useRef<{ id: string; words: string; timer: number } | null>(null);
  const phone = useMedia(PHONE_QUERY);
  const running = !!timer && isRunning(timer);
  // Start and Stop share a corner: a double click on one never presses what comes there.
  const shown = timer?.id ?? 'start';
  const secondTap = useSecondTap(shown);
  const once = (event: MouseEvent) => secondTap(shown, event);

  const save = (id: string, words: string) => {
    setDraft(null);
    // Refused: the words stay in the field.
    void updateTimeEntry(id, { description: words }, { quiet: true }).then((saved) => { if (!saved) setDraft((now) => now ?? words); });
  };
  /** Takes what is typed out of the wait: a press sends it along. */
  const takeDraft = () => {
    if (pending.current) window.clearTimeout(pending.current.timer);
    pending.current = null;
    const words = draft ?? undefined;
    setDraft(null);
    return words;
  };
  const flush = () => {
    const waiting = pending.current;
    if (!waiting) return;
    window.clearTimeout(waiting.timer);
    pending.current = null;
    save(waiting.id, waiting.words);
  };
  const flushRef = useRef(flush);
  useEffect(() => { flushRef.current = flush; });
  // Leaving the tab saves at once.
  useEffect(() => () => flushRef.current(), []);

  const type = (words: string) => {
    setDraft(words);
    if (!timer) return;
    if (pending.current) window.clearTimeout(pending.current.timer);
    pending.current = { id: timer.id, words, timer: window.setTimeout(() => flushRef.current(), SAVE_AFTER_MS) };
  };

  const taskIds = timer?.task_ids ?? newTaskIds;
  const pause = () => { if (timer) pauseTimer(timer.id, takeDraft()); };
  const resume = () => { if (timer) { flush(); resumeTimer(timer.id); } };
  const stop = () => { setPartsOpen(false); if (timer) stopTimer(timer.id, takeDraft()); };
  const workType = timer?.work_type === 'internal' ? 'internal' : 'client';
  const setWorkType = (work_type: 'client' | 'internal') => { if (timer) void updateTimeEntry(timer.id, { work_type }, { quiet: true }); };
  return (
    <Card className="mb-3 sm:mb-5" bodyClassName="p-4 lg:px-5">
      <div className="flex flex-wrap items-start gap-2">
        {phone && timer && (
          <div className="w-full" onClickCapture={once}>
            <div className="flex items-center gap-2">
              <Elapsed entry={timer} className={`min-w-0 flex-1 text-3xl font-semibold leading-9 ${running ? 'text-white' : 'text-zinc-400'}`} />
              {running
                ? <ToolbarButton variant="secondary" icon={<Pause />} label="Pause" onClick={pause} />
                : <ToolbarButton icon={<Play />} label="Resume" onClick={resume} />}
              <ToolbarButton variant="danger" icon={<Square />} label="Stop" onClick={stop} />
            </div>
            <div className="mt-1 flex items-center justify-between gap-3">
              <button
                type="button"
                aria-expanded={partsOpen}
                onClick={() => setPartsOpen(!partsOpen)}
                className="flex h-8 min-w-0 items-center gap-1 rounded text-xs text-zinc-400 transition-colors hover:text-zinc-200 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
              >
                <span className="truncate">{running ? '' : 'Paused. '}Started {formatTime(timer.start_time)}{timer.segments.length > 1 && `, ${timer.segments.length} parts`}</span>
                <ChevronDown size={14} className={`flex-shrink-0 transition-transform ${partsOpen ? 'rotate-180' : ''}`} aria-hidden="true" />
              </button>
              {hasTypes && <WorkTypeMenu value={workType} onChange={setWorkType} />}
            </div>
            {partsOpen && <div className="mb-1"><SegmentList entry={timer} canEdit /></div>}
          </div>
        )}
        <div className="w-full min-w-0 sm:w-auto sm:flex-1">
          <Textarea
            autoResize
            rows={1}
            maxHeight={168}
            aria-label="What are you working on?"
            placeholder="What are you working on?"
            value={draft ?? timer?.description ?? ''}
            onChange={type}
            onBlur={flush}
          />
        </div>
        {/* On a phone the tasks come right after the words, beside Start; else on a line of their own. */}
        <TaskLinks
          key={timer?.id ?? 'next'}
          className={`min-h-9 sm:order-last sm:min-h-0 sm:w-full ${timer ? 'w-full' : 'flex-1 sm:flex-none'}`}
          options={taskOptions(taskIds)}
          value={taskIds}
          onChange={(ids) => { if (timer) void updateTimeEntry(timer.id, { task_ids: ids }, { quiet: true }); else setNewTaskIds(ids); }}
        />
        {timer && phone ? null : timer ? (
          <div className="flex w-full flex-wrap items-center gap-2 md:w-auto">
            <Elapsed entry={timer} className={`mr-auto min-w-[5.5rem] text-xl font-semibold md:mr-2 md:text-right ${running ? 'text-white' : 'text-zinc-400'}`} />
            {hasTypes && (
              <WorkTypeSwitch
                value={workType}
                onChange={setWorkType}
              />
            )}
            <div className="flex gap-2" onClickCapture={once}>
              {running ? (
                <Button variant="secondary" className="h-9" onClick={pause} icon={<Pause size={14} aria-hidden="true" />}>Pause</Button>
              ) : (
                <Button className="h-9" onClick={resume} icon={<Play size={14} aria-hidden="true" />}>Resume</Button>
              )}
              <Button variant="danger" className="h-9" onClick={stop} icon={<Square size={13} aria-hidden="true" />}>Stop</Button>
            </div>
          </div>
        ) : (
          <Button
            className="ml-auto h-9 whitespace-nowrap"
            onClickCapture={once}
            onClick={() => { startTimer(projectId, { description: takeDraft(), taskIds: newTaskIds }); setNewTaskIds([]); }}
            icon={<Play size={14} aria-hidden="true" />}
          >
            Start timer
          </Button>
        )}
      </div>
      {timer ? (
        <div className="mt-2 space-y-2 empty:hidden">
          {!phone && <SegmentList entry={timer} canEdit />}
          <LongTimerLine entry={timer} onStopAt={() => setStoppingAt(true)} />
        </div>
      ) : otherProject && (
        <p className="mt-2 text-xs text-zinc-400">Your timer runs on {otherProject}. Starting here pauses it.</p>
      )}
      {stoppingAt && timer && <StopAtModal entry={timer} onClose={() => setStoppingAt(false)} />}
    </Card>
  );
}
