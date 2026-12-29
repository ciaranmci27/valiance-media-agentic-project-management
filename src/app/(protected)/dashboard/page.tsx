'use client';

import { projectProgress, taskDueWindow } from '@/lib/project-metrics';
import { taskPlace } from '@/lib/project-sections';
import { useProjectSectionNames } from '@/components/project-sections/useProjectSectionNames';
import { Suspense, useState, useMemo, useEffect, type ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import { useApp } from '@/lib/store';
import { useAuth } from '@/lib/auth-context';
import { Header } from '@/components/layout/Header';
import { Avatar } from '@/components/ui/Avatar';
import { PriorityBadge } from '@/components/ui/Badge';
import Link from 'next/link';
import { FolderKanban, CheckCircle, Clock, AlertTriangle, ArrowRight, Users, Target, Activity, DollarSign, Wallet, BarChart3, CalendarClock, History, Receipt } from 'lucide-react';
import { Card, CardRow } from '@/components/ui/Card';
import { CardLink } from '@/components/projects/TabLayout';
import { EmptyState } from '@/components/ui/EmptyState';
import { PHONE_QUERY, useMedia } from '@/lib/use-media';
import { ShowMore } from '@/components/ui/ShowMore';
import { useTaskUrlParam } from '@/lib/use-task-url';
import { useTaskWarmer } from '@/lib/reads';
import type { Task } from '@/lib/types';
import { Tooltip } from '@/components/ui/Tooltip';
import { StatStrip } from '@/components/ui/StatStrip';
import { daysBetween } from '@/lib/schedules';
import { parseDateOnly, toLocalDateString, toLocalDateKey } from '@/lib/date-utils';
import { formatAgo, formatCalendarDay } from '@/lib/time-format';
import { hasPermission } from '@/lib/access-control';
import { companyReportIssue } from '@/lib/finance/finance-views';
import { computeCompanyFinanceSummary, computeMemberEarningsSummary, invoiceInCurrency } from '@/lib/finance/summary';
import { billsHourly } from '@/lib/project-billing';
import { useRetainerFinanceInputs } from '@/lib/finance/use-retainer-finance';
import { toDateKey } from '@/lib/finance/vesting';
import { isRunning } from '@/lib/time-entry-utils';
import { activityAfterName, teamActivityHref } from '@/lib/team-activity';
import { GettingStartedCard } from '@/components/welcome/GettingStartedCard';
import { useCustomDashboardWidgets } from '@/lib/extensions/hooks';
import { excludedNote, formatHours } from '@/lib/format';
import { useMoney } from '@/lib/region/context';
import { dashboardCompletions, dashboardWeek } from './completions';
import { appTimeZone, profileTimeZone } from '@/lib/time-zone';

// Trend chip: percent change vs the prior 30-day window (▲ up is added by the card,
// ▼ down is baked in). Falls back to a plain label when there's no prior baseline.
function trendChip(current: number, prior: number, fallback: string): { text: string; up: boolean } {
  if (prior <= 0) return { text: fallback, up: false };
  const pct = Math.round(((current - prior) / prior) * 100);
  if (pct > 0) return { text: `${pct}% on the 30 days before`, up: true };
  if (pct < 0) return { text: `▼ ${Math.abs(pct)}% on the 30 days before`, up: false };
  return { text: 'Same as the 30 days before', up: false };
}

/** One line in a dashboard list, the same as the project Overview's. */
const ROW_CLASS = 'w-[calc(100%+1.25rem)] flex items-center gap-3 px-2.5 py-2 -mx-2.5 rounded-lg text-left hover:bg-white/[0.04] transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand-500';

const STATUS_WORD: Record<Task['status'], string> = {
  backlog: 'Backlog',
  todo: 'To do',
  in_progress: 'In progress',
  in_review: 'In review',
  done: 'Done',
};

/**
 * The install's Dashboard cards in the page's own card: the same glass, the
 * same header as Recent Activity. Half cards pair up from lg; a lone half card
 * keeps its width.
 */
function CustomWidgets({ placement }: { placement: 'top' | 'bottom' }) {
  const widgets = useCustomDashboardWidgets(placement);
  if (!widgets.length) return null;
  return (
    <CardRow className="lg:grid-cols-2 gap-6">
      {widgets.map(({ key, title, icon: Icon, href, size, component: Body }) => (
        <Card
          key={key}
          fill
          className={`${size === 'half' ? '' : 'lg:col-span-2'} overflow-hidden`}
          title={title}
          icon={Icon ? <Icon /> : undefined}
          action={href ? <Link href={href} className="flex items-center gap-1 text-xs text-zinc-400 hover:text-brand-300 transition-colors rounded focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500">Open <ArrowRight size={12} aria-hidden="true" /></Link> : undefined}
        >
          <Body />
        </Card>
      ))}
    </CardRow>
  );
}

export default function DashboardPage() {
  // useSearchParams (the open task) needs a Suspense boundary on a static page.
  return (
    <Suspense fallback={null}>
      <DashboardContent />
    </Suspense>
  );
}

function DashboardContent() {
  const router = useRouter();
  // A row opens its task over the page (the shell's peek; the URL's ?task= is a link to it).
  const { openTask } = useTaskUrlParam();
  const warmTask = useTaskWarmer();
  const phone = useMedia(PHONE_QUERY);
  const [overdueShown, setOverdueShown] = useState(5);
  const [upcomingShown, setUpcomingShown] = useState(5);
  const [activityShown, setActivityShown] = useState(5);
  const { projects, tasks, getTasksByProject, contacts, leads, activities, getTeamMember, invoicesLoading, loadErrors, retryFailedLoads, projectInvoices, timeEntries, team, employeeEarnings, earningsUpdating, visibleProjects } = useApp();
  const { user, teamMemberId, access } = useAuth();
  const canViewContacts = hasPermission(access, 'contacts.read') || hasPermission(access, 'contacts.read_all') || hasPermission(access, 'contacts.manage');
  const canViewLeads = hasPermission(access, 'leads.read') || hasPermission(access, 'leads.read_all') || hasPermission(access, 'leads.manage');
  const canReadCompanyFinance = hasPermission(access, 'finance.company.read');
  const canReadOwnEarnings = hasPermission(access, 'earnings.own.read');
  const [financeNow, setFinanceNow] = useState(() => Date.now());
  const runningTimerCount = useMemo(() => timeEntries.filter(isRunning).length, [timeEntries]);
  const money = useMoney();
  const locale = money.locale;

  // Keep owner finance KPIs moving while any visible timer is actively accruing.
  // The interval is absent for other users and when every timer is stopped.
  useEffect(() => {
    if (!canReadCompanyFinance || runningTimerCount === 0) return;
    const id = window.setInterval(() => setFinanceNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [canReadCompanyFinance, runningTimerCount]);

  // Lists show what shows (<name> only: the home project); money uses every project.
  const canReadProjects = hasPermission(access, 'projects.read') || hasPermission(access, 'projects.read_all');
  const activeProjects = visibleProjects.filter(p => p.status === 'active');
  // Whoever runs the whole board sees the whole board. Everyone else sees their
  // own work: `tasks` holds every task on the projects they can open, so without
  // this a member's Activity chart counted tasks other people finished.
  const seesAllTasks = hasPermission(access, 'tasks.manage_all');
  const tasksFailed = loadErrors.includes('tasks');
  // Active timers update the finance cards every second. Keep task sorting
  // independent of those ticks, and roll the due window over at midnight.
  const scopedTasks = useMemo(() => seesAllTasks || !teamMemberId
    ? tasks
    : tasks.filter(t => t.assignee_ids?.includes(teamMemberId)), [tasks, seesAllTasks, teamMemberId]);
  const inProgressTasks = useMemo(() => scopedTasks.filter(t => t.status === 'in_progress'), [scopedTasks]);

  const zone = appTimeZone();
  const today = toLocalDateString(zone);
  const { upcoming, overdue } = useMemo(() => {
    const window = taskDueWindow(scopedTasks, today);
    window.upcoming.sort((a, b) => (a.due_date! < b.due_date! ? -1 : a.due_date! > b.due_date! ? 1 : 0));
    return window;
  }, [scopedTasks, today]);
  const recentTasks = useMemo(() => [...scopedTasks]
    .sort((a, b) => new Date(b.updated_at).getTime() - new Date(a.updated_at).getTime())
    .slice(0, 6), [scopedTasks]);

  const currentMember = teamMemberId ? getTeamMember(teamMemberId) : null;
  const displayName = currentMember?.name || user?.user_metadata?.display_name || user?.email?.split('@')[0] || 'there';
  const hour = new Date().getHours();
  const greeting = hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';

  const activeLeads = leads.filter(l => l.status !== 'won' && l.status !== 'lost');

  const week = useMemo(() => dashboardWeek(today, zone), [today, zone]);
  const completions = useMemo(() => dashboardCompletions(tasksFailed ? null : scopedTasks, week),
    [tasksFailed, scopedTasks, week]);
  const maxDay = Math.max(1, ...(completions?.daily ?? []));
  const newLeads = useMemo(() => leads.filter(lead => lead.created_at && week.indexOf(lead.created_at) >= 0).length,
    [leads, week]);

  type Kpi = { label: string; value: number | null; display?: string; icon: typeof Clock; context: string; up?: boolean; spark?: number[]; note?: string };

  // Permission-aware money cards. Company-finance users see workspace Earned and the two balances;
  // members with only own-earnings access see their own Earned/Owed. Figures come from the
  // shared finance summary so they match the Finances page exactly. Last-30-days window.
  // A cached read the boot load primed; live sync refreshes it as invoices change.
  const reportIssue = companyReportIssue(access, loadErrors);
  const { lineSharePercent, accruingRetainerLines } = useRetainerFinanceInputs(canReadCompanyFinance && !reportIssue);

  const financeCards = useMemo<Kpi[]>(() => {
    const tz = profileTimeZone(currentMember);
    const nowMs = financeNow;
    const endKey = toLocalDateKey(new Date(nowMs).toISOString(), tz);
    const [ey, em, ed] = endKey.split('-').map(Number);
    const range = { startKey: toDateKey(new Date(ey, em - 1, ed - 29)), endKey };
    // The 30 days immediately before this window, for trend comparison.
    const prevRange = { startKey: toDateKey(new Date(ey, em - 1, ed - 59)), endKey: toDateKey(new Date(ey, em - 1, ed - 30)) };

    if (canReadCompanyFinance) {
      if (reportIssue && reportIssue !== 'failed') return [];
      if (invoicesLoading || reportIssue) {
        const context = invoicesLoading ? 'Loading invoices' : 'Finance data unavailable';
        return [
          { label: 'Earned', value: null, display: invoicesLoading ? '…' : undefined, icon: DollarSign, context },
          { label: 'Invoiced, unpaid', value: null, display: invoicesLoading ? '…' : undefined, icon: Wallet, context },
          { label: 'Not invoiced yet', value: null, display: invoicesLoading ? '…' : undefined, icon: Receipt, context },
        ];
      }
      const rateByProject = new Map(projects.map(p => [p.id, billsHourly(p) ? p.hourly_rate ?? 0 : 0]));
      // Totals in the workspace currency only: an invoice in another currency is left out, never added.
      const leftOut = excludedNote(projectInvoices.filter(i => i.status !== 'cancelled' && !invoiceInCurrency(money.currency)(i)).length);
      const base = { projects, invoices: projectInvoices, currency: money.currency, timeEntries, team, rateByProject, now: nowMs, timezone: tz, lineSharePercent, accruingRetainerLines };
      const s = computeCompanyFinanceSummary({ ...base, range });
      const prev = computeCompanyFinanceSummary({ ...base, range: prevRange });
      const trend = trendChip(s.earned, prev.earned, `Last 30 days, ${formatHours(s.hours)} logged`);
      return [
        { label: 'Earned', value: 0, display: money(s.earned), icon: DollarSign, context: trend.text, up: trend.up },
        { label: 'Invoiced, unpaid', value: 0, display: money(s.unpaid), icon: Wallet, context: s.overdue > 0 ? `Overdue ${money(s.overdue)}` : 'As of now', note: leftOut || undefined },
        { label: 'Not invoiced yet', value: 0, display: money(s.notInvoiced), icon: Receipt, context: 'As of now' },
      ];
    }
    if (canReadOwnEarnings && employeeEarnings) {
      const m = computeMemberEarningsSummary(employeeEarnings, range);
      const mPrev = computeMemberEarningsSummary(employeeEarnings, prevRange);
      // Pay leads the strip only for someone it applies to: with nothing earned or owed, their work does.
      if (m.earned === 0 && m.owed === 0 && mPrev.earned === 0) return [];
      const trend = trendChip(m.earned, mPrev.earned, 'Last 30 days');
      return [
        { label: 'Earned', value: 0, display: money(m.earned), icon: DollarSign, context: earningsUpdating ? 'Updating earnings' : trend.text, up: !earningsUpdating && trend.up },
        { label: 'Owed to you', value: 0, display: money(m.owed), icon: Wallet, context: m.owed > 0 ? 'unpaid' : 'all settled' },
      ];
    }
    return [];
  }, [invoicesLoading, reportIssue, earningsUpdating, canReadCompanyFinance, canReadOwnEarnings, employeeEarnings, projects, projectInvoices, timeEntries, team, currentMember, financeNow, lineSharePercent, accruingRetainerLines, money]);

  const kpis: Kpi[] = [
    ...financeCards,
    ...(canReadProjects ? [{
      label: 'Active projects', icon: FolderKanban,
      value: loadErrors.includes('projects') ? null : activeProjects.length,
      context: loadErrors.includes('projects') ? '' : `${visibleProjects.length} total`,
    }] : []),
    {
      label: 'Open tasks', value: completions ? scopedTasks.length - completions.total : null, icon: Clock,
      context: completions ? `${inProgressTasks.length} in progress` : '',
    },
  ];
  if (!financeCards.length) {
    kpis.push({
      label: 'Total done', value: completions?.total ?? null, icon: CheckCircle,
      context: completions?.context ?? '', spark: completions?.daily,
    });
  }
  if (canViewLeads) {
    const unavailable = loadErrors.includes('leads');
    kpis.push({
      label: 'Active leads', value: unavailable ? null : activeLeads.length, icon: Target,
      context: unavailable ? '' : `${newLeads} new in the last 7 days`,
    });
  } else if (!financeCards.length && canViewContacts) {
    const unavailable = loadErrors.includes('contacts');
    kpis.push({
      label: 'Contacts', value: unavailable ? null : contacts.length, icon: Users,
      context: unavailable ? '' : `${contacts.length} total`,
    });
  }

  // Invoices in another currency the money cards left out, said once under the strip.
  const financeNote = financeCards.find(k => k.note)?.note;

  // Without the pipeline beside it the Activity chart takes the whole row,
  // rather than repeating Quick Actions from the rail below.
  const showPipeline = canViewLeads && leads.length > 0;

  const pipelineStages = [
    { status: 'new', label: 'New', color: '#3F6767' },
    { status: 'contacted', label: 'Contacted', color: '#4A7171' },
    { status: 'qualified', label: 'Qualified', color: '#5B8A8A' },
    { status: 'proposal', label: 'Proposal', color: '#749E9E' },
    { status: 'won', label: 'Won', color: '#6EE7B7' },
  ] as const;
  const pipelineData = pipelineStages.map(s => ({ ...s, count: leads.filter(l => l.status === s.status).length }));
  const pipelineTotal = pipelineData.reduce((sum, s) => sum + s.count, 0);

  const projectById = useMemo(() => new Map(projects.map(p => [p.id, p])), [projects]);
  const sectionNames = useProjectSectionNames();

  /** One task line, the same in every list here: status dot, title, section, project and date, priority. Opens the task in the side panel. */
  const taskRow = (task: typeof tasks[number], detail?: ReactNode) => {
    const place = taskPlace(task.initiative_id ? sectionNames.get(task.initiative_id) : null, projectById.get(task.project_id)?.name);
    return (
      <button key={task.id} type="button" onClick={() => openTask(task.id)} className={ROW_CLASS} {...warmTask(task.id)}>
        <span
          className={`w-2 h-2 rounded-full flex-shrink-0 ${task.status === 'done' ? 'bg-emerald-400' : task.status === 'in_progress' ? 'bg-brand-400' : task.status === 'in_review' ? 'bg-amber-400' : 'bg-zinc-500'}`}
          aria-hidden="true"
        />
        <span className="min-w-0 flex-1">
          <span className="block text-sm text-zinc-200 truncate">{task.title}</span>
          <span className="block text-xs text-zinc-500 [overflow-wrap:anywhere]">
            {place}{place && detail && '\u00a0· '}{detail && <span className="whitespace-nowrap">{detail}</span>}
          </span>
        </span>
        <span className="flex-shrink-0"><PriorityBadge priority={task.priority} /></span>
      </button>
    );
  };

  // The dashboard previews the ten latest updates. On a phone both lists
  // expand in the page instead of scrolling inside the card.
  const recentActivity = activities.slice(0, 10);

  // Projects in the overview: never more columns than there are projects, so two never strand a third of the row.
  const overviewProjects = visibleProjects.slice(0, 6);
  const overviewCols = overviewProjects.length >= 3 ? 'sm:grid-cols-2 lg:grid-cols-3' : overviewProjects.length === 2 ? 'sm:grid-cols-2' : '';

  return (
    <div className="animate-fadeIn min-h-screen">
      <Header
        wrapTitle
        title={`${greeting}, ${displayName.split(' ')[0]}`}
        subtitle="Check project progress, recent changes and upcoming deadlines."
      />

      <div className="p-4 lg:p-6 space-y-6">
        {/* After first-run setup: what the Owner skipped, until done or hidden. */}
        <GettingStartedCard />

        {/* Headline numbers: one strip, whatever the switched-on modules leave. */}
        <div>
          <StatStrip
            label="Headline numbers"
            stats={kpis.map((kpi) => ({
              label: kpi.label,
              value: kpi.display ?? kpi.value,
              empty: 'Unavailable',
              icon: kpi.icon,
              spark: kpi.spark,
              context: kpi.up ? (
                <span className="text-emerald-300/90"><span aria-hidden="true">&#9650; </span>{kpi.context}</span>
              ) : kpi.context,
            }))}
          />
          {financeNote && <p className="mt-2 px-1 text-xs text-zinc-500">{financeNote}</p>}
        </div>

        {/* The install's own cards placed at the top (src/custom). */}
        <CustomWidgets placement="top" />

        {overdue.length > 0 && (
          <Card
            title="Overdue"
            icon={<AlertTriangle className="!text-red-300" />}
            afterTitle={!tasksFailed && <span className="text-xs font-normal text-zinc-500 tabular-nums">{overdue.length}</span>}
            bodyClassName="px-4 pb-3 lg:px-5"
          >
            {overdue.slice(0, overdueShown).map((task) => {
              const daysOverdue = daysBetween(task.due_date!, today);
              return taskRow(task, <span className="text-red-300">{daysOverdue === 1 ? '1 day late' : `${daysOverdue} days late`}</span>);
            })}
            <ShowMore shown={Math.min(overdueShown, overdue.length)} total={overdue.length} step={10} noun="overdue tasks" onMore={() => setOverdueShown(n => n + 10)} className="!pb-0" />
          </Card>
        )}

        {/* Activity chart + Leads pipeline */}
        <CardRow className="lg:grid-cols-3 gap-6">
          <Card
            fill
            className={showPipeline ? 'lg:col-span-2' : 'lg:col-span-3'}
            title={seesAllTasks ? 'Tasks completed, last 7 days' : 'Your tasks completed, last 7 days'}
            icon={<BarChart3 />}
            action={completions && (
              <span className="text-sm font-semibold text-white tabular-nums">
                {completions.recent}<span className="text-xs text-zinc-500 font-normal"> {completions.recent === 1 ? 'task' : 'tasks'}</span>
              </span>
            )}
          >
            {!completions ? (
              <EmptyState compact variant="error" title="Completed tasks could not load" onRetry={retryFailedLoads} />
            ) : (
              <div className="flex gap-1 lg:gap-3 h-32 mt-2">
                {completions.daily.map((count, i) => {
                  const isToday = i === completions.daily.length - 1;
                  const date = parseDateOnly(week.days[i]);
                  const dateLabel = date.toLocaleDateString(locale, { weekday: 'short', month: 'short', day: 'numeric' });
                  const label = `${count} ${count === 1 ? 'task' : 'tasks'} completed, ${dateLabel}`;
                  return (
                    <div key={week.days[i]} className="min-w-0 flex-1 flex flex-col items-center gap-1">
                      <span className="sr-only">{label}</span>
                      <span aria-hidden="true" className="text-xs text-zinc-300 tabular-nums">{count}</span>
                      <Tooltip content={label} className="w-full flex-1">
                        <div aria-hidden="true" className="flex h-full w-full justify-center items-end">
                          {count > 0 && (
                            <div
                              className={`chart-bar relative w-full max-w-[36px] rounded-t-md ${isToday ? 'bg-brand-400' : 'bg-white/[0.12]'}`}
                              style={{ height: `${(count / maxDay) * 100}%` }}
                            />
                          )}
                        </div>
                      </Tooltip>
                      <span aria-hidden="true" className={`text-[11px] ${isToday ? 'text-zinc-300' : 'text-zinc-500'}`}>
                        {isToday ? 'Today' : date.toLocaleDateString(locale, { weekday: 'short' })}
                      </span>
                    </div>
                  );
                })}
              </div>
            )}
          </Card>

          {showPipeline && (
            <Card
              fill
              title="Leads pipeline"
              icon={<Target />}
              afterTitle={<span className="text-xs font-normal text-zinc-500 tabular-nums">{pipelineTotal}</span>}
              action={<CardLink onClick={() => router.push('/leads')}>Leads</CardLink>}
            >
              <div className="flex h-2 rounded-full overflow-hidden bg-white/[0.05]">
                {pipelineData.map(s => s.count > 0 && (
                  <div key={s.status} style={{ width: `${(s.count / Math.max(1, pipelineTotal)) * 100}%`, backgroundColor: s.color }} />
                ))}
              </div>
              <div className="flex flex-col gap-2 mt-4">
                {pipelineData.map(s => (
                  <div key={s.status} className="flex items-center gap-2.5 text-sm">
                    <span className="w-2 h-2 rounded-full flex-shrink-0" style={{ backgroundColor: s.color }} aria-hidden="true" />
                    <span className="text-zinc-300 flex-1">{s.label}</span>
                    <span className="text-white tabular-nums">{s.count}</span>
                  </div>
                ))}
              </div>
            </Card>
          )}
        </CardRow>

        {/* Recent tasks beside what is due in the next 7 days: one height, each list scrolls in its own area. */}
        <CardRow className="lg:grid-cols-3 gap-6">
          <Card
            fill
            className="lg:col-span-2"
            title="Recently changed"
            icon={<History />}
            action={<CardLink onClick={() => router.push('/my-tasks')}>My Tasks</CardLink>}
            bodyClassName="px-4 pb-3 lg:px-5"
          >
            {recentTasks.length > 0 ? (
              // Six rows at most: this list sets the row's height, and Next 7 days scrolls beside it.
              <div>{recentTasks.map((task) => taskRow(task, STATUS_WORD[task.status]))}</div>
            ) : tasksFailed ? (
              <EmptyState compact variant="error" title="Recent tasks could not load" onRetry={retryFailedLoads} />
            ) : (
              <EmptyState compact icon={<CheckCircle />} title="No tasks yet" description="Tasks show here as they are added and moved." />
            )}
          </Card>

          <Card
            fill
            title="Next 7 days"
            icon={<CalendarClock />}
            afterTitle={!tasksFailed && <span className="text-xs font-normal text-zinc-500 tabular-nums">{upcoming.length}</span>}
            bodyClassName="px-4 pb-3 lg:px-5"
          >
            {upcoming.length > 0 ? (
              <div className={phone ? undefined : 'card-scroll -mx-2.5 px-2.5'}>
                {(phone ? upcoming.slice(0, upcomingShown) : upcoming).map((task) => taskRow(task, formatCalendarDay(task.due_date!, { weekday: true })))}
                {phone && <ShowMore shown={upcomingShown} total={upcoming.length} step={10} noun="upcoming tasks" onMore={() => setUpcomingShown(n => n + 10)} className="!pb-0" />}
              </div>
            ) : tasksFailed ? (
              <EmptyState compact variant="error" title="Upcoming tasks could not load" onRetry={retryFailedLoads} />
            ) : (
              <EmptyState compact icon={<CalendarClock />} title="Nothing due in the next 7 days" description="Unfinished tasks due today or in the following six days show here." />
            )}
          </Card>
        </CardRow>

        {overviewProjects.length > 0 && (
          <Card
            title="Projects"
            icon={<FolderKanban />}
            action={<CardLink onClick={() => router.push('/projects')}>All projects</CardLink>}
          >
            <div className={`grid grid-cols-1 gap-3 ${overviewCols}`}>
              {overviewProjects.map((project) => {
                const { done, total, pct: progress } = projectProgress(getTasksByProject(project.id));
                return (
                  <Link
                    key={project.id}
                    href={`/projects/${project.id}`}
                    className="block rounded-lg bg-white/[0.03] p-4 hover:bg-white/[0.05] transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
                  >
                    <span className="flex items-center gap-2 min-w-0">
                      {project.color && <span className="w-2 h-2 rounded-full flex-shrink-0" style={{ backgroundColor: project.color }} aria-hidden="true" />}
                      <span className="text-sm font-medium text-white truncate">{project.name}</span>
                    </span>
                    {!tasksFailed && total > 0 ? (
                      <>
                        <span className="mt-3 block h-1.5 bg-white/[0.06] rounded-full overflow-hidden">
                          <span className="block h-full rounded-full bg-brand-500 transition-all" style={{ width: `${progress}%` }} />
                        </span>
                        <span className="mt-2 flex items-center justify-between text-xs text-zinc-500 tabular-nums">
                          <span>{done} of {total} {total === 1 ? 'task' : 'tasks'} done</span>
                          <span>{progress}%</span>
                        </span>
                      </>
                    ) : <span className="mt-3 block text-xs text-zinc-500">{tasksFailed ? 'Task progress unavailable' : 'No tasks'}</span>}
                  </Link>
                );
              })}
            </div>
          </Card>
        )}

        {activities.length > 0 && (
          <Card title="Recent activity" icon={<Activity />} bodyClassName="px-4 pb-3 lg:px-5">
            <div className="sm:max-h-80 sm:overflow-y-auto -mx-2.5 px-2.5">
              {(phone ? recentActivity.slice(0, activityShown) : recentActivity).map((activity) => {
                const member = activity.user_id ? getTeamMember(activity.user_id) : undefined;
                const name = member?.name || 'Someone';
                const href = teamActivityHref(activity, access);
                const body = (
                  <>
                    <Avatar name={name} src={member?.avatar || undefined} size="sm" />
                    <span className="flex-1 min-w-0 text-sm text-zinc-300 break-words">
                      <span className="font-medium text-white">{name}</span> {activityAfterName(activity.description)}
                    </span>
                    <span className="flex-shrink-0 text-xs text-zinc-500 tabular-nums">{formatAgo(activity.created_at)}</span>
                  </>
                );
                return href ? (
                  <Link key={activity.id} href={href} className={ROW_CLASS}>{body}</Link>
                ) : (
                  <div key={activity.id} className="flex items-center gap-3 py-2">{body}</div>
                );
              })}
              {phone && <ShowMore shown={activityShown} total={recentActivity.length} step={5} noun="updates" onMore={() => setActivityShown(n => n + 5)} className="!pb-0" />}
            </div>
          </Card>
        )}

        {/* The install's own cards (src/custom), at the end by default. */}
        <CustomWidgets placement="bottom" />
      </div>
    </div>
  );
}
