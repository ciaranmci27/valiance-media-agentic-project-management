'use client';

import { ProjectDelivery, ProjectRisks } from './ProjectDelivery';
import { placeInProject } from './project-delivery';
import { useProjectSectionNames } from '@/components/project-sections/useProjectSectionNames';
import { projectProgress } from '@/lib/project-metrics';
import { useMemo, type ReactNode } from 'react';
import Link from 'next/link';
import {
  Bell, CircleDot, Clock, Copy, Globe, Info, Mail, Receipt, Users,
} from 'lucide-react';
import { useApp } from '@/lib/store';
import { useDemo } from '@/lib/demo-context';
import { compareReminders, nextReminderFor, reminderGroup, reminderZone, whenLabel } from '@/lib/reminders';
import { invoiceOutstanding, invoiceTaxRate } from '@/lib/invoice-payments';
import { canTotalNotInvoiced } from '@/lib/invoice-summary';
import { invoiceInCurrency } from '@/lib/finance/summary';
import { billsClient, projectBillingTotals } from '@/lib/project-billing';
import { useAuth } from '@/lib/auth-context';
import { getWorkedHours } from '@/lib/time-entry-utils';
import { parseDateOnly } from '@/lib/date-utils';
import { excludedNote, formatHours } from '@/lib/format';
import { appLocale, startOfWeek } from '@/lib/region';
import { useMoney, useRegion } from '@/lib/region/context';
import { formatListTime } from '@/components/inbox/inbox-badges';
import { ReminderRow } from '@/components/reminders/ReminderRow';
import { AddReminderRow } from '@/components/reminders/AddReminderRow';
import { useReminderOwnerChoices } from '@/components/reminders/ReminderOwnerPicker';
import { ActivityTimeline } from '@/components/agent/ActivityTimeline';
import { useProjectActivity } from '@/lib/use-project-activity';
import { useRead } from '@/lib/query-cache';
import { projectEmailsRead, projectForecastRead, useBillingToday } from '@/lib/reads';
import { PERSON_CHIP, ProjectAgentChips, useProjectAgents } from '@/components/agent/ProjectAgentChips';
import { Bone, CardLink, GroupLabel, RailCard, Skeleton } from '@/components/projects/TabLayout';
import { EmptyState } from '@/components/ui/EmptyState';
import { StatStrip } from '@/components/ui/StatStrip';
import { Avatar, AvatarGroup } from '@/components/ui/Avatar';
import { PriorityBadge, StatusBadge } from '@/components/ui/Badge';
import { DateInput } from '@/components/ui/inputs/DateInput';
import { toast } from '@/components/ui/Toast';
import type { Task, TeamMember } from '@/lib/types';

/** The tabs the Overview can send the viewer to. */
export type OverviewTarget = 'tasks' | 'time' | 'communication' | 'portal' | 'billing';

interface ProjectOverviewProps {
  projectId: string;
  onOpenTask: (taskId: string) => void;
  onOpenTab: (tab: OverviewTarget, view?: string) => void;
  onOpenContacts: () => void;
  /** Opens the project's Settings tab (description, members and the rest). */
  onEditProject: () => void;
  can: {
    /** Edits the project's dates in place and opens its settings. */
    manageProject: boolean;
    time: boolean;
    inbox: boolean;
    invoices: boolean;
    forecast: boolean;
    portal: boolean;
    contacts: boolean;
  };
}

const IN_PROGRESS_LIMIT = 6;

function shortDate(value: string): string {
  return parseDateOnly(value).toLocaleDateString(appLocale(), { month: 'short', day: 'numeric' });
}

const ROW_CLASS = 'w-[calc(100%+1.25rem)] flex items-center gap-3 px-2.5 py-2 -mx-2.5 rounded-lg text-left hover:bg-white/[0.04] transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500';

