'use client';

import { useUndoTrash } from '@/components/projects/useUndoTrash';
import { useEffect, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ArrowRightLeft, CalendarClock, Copy, CopyPlus, Edit, Eye, FolderKanban, Folders, Globe, LayoutTemplate, Repeat, Trash2 } from 'lucide-react';
import { useApp } from '@/lib/store';
import { useAuth } from '@/lib/auth-context';
import { useDemo } from '@/lib/demo-context';
import { hasPermission } from '@/lib/access-control';
import { invalidateTables, warmRead } from '@/lib/query-cache';
import { taskTemplateRead, TEMPLATE_TABLES, useIntent } from '@/lib/reads';
import { workspaceApi } from '@/lib/agent-workspace';
import { timeAgo } from '@/lib/task-times';
import {
  TEMPLATE_NAME_MAX, templateSizeLabel, type TaskTemplateSummary, type TaskTemplateView,
} from '@/lib/task-templates';
import { copyOfTemplate } from '@/lib/template-editor';
import { canEditTemplate, canSeeTemplateUse, canWriteSomeTemplate, canWriteTemplateIn, keyDatesSummary, rolesSummary, stoppedSchedulesText, type StoppedSchedules } from '@/lib/template-ui';
import Modal from '@/components/ui/Modal';
import { Pill } from '@/components/ui/Pill';
import { RowActionsMenu, type RowAction } from '@/components/ui/RowActionsMenu';
import { Select, type SelectOption } from '@/components/ui/inputs/Select';
import { TextInput } from '@/components/ui/inputs/TextInput';
import { toast } from '@/components/ui/Toast';
import { ChangeGroupDialog } from './TemplateGroupDialogs';

/**
 * The template library's shared pieces: one row per template (what it
 * makes, where it can be used, when it last ran) with the same actions
 * everywhere it is listed (the Templates page, a template's own page and a
 * project's Templates panel): Open, Schedule, Duplicate, Change group, Change
 * where it is used, and Move to Trash. Its page is /templates/<id>.
 */

export const templateHref = (id: string) => `/templates/${encodeURIComponent(id)}`;
export const groupHref = (id: string) => `/templates/groups/${encodeURIComponent(id)}`;

const errorText = (error: unknown, fallback: string) => (error instanceof Error && error.message ? error.message : fallback);

/** Where a template can be used: "All projects", or the one project it is only for. */
export function ScopeChip({ template }: { template: Pick<TaskTemplateSummary, 'project_id' | 'project_name'> }) {
  const Icon = template.project_id ? FolderKanban : Globe;
  return (
    <Pill icon={<Icon />} className="min-w-0 flex-shrink">
      {template.project_id ? `Only ${template.project_name ?? 'one project'}` : 'All projects'}
    </Pill>
  );
}

/** "Repeats" beside a template that runs on a schedule. */
export function RepeatsChip({ label }: { label?: string }) {
  return (
    <Pill tone="info" icon={<Repeat />} className="min-w-0 flex-shrink">
      {label ?? 'Repeats'}
    </Pill>
  );
}

/** "Last run 3 days ago, 4 runs", or "Never run". */
export function lastRunLabel(template: Pick<TaskTemplateSummary, 'last_run_at' | 'run_count'>): string {
  if (!template.last_run_at) return 'Never run';
  return `Last run ${timeAgo(template.last_run_at)}, ${template.run_count} ${template.run_count === 1 ? 'run' : 'runs'}`;
}

/**
 * The row actions and their dialogs: Open, Schedule, Duplicate (asks where the
 * copy goes; reading the template is enough), Change group, Change where it is
 * used, and Move to Trash with Undo. Each refreshes every template list. The
 * demo reads templates only, so of the changes it offers just the group.
 */
