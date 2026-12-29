'use client';

import { Suspense, useMemo, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { Tabs, tabId, tabPanelId } from '@/components/ui/Tabs';
import { WorkQueue } from '@/components/tasks/WorkQueue';
import { canSeeTeamWork } from '@/lib/work-queue';
import { useApp } from '@/lib/store';
import { useAuth } from '@/lib/auth-context';
import { Header } from '@/components/layout/Header';
import { CardHeader } from '@/components/ui/Card';
import { CountBadge } from '@/components/ui/CountBadge';
import { EmptyState } from '@/components/ui/EmptyState';
import { PriorityBadge } from '@/components/ui/Badge';
import { useTaskUrlParam } from '@/lib/use-task-url';
import { useTaskWarmer } from '@/lib/reads';
import { useNeedsYou } from '@/lib/use-needs-you';
import { attentionRows } from '@/lib/my-attention';
import { NeedsYouView } from '@/components/agent/NeedsYouView';
import { CardLink, Skeleton } from '@/components/projects/TabLayout';
import { ShowMore, SHOW_MORE_STEP } from '@/components/ui/ShowMore';
import { Pill } from '@/components/ui/Pill';
import { taskIsOverdue } from '@/lib/project-metrics';
import { taskPlace } from '@/lib/project-sections';
import { useProjectSectionNames } from '@/components/project-sections/useProjectSectionNames';
import { Button } from '@/components/ui/Button';
import { NewDatePanel } from '@/components/delays/NewDatePanel';
import { QueueRows } from './QueueRows';
import {
  Zap, Activity, Eye, CalendarClock,
  ChevronRight, Check, ClipboardList, BellRing,
} from 'lucide-react';
import { Task } from '@/lib/types';
import { TaskDates } from '@/components/tasks/TaskDates';
import { myTaskRows } from '@/lib/my-task-rows';
import { SubtaskRow } from '@/components/tasks/SubtaskRow';
import { hasPermission, isModuleEnabled } from '@/lib/access-control';
import { getReviewProfile } from '@/lib/autonomy';
import { MergeReviewModal } from '@/components/tasks/MergeReviewModal';
import { ReminderRow } from '@/components/reminders/ReminderRow';
import { ReminderComposer } from '@/components/reminders/ReminderComposer';
import { UnreadLabel, useCardUnread } from '@/components/tasks/TaskUnread';
import { MyTaskSubtasks } from '@/components/tasks/MyTaskSubtasks';
import { AskAiRowMenu } from '@/components/chat/useAskAi';

// One task per band, with a separate place to answer each open question.
type Flag = { icon: React.ReactNode; context: string; onOpen?: () => void };
type Entry = { task: Task; flag: Flag };

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

const TASK_SUBTITLES = {
  mine: 'See what needs your attention and what’s due next.',
  team: 'Review open tasks across the team’s active projects.',
};

export default function RadarPage() {
  // useSearchParams (the open task) needs a Suspense boundary on a static page.
  return (
    <Suspense fallback={null}>
      <RadarPageContent />
    </Suspense>
  );
}

function RadarPageContent() {
  const { tasks, projects, taskSuggestions, timeEntries, addReminder, loading: storeLoading, loadErrors } = useApp();
  const { teamMemberId, access } = useAuth();
  const cardUnread = useCardUnread();
  const query = useSearchParams();
  const router = useRouter();
  const teamAllowed = canSeeTeamWork(access);
  const view = teamAllowed && query.get('view') === 'team' ? 'team' : 'mine';
  const showView = (next: 'mine' | 'team') => {
    if (next === view) return;
    const url = new URL(window.location.href);
    if (next === 'team') url.searchParams.set('view', next);
    else url.searchParams.delete('view');
    window.history.pushState(null, '', url.pathname + url.search);
  };

  // The open task is the URL's ?task=, so the address bar is a link to it.
  const { openTask: setViewingTaskId } = useTaskUrlParam();
  // Pointing at a task warms its panel, so it opens with its emails and files.
  const warmTask = useTaskWarmer();
  const [reviewingTaskId, setReviewingTaskId] = useState<string | null>(null);
  const [redating, setRedating] = useState<string | null>(null);
  const [showDoneReminders, setShowDoneReminders] = useState(false);
  // Subtask trays the person opened or closed; the rest follow the default.
  const [trayOpen, setTrayOpen] = useState<Map<string, boolean>>(() => new Map());

  const isAgentsEnabled = isModuleEnabled(access, 'agents');
  const canReviewSuggestions = access?.role !== 'guest' && hasPermission(access, 'suggestions.manage');

  const suggestionById = useMemo(
    () => new Map(taskSuggestions.map(s => [s.id, s])),
    [taskSuggestions],
  );
  const projectById = useMemo(() => new Map(projects.map(p => [p.id, p])), [projects]);
  const taskById = useMemo(() => new Map(tasks.map(t => [t.id, t])), [tasks]);
  const sectionNames = useProjectSectionNames();
  const sectionOf = (task: Task) => (task.initiative_id ? sectionNames.get(task.initiative_id) : undefined);

  const needsState = useNeedsYou();
  const { items, review, dueReminders, laterReminders, doneReminders, count: needsYouCount, failed, loading } = needsState;
  const [shown, setShown] = useState(SHOW_MORE_STEP);
  const [reviewShown, setReviewShown] = useState(SHOW_MORE_STEP);
  const tasksIncomplete = storeLoading || loadErrors.includes('tasks');
  const remindersFailed = loadErrors.includes('reminders');
  const pendingSuggestions = isAgentsEnabled && canReviewSuggestions
    ? needsState.agents.suggestions
    : 0;

  const inProgress = useMemo(
    () => tasks
      .filter(t => t.status === 'in_progress' && teamMemberId && t.assignee_ids.includes(teamMemberId))
      .sort((a, b) => new Date(b.updated_at).getTime() - new Date(a.updated_at).getTime()),
    [tasks, teamMemberId],
  );

  // Your full queue, whatever your role: everything assigned to you that is not done.
  // Grouping below drops what is already on the page above. Soonest due
  // first, undated last.
  const assignedToYou = useMemo(() => {
    if (!teamMemberId) return [];
    const PRIORITY_RANK: Record<Task['priority'], number> = { urgent: 0, high: 1, medium: 2, low: 3 };
    return tasks
      .filter(t =>
        t.assignee_ids.includes(teamMemberId)
        && (t.status === 'todo' || t.status === 'in_review'))
      .sort((a, b) => {
        const left = a.due_date || a.start_date || 'z';
        const right = b.due_date || b.start_date || 'z';
        if (left !== right) return left.localeCompare(right);
        return PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority];
      });
  }, [tasks, teamMemberId]);

  const reviewingTask = reviewingTaskId ? tasks.find(t => t.id === reviewingTaskId) ?? null : null;
  const reviewingProfile = reviewingTask
    ? getReviewProfile(
        reviewingTask,
        reviewingTask.source_task_suggestion_id ? suggestionById.get(reviewingTask.source_task_suggestion_id) : undefined,
        timeEntries,
      )
    : null;
  // ── The one row anatomy every band uses ────────────────────────────────
  //    [icon square] [title / section · project · context]        [meta] [affordance]

  const iconSquare = (Icon: typeof Zap, tone: string) => (
    <span className={`w-8 h-8 rounded-lg flex items-center justify-center flex-shrink-0 ${tone}`}>
      <Icon size={15} aria-hidden="true" />
    </span>
  );

  const row = (opts: {
    key: string;
    icon: React.ReactNode;
    title: string;
    projectId?: string;
    context: string;
    task: Task;
    showPriority?: boolean;
    showChevron?: boolean;
    onOpen?: () => void;
  }) => {
    const project = opts.projectId ? projectById.get(opts.projectId) : undefined;
    const inner = (
      <>
        {opts.icon}
        <span className="flex-1 min-w-0">
          {/* The label sits beside the title while both fit, else on its own line under it (never over the due date). */}
          <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5 min-w-0">
            <span className="text-sm font-medium text-white truncate max-w-full">{opts.title}</span>
            {/* What changed since you looked, its subtasks' changes included. */}
            {cardUnread(opts.task) && (
              <span className="flex min-w-0 max-w-full overflow-hidden"><UnreadLabel task={opts.task} /></span>
            )}
          </span>
          {/* Wraps, never cuts: the section is what tells steps by the same name apart. */}
          <span className="mt-0.5 block text-xs text-zinc-500 [overflow-wrap:anywhere]">
            {project?.color && <span className="mr-1.5 inline-block h-1.5 w-1.5 rounded-full align-middle" style={{ backgroundColor: project.color }} aria-hidden="true" />}
            {project && <><span className="text-zinc-400">{taskPlace(sectionOf(opts.task), project.name)}</span>{'\u00a0· '}</>}
            {opts.context}
          </span>
        </span>
        <span className="col-start-2 col-span-2 row-start-2 flex flex-wrap items-center gap-x-3 gap-y-1 min-w-0 empty:hidden @md:max-w-[50%] @md:flex-shrink-0">
          <TaskDates task={opts.task} />
          {opts.task.delayed_since && <Pill tone="waiting">Delayed</Pill>}
          {opts.showPriority && <PriorityBadge priority={opts.task.priority} />}
        </span>
        {opts.showChevron && <ChevronRight size={16} className="col-start-3 row-start-1 text-zinc-600" aria-hidden="true" />}
      </>
    );
    const className =
      'w-full grid grid-cols-[auto_minmax(0,1fr)_auto] @md:flex items-center gap-x-3 gap-y-1 px-4 py-3 text-left hover:bg-white/[0.03] transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-brand-500';

    const task = opts.task;
    const open = opts.onOpen ?? (() => setViewingTaskId(task.id));
    // Keep the row's actions beside its button so they work independently.
    const main = (
      <button type="button" onClick={open} className={className} {...warmTask(task.id)}>
        {inner}
      </button>
    );
    return (
      <div key={opts.key} className="group flex flex-wrap items-center">
        {/* Half the row at least, so the button below never shares its line on a phone. */}
        <div className="min-w-0 grow basis-1/2 @md:basis-0">{main}</div>
        {/* A late step of started work: what follows waits on its new date. */}
        {task.template_run_id && taskIsOverdue(task) && (
          <div className="order-last w-full pb-3 pl-[60px] pr-4 @md:order-none @md:w-auto @md:p-0 @md:pr-2">
            <Button variant="secondary" aria-label={`Set a new date for ${task.title}`} onClick={() => setRedating(task.id)}>Set new date</Button>
          </div>
        )}
        <AskAiRowMenu task={task} onOpen={open} className="mr-2" />
      </div>
    );
  };

  const urgentRows = useMemo(() => attentionRows(items, needsState.agents), [items, needsState.agents]);
  const reviewRows = useMemo(() => attentionRows(review, needsState.agents), [review, needsState.agents]);
  const reviewed = new Set(reviewRows.flatMap(row => row.kind === 'merge' || row.kind === 'review' ? [row.payload.review.task.id] : []));
  const personalReviews = review.flatMap(({ task }) => task && !reviewed.has(task.id) ? [{
    task,
    flag: {
      icon: iconSquare(Eye, 'bg-brand-500/15 text-brand-300'), context: 'Waiting on your review',
      onOpen: () => setReviewingTaskId(task.id),
    },
  }] : []);

  const { needs, inProgress: started, assigned, visibleIds } = myTaskRows<Entry>(
    [...urgentRows.flatMap(row => row.kind === 'blocked' ? [row.payload.blocked.task.id] : []), ...review.flatMap(item => item.task ? [item.task.id] : [])],
    items.flatMap(({ kind, task }) => kind === 'due' && task ? [{
      task,
      flag: {
        icon: iconSquare(CalendarClock, 'bg-red-500/15 text-red-300'),
        context: task.priority === 'urgent' ? 'Urgent and unstarted' : 'Due and unstarted',
      },
    }] : []),
    inProgress.map(task => ({
      task,
      flag: { icon: iconSquare(Activity, 'bg-brand-500/15 text-brand-300'), context: 'Started by you' },
    })),
    assignedToYou.map(task => ({
      task,
      flag: task.status === 'in_review'
        ? { icon: iconSquare(Eye, 'bg-white/[0.06] text-zinc-400'), context: 'Waiting on review' }
        : { icon: iconSquare(ClipboardList, 'bg-white/[0.06] text-zinc-400'), context: 'To do' },
    })),
  );

  const taskRow = ({ task, flag }: Entry, showPriority: boolean) => {
    const parent = task.parent_task_id && taskById.get(task.parent_task_id);
    if (parent) {
      const project = projectById.get(task.project_id);
      return (
        <SubtaskRow
          key={task.id}
          task={task}
          parent={parent}
          context={[taskPlace(sectionOf(task), project?.name), parent.title, flag.context].filter(Boolean).join(' · ')}
          showPriority={showPriority}
          onOpen={child => setViewingTaskId(child.id)}
          review={flag.onOpen}
          redate
          className="px-2 py-1"
        />
      );
    }
    const open = trayOpen.get(task.id) ?? false;
    return (
      <div key={task.id}>
        {row({
          key: task.id,
          icon: flag.icon,
          title: task.title,
          projectId: task.project_id,
          context: flag.context,
          task,
          showPriority,
          showChevron: !showPriority,
          onOpen: flag.onOpen,
        })}
        <MyTaskSubtasks
          parent={task}
          visibleIds={visibleIds}
          open={open}
          onToggle={() => setTrayOpen(prev => new Map(prev).set(task.id, !open))}
          onOpenTask={setViewingTaskId}
        />
      </div>
    );
  };

  const band = (opts: {
    icon: typeof Zap;
    title: string;
    hint: string;
    count: number | undefined;
    countLabel: string;
    emphasis?: boolean;
    action?: React.ReactNode;
    id?: string;
    children: React.ReactNode;
  }) => (
    <section id={opts.id} className="@container glass-card rounded-xl overflow-hidden scroll-mt-6" aria-labelledby={opts.id ? `${opts.id}-title` : undefined}>
      <CardHeader
        id={opts.id ? `${opts.id}-title` : undefined}
        title={opts.title}
        icon={<opts.icon className={opts.emphasis && !!opts.count ? '!text-amber-300' : undefined} />}
        afterTitle={opts.count !== undefined && (
          <CountBadge showZero count={opts.count} label={opts.countLabel} tone={opts.emphasis && opts.count > 0 ? 'warning' : 'neutral'} />
        )}
        description={opts.hint}
        action={opts.action}
        className="border-b border-white/[0.06]"
      />
      <div className="divide-y divide-white/[0.04]">{opts.children}</div>
    </section>
  );

  const reminderRow = (reminder: typeof dueReminders[number]) => (
    <ReminderRow key={reminder.id} reminder={reminder} variant="band" onOpenTask={setViewingTaskId} />
  );

  // Always shown, so a reminder can be added from here even on a clear day.
  const remindersBand = band({
    icon: BellRing,
    title: 'Reminders',
    hint: 'Next steps and follow-ups. Due ones move up to Needs you.',
    count: storeLoading || remindersFailed ? undefined : laterReminders.length,
    countLabel: `${plural(laterReminders.length, 'reminder')} coming up`,
    id: 'reminders',
    children: (
      <>
        <div className="px-4 py-3">
          <ReminderComposer
            placeholder="Add a reminder"
            onAdd={addReminder}
          />
        </div>
        {remindersFailed && (
          <EmptyState compact variant="error" title="Reminders may be incomplete" onRetry={needsState.retry} />
        )}
        <QueueRows rows={laterReminders} renderRow={reminderRow} noun="upcoming reminders" />
        {doneReminders.length > 0 && (
          <>
            <button
              type="button"
              onClick={() => setShowDoneReminders(v => !v)}
              aria-expanded={showDoneReminders}
              className="w-full flex items-center gap-1.5 px-4 py-2.5 text-xs text-zinc-500 hover:text-zinc-300 hover:bg-white/[0.03] focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-brand-500"
            >
              <ChevronRight size={12} className={`transition-transform ${showDoneReminders ? 'rotate-90' : ''}`} aria-hidden="true" />
              Done in the last 30 days ({doneReminders.length})
            </button>
            {showDoneReminders && <QueueRows rows={doneReminders} renderRow={reminderRow} noun="completed reminders" />}
          </>
        )}
      </>
    ),
  });

  return (
    <div className="animate-fadeIn min-h-screen">
      <Header
        title="My Tasks"
        subtitle={TASK_SUBTITLES[view]}
        subtitleOptions={teamAllowed ? Object.values(TASK_SUBTITLES) : undefined}
      />

      {/* Full width (DESIGN.md Rule 9): the queue on the left, your reminders
          in a rail beside it from lg, below it on a phone. */}
      {teamAllowed && <div className="px-4 pt-4 lg:px-6 lg:pt-6">
        <Tabs label="Task views" idPrefix="tasks" active={view} onChange={showView}
          tabs={[{ key: 'mine', label: 'My work' }, { key: 'team', label: 'Team work' }]} />
      </div>}
      <div className="p-4 lg:p-6" role={teamAllowed ? 'tabpanel' : undefined}
        id={tabPanelId('tasks', view)} aria-labelledby={teamAllowed ? tabId('tasks', view) : undefined}>
        {view === 'team' ? <WorkQueue key={teamMemberId} onOpen={setViewingTaskId} /> :
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_360px] xl:grid-cols-[minmax(0,1fr)_400px] items-start">
          <div className="min-w-0 space-y-6">
            {band({
              id: 'needs-you',
              icon: Zap,
              title: 'Needs you',
              hint: 'Blocked work, urgent tasks and due reminders.',
              count: failed || loading ? undefined : needsYouCount,
              countLabel: `${plural(needsYouCount, 'item')} waiting on you`,
              emphasis: true,
              action: pendingSuggestions > 0 && (
                <CardLink onClick={() => router.push('/ai?tab=suggestions')}>
                  Review {plural(pendingSuggestions, 'suggestion')}
                </CardLink>
              ),
              children: (
                <>
                  {failed ? (
                    <EmptyState compact variant="error" title="Some work could not load"
                      description="Your queues may be incomplete." onRetry={needsState.retry} />
                  ) : loading ? (
                    <Skeleton label="Checking your work" className="p-4"><div className="h-8 animate-pulse rounded-lg bg-white/[0.06]" /></Skeleton>
                  ) : needsYouCount === 0 && (
                    <EmptyState compact icon={<Check />} title="Nothing needs you right now"
                      description="Add a reminder to see it here on the day it’s due." />
                  )}
                  {urgentRows.length > 0 && (
                    <NeedsYouView items={urgentRows} limit={shown} onOpenTask={setViewingTaskId} />
                  )}
                  {needs.slice(0, Math.max(0, shown - urgentRows.length)).map(entry => taskRow(entry, false))}
                  {dueReminders.slice(0, Math.max(0, shown - urgentRows.length - needs.length)).map(reminderRow)}
                  <ShowMore shown={shown} total={needsYouCount} onMore={() => setShown(n => n + SHOW_MORE_STEP)} />
                </>
              ),
            })}
            {review.length > 0 && band({
              id: 'ready-for-review',
              icon: Eye,
              title: 'Ready for review',
              hint: 'Questions, approvals and finished work to check.',
              count: failed || loading ? undefined : review.length,
              countLabel: `${plural(review.length, 'item')} ready for review`,
              children: (
                <>
                  {reviewRows.length > 0 && (
                    <NeedsYouView review items={reviewRows} limit={reviewShown} onOpenTask={setViewingTaskId} />
                  )}
                  {personalReviews.slice(0, Math.max(0, reviewShown - reviewRows.length)).map(entry => taskRow(entry, false))}
                  <ShowMore shown={reviewShown} total={review.length} onMore={() => setReviewShown(n => n + SHOW_MORE_STEP)} />
                </>
              ),
            })}

            {started.length > 0 &&
              band({
                icon: Activity,
                title: 'In progress',
                hint: 'Work you have started.',
                count: tasksIncomplete ? undefined : started.length,
                countLabel: `${plural(started.length, 'task')} in progress`,
                children: <QueueRows rows={started} renderRow={entry => taskRow(entry, true)} noun="tasks in progress" />,
              })}

            {assigned.length > 0 &&
              band({
                icon: ClipboardList,
                title: 'Assigned to you',
                hint: 'Everything else in your queue, soonest due first.',
                count: tasksIncomplete ? undefined : assigned.length,
                countLabel: `${plural(assigned.length, 'task')} assigned to you`,
                children: <QueueRows rows={assigned} renderRow={entry => taskRow(entry, true)} noun="assigned tasks" />,
              })}
          </div>
          <div className="min-w-0 lg:sticky lg:top-6">{remindersBand}</div>
        </div>}
      </div>

      <MergeReviewModal
        task={reviewingTask}
        profile={reviewingProfile}
        projectName={reviewingTask ? taskPlace(sectionOf(reviewingTask), projectById.get(reviewingTask.project_id)?.name) || null : null}
        open={!!reviewingTask}
        onClose={() => setReviewingTaskId(null)}
        onOpenTask={(task) => setViewingTaskId(task.id)}
      />
      {redating && taskById.has(redating) && <NewDatePanel key={redating} task={taskById.get(redating)!} onClose={() => setRedating(null)} />}
    </div>
  );
}