/** One line in an Overview list: icon, title, where it sits (never cut), a muted detail, and an end slot. */
function RowBody({ icon, title, place, detail, end }: { icon: ReactNode; title: string; place?: string; detail?: ReactNode; end?: ReactNode }) {
  return (
    <>
      <span className="flex-shrink-0 text-zinc-500" aria-hidden="true">{icon}</span>
      <span className="min-w-0 flex-1">
        <span className="block text-sm text-zinc-200 truncate">{title}</span>
        {place && <span className="block break-words text-xs text-zinc-400">{place}</span>}
        {detail && <span className="block text-xs text-zinc-500 truncate">{detail}</span>}
      </span>
      {end && <span className="flex-shrink-0 flex items-center gap-2">{end}</span>}
    </>
  );
}

// The Details card's dates edit in place, so they shed the input chrome.
const INLINE_DATE_CLASS = '!w-fit !justify-start !gap-1 !border-transparent !bg-transparent !shadow-none hover:!bg-white/[0.06] focus:!ring-0 focus:!border-transparent !px-1.5 !-mx-1.5 !py-0.5 !rounded-md';

/** Recent activity: what the team did on this project, blended with the agents' log. */
function ProjectActivityCard({ projectId }: { projectId: string }) {
  const { team, agent, loaded, failed } = useProjectActivity(projectId);
  return <ActivityTimeline projectId={projectId} listMaxHeightClass="" teamEntries={team} agentEntries={agent} loading={!loaded} failed={failed} />;
}

/**
 * The project at a glance: what needs the viewer now, what is moving, and a
 * rail of time, billing, portal and people. Every list links into the tab
 * that owns it, so the Overview stays a summary and never a second editor.
 */