export function useTemplateRowActions({ onOpen, onSchedule, onTrashed, projectId = null, page = false }: {
  /** Opens it another way than its page. */
  onOpen?: (template: TaskTemplateSummary) => void;
  /** Run it on a schedule (opens the schedule panel). */
  onSchedule?: (template: TaskTemplateSummary) => void;
  onTrashed?: () => void;
  /** Listed inside this project: a template for all projects can be copied into it. */
  projectId?: string | null;
  /** On the template's own page: nothing to open. */
  page?: boolean;
} = {}) {
  const router = useRouter();
  const { access } = useAuth();
  const { isDemoMode } = useDemo();
  const [moving, setMoving] = useState<TaskTemplateSummary | null>(null);
  const [copying, setCopying] = useState<{ template: TaskTemplateSummary; to: string | null } | null>(null);
  const [grouping, setGrouping] = useState<TaskTemplateSummary | null>(null);
  const undoTrash = useUndoTrash();
  const canRun = hasPermission(access, 'tasks.create');
  const open = onOpen ?? ((template: TaskTemplateSummary) => router.push(templateHref(template.id)));

  const trash = async (template: TaskTemplateSummary) => {
    try {
      await workspaceApi(`/api/workspace/task-templates/${encodeURIComponent(template.id)}`, { method: 'DELETE' });
      invalidateTables([...TEMPLATE_TABLES]);
      undoTrash('task_templates', template.id, { message: `${template.name} moved to Trash`, onRestored: () => invalidateTables([...TEMPLATE_TABLES]) });
      onTrashed?.();
    } catch (error) {
      toast('error', errorText(error, 'Could not move it to Trash'));
    }
  };

  const actionsFor = (template: TaskTemplateSummary): RowAction[] => {
    const editable = !isDemoMode && canEditTemplate(access, template);
    const out: RowAction[] = [];
    if (!page) {
      out.push(editable
        ? { label: 'Edit', icon: <Edit size={14} />, onClick: () => open(template) }
        : { label: 'Open', icon: <Eye size={14} />, onClick: () => open(template) });
    }
    if (onSchedule && canRun) out.push({ label: 'Schedule', icon: <CalendarClock size={14} />, onClick: () => onSchedule(template) });
    if (!isDemoMode && canWriteSomeTemplate(access)) {
      out.push({ label: 'Duplicate', icon: <Copy size={14} />, divider: true, onClick: () => setCopying({ template, to: template.project_id }) });
      if (projectId && !template.project_id && canWriteTemplateIn(access, projectId)) {
        out.push({ label: 'Copy to this project', icon: <CopyPlus size={14} />, onClick: () => setCopying({ template, to: projectId }) });
      }
    }
    if (isDemoMode || hasPermission(access, 'templates.manage')) out.push({ label: 'Change group', icon: <Folders size={14} />, onClick: () => setGrouping(template) });
    if (editable) {
      out.push(
        { label: 'Change where used', icon: <ArrowRightLeft size={14} />, onClick: () => setMoving(template) },
        { label: 'Move to Trash', icon: <Trash2 size={14} />, variant: 'danger', divider: true, onClick: () => void trash(template) },
      );
    }
    return out;
  };

  const dialogs = (
    <>
      {grouping && <ChangeGroupDialog template={grouping} onClose={() => setGrouping(null)} />}
      {moving && <MoveTemplateDialog template={moving} onClose={() => setMoving(null)} />}
      {copying && <CopyTemplateDialog template={copying.template} to={copying.to} onClose={() => setCopying(null)} />}
    </>
  );

  return { actionsFor, dialogs };
}

/** Where a template may be put: everywhere (Manage templates), or one project you may write templates in. */
function useScopeOptions(leaveOut?: string | null | undefined): SelectOption[] {
  const { visibleProjects } = useApp();
  const { access } = useAuth();
  return [
    ...(leaveOut !== null && canWriteTemplateIn(access, null) ? [{ value: 'workspace', label: 'All projects', detail: 'Anyone can use it in any project' }] : []),
    ...visibleProjects
      .filter((p) => p.status !== 'archived' && p.id !== leaveOut && canWriteTemplateIn(access, p.id))
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((p) => ({ value: p.id, label: `Only ${p.name}`, keywords: p.name, group: 'One project' })),
  ];
}

/** Copies a template: a name, and where the copy is used. Its page opens. */
export function CopyTemplateDialog({ template, to, onClose }: { template: TaskTemplateSummary; to: string | null; onClose: () => void }) {
  const router = useRouter();
  const options = useScopeOptions();
  const wanted = to ?? 'workspace';
  const [target, setTarget] = useState(options.some((o) => o.value === wanted) ? wanted : options[0]?.value ?? '');
  const [name, setName] = useState(`Copy of ${template.name}`.slice(0, TEMPLATE_NAME_MAX));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const copy = async () => {
    if (!target || !name.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      const full = await workspaceApi<TaskTemplateView>(`/api/workspace/task-templates/${encodeURIComponent(template.id)}`);
      const made = await workspaceApi<TaskTemplateView>('/api/workspace/task-templates', { method: 'POST', body: copyOfTemplate(full, { name: name.trim(), project_id: target === 'workspace' ? null : target }) });
      invalidateTables([...TEMPLATE_TABLES]);
      toast('success', `Made ${made.name}`);
      onClose();
      router.push(templateHref(made.id));
    } catch (err) {
      setError(errorText(err, 'Could not copy the template'));
      setBusy(false);
    }
  };
  return (
    <Modal isOpen onClose={onClose} title="Copy template" size="sm" primaryAction={{ label: 'Copy template', onClick: () => void copy(), disabled: !target || !name.trim(), busy }}>
      <div className="space-y-4">
        <TextInput label="Name" value={name} onChange={setName} maxLength={TEMPLATE_NAME_MAX} autoFocus />
        <Select label="Used in" visibleLabel="Used in" value={target} onChange={setTarget} options={options} searchable={options.length > 8} />
        {error && <p role="alert" className="text-sm text-red-300">{error}</p>}
      </div>
    </Modal>
  );
}

/**
 * Changes where a template is used: in every project (needs Manage templates)
 * or only in one you may write templates in. The runs it made and their tasks
 * stay where they are.
 */
