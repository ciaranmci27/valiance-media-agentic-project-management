'use client';

import { useMemo, useState } from 'react';
import { ChevronRight, Search } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import { FilterButton, FilterOption, FilterSection } from '@/components/ui/FilterButton';
import { Pill } from '@/components/ui/Pill';
import { ShowMore, SHOW_MORE_STEP } from '@/components/ui/ShowMore';
import { Select } from '@/components/ui/inputs/Select';
import { TextInput } from '@/components/ui/inputs/TextInput';
import { toast } from '@/components/ui/Toast';
import { useAuth } from '@/lib/auth-context';
import { useApp } from '@/lib/store';
import { useDemo } from '@/lib/demo-context';
import { hasPermission } from '@/lib/access-control';
import { setReadData, useRead } from '@/lib/query-cache';
import { notificationPreferencesRead, useTaskWarmer } from '@/lib/reads';
import { demoUpdateNotificationPreferences } from '@/lib/demo-notifications';
import type { NotificationPreferencesView } from '@/lib/api/notification-preferences';
import { sendJson } from '@/lib/send-json';
import { TaskDates } from './TaskDates';
import { TASK_STATUS_LABELS } from '@/lib/task-copy';
import { toLocalDateString } from '@/lib/date-utils';
import { taskPlace } from '@/lib/project-sections';
import { useProjectSectionNames } from '@/components/project-sections/useProjectSectionNames';
import { workRows, matchingWork, WORK_FILTERS, WORK_LABELS, type WorkFilter } from '@/lib/work-queue';

