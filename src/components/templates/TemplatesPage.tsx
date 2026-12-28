'use client';

import { useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { CalendarClock, ChevronRight, Folders, LayoutTemplate, Plus, Search } from 'lucide-react';
import { useApp } from '@/lib/store';
import { useAuth } from '@/lib/auth-context';
import { useDemo } from '@/lib/demo-context';
import { hasPermission } from '@/lib/access-control';
import { useRead } from '@/lib/query-cache';
import { schedulesRead, taskTemplatesRead, templateGroupsRead } from '@/lib/reads';
import type { TaskTemplateSummary } from '@/lib/task-templates';
import { inGroups } from '@/lib/template-groups';
import { canSeeTemplateUse, canWriteSomeTemplate } from '@/lib/template-ui';
import { Header } from '@/components/layout/Header';
import { ScheduleList } from '@/components/schedules/ScheduleList';
import { useRemovedSchedules } from '@/components/schedules/schedule-actions';
import { SchedulePanel } from '@/components/schedules/SchedulePanel';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { EmptyState } from '@/components/ui/EmptyState';
import { RowActionsMenu } from '@/components/ui/RowActionsMenu';
import { ShowMore } from '@/components/ui/ShowMore';
import { SkeletonRows } from '@/components/ui/Skeleton';
import { Select } from '@/components/ui/inputs/Select';
import { TextInput } from '@/components/ui/inputs/TextInput';
import { DelayReasonsPanel } from '@/components/delays/DelayReasonsPanel';
import { NewTemplateMenu } from './NewTemplateMenu';
import { STARTERS } from './starters';
import { NewGroupDialog } from './TemplateGroupDialogs';
import { groupHref, RepeatsChip, TemplateRow, useTemplateRowActions } from './TemplateLibrary';
import { UseTemplatePanel } from './UseTemplatePanel';

const PAGE = 25;

/**
 * /templates: every template the person can use, wherever it is used, in
 * their groups, and the schedules that run them. A template opens as its own page; Use starts
 * it from the row.
 */
export function TemplatesPage() {
  const { visibleProjects: projects } = useApp();
  const { access } = useAuth();
  const { isDemoMode } = useDemo();
  const params = useSearchParams();
  // Where it is used: '' every template, 'workspace' the ones for all projects, else one project's own.
  const [scope, setScope] = useState(params.get('project') ?? '');
  const [query, setQuery] = useState('');
  const [limit, setLimit] = useState(PAGE);
  const [using, setUsing] = useState<string | null>(null);
  // A deep link (the paused schedule notice) opens that schedule.
  const linked = params.get('schedule');
  const [schedule, setSchedule] = useState<{ templateId: string | null; scheduleId: string | null } | null>(linked ? { templateId: null, scheduleId: linked } : null);
  const canWrite = isDemoMode || canWriteSomeTemplate(access);
  const canRun = hasPermission(access, 'tasks.create');
  const canManage = isDemoMode || hasPermission(access, 'templates.manage');
  const router = useRouter();
  const [reasons, setReasons] = useState(false);
  const [newGroup, setNewGroup] = useState(false);
  const list = useRead(taskTemplatesRead(isDemoMode));
  const groups = useRead(templateGroupsRead(isDemoMode)).data;
  const all = useMemo(() => list.data ?? [], [list.data]);
  const { actionsFor, dialogs } = useTemplateRowActions({ onSchedule: (t) => setSchedule({ templateId: t.id, scheduleId: null }) });
  const schedules = useRead(schedulesRead(isDemoMode, 'template')).data?.schedules;
  const scheduled = useMemo(() => new Set((schedules ?? []).filter((s) => s.status === 'active').map((s) => s.template_id)), [schedules]);

  // The last one removed still offers Undo in the list.
  const removed = useRemovedSchedules().filter((s) => s.kind === 'template');

  const own = useMemo(() => new Map(all.filter((t) => t.project_id).map((t) => [t.project_id as string, t.project_name ?? 'One project'])), [all]);
  const scopes = [
    { value: '', label: 'Every template' }, { value: 'workspace', label: 'For all projects' },
    ...[...own].sort((a, b) => a[1].localeCompare(b[1])).map(([id, name]) => ({ value: id, label: `Only ${name}`, group: 'One project' })),
    // A link to a project without its own templates still says which project it is showing.
    ...(scope && scope !== 'workspace' && !own.has(scope) ? [{ value: scope, label: `Only ${projects.find((p) => p.id === scope)?.name ?? 'one project'}`, group: 'One project' }] : []),
  ];
  const needle = query.trim().toLowerCase();
  const rows = useMemo(() => all
    .filter((t) => !scope || (scope === 'workspace' ? !t.project_id : t.project_id === scope))
    .filter((t) => !needle || `${t.name} ${t.description} ${t.project_name ?? ''} ${t.group?.name ?? ''}`.toLowerCase().includes(needle)), [all, scope, needle]);
  const filtered = !!needle || !!scope;
  const { sections, other } = useMemo(() => inGroups(rows, groups ?? [], { limit, keepEmpty: !filtered }), [groups, rows, filtered, limit]);
  const row = (template: TaskTemplateSummary) => (
    <TemplateRow key={template.id} template={template} actions={actionsFor(template)} chip={scheduled.has(template.id) ? <RepeatsChip /> : undefined}
      action={canRun && <Button variant="secondary" aria-label={`Use ${template.name}`} onClick={() => setUsing(template.id)}>Use</Button>} />
  );
  const clear = () => { setQuery(''); setScope(''); setLimit(PAGE); };

  return (
    <div className="min-h-screen animate-fadeIn">
      <Header title="Templates" subtitle="Work you do again and again, ready to start."
        actions={canManage && list.data && <RowActionsMenu label="Template options" triggerClassName="liquid-glass !p-0 w-9 h-9 flex items-center justify-center !text-zinc-300" actions={[{ label: 'New group', icon: <Folders size={14} />, onClick: () => setNewGroup(true) }, { label: 'Delay reasons', icon: <CalendarClock size={14} />, onClick: () => setReasons(true) }]} />}
        primaryAction={canWrite && list.data && all.length > 0 && <NewTemplateMenu projectId={scope && scope !== 'workspace' ? scope : null} />} />
      <div className="space-y-6 px-4 pb-10 pt-5 lg:px-6">
        {list.failed && !list.data ? <EmptyState framed variant="error" title="Could not load the templates" onRetry={list.reload} />
          : !list.data ? <div className="glass-card rounded-xl"><SkeletonRows label="Loading templates" action /></div>
          : all.length === 0 ? (
            <Card>
              <div className="px-2 py-8 text-center">
                <LayoutTemplate size={20} className="mx-auto text-zinc-400" aria-hidden="true" />
                <p className="mt-2 text-sm font-medium text-zinc-200">No templates yet</p>
                <p className="mt-1 text-sm text-zinc-400">{canWrite ? 'Start from one of these, or from scratch.' : 'Whoever manages templates can set them up for work you do again and again.'}</p>
                {canWrite && (
                  <>
                    <div className="mx-auto mt-6 grid max-w-4xl gap-4 md:grid-cols-3">
                      {STARTERS.map((starter) => (
                        <Link key={starter.id} href={`/templates/new?starter=${starter.id}`} className="flex items-start gap-3 rounded-xl bg-white/[0.04] p-4 text-left ring-1 ring-white/[0.06] transition-colors hover:bg-white/[0.07] focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500">
                          <span className="flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-lg bg-brand-500/15 text-brand-300" aria-hidden="true"><starter.icon size={15} /></span>
                          <span className="min-w-0"><span className="block text-sm font-medium text-white">{starter.label}</span><span className="block text-xs text-zinc-400">{starter.hint}</span></span>
                        </Link>
                      ))}
                    </div>
                    <Button href="/templates/new" variant="secondary" className="mt-6" icon={<Plus size={16} aria-hidden="true" />}>Start from scratch</Button>
                  </>
                )}
              </div>
            </Card>
          ) : (
            <section className="glass-card overflow-hidden rounded-xl" aria-label="Templates">
              {(all.length > 6 || own.size > 0 || !!scope) && (
                <div className="flex flex-col gap-2 border-b border-white/[0.06] px-4 py-3 sm:flex-row lg:px-5">
                  <TextInput className="sm:w-72" type="search" value={query} onChange={(value) => { setQuery(value); setLimit(PAGE); }} placeholder="Search" leftIcon={Search} aria-label="Search templates" clearable />
                  {(own.size > 0 || !!scope) && <Select className="sm:w-56" ariaLabel="Used in" value={scope} onChange={(value) => { setScope(value); setLimit(PAGE); }} options={scopes} searchable={scopes.length > 8} />}
                </div>
              )}
              {rows.length === 0 ? <EmptyState variant="filtered" title="No templates match" onClearFilters={clear} /> : (
                <div className="divide-y divide-white/[0.06]">
                  {sections.map((section) => (
                    <section key={section.id} aria-label={section.name}>
                      <h2 className="bg-white/[0.02]">
                        <Link href={groupHref(section.id)} className="group flex min-h-11 items-center justify-between gap-3 px-4 py-2 text-sm transition-colors hover:bg-white/[0.04] focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand-500 lg:px-5">
                          <span className="min-w-0 break-words font-semibold text-white">{section.name}</span>
                          <span className="flex flex-shrink-0 items-center gap-1 text-xs font-medium text-zinc-400 transition-colors group-hover:text-zinc-100">
                            {canSeeTemplateUse(access) && section.in_use > 0 ? `${section.in_use === 1 ? '' : 'See all '}${section.in_use} in use` : 'Open'}<ChevronRight size={14} aria-hidden="true" />
                          </span>
                        </Link>
                      </h2>
                      {section.rows.length ? <ul className="divide-y divide-white/[0.06] border-t border-white/[0.06]">{section.rows.map(row)}</ul>
                        : <p className="border-t border-white/[0.06] px-4 py-3 text-sm text-zinc-400 lg:px-5">No templates in it yet.</p>}
                    </section>
                  ))}
                  {other.length > 0 && (
                    <section aria-label={sections.length ? 'Other templates' : 'Templates'}>
                      {sections.length > 0 && <h2 className="flex min-h-11 items-center border-b border-white/[0.06] bg-white/[0.02] px-4 py-2 text-sm font-semibold text-white lg:px-5">Other templates</h2>}
                      <ul className="divide-y divide-white/[0.06]">{other.map(row)}</ul>
                    </section>
                  )}
                </div>
              )}
              <div className="px-4 lg:px-5"><ShowMore shown={Math.min(limit, rows.length)} total={rows.length} step={PAGE} noun="templates" onMore={() => setLimit((n) => n + PAGE)} /></div>
            </section>
          )}
        {list.data && ((schedules?.length ?? 0) > 0 || removed.length > 0) && (
          <ScheduleList onOpen={(s) => setSchedule({ templateId: s.template_id, scheduleId: s.id })} />
        )}
      </div>
      {dialogs}
      {newGroup && <NewGroupDialog onClose={() => setNewGroup(false)} onMade={(group) => { setNewGroup(false); router.push(groupHref(group.id)); }} />}
      {reasons && <DelayReasonsPanel onClose={() => setReasons(false)} />}
      {using && <UseTemplatePanel templateId={using} projectId={scope && scope !== 'workspace' ? scope : null} onClose={() => setUsing(null)} />}
      {schedule && <SchedulePanel key={schedule.scheduleId ?? schedule.templateId ?? 'schedule'} templateId={schedule.templateId} scheduleId={schedule.scheduleId} onClose={() => setSchedule(null)} />}
    </div>
  );
}
