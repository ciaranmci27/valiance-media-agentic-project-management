'use client';

import { useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { usePathname, useSearchParams } from 'next/navigation';
import { Pause, Play, Search, Square } from 'lucide-react';
import { MENU, MENU_ITEM } from '@/components/tasks/TaskFields';
import { IconButton } from '@/components/ui/IconButton';
import { Popover } from '@/components/ui/Popover';
import { TextInput } from '@/components/ui/inputs/TextInput';
import { hasPermission, isModuleEnabled } from '@/lib/access-control';
import { useAuth } from '@/lib/auth-context';
import { useApp } from '@/lib/store';
import { isPaused, isRunning } from '@/lib/time-entry-utils';
import type { Project, TimeEntry } from '@/lib/types';
import { Elapsed, LongTimerLine } from './Elapsed';
import { StopAtModal } from './StopAtModal';

/** The person's own timer, wherever it runs: the running one, else the last they paused. Null when they cannot track time. */
function useOwnTimer(): { timer: TimeEntry | null; project: Project | undefined } | null {
  const { timeEntries, getProject } = useApp();
  const { access, teamMemberId } = useAuth();
  const tracks = !!teamMemberId && isModuleEnabled(access, 'time') && (hasPermission(access, 'time.manage_own') || hasPermission(access, 'time.manage_all'));
  const timer = useMemo(() => {
    if (!tracks) return null;
    const open = timeEntries.filter((entry) => entry.member_id === teamMemberId && entry.end_time === null && !entry.instance_id);
    const pausedAt = (entry: TimeEntry) => Date.parse(entry.segments[entry.segments.length - 1]?.end ?? entry.start_time);
    return open.find(isRunning) ?? open.sort((a, b) => pausedAt(b) - pausedAt(a))[0] ?? null;
  }, [tracks, timeEntries, teamMemberId]);
  return tracks ? { timer, project: timer ? getProject(timer.project_id) : undefined } : null;
}

const colorOf = (project: Project | undefined) => project?.color || 'var(--color-brand-500)';

/** Project, clock, Pause or Resume, Stop. The project opens its Time tab. */
function TimerControls({ timer, project, onNavigate }: { timer: TimeEntry; project: Project | undefined; onNavigate?: () => void }) {
  const { pauseTimer, resumeTimer, stopTimer } = useApp();
  const [stoppingAt, setStoppingAt] = useState(false);
  const paused = isPaused(timer);
  const name = project?.name ?? 'Project';
  return (
    <>
      <div className="flex items-center gap-1">
        <Link
          href={`/projects/${timer.project_id}?tab=time`}
          onClick={onNavigate}
          className="flex min-w-0 flex-1 items-center gap-2.5 rounded-lg px-2 py-1 transition-colors hover:bg-white/[0.06] focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
        >
          <span className="h-2 w-2 flex-shrink-0 rounded-full" style={{ backgroundColor: colorOf(project) }} aria-hidden="true" />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-sm font-medium text-zinc-200">{name}</span>
            <span className="block truncate text-xs text-zinc-400"><Elapsed entry={timer} />{paused && ', paused'}</span>
          </span>
        </Link>
        {paused
          ? <IconButton icon={<Play />} label="Resume timer" onClick={() => resumeTimer(timer.id)} />
          : <IconButton icon={<Pause />} label="Pause timer" onClick={() => pauseTimer(timer.id)} />}
        <IconButton icon={<Square />} label="Stop timer" onClick={() => stopTimer(timer.id)} />
      </div>
      <LongTimerLine entry={timer} onStopAt={() => setStoppingAt(true)} className="px-2 pt-1" />
      {stoppingAt && <StopAtModal entry={timer} onClose={() => setStoppingAt(false)} />}
    </>
  );
}

/** Starts a timer from anywhere: the projects that track time, the ones last worked on first. */
function StartTimer() {
  const { visibleProjects, timeEntries, startTimer } = useApp();
  const { teamMemberId } = useAuth();
  const anchor = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const projects = useMemo(() => {
    const last = new Map<string, number>();
    for (const entry of timeEntries) {
      if (entry.member_id === teamMemberId) last.set(entry.project_id, Math.max(last.get(entry.project_id) ?? 0, Date.parse(entry.start_time)));
    }
    return visibleProjects.filter((project) => project.status === 'active' && (project.time_tracking_enabled ?? project.hourly_tracking))
      .sort((a, b) => (last.get(b.id) ?? 0) - (last.get(a.id) ?? 0) || a.name.localeCompare(b.name));
  }, [visibleProjects, timeEntries, teamMemberId]);
  const needle = query.trim().toLowerCase();
  const shown = projects.filter((project) => project.name.toLowerCase().includes(needle));
  const start = (project: Project) => { setOpen(false); startTimer(project.id); };

  if (!projects.length) return null;
  return (
    <>
      <button
        ref={anchor}
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => { setQuery(''); setOpen(!open); }}
        className="flex w-full items-center gap-3 rounded-lg px-2 py-2 text-zinc-400 transition-colors hover:bg-white/5 hover:text-zinc-200 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
      >
        <Play size={16} aria-hidden="true" />
        <span className="text-sm">Start timer</span>
      </button>
      <Popover anchorRef={anchor} open={open} onClose={() => setOpen(false)} align="start" width={280} className={MENU}>
        <form className="px-2 pb-1 pt-1" onSubmit={(event) => { event.preventDefault(); if (shown[0]) start(shown[0]); }}>
          <TextInput value={query} onChange={setQuery} placeholder="Search projects" leftIcon={Search} autoFocus aria-label="Search projects" />
        </form>
        <div role="listbox" aria-label="Projects" className="max-h-72 overflow-y-auto">
          {shown.map((project) => (
            <button key={project.id} type="button" role="option" aria-selected={false} onClick={() => start(project)} className={`${MENU_ITEM} text-zinc-200`}>
              <span className="h-2 w-2 flex-shrink-0 rounded-full" style={{ backgroundColor: colorOf(project) }} aria-hidden="true" />
              <span className="min-w-0 flex-1 truncate">{project.name}</span>
            </button>
          ))}
          {!shown.length && <p className="px-3 py-2 text-sm text-zinc-400">Nothing matches.</p>}
        </div>
      </Popover>
    </>
  );
}

/** In the sidebar, by the profile: the timer, or a way to start one. */
export function SidebarTimer({ onNavigate }: { onNavigate: () => void }) {
  const own = useOwnTimer();
  if (!own) return null;
  return (
    <div className="mb-1 empty:hidden">
      {own.timer ? <TimerControls timer={own.timer} project={own.project} onNavigate={onNavigate} /> : <StartTimer />}
    </div>
  );
}

/**
 * On a phone the sidebar is closed, so an open timer also has a line at the
 * top of the page. It takes its own space, and is left out on the Time tab
 * that already shows it.
 */
export function PhoneTimer() {
  const own = useOwnTimer();
  const pathname = usePathname();
  const tab = useSearchParams().get('tab');
  if (!own?.timer || (pathname === `/projects/${own.timer.project_id}` && tab === 'time')) return null;
  return (
    <div className="border-b border-white/[0.06] px-2 py-1.5 lg:hidden" role="region" aria-label="Your timer">
      <TimerControls timer={own.timer} project={own.project} />
    </div>
  );
}