export function ProjectOverview({ projectId, onOpenTask, onOpenTab, onOpenContacts, onEditProject, can }: ProjectOverviewProps) {
  const {
    team, getProject, getTasksByProject, getTeamMember, getContactsByProject, reminders, addReminder, updateProject,
    getInvoicesByProject, getTimeEntriesByProject, getPortalSettings, getPortalUpdates, loadErrors, refreshData,
  } = useApp();
  const { isDemoMode } = useDemo();
  const { access } = useAuth();
  const money = useMoney();
  const { weekStart: firstDayOfWeek } = useRegion();
  const project = getProject(projectId);
  const tasks = getTasksByProject(projectId);
  const sections = useProjectSectionNames();
  const reminderOwners = useReminderOwnerChoices(projectId);

  // ── Needs you ──
  const dueReminders = reminders
    .filter(r => r.project_id === projectId && r.status === 'open' && ['overdue', 'today'].includes(reminderGroup(r, undefined, reminderZone(r, team))))
    .sort(compareReminders);
  // The project's own reminders (no task) that are not due yet. Shown under
  // Needs you as Later, never counted: a task's reminders already show as
  // its next step in In progress.
  const laterReminders = reminders
    .filter(r => r.project_id === projectId && r.task_id === null && r.status === 'open'
      && ['upcoming', 'no_date'].includes(reminderGroup(r, undefined, reminderZone(r, team))))
    .sort(compareReminders);

  const invoicesFailed = can.invoices && loadErrors.includes('invoices');
  const invoices = can.invoices && !invoicesFailed ? getInvoicesByProject(projectId) : [];
  const owed = (inv: (typeof invoices)[number]) => invoiceOutstanding(inv, invoiceTaxRate(inv, project?.tax_rate));
  const unpaid = invoices
    .filter(inv => (inv.status === 'sent' || inv.status === 'overdue') && owed(inv) > 0)
    .sort((a, b) => a.date.localeCompare(b.date));
  // The same balances as the Billing tab and Finances (projectBillingTotals).
  // Totals are in the workspace currency: an invoice in another one is left
  // out and named, never added to them.
  const inTotals = invoiceInCurrency(money.currency);
  const otherCurrencyInvoices = invoices.filter(inv => inv.status !== 'cancelled' && !inTotals(inv)).length;
  const billing = can.invoices && !invoicesFailed && (billsClient(project) || invoices.length > 0)
    ? projectBillingTotals(project, invoices, getTimeEntriesByProject(projectId), money.currency)
    : null;
  const notInvoicedKnown = canTotalNotInvoiced(access, project) && !loadErrors.includes('timeEntries');
  const notInvoicedParts = billing && [
    billing.drafts !== 0 && `Drafts ${money(billing.drafts)}`,
    billing.hours.hours > 0 && `${formatHours(billing.hours.hours)} of hours`,
    billing.fixedLeft > 0 && `Fixed price ${money(billing.fixedLeft)}`,
  ].filter(Boolean).join(', ');

  // Emails waiting on a person: a cached read (reads.ts), warmed before
  // the project opens and refreshed by the inbox's own changes.
  const emailsRead = useRead(can.inbox ? projectEmailsRead(projectId, isDemoMode) : null);
  const emails = emailsRead.data;
  const emailThreads = emails?.threads ?? [];
  const emailError = emailsRead.failed || emailsRead.refreshFailed;
  const followUpsReady = !invoicesFailed && (!can.inbox || (!!emails && !emailError && !emailsRead.revalidating));
  const needsYouCount = dueReminders.length + (emails?.total ?? 0) + unpaid.length;

  // ── Details ──
  const { done: doneCount, total, pct: progressPercent } = projectProgress(tasks);

  // ── In progress ──
  const inProgress = tasks
    .filter(t => t.status === 'in_progress')
    .sort((a, b) => b.updated_at.localeCompare(a.updated_at));

  // ── Time ──
  // Finished sessions only, as the Time tab counts them, so the two agree. The
  // glance is the recent stretch; every other period lives on the Time tab.
  const timeStats = useMemo(() => {
    if (!can.time) return null;
    const entries = getTimeEntriesByProject(projectId).filter(e => e.end_time !== null);
    // The workspace's first day of the week: the Time tab's "This week" boundary.
    const weekStart = startOfWeek(new Date(), firstDayOfWeek).getTime();
    const monthStart = new Date();
    monthStart.setHours(0, 0, 0, 0);
    monthStart.setDate(1);
    let week = 0;
    let month = 0;
    for (const entry of entries) {
      const hours = getWorkedHours(entry);
      const started = new Date(entry.start_time).getTime();
      if (started >= weekStart) week += hours;
      if (started >= monthStart.getTime()) month += hours;
    }
    return { week, month };
  }, [can.time, firstDayOfWeek, getTimeEntriesByProject, projectId]);

  // ── Next invoice draft (same read the Billing tab's banner uses) ──
  // The Billing tab reads the same forecast, so either one warms the other.
  const today = useBillingToday();
  const forecast = useRead(can.forecast && !isDemoMode ? projectForecastRead(projectId, today) : null);
  const nextDraft = forecast.data?.find(item => item.status === 'upcoming') ?? null;

  // ── Portal ──
  const portal = can.portal ? getPortalSettings(projectId) : undefined;
  const portalUpdates = can.portal ? getPortalUpdates(projectId) : [];
  const lastUpdate = portalUpdates.reduce<string | null>(
    (latest, u) => (!latest || u.created_at > latest ? u.created_at : latest), null);
  const portalUrl = portal?.token && typeof window !== 'undefined'
    ? `${window.location.origin}/portal/${portal.token}`
    : '';

  const copyPortalLink = async () => {
    try {
      await navigator.clipboard.writeText(portalUrl);
      toast('success', 'Portal link copied');
    } catch {
      toast('error', 'Couldn\'t copy the link');
    }
  };

  // ── People ──
  const members = ((project?.member_ids || []).map(id => getTeamMember(id)).filter(Boolean) as TeamMember[]).filter(m => m.role !== 'agent');
  const agents = useProjectAgents(projectId);
  const contacts = can.contacts ? getContactsByProject(projectId) : [];

  const assignees = (task: Task) =>
    task.assignee_ids.map(id => getTeamMember(id)).filter(Boolean) as TeamMember[];

  return (
    <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 items-start">
      <div className="lg:col-span-2 space-y-6 min-w-0">
        <ProjectRisks key={projectId} projectId={projectId} today={today} onOpenTask={onOpenTask} />
        <RailCard
          icon={<Bell size={16} className="text-zinc-400" aria-hidden="true" />}
          title="Follow-ups"
          action={followUpsReady ? (
            <span className="text-xs tabular-nums text-zinc-400">{needsYouCount}</span>
          ) : undefined}
        >
          {followUpsReady && needsYouCount === 0 ? (
            // With reminders listed under Later, "nothing is waiting" would contradict them.
            <p className="text-sm text-zinc-500">
              {laterReminders.length > 0 ? 'Nothing due now.' : 'No follow-ups due.'}
            </p>
          ) : (
            <div className="space-y-4">
              {dueReminders.length > 0 && (
                <div>
                  <GroupLabel>Reminders due</GroupLabel>
                  <div className="-mx-2">
                    {dueReminders.map(r => (
                      <ReminderRow key={r.id} reminder={r} showContext withinProjectId={projectId} onOpenTask={onOpenTask} />
                    ))}
                  </div>
                </div>
              )}

              {(emailsRead.loading || (emailsRead.revalidating && !emailThreads.length)) && (
                <Skeleton label="Loading email follow-ups" className="space-y-3">
                  <Bone className="h-2.5 w-24" />
                  <Bone className="h-3 w-2/3" />
                </Skeleton>
              )}
              {emailError && (
                <EmptyState compact variant="error" title={emails ? 'Email follow-ups may be out of date' : 'Couldn’t load email follow-ups'} onRetry={emailsRead.reload} />
              )}
              {emailThreads.length > 0 && (
                <div>
                  <GroupLabel>Emails</GroupLabel>
                  {emailThreads.map(thread => (
                    <Link key={thread.id} href={`/inbox?thread=${thread.id}`} className={ROW_CLASS}>
                      <RowBody
                        icon={<Mail size={15} />}
                        title={thread.subject || '(no subject)'}
                        detail={thread.sender?.name || thread.sender?.address}
                        end={<span className="text-xs text-zinc-500">{formatListTime(thread.last_message_at)}</span>}
                      />
                    </Link>
                  ))}
                  {(emails?.total ?? 0) > emailThreads.length && (
                    <div className="mt-1.5">
                      <CardLink onClick={() => onOpenTab('communication', 'inbox')}>
                        {(emails?.total ?? 0) - emailThreads.length} more in Inbox
                      </CardLink>
                    </div>
                  )}
                </div>
              )}

              {invoicesFailed && (
                <p className="text-sm text-zinc-400">Unpaid invoices are unavailable. Retry in Billing.</p>
              )}
              {unpaid.length > 0 && (
                <div>
                  <GroupLabel>Unpaid invoices</GroupLabel>
                  {unpaid.map(inv => (
                    <button key={inv.id} type="button" onClick={() => onOpenTab('billing')} className={ROW_CLASS}>
                      <RowBody
                        icon={<Receipt size={15} />}
                        title={inv.invoice_number}
                        detail={inv.due_date ? `Due ${shortDate(inv.due_date)}` : `Sent ${shortDate(inv.date)}`}
                        end={
                          <span className={`text-sm tabular-nums ${inv.status === 'overdue' ? 'text-amber-300' : 'text-zinc-200'}`}>
                            {money.exact(owed(inv), inv.currency)}
                          </span>
                        }
                      />
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
          {laterReminders.length > 0 && (
            <div className="mt-4">
              <GroupLabel>Later</GroupLabel>
              <div className="-mx-2">
                {laterReminders.map(r => (
                  <ReminderRow key={r.id} reminder={r} showContext withinProjectId={projectId} onOpenTask={onOpenTask} />
                ))}
              </div>
            </div>
          )}
          {/* A reminder for the project itself, tied to no task: it shows above when due, else under Later. */}
          <div className="mt-3">
            <AddReminderRow
              onAdd={(draft) => addReminder({ ...draft, project_id: projectId })}
              placeholder="Something to remember on this project"
              ownerChoices={reminderOwners}
            />
          </div>
        </RailCard>

        <RailCard
          icon={<CircleDot size={16} className="text-zinc-400" aria-hidden="true" />}
          title="In progress"
          action={<CardLink onClick={() => onOpenTab('tasks')}>Tasks</CardLink>}
        >
          {inProgress.length === 0 ? (
            <p className="text-sm text-zinc-500">Nothing is in progress right now.</p>
          ) : (
            <>
              {inProgress.slice(0, IN_PROGRESS_LIMIT).map(task => {
                const people = assignees(task);
                const next = nextReminderFor(reminders, task.id)?.next;
                const nextZone = next ? reminderZone(next, team) : undefined;
                const nextWhen = next ? whenLabel(next, undefined, nextZone) : null;
                const nextOverdue = next ? reminderGroup(next, undefined, nextZone) === 'overdue' : false;
                const due = task.due_date ? `Due ${shortDate(task.due_date)}` : null;
                return (
                  <button key={task.id} type="button" onClick={() => onOpenTask(task.id)} className={ROW_CLASS}>
                    <RowBody
                      icon={<CircleDot size={15} />}
                      title={task.title}
                      place={placeInProject(task, sections, tasks)}
                      detail={next ? (
                        <>
                          Next: {next.title}
                          {nextWhen && <span className={nextOverdue ? 'text-red-400' : undefined}> · {nextOverdue ? `Overdue ${nextWhen}` : nextWhen}</span>}
                          {due && ` · ${due}`}
                        </>
                      ) : due ?? undefined}
                      end={
                        <>
                          <PriorityBadge priority={task.priority} tooltip={false} />
                          {people.length > 0 && (
                            <AvatarGroup users={people.map(m => ({ id: m.id, name: m.name, avatar: m.avatar }))} max={2} size="xs" />
                          )}
                        </>
                      }
                    />
                  </button>
                );
              })}
              {inProgress.length > IN_PROGRESS_LIMIT && (
                <div className="mt-1.5">
                  <CardLink onClick={() => onOpenTab('tasks')}>
                    {inProgress.length - IN_PROGRESS_LIMIT} more on the board
                  </CardLink>
                </div>
              )}
            </>
          )}
        </RailCard>

        <ProjectActivityCard projectId={projectId} />
      </div>

      <div className="space-y-6 min-w-0">
        {project && <ProjectDelivery key={projectId} project={project} canEdit={can.manageProject} />}
        <RailCard
          icon={<Info size={16} className="text-zinc-400" aria-hidden="true" />}
          title="Details"
          action={can.manageProject ? <CardLink onClick={onEditProject}>Edit</CardLink> : undefined}
        >
          <div className="space-y-4">
            {project?.description ? (
              <p className="text-sm text-zinc-300 leading-relaxed whitespace-pre-wrap break-words">{project.description}</p>
            ) : can.manageProject ? (
              <button
                type="button"
                onClick={onEditProject}
                className="text-sm text-zinc-500 hover:text-brand-300 transition-colors rounded focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
              >
                Add a description
              </button>
            ) : null}
            <dl className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-4 gap-y-2.5 text-sm">
              <dt className="text-xs text-zinc-500">Status</dt>
              <dd><StatusBadge status={project?.status ?? 'active'} tooltip={false} /></dd>
              {(['start_date', 'due_date'] as const).map(field => (
                <div key={field} className="contents">
                  <dt className="text-xs text-zinc-500">{field === 'start_date' ? 'Start' : 'Due'}</dt>
                  <dd className="min-w-0">
                    {can.manageProject ? (
                      <DateInput
                        value={project?.[field] || ''}
                        onChange={(v) => updateProject(projectId, { [field]: v || null })}
                        placeholder="Not set"
                        ariaLabel={field === 'start_date' ? 'Start date' : 'Due date'}
                        clearable
                        maxDate={field === 'start_date' ? project?.due_date || undefined : undefined}
                        minDate={field === 'due_date' ? project?.start_date || undefined : undefined}
                        inputClassName={INLINE_DATE_CLASS}
                      />
                    ) : project?.[field] ? (
                      <span className="text-zinc-200">{shortDate(project[field] as string)}</span>
                    ) : (
                      <span className="text-zinc-500">Not set</span>
                    )}
                  </dd>
                </div>
              ))}
              {total > 0 && (
                <>
                  <dt className="text-xs text-zinc-500">Progress</dt>
                  <dd className="flex items-center gap-2 min-w-0">
                    <span
                      className="flex-1 max-w-[8rem] h-1.5 bg-white/[0.06] rounded-full overflow-hidden"
                      role="progressbar"
                      aria-valuenow={progressPercent}
                      aria-valuemin={0}
                      aria-valuemax={100}
                      aria-label="Tasks done"
                    >
                      <span
                        className="block h-full rounded-full transition-all duration-500"
                        style={{ width: `${progressPercent}%`, backgroundColor: project?.color || '#A1A1AA' }}
                      />
                    </span>
                    <span className="text-xs text-zinc-400 tabular-nums">{doneCount}/{total} done</span>
                  </dd>
                </>
              )}
            </dl>
          </div>
        </RailCard>

        <RailCard
          icon={<Users size={16} className="text-zinc-400" aria-hidden="true" />}
          title="People"
          action={can.contacts ? <CardLink onClick={onOpenContacts}>Contacts</CardLink> : undefined}
        >
          {members.length === 0 && agents.length === 0 && contacts.length === 0 ? (
            <div className="space-y-2">
              <p className="text-sm text-zinc-500">No one is on this project yet.</p>
              <div className="flex flex-wrap gap-3">
                {can.manageProject && <CardLink onClick={onEditProject}>Add members</CardLink>}
                {can.contacts && <CardLink onClick={onOpenContacts}>Add contacts</CardLink>}
              </div>
            </div>
          ) : (
            <div className="space-y-4">
              {members.length > 0 && (
                <div>
                  <GroupLabel>Team</GroupLabel>
                  <ul className="flex flex-wrap gap-1.5">
                    {members.map(m => (
                      <li key={m.id} className={PERSON_CHIP}>
                        <Avatar name={m.name} src={m.avatar || undefined} size="xs" />
                        <span className="truncate">{m.name}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {agents.length > 0 && (
                <div>
                  <GroupLabel>Agents</GroupLabel>
                  <ProjectAgentChips projectId={projectId} agents={agents} />
                </div>
              )}
              {contacts.length > 0 && (
                <div>
                  <GroupLabel>Client</GroupLabel>
                  <ul className="flex flex-wrap gap-1.5">
                    {contacts.map(pc => {
                      const role = pc.custom_role || (pc.role && pc.role.toLowerCase() !== 'client' ? pc.role : null);
                      return (
                        <li key={pc.id} className={PERSON_CHIP}>
                          <Avatar name={pc.contact?.name || '?'} src={pc.contact?.avatar_url || undefined} size="xs" />
                          <span className="truncate">{pc.contact?.name || 'Contact'}</span>
                          {role && <span className="text-xs text-zinc-500 truncate">{role}</span>}
                        </li>
                      );
                    })}
                  </ul>
                </div>
              )}
            </div>
          )}
        </RailCard>

        {timeStats && (
          <RailCard
            icon={<Clock size={16} className="text-zinc-400" aria-hidden="true" />}
            title="Time"
            action={<CardLink onClick={() => onOpenTab('time')}>Open</CardLink>}
          >
            <StatStrip
              bare
              label="Hours logged"
              stats={[
                { label: 'This week', value: formatHours(timeStats.week) },
                { label: 'This month', value: formatHours(timeStats.month) },
              ]}
            />
          </RailCard>
        )}

        {can.invoices && (
          <RailCard
            icon={<Receipt size={16} className="text-zinc-400" aria-hidden="true" />}
            title="Billing"
            action={<CardLink onClick={() => onOpenTab('billing')}>Open</CardLink>}
          >
            {invoicesFailed && (
              <EmptyState compact variant="error" title="Could not load invoices" onRetry={() => refreshData(['invoices'])} />
            )}
            {!billing && !invoicesFailed && <p className="text-sm text-zinc-500">Not billed to a client.</p>}
            {billing && (
              <StatStrip
                bare
                label="Billing"
                stats={[
                  {
                    label: 'Invoiced, unpaid',
                    value: money(billing.unpaid),
                    context: billing.overdue > 0 ? <span className="text-red-300">Overdue {money(billing.overdue)}</span> : undefined,
                  },
                  {
                    label: 'Not invoiced yet',
                    value: notInvoicedKnown ? money(billing.notInvoiced) : null,
                    empty: 'Unavailable',
                    context: notInvoicedKnown ? notInvoicedParts || undefined : 'Needs access to team hours and rates',
                  },
                  { label: 'Paid', value: money(billing.received) },
                ]}
              />
            )}
            {billing && otherCurrencyInvoices > 0 && (
              <p className="mt-2 text-xs text-zinc-500">{excludedNote(otherCurrencyInvoices)}</p>
            )}
            {(forecast.failed || forecast.refreshFailed) && (
              <EmptyState compact variant="error"
                title={forecast.failed ? 'Could not load upcoming drafts' : 'Could not refresh upcoming drafts'}
                description={nextDraft ? 'Showing the last forecast.' : undefined} onRetry={forecast.reload} />
            )}
            {nextDraft && (
              <div className="mt-4 pt-4 border-t border-white/[0.06]">
                <p className="text-xs text-zinc-500">Next draft</p>
                <p className="text-sm text-zinc-200">
                  {shortDate(nextDraft.date)}
                  <span className="text-zinc-500"> · </span>
                  <span className="tabular-nums">{money.exact(nextDraft.exact + nextDraft.estimated, nextDraft.currency)}</span>
                  {nextDraft.estimated > 0 && <span className="text-zinc-500"> so far</span>}
                </p>
              </div>
            )}
          </RailCard>
        )}

        {can.portal && (
          <RailCard
            icon={<Globe size={16} className="text-zinc-400" aria-hidden="true" />}
            title="Client portal"
            action={<CardLink onClick={() => onOpenTab('portal')}>Open</CardLink>}
          >
            <div className="flex items-center justify-between gap-3">
              <p className="flex items-center gap-2 text-sm text-zinc-200">
                <span aria-hidden="true" className={`w-1.5 h-1.5 rounded-full ${portal?.enabled ? 'bg-emerald-400' : 'bg-zinc-600'}`} />
                {portal?.enabled ? 'Live' : 'Off'}
              </p>
              {portal?.enabled && portalUrl && (
                <button
                  type="button"
                  onClick={copyPortalLink}
                  className="flex items-center gap-1.5 text-xs text-zinc-400 hover:text-brand-300 transition-colors rounded focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
                >
                  <Copy size={12} aria-hidden="true" />
                  Copy link
                </button>
              )}
            </div>
            <p className="mt-2 text-xs text-zinc-500">
              {lastUpdate
                ? `${portalUpdates.length} ${portalUpdates.length === 1 ? 'update' : 'updates'}, last on ${new Date(lastUpdate).toLocaleDateString(appLocale(), { month: 'short', day: 'numeric' })}`
                : 'No updates posted yet'}
            </p>
          </RailCard>
        )}

      </div>
    </div>
  );
}
