'use client';

import { useRef, useState } from 'react';
import { CalendarClock, CalendarDays, ChartNoAxesGantt, ChevronLeft, ChevronRight, Diamond, LockKeyhole } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { EmptyState } from '@/components/ui/EmptyState';
import { GroupLabel } from '@/components/ui/GroupLabel';
import { IconButton } from '@/components/ui/IconButton';
import { ShowMore, SHOW_MORE_STEP } from '@/components/ui/ShowMore';
import { Checkbox } from '@/components/ui/inputs/Checkbox';
import { toast } from '@/components/ui/Toast';
import { canManageAllTasks, hasPermission } from '@/lib/access-control';
import { useAuth } from '@/lib/auth-context';
import { toLocalDateString } from '@/lib/date-utils';
import { useDemo } from '@/lib/demo-context';
import { defaultCalendar, shiftTaskDates, taskReadiness } from '@/lib/project-scheduling';
import { sortProjectSections } from '@/lib/project-sections';
import { useRead } from '@/lib/query-cache';
import { projectSectionsRead, workspaceDaysRead } from '@/lib/reads';
import { useRegion } from '@/lib/region/context';
import { addDays, weekdayOf } from '@/lib/schedules';
import { apiDateOf } from '@/lib/schemas/shared';
import { formatCalendarDay } from '@/lib/time-format';
import type { Project, Task } from '@/lib/types';
import { PHONE_QUERY, useMedia } from '@/lib/use-media';
import { projectDays } from '@/lib/working-days';
import { Bone, Skeleton } from './TabLayout';
import { ProjectCalendarPanel, policyNames } from './ProjectCalendarPanel';
import { timelineFocus, timelineLanes, timelineSpan } from './timeline-layout';

interface TimelineProps {
  project: Project;
  tasks: Task[];
  onOpen: (task: Task) => void;
  onPlan: (task: Task, dates?: { start_date: string | null; due_date: string | null }) => void;
}

function dateLabel(start?: string | null, due?: string | null) {
  if (start && due) return start === due ? formatCalendarDay(start) : formatCalendarDay(start) + ' to ' + formatCalendarDay(due);
  if (start) return 'Starts ' + formatCalendarDay(start);
  return due ? 'Due ' + formatCalendarDay(due) : 'No date';
}

const columns = 'grid grid-cols-[minmax(0,44%)_minmax(0,1fr)] @2xl:grid-cols-[minmax(0,30%)_minmax(0,1fr)]';

export function ProjectTimeline(props: TimelineProps) {
  const { teamMemberId } = useAuth();
  return <Timeline key={props.project.id + '/' + teamMemberId} {...props} />;
}