export function MoveTemplateDialog({ template, onClose }: { template: TaskTemplateSummary; onClose: () => void }) {
  const { projects } = useApp();
  const [target, setTarget] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const options = useScopeOptions(template.project_id);
  // Before moving to one project: which live schedules elsewhere that stops.
  const [stops, setStops] = useState<{ target: string; value: StoppedSchedules | null } | null>(null);
  useEffect(() => {
    if (!target || target === 'workspace') return;
    let cancelled = false;
    workspaceApi<{ stops_schedules: StoppedSchedules | null }>('/api/workspace/task-templates/validate', { method: 'POST', body: { template_id: template.id, template: { project_id: target } } })
      .then((result) => { if (!cancelled) setStops({ target, value: result.stops_schedules }); })
      .catch((err) => { if (!cancelled) setError(errorText(err, 'Could not check what this stops')); });
    return () => { cancelled = true; };
  }, [target, template.id]);
  const checked = target === 'workspace' || stops?.target === target;
  const stopping = checked && target !== 'workspace' ? stops?.value ?? null : null;
  const move = async () => {
    if (!target || busy || !checked) return;
    setBusy(true);
    setError(null);
    const projectId = target === 'workspace' ? null : target;
    try {
      await workspaceApi(`/api/workspace/task-templates/${encodeURIComponent(template.id)}`, { method: 'PATCH', body: { project_id: projectId, expected_version: template.version } });
      invalidateTables([...TEMPLATE_TABLES]);
      toast('success', projectId ? `${template.name} is only used in ${projects.find((p) => p.id === projectId)?.name ?? 'the project'} now` : `${template.name} can be used in all projects`);
      onClose();
    } catch (err) {
      setError(errorText(err, 'Could not move the template'));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal isOpen onClose={onClose} title="Change where used" size="sm" primaryAction={{ label: stopping ? `Change and stop ${stopping.total} ${stopping.total === 1 ? 'schedule' : 'schedules'}` : 'Change', onClick: () => void move(), disabled: !target || !checked, busy }}>
      <div className="space-y-4">
        <p className="text-sm text-zinc-400">
          {template.name} can be used {template.project_id ? `only in ${template.project_name ?? 'one project'}` : 'in all projects'} now. Work already started from it stays where it is.
        </p>
        {options.length ? (
          <Select
            label="Used in"
            visibleLabel="Used in"
            value={target}
            onChange={(value) => { setError(null); setTarget(value); }}
            placeholder="Pick where it is used"
            options={options}
            searchable={options.length > 8}
            error={error ?? undefined}
          />
        ) : (
          <p role="status" className="rounded-lg bg-white/[0.04] px-3 py-2 text-sm text-zinc-300">There is nowhere else you may put it. Using it in all projects needs Manage templates.</p>
        )}
        {stopping && <p role="status" className="rounded-lg bg-amber-500/[0.1] px-3 py-2.5 text-sm text-amber-300">{stoppedSchedulesText(stopping)}</p>}
      </div>
    </Modal>
  );
}

/**
 * One template in a list: its name (opens it), what it is for, where it
 * lives, and a line of what it holds: tasks, key dates, roles, last run.
 * `action` sits before the row menu (a Use button, say).
 */
export function TemplateRow({ template, showScope = true, actions, action, chip }: {
  template: TaskTemplateSummary;
  showScope?: boolean;
  actions: RowAction[];
  action?: ReactNode;
  /** Beside the scope chip (RepeatsChip for a template on a schedule). */
  chip?: ReactNode;
}) {
  const { isDemoMode } = useDemo();
  const { access } = useAuth();
  const intent = useIntent();
  const roles = rolesSummary(template);
  const facts = [
    templateSizeLabel(template),
    keyDatesSummary(template),
    roles ? `Roles: ${roles}` : null,
    canSeeTemplateUse(access) ? lastRunLabel(template) : null,
  ].filter(Boolean) as string[];
  return (
    <li className="flex items-start gap-3 px-4 py-3 sm:items-center lg:px-5">
      <span className="hidden h-8 w-8 flex-shrink-0 items-center justify-center rounded-lg bg-brand-500/15 text-brand-300 sm:flex" aria-hidden="true">
        <LayoutTemplate size={15} />
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          <Link
            href={templateHref(template.id)}
            {...intent(() => void warmRead(taskTemplateRead(template.id, isDemoMode)))}
            className="min-w-0 max-w-full truncate rounded text-left text-sm font-semibold text-white transition-colors hover:text-brand-300 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
          >
            {template.name}
          </Link>
          {showScope && <ScopeChip template={template} />}
          {chip}
        </div>
        {template.description && <p className="mt-0.5 line-clamp-1 text-xs text-zinc-400">{template.description}</p>}
        <p className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-[11px] text-zinc-400">
          {facts.map((fact) => <span key={fact} className="min-w-0 max-w-full truncate">{fact}</span>)}
        </p>
      </div>
      <div className="flex flex-shrink-0 items-center gap-1">
        {action}
        <RowActionsMenu actions={actions} label={`Actions for ${template.name}`} />
      </div>
    </li>
  );
}
