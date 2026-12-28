'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { usePathname, useSearchParams } from 'next/navigation';
import { ChevronDown, Pause, Play, Square } from 'lucide-react';
import { IconButton } from '@/components/ui/IconButton';
import { hasPermission, isModuleEnabled } from '@/lib/access-control';
import { useAuth } from '@/lib/auth-context';
import { useApp } from '@/lib/store';
import { isPaused, isRunning, isStalePause } from '@/lib/time-entry-utils';
import { appTimeZone } from '@/lib/time-zone';
import type { Project, TimeEntry } from '@/lib/types';
import { Elapsed, LongTimerLine, runsLong, useNow } from './Elapsed';
import { StopAtModal } from './StopAtModal';

type OwnTimers = Array<{ timer: TimeEntry; project: Project | undefined }>;

/**
 * The person's own timers, newest start first: all that run, and for someone
 * who runs several, those they paused today. With none of them, the last one
 * they paused. Their places do not change when one is paused.
 */
function useOwnTimers(): OwnTimers {
  const { timeEntries, getProject } = useApp();
  const { access, teamMemberId } = useAuth();
  const tracks = !!teamMemberId && isModuleEnabled(access, 'time') && (hasPermission(access, 'time.manage_own') || hasPermission(access, 'time.manage_all'));
  const several = hasPermission(access, 'time.run_several');
  const timers = useMemo(() => {
    if (!tracks) return [];
    const open = timeEntries.filter((entry) => entry.member_id === teamMemberId && entry.end_time === null && !entry.instance_id);
    const pausedAt = (entry: TimeEntry) => entry.segments[entry.segments.length - 1]?.end ?? entry.start_time;
    const shown = open.filter((entry) => isRunning(entry) || (several && !isStalePause(pausedAt(entry), appTimeZone())));
    if (shown.length === 0) return open.sort((a, b) => Date.parse(pausedAt(b)) - Date.parse(pausedAt(a))).slice(0, 1);
    return shown.sort((a, b) => Date.parse(b.start_time) - Date.parse(a.start_time) || (a.id < b.id ? 1 : -1));
  }, [tracks, several, timeEntries, teamMemberId]);
  return timers.map((timer) => ({ timer, project: getProject(timer.project_id) }));
}

const colorOf = (project: Project | undefined) => project?.color || 'var(--color-brand-500)';

/** Project, clock, Pause or Resume, Stop. The project opens its Time tab. */
function TimerControls({ timer, project, onStop }: { timer: TimeEntry; project: Project | undefined; onStop: () => void }) {
  const { pauseTimer, resumeTimer, stopTimer } = useApp();
  const [stoppingAt, setStoppingAt] = useState(false);
  const paused = isPaused(timer);
  const name = project?.name ?? 'Project';
  return (
    <>
      <div className="flex items-center gap-1">
        <Link
          href={`/projects/${timer.project_id}?tab=time`}
          className="flex min-w-0 flex-1 items-center gap-2.5 rounded-lg px-2 py-1 transition-colors hover:bg-white/[0.06] focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
        >
          <span className="h-2 w-2 flex-shrink-0 rounded-full" style={{ backgroundColor: colorOf(project) }} aria-hidden="true" />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-sm font-medium text-zinc-200">{name}</span>
            <span className="block truncate text-xs text-zinc-400"><Elapsed entry={timer} />{paused && ', paused'}</span>
          </span>
        </Link>
        {paused
          ? <IconButton icon={<Play />} label={`Resume ${name}`} onClick={() => resumeTimer(timer.id)} />
          : <IconButton icon={<Pause />} label={`Pause ${name}`} onClick={() => pauseTimer(timer.id)} />}
        <IconButton icon={<Square />} label={`Stop ${name}`} onClick={() => { onStop(); stopTimer(timer.id); }} />
      </div>
      <LongTimerLine entry={timer} name={name} onStopAt={() => setStoppingAt(true)} className="px-2 pt-1" />
      {stoppingAt && <StopAtModal entry={timer} onStop={onStop} onClose={() => setStoppingAt(false)} />}
    </>
  );
}

/** "4 timers running, 1 paused"; beside one shown elsewhere, "2 other timers running". */
function countWords(timers: OwnTimers, others: boolean): string {
  const running = timers.filter(({ timer }) => isRunning(timer)).length;
  const paused = timers.length - running;
  const noun = others ? 'other timers' : 'timers';
  return running ? `${running} ${noun} running${paused ? `, ${paused} paused` : ''}` : `${paused} ${noun} paused`;
}

/** One timer shows itself. Several are a line that counts them, says when one is likely forgotten, and opens to all of them. */
function TimerList({ timers, others }: { timers: OwnTimers; /** Another one shows elsewhere on the page. */ others: boolean }) {
  const [open, setOpen] = useState(false);
  const list = useRef<HTMLUListElement>(null);
  const now = useNow(timers.some(({ timer }) => isRunning(timer)), 30_000);
  const several = timers.length > 1;
  const long = timers.filter(({ timer }) => runsLong(timer, now)).length;
  const shown = open || !several ? timers : [];

  // Stop takes its row away: focus goes to the row now in its place, not to the top of the page.
  const stopped = useRef<{ id: string; at: number } | null>(null);
  const ids = shown.map(({ timer }) => timer.id).join();
  useEffect(() => {
    if (stopped.current === null) return;
    const { id, at } = stopped.current;
    stopped.current = null;
    if (ids.split(',').includes(id)) return;
    if (document.activeElement && document.activeElement !== document.body) return;
    const rows = list.current?.children;
    rows?.[Math.min(at, rows.length - 1)]?.querySelector('a')?.focus({ preventScroll: true });
  }, [ids]);
  return (
    <>
      <ul ref={list} className="space-y-1 empty:hidden">
        {shown.map(({ timer, project }, i) => (
          <li key={timer.id}><TimerControls timer={timer} project={project} onStop={() => { stopped.current = { id: timer.id, at: i }; }} /></li>
        ))}
      </ul>
      {several && (
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          className="mt-1 flex min-h-8 w-full items-center gap-2 rounded-lg px-2 text-left text-xs font-medium text-zinc-400 transition-colors hover:bg-white/[0.06] hover:text-zinc-200 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
        >
          <ChevronDown size={14} className={`flex-shrink-0 -ml-[3px] transition-transform ${open ? 'rotate-180' : ''}`} aria-hidden="true" />
          {countWords(timers, others)}
          {!open && long > 0 && <span className="ml-auto flex-shrink-0 text-amber-300"><span className="sr-only">, </span>{long} over 8 hours</span>}
        </button>
      )}
    </>
  );
}

/**
 * On a phone the sidebar and its live marks are out of sight, so open timers
 * have a line at the top of the page: the one, or how many, which opens to all
 * of them. It takes its own space, and leaves out the one on the Time tab that
 * already shows it.
 */
export function PhoneTimer() {
  const pathname = usePathname();
  const tab = useSearchParams().get('tab');
  const own = useOwnTimers();
  const timers = own.filter(({ timer }) => !(tab === 'time' && pathname === `/projects/${timer.project_id}`));
  if (timers.length === 0) return null;
  return (
    <div className="border-b border-white/[0.06] px-2 py-1.5 lg:hidden" role="region" aria-label={timers.length > 1 ? 'Your timers' : 'Your timer'}>
      <TimerList timers={timers} others={own.length > timers.length} />
    </div>
  );
}