function Timeline({ project, tasks, onOpen, onPlan }: TimelineProps) {
  const { access } = useAuth();
  const { isDemoMode } = useDemo();
  const { weekStart, locale } = useRegion();
  const read = useRead(projectSectionsRead(project.id, isDemoMode));
  const length = useMedia(PHONE_QUERY) ? 7 : 14;
  const today = toLocalDateString();
  const [anchor, setAnchor] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [baseline, setBaseline] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [limit, setLimit] = useState(SHOW_MORE_STEP);
  const drag = useRef<{ task: Task; x: number } | null>(null);
  const workspaceDays = useRead(workspaceDaysRead(isDemoMode)).data?.calendar ?? null;
  const calendar = projectDays(project.schedule_calendar, workspaceDays) ?? defaultCalendar;
  const canConfigure = hasPermission(access, 'projects.manage');
  const canPlan = canManageAllTasks(access);
  const lanes = timelineLanes(tasks, sortProjectSections(read.data ?? []));
  const focus = anchor ?? timelineFocus(tasks, today);
  const first = addDays(focus, -((weekdayOf(focus) - weekStart + 7) % 7));
  const days = Array.from({ length }, (_, i) => addDays(first, i));
  const last = days[length - 1];
  const showBaseline = tasks.some(task => task.baseline_start || task.baseline_due);
  const current = tasks.find(task => task.id === selected);
  const blockers = current ? tasks.filter(t => current.blocked_by_ids.includes(t.id)) : [];
  const following = current ? tasks.filter(t => t.blocked_by_ids.includes(current.id)) : [];
  const picker = new Intl.DateTimeFormat(locale, { weekday: 'narrow', timeZone: 'UTC' });
  const percentage = (day: number) => (100 * day / length) + '%';

  const propose = (task: Task, delta: number) => {
    const start = apiDateOf(task.start_date ?? task.due_date ?? '');
    if (!delta || !start || !canPlan || task.fixed_date || task.status === 'done') return;
    const dates = shiftTaskDates(task, addDays(start, delta), calendar);
    if (dates) onPlan(task, dates);
    else toast('error', 'Check the working days and date range before moving this task.');
  };

  // One height unit per lane heading, two per task. The SVG shares the same
  // scale so connections stay aligned as the date columns resize.
  let units = 0;
  let remaining = limit;
  const visible = lanes.map(lane => {
    const rows = lane.tasks.slice(0, remaining);
    remaining -= rows.length;
    if (rows.length) units++;
    return { ...lane, rows: rows.map(task => {
      const center = units + 1;
      units += 2;
      return { task, center, span: timelineSpan(task.start_date, task.due_date, first, length) };
    }) };
  }).filter(lane => lane.rows.length);
  const rows = visible.flatMap(lane => lane.rows);
  const source = rows.find(row => row.task.id === selected);
  const related = new Set([...blockers, ...following].map(task => task.id));

  return (
    <Card title="Timeline" icon={<ChartNoAxesGantt />} className="@container min-w-0"
      description={<span aria-live="polite">{formatCalendarDay(first)} to {formatCalendarDay(last)} · {policyNames[calendar.policy]}</span>}
      action={<>
        <IconButton icon={<ChevronLeft />} label="Previous dates" onClick={() => setAnchor(addDays(first, -length))} />
        <Button size="sm" variant="secondary" onClick={() => setAnchor(today)}>Today</Button>
        <IconButton icon={<ChevronRight />} label="Next dates" onClick={() => setAnchor(addDays(first, length))} />
        {canConfigure && <IconButton icon={<CalendarDays />} label="Project calendar" onClick={() => setEditing(true)} />}
      </>}>
      {!read.data && read.failed ? <EmptyState variant="error" title="Could not load sections" onRetry={read.reload} />
        : !read.data ? <Skeleton label="Loading timeline"><Bone className="h-36" /></Skeleton>
        : !tasks.length ? <EmptyState compact title="No tasks in this view" description="Tasks with and without dates appear here." />
        : <>
          <div className="flex flex-wrap items-center justify-between gap-2 pb-3 text-xs text-zinc-400">
            <p>Select a date bar to see dependencies.{canPlan && ' Use the date button to preview a change.'}</p>
            {showBaseline && <Checkbox size="sm" label="Show baseline" checked={baseline} onChange={setBaseline} />}
          </div>
          {current && <div role="status" className="mb-3 rounded-lg bg-white/[0.04] p-3 text-xs leading-relaxed text-zinc-300">
            <p className="break-words font-medium text-zinc-100">{current.title} · {taskReadiness(current, tasks, today)} · {dateLabel(current.start_date, current.due_date)}</p>
            {current.blocked_by_ids.length > 0 && <p className="break-words">Depends on {blockers.map(t => t.title).join(', ')}{blockers.length < current.blocked_by_ids.length && (blockers.length ? ' and work outside this view' : 'work outside this view')}</p>}
            {following.length > 0 && <p className="break-words">Blocks {following.map(t => t.title).join(', ')}</p>}
            {baseline && (current.baseline_start || current.baseline_due) && <p>Baseline · {dateLabel(current.baseline_start, current.baseline_due)}</p>}
          </div>}
          <div className={columns}>
            <p className="self-center text-xs font-medium text-zinc-400">Task and dates</p>
            <div className="flex">
              {days.map(day => <div key={day} className={`min-w-0 flex-1 text-center text-[11px] tabular-nums ${day === today ? 'font-semibold text-brand-300' : 'text-zinc-400'}`}>
                <span className="block">{picker.format(new Date(day))}</span>{Number(day.slice(-2))}
                <span className="sr-only">{day === today && ' Today'}{calendar.holidays.includes(day) && ' Holiday'}</span>
              </div>)}
            </div>
          </div>
          <div className="relative mt-2">
            <div aria-hidden="true" className={`pointer-events-none absolute inset-0 ${columns}`}>
              <div />
              <div className="relative flex">
                {days.map(day => <div key={day} className={`flex-1 border-l border-white/[0.06] ${day === today ? 'bg-brand-500/10' : !calendar.weekdays.includes(weekdayOf(day)) || calendar.holidays.includes(day) ? 'bg-white/[0.04]' : ''}`}>
                  {day === today && <div className="mx-auto h-full w-px bg-brand-500/60" />}
                </div>)}
                {source?.span && <svg className="absolute inset-0 z-[1] h-full w-full text-brand-400" viewBox={`0 0 ${length} ${units}`} preserveAspectRatio="none">
                  {rows.map(row => {
                    if (!related.has(row.task.id) || !row.span || !source.span) return null;
                    const incoming = source.task.blocked_by_ids.includes(row.task.id);
                    const from = incoming ? row : source;
                    const to = incoming ? source : row;
                    const x = from.span!.to + 0.5;
                    const end = to.span!.from + 0.5;
                    if (x < 0 || x > length || end < 0 || end > length) return null;
                    return <path key={row.task.id} d={`M ${x} ${from.center} H ${(x + end) / 2} V ${to.center} H ${end}`}
                      fill="none" stroke="currentColor" vectorEffect="non-scaling-stroke" strokeWidth="1.5" />;
                  })}
                </svg>}
              </div>
            </div>
            {visible.map(lane => (
              <section key={lane.id}>
                <GroupLabel as="h3" className="flex h-8 items-center gap-2 bg-white/[0.03] px-2">
                  <span className="truncate">{lane.name}</span>{lane.tasks.length}
                </GroupLabel>
                {lane.rows.map(({ task, span }) => {
                  const editable = canPlan && task.status !== 'done' && !task.fixed_date;
                  const original = baseline && timelineSpan(task.baseline_start, task.baseline_due, first, length);
                  const date = apiDateOf(task.start_date ?? task.due_date ?? '');
                  const label = dateLabel(task.start_date, task.due_date);
                  const selectedRow = selected === task.id;
                  const active = selectedRow || related.has(task.id);
                  const marker = !task.start_date || !task.due_date;
                  return (
                    <div key={task.id} className={`${columns} h-16 border-b border-white/[0.06] ${active ? 'bg-brand-500/10' : ''}`}>
                      <div className="flex min-w-0 items-center gap-1 pr-1">
                        <button type="button" onClick={() => onOpen(task)} className="min-w-0 flex-1 rounded text-left hover:text-brand-300 focus-visible:ring-2 focus-visible:ring-brand-500">
                          <span className="flex items-center gap-1 text-sm font-medium">
                            {task.fixed_date && <LockKeyhole size={12} className="shrink-0" aria-label="Fixed" />}
                            {task.milestone && <Diamond size={12} className="shrink-0" aria-label="Milestone" />}
                            <span className={`truncate ${task.status === 'done' ? 'text-zinc-400 line-through' : ''}`}>{task.title}</span>
                          </span>
                          <span className="block truncate text-[11px] text-zinc-400">{label}</span>
                        </button>
                        {editable && <IconButton icon={<CalendarClock />} label={'Preview dates for ' + task.title} onClick={() => onPlan(task)} />}
                      </div>
                      <button type="button" aria-pressed={selectedRow} aria-label={`${task.title}, ${label}. ${date && !span ? 'Show dates' : 'Show dependencies'}`}
                        className="relative min-w-0 rounded text-xs text-zinc-400 hover:bg-white/[0.04] focus-visible:ring-2 focus-visible:ring-brand-500"
                        onClick={() => {
                          if (date && !span) setAnchor(date);
                          setSelected(selectedRow && (!date || span) ? null : task.id);
                        }}
                        onKeyDown={event => {
                          if (editable && date && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
                            event.preventDefault();
                            if (!event.repeat) propose(task, event.key === 'ArrowLeft' ? -1 : 1);
                          }
                        }}
                        onDragOver={event => { if (drag.current?.task === task) event.preventDefault(); }}
                        onDrop={event => {
                          if (drag.current?.task !== task) return;
                          event.preventDefault();
                          const delta = Math.round((event.clientX - drag.current.x) * length / event.currentTarget.clientWidth);
                          drag.current = null;
                          propose(task, delta);
                        }}>
                        {original && <span aria-hidden="true" className="absolute bottom-2 h-1 rounded bg-zinc-400"
                          style={{ left: percentage(original.left), width: percentage(original.width) }} />}
                        {span ? <span draggable={editable} className={`absolute inset-y-2 flex items-center justify-center ${editable ? 'cursor-grab' : ''}`}
                          style={{ left: percentage(span.left), width: percentage(span.width) }}
                          onDragStart={event => { drag.current = { task, x: event.clientX }; event.dataTransfer.effectAllowed = 'move'; }}
                          onDragEnd={() => { drag.current = null; }}>
                          <span className={`${task.milestone ? 'h-3 w-3 rotate-45' : marker ? task.start_date ? 'h-4 w-1 rounded' : 'h-3 w-3 rounded-full' : 'h-3 w-full rounded'} ${task.status === 'done' ? 'bg-zinc-400' : active ? 'bg-brand-300' : 'bg-brand-500'}`} />
                        </span> : date ? (date < first ? 'Earlier' : 'Later') : 'Unscheduled'}
                      </button>
                    </div>
                  );
                })}
              </section>
            ))}
          </div>
          <ShowMore shown={rows.length} total={tasks.length} noun="tasks" onMore={() => setLimit(limit + SHOW_MORE_STEP)} />
        </>}
      {editing && canConfigure && <ProjectCalendarPanel project={project} close={() => setEditing(false)} />}
    </Card>
  );
}
