'use client';

import { useState, useMemo } from 'react';
import { Task } from '@/lib/types';
import { ChevronLeft, ChevronRight, ChevronDown, AlertCircle, Plus } from 'lucide-react';
import { Tooltip } from '@/components/ui/Tooltip';
import { formatCalendarDay } from '@/lib/time-format';
import { calendarMonth, otherMonthMatches } from '@/lib/project-rows';
import { parseDateOnly, toLocalDateString } from '@/lib/date-utils';
import { useApp } from '@/lib/store';
import { useRegion } from '@/lib/region/context';

interface CalendarViewProps {
  tasks: Task[];
  parents?: Map<string, string>;
  filtering?: boolean;
  onViewTask?: (task: Task) => void;
  /** Clicking a day's empty space creates a task due that day. */
  onAddTask?: (date: string) => void;
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

// Same philosophy as PriorityBadge: color only above medium, so red and
// amber stay meaningful and the calendar never invents its own palette.
const PRIORITY_DOT: Record<string, string> = {
  urgent: 'bg-red-500',
  high: 'bg-amber-500',
  medium: 'bg-zinc-400',
  low: 'bg-zinc-600',
};

const STATUS_STYLE: Record<string, { bg: string; text: string }> = {
  done: { bg: 'bg-emerald-500/15', text: 'text-emerald-300' },
  in_progress: { bg: 'bg-brand-500/15', text: 'text-brand-300' },
  in_review: { bg: 'bg-amber-500/15', text: 'text-amber-300' },
  todo: { bg: 'bg-white/[0.03]', text: 'text-zinc-300' },
};

export function CalendarView({ tasks, parents, filtering = false, onViewTask, onAddTask }: CalendarViewProps) {
  const { team } = useApp();
  const owners = useMemo(() => new Map(team.map(m => [m.id, m.name])), [team]);
  const assigned = (task: Task) => task.assignee_ids.map(id => owners.get(id)).filter(Boolean).join(', ') || (task.assignee_ids.length ? 'Assigned' : 'Unassigned');
  const label = (task: Task) => {
    const parent = task.parent_task_id && parents?.get(task.parent_task_id);
    return parent ? `${task.title} · ${parent}` : task.title;
  };
  const [currentDate, setCurrentDate] = useState(() => parseDateOnly(toLocalDateString()));
  const [expandedDay, setExpandedDay] = useState<number | null>(null);
  // Folded by default: with an agent proposing work faster than it gets
  // scheduled, this section can outnumber the calendar itself and drown it.
  const [tray, setTray] = useState({ filtering, open: filtering });
  if (tray.filtering !== filtering) setTray({ filtering, open: filtering });
  const showUnscheduled = tray.open;
  const { locale, weekStart } = useRegion();

  const year = currentDate.getFullYear();
  const month = currentDate.getMonth();

  const firstDayOfMonth = new Date(year, month, 1);
  const lastDayOfMonth = new Date(year, month + 1, 0);
  const firstWeekday = firstDayOfMonth.getDay();
  // Leading cells before the 1st: columns start on the workspace's first day of the week.
  const startingDay = (firstWeekday - weekStart + 7) % 7;
  const daysInMonth = lastDayOfMonth.getDate();

  const prevMonth = () => {
    setCurrentDate(new Date(year, month - 1, 1));
    setExpandedDay(null);
  };

  const nextMonth = () => {
    setCurrentDate(new Date(year, month + 1, 1));
    setExpandedDay(null);
  };

  const goToToday = () => {
    setCurrentDate(parseDateOnly(toLocalDateString()));
    setExpandedDay(null);
  };

  const monthName = currentDate.toLocaleDateString(locale, { month: 'long', year: 'numeric' });

  const { days: tasksByDay, count: scheduledCount } = useMemo(
    () => calendarMonth(tasks, year, month), [tasks, year, month],
  );

  // A search must still reveal an undated completed match. Without filters
  // the tray only holds work that is waiting to be scheduled.
  const unscheduledTasks = useMemo(() => {
    const priorityOrder = { urgent: 0, high: 1, medium: 2, low: 3 };
    return tasks
      .filter(t => !t.start_date && !t.due_date && (filtering || t.status !== 'done'))
      .sort((a, b) =>
        (priorityOrder[a.priority as keyof typeof priorityOrder] ?? 2) -
        (priorityOrder[b.priority as keyof typeof priorityOrder] ?? 2));
  }, [tasks, filtering]);

  const { count: elsewhere, nearest: otherDate } = filtering
    ? otherMonthMatches(tasks, year, month) : { count: 0, nearest: null };
  const today = parseDateOnly(toLocalDateString());
  const todayYear = today.getFullYear();
  const todayMonth = today.getMonth();
  const todayDate = today.getDate();

  const isToday = (day: number) => todayYear === year && todayMonth === month && todayDate === day;
  const isPast = (day: number) => {
    if (year < todayYear) return true;
    if (year === todayYear && month < todayMonth) return true;
    if (year === todayYear && month === todayMonth && day < todayDate) return true;
    return false;
  };
  const isCurrentMonth = todayYear === year && todayMonth === month;
  const isWeekend = (dayOfWeek: number) => dayOfWeek === 0 || dayOfWeek === 6;

  const MAX_VISIBLE = 3;

  // Build day cells. Adjacent-month cells show their muted day numbers so
  // the grid reads as a continuous timeline rather than broken blank boxes;
  // they are display-only.
  const days = [];
  const prevMonthLastDay = new Date(year, month, 0).getDate();
  for (let i = 0; i < startingDay; i++) {
    days.push(
      <div key={`empty-${i}`} className="min-h-12 sm:min-h-[5rem] lg:min-h-[7rem] p-1 lg:p-1.5 bg-white/[0.02] border-b border-r border-white/[0.06]">
        <span className="inline-flex items-center justify-center w-6 h-6 text-xs text-zinc-600">
          {prevMonthLastDay - startingDay + 1 + i}
        </span>
      </div>,
    );
  }

  for (let day = 1; day <= daysInMonth; day++) {
    const dayTasks = tasksByDay[day] || [];
    const dayOfWeek = (firstWeekday + day - 1) % 7;
    const todayHighlight = isToday(day);
    const past = isPast(day);
    const deadline = dayTasks.some(({ task, kind }) => kind !== 'Start' && task.status !== 'done');
    const overdue = past && deadline;
    const dueToday = todayHighlight && deadline;
    const isExpanded = expandedDay === day;
    const visibleTasks = isExpanded ? dayTasks : dayTasks.slice(0, MAX_VISIBLE);
    const hiddenCount = dayTasks.length - MAX_VISIBLE;

    const dayIso = `${year}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    days.push(
      <div
        key={day}
        onClick={onAddTask ? () => onAddTask(dayIso) : undefined}
        title={onAddTask ? 'Add a task due this day' : undefined}
        className={`group min-h-12 sm:min-h-[5rem] lg:min-h-[7rem] p-1 lg:p-1.5 border-b border-r border-white/[0.06] transition-colors relative overflow-hidden ${
          onAddTask ? 'cursor-pointer hover:bg-white/[0.05]' : ''
        } ${
          todayHighlight ? 'bg-brand-500/15' :
          isWeekend(dayOfWeek) ? 'bg-white/[0.02]' :
          'bg-surface-raised'
        }`}
      >
        {/* Day number */}
        <div className="flex flex-wrap items-center justify-between mb-0.5 lg:mb-1">
          <button type="button" disabled={!onAddTask} aria-label={onAddTask ? `Add task due ${dayIso}` : dayIso}
            className={`inline-flex items-center justify-center w-6 h-6 rounded-full text-xs font-semibold ${
            todayHighlight
              ? 'bg-brand-600 text-white'
              : past
                ? 'text-zinc-600'
                : 'text-zinc-300'
          }`}>
            {day}
          </button>
          {overdue && (
            <Tooltip content="Has tasks past their due date">
              <AlertCircle size={12} className="text-red-500 flex-shrink-0" />
            </Tooltip>
          )}
          {dueToday && !overdue && (
            <span className="hidden sm:inline text-[11px] font-semibold text-amber-400 bg-amber-500/15 sm:px-1 rounded">
              Due today
            </span>
          )}
          {dayTasks.length > 0 && !overdue && !dueToday && (
            <Tooltip content={`${dayTasks.length} task${dayTasks.length === 1 ? '' : 's'} scheduled this day`}>
              <span className={`text-[11px] font-medium cursor-default ${past ? 'text-zinc-500' : 'text-zinc-400'}`}>
                {dayTasks.length}
              </span>
            </Tooltip>
          )}
        </div>

        {onAddTask && (
          <Plus
            size={12}
            className="absolute bottom-1.5 right-1.5 text-zinc-600 opacity-0 group-hover:opacity-100 transition-opacity"
            aria-hidden="true"
          />
        )}

        {/* Task items */}
        {dayTasks.length > 0 && <span className="block sm:hidden h-1 w-1 rounded-full bg-brand-500 mx-auto" aria-hidden="true" />}
        <div className="hidden sm:block space-y-0.5">
          {visibleTasks.map(({ task, kind }) => {
            const style = STATUS_STYLE[task.status] || STATUS_STYLE.todo;
            const isDone = task.status === 'done';
            const taskOverdue = kind !== 'Start' && past && !isDone;
            const taskDueToday = kind !== 'Start' && dueToday && !isDone;

            return (
              // The Tooltip trigger is inline-flex and sizes to content; without
              // w-full on it the pill has no width bound, truncate never
              // engages, and titles crept across cell borders.
              <Tooltip key={task.id} content={`${kind} ${formatCalendarDay(dayIso)} · ${label(task)} · ${assigned(task)} · ${task.priority} priority`} position="bottom" className="w-full">
                <button
                  type="button"
                  aria-label={`${label(task)}, ${assigned(task)}, ${kind} ${dayIso}`}
                  onClick={(e) => { e.stopPropagation(); onViewTask?.(task); }}
                  className={`w-full min-w-0 flex items-center gap-0.5 sm:gap-1 text-[11px] px-0.5 sm:px-1.5 py-0.5 rounded text-left cursor-pointer hover:shadow-sm transition-shadow focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-brand-500 ${
                    taskOverdue
                      ? 'bg-red-500/15 text-red-300'
                      : taskDueToday
                      ? 'bg-amber-500/15 text-amber-300 font-medium'
                      : `${style.bg} ${style.text}`
                  } ${isDone ? 'line-through opacity-60' : ''}`}
                >
                  <span className={`w-1.5 h-1.5 rounded-full flex-shrink-0 ${PRIORITY_DOT[task.priority] || PRIORITY_DOT.medium}`} aria-hidden="true" />
                  <span className="truncate">{kind} · {label(task)}</span>
                </button>
              </Tooltip>
            );
          })}
          {!isExpanded && hiddenCount > 0 && (
            <button
              onClick={(e) => { e.stopPropagation(); setExpandedDay(day); }}
              className="text-[11px] text-brand-300 hover:text-brand-300 font-medium sm:pl-1 hover:underline"
            >
              +{hiddenCount} more
            </button>
          )}
          {isExpanded && hiddenCount > 0 && (
            <button
              onClick={(e) => { e.stopPropagation(); setExpandedDay(null); }}
              className="text-[11px] text-zinc-400 hover:text-zinc-300 font-medium sm:pl-1 hover:underline"
            >
              show less
            </button>
          )}
        </div>
      </div>,
    );
  }

  // Trailing cells: next month's muted day numbers.
  const totalCells = startingDay + daysInMonth;
  const remainingCells = totalCells % 7 === 0 ? 0 : 7 - (totalCells % 7);
  for (let i = 0; i < remainingCells; i++) {
    days.push(
      <div key={`trail-${i}`} className="min-h-12 sm:min-h-[5rem] lg:min-h-[7rem] p-1 lg:p-1.5 bg-white/[0.02] border-b border-r border-white/[0.06]">
        <span className="inline-flex items-center justify-center w-6 h-6 text-xs text-zinc-600">{i + 1}</span>
      </div>,
    );
  }

  return (
    <div className="space-y-4">
      <div className="glass-card rounded-xl overflow-hidden">
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-2 p-3 lg:p-4 border-b border-white/[0.08] bg-white/[0.03]">
          <div>
            <h3 className="text-base lg:text-lg font-semibold text-white">{monthName}</h3>
            <p className="text-xs text-zinc-400 mt-0.5">
              {scheduledCount} task{scheduledCount !== 1 ? 's' : ''} scheduled
              {unscheduledTasks.length > 0 && (
                <span className="text-zinc-500"> &middot; {unscheduledTasks.length} unscheduled</span>
              )}
            </p>
          </div>
          <div className="ml-auto flex items-center gap-1 lg:gap-2">
            {!isCurrentMonth && (
              <button
                onClick={goToToday}
                className="px-2 lg:px-3 py-1 text-xs lg:text-sm font-medium text-brand-300 hover:bg-brand-500/15 rounded-lg transition-colors"
              >
                Today
              </button>
            )}
            <button
              aria-label="Previous month"
              onClick={prevMonth}
              className="p-2 rounded-lg text-zinc-400 hover:bg-white/[0.06] transition-colors"
            >
              <ChevronLeft size={20} />
            </button>
            <button
              aria-label="Next month"
              onClick={nextMonth}
              className="p-2 rounded-lg text-zinc-400 hover:bg-white/[0.06] transition-colors"
            >
              <ChevronRight size={20} />
            </button>
          </div>
        </div>

        {filtering && otherDate && (
          <button type="button" className="px-4 py-2 text-sm text-brand-300 hover:underline" onClick={() => {
            setCurrentDate(parseDateOnly(otherDate));
            setExpandedDay(null);
          }}>
            {elsewhere} scheduled in other months. Go to {formatCalendarDay(otherDate)}
          </button>
        )}
        {/* Day headers */}
        <div className="grid grid-cols-7 border-b border-white/[0.08]">
          {WEEKDAYS.map((_, i) => (i + weekStart) % 7).map((dow) => (
            <div
              key={dow}
              className={`p-2 text-center text-xs font-medium bg-white/[0.03] ${
                isWeekend(dow) ? 'text-zinc-500' : 'text-zinc-400'
              }`}
            >
              <span className="hidden lg:inline">{WEEKDAYS[dow]}</span>
              <span className="lg:hidden">{WEEKDAYS[dow].charAt(0)}</span>
            </div>
          ))}
        </div>

        {/* Calendar grid */}
        <div className="grid grid-cols-7">
          {days}
        </div>

        <div className="sm:hidden divide-y divide-white/[0.06]">
          {Object.entries(tasksByDay).map(([day, items]) => items.map(({ task, kind }) => (
            <button key={`${day}-${task.id}`} type="button" onClick={() => onViewTask?.(task)}
              className="flex w-full gap-3 px-3 py-2 text-left text-sm hover:bg-white/[0.04]">
              <span className={kind !== 'Start' && isPast(Number(day)) && task.status !== 'done' ? 'text-red-400' : 'text-zinc-400'}>{day}</span>
              <span className="min-w-0 break-words">
                <span className={task.status === 'done' ? 'line-through text-zinc-400' : 'text-white'}>{kind} · {label(task)}</span>
                <span className="block text-xs text-zinc-400">{assigned(task)}</span>
              </span>
            </button>
          )))}
        </div>

        {/* Legend */}
        <div className="hidden sm:flex items-center gap-4 px-3 lg:px-4 py-2 border-t border-white/[0.06] bg-white/[0.03] flex-wrap">
          <div className="flex items-center gap-1.5 text-[11px] text-zinc-400">
            <span className="w-2 h-2 rounded-full bg-red-500" /> Urgent
          </div>
          <div className="flex items-center gap-1.5 text-[11px] text-zinc-400">
            <span className="w-2 h-2 rounded-full bg-amber-500" /> High
          </div>
          <div className="flex items-center gap-1.5 text-[11px] text-zinc-400">
            <span className="w-2 h-2 rounded-full bg-zinc-400" /> Medium
          </div>
          <div className="flex items-center gap-1.5 text-[11px] text-zinc-400">
            <span className="w-2 h-2 rounded-full bg-zinc-600" /> Low
          </div>
          <div className="hidden lg:flex items-center gap-3 text-[11px] text-zinc-400 ml-auto">
            <span className="flex items-center gap-1.5">
              <span className="w-2 h-2 rounded-full bg-amber-500" /> Due today
            </span>
            <span className="flex items-center gap-1.5">
              <AlertCircle size={10} className="text-red-500" /> Overdue
            </span>
          </div>
        </div>
      </div>

      {/* Unscheduled tasks: collapsed by default, open (in-progress and
          waiting) work only, most urgent first. */}
      {unscheduledTasks.length > 0 && (
        <div className="glass-card rounded-xl overflow-hidden">
          <button
            type="button"
            onClick={() => setTray({ filtering, open: !showUnscheduled })}
            aria-expanded={showUnscheduled}
            className="w-full flex items-center gap-2 px-3 lg:px-4 py-2.5 text-left hover:bg-white/[0.04] transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-brand-500"
          >
            <ChevronDown
              size={14}
              className={`text-zinc-500 transition-transform ${showUnscheduled ? '' : '-rotate-90'}`}
              aria-hidden="true"
            />
            <h4 className="text-sm font-semibold text-zinc-300">
              No dates ({unscheduledTasks.length})
            </h4>

          </button>
          {showUnscheduled && (
          <div className="p-2 lg:p-3 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-1.5 border-t border-white/[0.08]">
            {unscheduledTasks.map((task) => {
              const style = STATUS_STYLE[task.status] || STATUS_STYLE.todo;
              return (
                <button type="button"
                  key={task.id}
                  onClick={() => onViewTask?.(task)}
                  className={`flex items-center gap-2 text-xs px-2.5 py-2 rounded-lg cursor-pointer hover:shadow-sm transition-shadow ${style.bg} ${style.text}`}
                >
                  <span className={`w-1.5 h-1.5 rounded-full flex-shrink-0 ${PRIORITY_DOT[task.priority] || PRIORITY_DOT.medium}`} />
                  <span className="min-w-0 text-left">
                    <span className={`block truncate ${task.status === 'done' ? 'line-through' : ''}`}>{label(task)}</span>
                    <span className="block truncate text-zinc-400">{assigned(task)}</span>
                  </span>
                </button>
              );
            })}
          </div>
          )}
        </div>
      )}
    </div>
  );
}