export function WorkQueue({ onOpen }: { onOpen: (taskId: string) => void }) {
  const { access } = useAuth();
  const { isDemoMode } = useDemo();
  const { projects, tasks, team, loading, loadErrors, retryFailedLoads } = useApp();
  const warm = useTaskWarmer();
  const today = toLocalDateString();
  const sections = useProjectSectionNames();
  const rows = useMemo(() => workRows(access, projects, tasks, today, sections), [access, projects, tasks, today, sections]);
  const [search, setSearch] = useState('');
  const [project, setProject] = useState('');
  const [assignee, setAssignee] = useState('');
  const [selected, setSelected] = useState<WorkFilter[] | null>(null);
  const [shown, setShown] = useState(SHOW_MORE_STEP);
  const [saving, setSaving] = useState(false);
  const read = notificationPreferencesRead(isDemoMode);
  const canSave = hasPermission(access, 'notifications.manage_own');
  const prefs = useRead(canSave ? read : null);
  const saved = prefs.data?.work_queue ?? [];
  const filters = selected ?? saved;
  const changed = WORK_FILTERS.some(key => filters.includes(key) !== saved.includes(key));
  const canReadTeam = hasPermission(access, 'team.read');
  const names = useMemo(() => new Map(canReadTeam ? team.map(member => [member.id, member.name]) : []), [canReadTeam, team]);
  const choices = useMemo(() => {
    const active = new Map(rows.map(row => [row.project.id, row.project.name]));
    const members = new Set(rows.flatMap(row => row.task.assignee_ids));
    const byLabel = (a: { label: string }, b: { label: string }) => a.label.localeCompare(b.label);
    return {
      projects: Array.from(active, ([value, label]) => ({ value, label })).sort(byLabel),
      people: Array.from(names, ([value, label]) => ({ value, label })).filter(item => members.has(item.value)).sort(byLabel),
    };
  }, [rows, names]);
  const matching = matchingWork(rows, filters, project, search, canReadTeam ? assignee : '');
  const clear = () => {
    setSelected([]); setProject(''); setAssignee(''); setSearch(''); setShown(SHOW_MORE_STEP);
  };
  const save = async () => {
    if (saving || !canSave || !changed) return;
    setSaving(true);
    const patch = { work_queue: filters };
    try {
      const result = isDemoMode ? demoUpdateNotificationPreferences(patch)
        : await sendJson<NotificationPreferencesView>('/api/workspace/notification-preferences', patch, 'PATCH');
      setReadData(read, () => result);
      setSelected(current => current === filters ? null : current);
      toast('success', isDemoMode ? 'Saved for this preview' : 'Team work filters saved');
    } catch (error) {
      toast('error', error instanceof Error ? error.message : 'Could not save filters. Try again.');
    } finally {
      setSaving(false);
    }
  };

  if (loading) return <div role="status" aria-label="Loading tasks" className="glass-card h-48 rounded-xl motion-safe:animate-pulse" />;
  if (loadErrors.includes('tasks') || loadErrors.includes('projects')) {
    return <EmptyState framed variant="error" title="Couldn’t load team work" onRetry={() => void retryFailedLoads()} />;
  }
  const activeCount = filters.length + Number(!!project) + Number(canReadTeam && !!assignee);
  return (
    <section className="glass-card rounded-xl" aria-label="Team work">
      <div className="space-y-3 p-4">
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0 flex-1 sm:max-w-md">
            <TextInput type="search" aria-label="Search team work" leftIcon={Search} placeholder="Find a task or project"
              value={search} onChange={value => { setSearch(value); setShown(SHOW_MORE_STEP); }} />
          </div>
          <FilterButton focusPanel activeCount={activeCount} onClear={clear}>
            <FilterSection label="Match any of these">
              {WORK_FILTERS.map(key => (
                <FilterOption key={key} selected={filters.includes(key)} onToggle={() => {
                  setSelected(filters.includes(key) ? filters.filter(value => value !== key) : [...filters, key]);
                  setShown(SHOW_MORE_STEP);
                }}>{WORK_LABELS[key]}</FilterOption>
              ))}
            </FilterSection>
            <p className="text-xs text-zinc-400">Starting soon and due soon cover today and the next six days.</p>
            {canSave && changed && <Button disabled={!prefs.data || saving} onClick={() => void save()}>
              {saving ? 'Saving…' : filters.length ? 'Save as my default' : 'Clear my default'}
            </Button>}
            <Select searchable visibleLabel="Project" options={[{ value: '', label: 'All active projects' }, ...choices.projects]} value={project}
              onChange={value => { setProject(value); setShown(SHOW_MORE_STEP); }} />
            {canReadTeam && <Select searchable visibleLabel="Assigned to" options={[{ value: '', label: 'Anyone' }, ...choices.people]} value={assignee}
              onChange={value => { setAssignee(value); setShown(SHOW_MORE_STEP); }} />}
          </FilterButton>
        </div>
        <p className="break-words text-xs text-zinc-400" aria-live="polite">
          {matching.length} open {matching.length === 1 ? 'task' : 'tasks'}
          {filters.length > 0 && ' · ' + filters.map(key => WORK_LABELS[key]).join(' or ')}
          {project && ' · ' + (choices.projects.find(item => item.value === project)?.label ?? 'Project unavailable')}
          {canReadTeam && assignee && ' · ' + (names.get(assignee) ?? 'Person unavailable')}
        </p>
        {prefs.failed && <div className="flex flex-wrap items-center gap-2 text-xs text-zinc-400">
          Couldn’t load saved filters. <Button variant="ghost" size="sm" onClick={prefs.reload}>Try again</Button>
        </div>}
      </div>
      {matching.length === 0 ? (activeCount || search.trim()
        ? <EmptyState variant="filtered" title="No matching tasks" onClearFilters={clear} />
        : <EmptyState title="No open tasks" description="Open tasks from active projects you can see appear here." />)
        : <ul className="border-t border-white/[0.06] divide-y divide-white/[0.06]">
          {matching.slice(0, shown).map(({ task, parent, section, project, flags }) => (
            <li key={task.id}>
              <button type="button" {...warm(task.id)} onClick={() => onOpen(task.id)}
                className="flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-white/[0.03] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-brand-500">
                <span className="flex min-w-0 flex-1 flex-col gap-1 sm:flex-row sm:items-center sm:gap-4">
                  <span className="min-w-0 flex-1">
                    <span className="block break-words text-sm font-medium text-white">{task.title}</span>
                    <span className="block break-words text-xs text-zinc-400">
                      {[taskPlace(section, project.name), parent, TASK_STATUS_LABELS[task.status], ...task.assignee_ids.map(id => names.get(id))].filter(Boolean).join(' · ')}
                    </span>
                  </span>
                  <span className="flex flex-wrap items-center gap-1.5 sm:max-w-[50%] sm:justify-end">
                    {flags.map(key => <Pill key={key} tone={key === 'overdue' ? 'problem' : key === 'blocked' || key === 'delayed' ? 'waiting' : 'neutral'}>{WORK_LABELS[key]}</Pill>)}
                    <TaskDates task={task} />
                  </span>
                </span>
                <ChevronRight size={14} className="shrink-0 text-zinc-500" aria-hidden="true" />
              </button>
            </li>
          ))}
        </ul>}
      <ShowMore shown={shown} total={matching.length} noun="tasks" onMore={() => setShown(n => n + SHOW_MORE_STEP)} />
    </section>
  );
}
