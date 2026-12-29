'use client';

import { useCallback, useMemo, useState } from 'react';
import { Clock, Plus } from 'lucide-react';
import { AddTimeModal } from '@/components/time/AddTimeModal';
import { Elapsed } from '@/components/time/Elapsed';
import { SessionList, TimeTotals } from '@/components/time/SessionList';
import { TimerRow } from '@/components/time/TimerRow';
import { dateOf, timeTaskChoices, type TaskChoice } from '@/components/time/time-form';
import { dayKey } from '@/components/time/timesheet-dates';
import { hasWorkTypes } from '@/components/time/WorkTypeSwitch';
import { EmptyCard, NoMatches, SubNav, TabToolbar, ToolbarButton } from '@/components/projects/TabLayout';
import { Avatar } from '@/components/ui/Avatar';
import { Card } from '@/components/ui/Card';
import { GroupLabel } from '@/components/ui/GroupLabel';
import { hasPermission } from '@/lib/access-control';
import { useAuth } from '@/lib/auth-context';
import { billsClient, billsHourly, defaultWorkType } from '@/lib/project-billing';
import { startOfWeek } from '@/lib/region';
import { sessionBilling } from '@/lib/session-billing';
import { useApp } from '@/lib/store';
import { useProjectSectionNames } from '@/components/project-sections/useProjectSectionNames';
import { approvedEntryLocked } from '@/lib/time-entry-lock';
import { clientInternalHours, isPaused, isRunning, isStalePause } from '@/lib/time-entry-utils';
import { appTimeZone, dayKeyIn } from '@/lib/time-zone';

type Period = 'all' | 'week' | 'month';
const PERIODS: Array<{ key: Period; label: string }> = [{ key: 'all', label: 'All time' }, { key: 'week', label: 'This week' }, { key: 'month', label: 'This month' }];

/**
 * A project's Time tab: the person's timer, the totals on the toolbar, then
 * every session on a line of its own. Only the running clock ticks (time/Elapsed); the list and the
 * totals render when an entry changes.
 */
export function TimeTrackingPanel({ projectId }: { projectId: string }) {
  const { timeEntries, team, tasks, getProject, projectInvoices, businessSettings } = useApp();
  const { teamMemberId, access } = useAuth();
  const zone = appTimeZone();
  const project = getProject(projectId);
  const invoices = useMemo(() => projectInvoices.filter((invoice) => invoice.project_id === projectId), [projectInvoices, projectId]);
  const managesAll = hasPermission(access, 'time.manage_all');
  const managesOwn = hasPermission(access, 'time.manage_own');
  const tracks = !!teamMemberId && (managesOwn || managesAll);
  const hasTypes = hasWorkTypes(access, project);
  const seesBilling = billsHourly(project) && hasTypes && (hasPermission(access, 'billing.manage') || hasPermission(access, 'invoices.read'));

  // When the tab opened: the anchor for "this week" and "this month" (render stays pure).
  const [openedAt] = useState(() => Date.now());
  const [adding, setAdding] = useState(false);
  const [query, setQuery] = useState('');
  const [period, setPeriod] = useState<Period>('all');

  const entries = useMemo(() => timeEntries.filter((entry) => entry.project_id === projectId), [timeEntries, projectId]);
  const finished = useMemo(() => entries.filter((entry) => entry.end_time !== null), [entries]);
  const open = entries.filter((entry) => entry.end_time === null);
  const own = open.filter((entry) => entry.member_id === teamMemberId && !entry.instance_id);
  const timer = own.find(isRunning) ?? own[0];
  const others = open.filter((entry) => !own.includes(entry));
  const elsewhere = hasPermission(access, 'time.run_several') ? undefined : timeEntries.find((entry) => entry.member_id === teamMemberId && entry.project_id !== projectId && !entry.instance_id && isRunning(entry));

  const taskTitles = useMemo(() => new Map(tasks.filter((task) => task.project_id === projectId).map((task) => [task.id, task.title])), [tasks, projectId]);
  const sections = useProjectSectionNames();
  const taskChoices = useMemo(() => timeTaskChoices(tasks.filter((task) => task.project_id === projectId), entries, teamMemberId, openedAt, sections), [tasks, projectId, entries, teamMemberId, openedAt, sections]);
  const taskTitle = useCallback((id: string) => taskTitles.get(id), [taskTitles]);
  // A linked task that is gone stays in the list, so saving never drops it.
  const taskOptions = useCallback((linked: string[]): TaskChoice[] => [
    ...taskChoices,
    ...linked.filter((id) => !taskTitles.has(id)).map((id) => ({ value: id, label: 'Removed task' })),
  ], [taskChoices, taskTitles]);
  const memberOptions = useMemo(() => {
    const people = team.filter((member) => project?.member_ids?.includes(member.id) || member.id === teamMemberId);
    return (managesAll ? people : people.filter((member) => member.id === teamMemberId))
      .map((member) => ({ value: member.id, label: member.name, icon: <Avatar name={member.name} src={member.avatar} size="xs" /> }));
  }, [team, project?.member_ids, managesAll, teamMemberId]);

  // Resume on their own last session, while its stop is as fresh as a pause that can go on.
  const resumableId = useMemo(() => {
    const last = finished.filter((entry) => entry.member_id === teamMemberId).sort((a, b) => Date.parse(b.end_time!) - Date.parse(a.end_time!))[0];
    return last && !isStalePause(last.end_time!, zone, new Date(openedAt)) ? last.id : null;
  }, [finished, teamMemberId, zone, openedAt]);

  // Every invoice of the project decides where its sessions stand, not only those the list shows.
  const billing = useMemo(() => (seesBilling && project ? sessionBilling(project, invoices, entries) : null), [seesBilling, project, invoices, entries]);

  const since = useMemo(() => {
    if (period === 'all') return '';
    const today = dayKeyIn(new Date(openedAt), zone);
    return period === 'month' ? `${today.slice(0, 7)}-01` : dayKey(startOfWeek(new Date(`${today}T12:00:00`)));
  }, [period, openedAt, zone]);
  const needle = query.trim().toLowerCase();
  const shown = useMemo(() => finished.filter((entry) => dateOf(entry.start_time, zone) >= since && (!needle
    || [entry.description, team.find((member) => member.id === entry.member_id)?.name, ...(entry.task_ids ?? []).map(taskTitle)]
      .some((words) => words?.toLowerCase().includes(needle)))), [finished, since, needle, zone, team, taskTitle]);

  const viewer = useMemo(() => ({ memberId: teamMemberId, managesOwn, managesAll, moneyOn: !!access && approvedEntryLocked(access) }), [teamMemberId, managesOwn, managesAll, access]);

  // Billable and non-billable once the project has both; one that is not billed only has hours.
  const billed = billsClient(project);
  const totals = useMemo(() => {
    const hours = clientInternalHours(shown);
    if (billed ? hours.internal > 0 : hours.client > 0) return [{ hours: hours.client, label: 'billable' }, { hours: hours.internal, label: 'non-billable' }];
    return [{ hours: hours.total, label: billed ? 'billable' : 'in total' }];
  }, [shown, billed]);
  // Whose time it is, once it is not all their own.
  const named = finished.some((entry) => entry.member_id !== teamMemberId);

  const sessions = finished.length === 0 ? (
    <EmptyCard icon={<Clock />} title="No sessions yet" description={tracks ? 'Start the timer, or add time you already worked.' : 'Time people track here will list day by day.'} />
  ) : shown.length === 0 ? (
    <div className="glass-card rounded-xl"><NoMatches>No sessions match.</NoMatches></div>
  ) : (
    <SessionList
      entries={shown}
      team={team}
      viewer={viewer}
      billing={billing}
      rate={project?.hourly_rate ?? 0}
      hasTypes={hasTypes}
      reviewed={businessSettings?.auto_approve_human_hours === false}
      taskTitle={taskTitle}
      taskOptions={taskOptions}
      memberOptions={memberOptions}
      resumableId={timer ? null : resumableId}
      named={named}
      totals={totals}
    />
  );

  return (
    <>
      {tracks && (
        <TimerRow
          projectId={projectId}
          timer={timer}
          otherProject={elsewhere ? getProject(elsewhere.project_id)?.name ?? 'another project' : null}
          taskOptions={taskOptions}
          hasTypes={hasTypes}
        />
      )}
      <TabToolbar
        search={finished.length > 0 ? { value: query, onChange: setQuery, placeholder: 'Search sessions' } : undefined}
        filters={finished.length > 0 ? <SubNav label="Sessions from" active={period} onChange={setPeriod} items={PERIODS} /> : undefined}
        actions={(tracks || finished.length > 0) && (
          <>
            {finished.length > 0 && <TimeTotals totals={totals} className="mr-1 hidden sm:flex" />}
            {tracks && <ToolbarButton variant="secondary" icon={<Plus />} label="Add time" onClick={() => setAdding(true)} />}
          </>
        )}
      />
      {others.length > 0 && (
        <Card className="mb-3 sm:mb-5" bodyClassName="px-4 py-3 lg:px-5">
          <GroupLabel as="h3">Tracking now</GroupLabel>
          <ul className="divide-y divide-white/[0.05]">
            {others.map((entry) => {
              const member = team.find((one) => one.id === entry.member_id);
              return (
                <li key={entry.id} className="flex items-center gap-2.5 py-2 last:pb-0">
                  <Avatar name={member?.name || '?'} src={member?.avatar} size="xs" />
                  <p className="min-w-0 flex-1 truncate text-sm text-zinc-200">
                    {member?.name || 'Unknown'} <span className="text-zinc-400">{entry.description || 'No description'}</span>
                  </p>
                  {isPaused(entry) && <span className="text-xs text-zinc-400">Paused</span>}
                  <Elapsed entry={entry} className="text-sm font-semibold text-zinc-100" />
                </li>
              );
            })}
          </ul>
        </Card>
      )}
      {sessions}
      {adding && teamMemberId && (
        <AddTimeModal
          projectId={projectId}
          memberId={teamMemberId}
          memberOptions={memberOptions}
          taskOptions={taskChoices}
          defaultType={defaultWorkType(project)}
          hasTypes={hasTypes}
          onClose={() => setAdding(false)}
        />
      )}
    </>
  );
}
