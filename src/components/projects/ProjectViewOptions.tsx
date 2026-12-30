'use client';

import { useId, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { PREFERENCES_HREF } from '@/components/settings/settings-groups';
import { BookMarked, CalendarDays, ChartNoAxesGantt, ChevronDown, Columns3, Copy, List, Plus, Trash2 } from 'lucide-react';
import { TaskPanelShell } from '@/components/tasks/TaskPanelShell';
import { Button } from '@/components/ui/Button';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { EmptyState } from '@/components/ui/EmptyState';
import { PanelHeader } from '@/components/ui/PanelHeader';
import { RowActionsMenu, type RowAction } from '@/components/ui/RowActionsMenu';
import { SaveBar } from '@/components/ui/SaveBar';
import { ShowMore } from '@/components/ui/ShowMore';
import { SubNav } from '@/components/ui/Tabs';
import { TextInput } from '@/components/ui/inputs/TextInput';
import { useDiscardGuard } from '@/components/ui/useDiscardGuard';
import { toast } from '@/components/ui/Toast';
import { hasPermission } from '@/lib/access-control';
import { clientUuid } from '@/lib/client-uuid';
import { useAuth } from '@/lib/auth-context';
import { scopeOfFilter } from '@/lib/board-default';
import { resolveExperience, savedViewSchema, type SavedView, type ViewSettings } from '@/lib/project-experience';
import { PROJECT_SECTION_LABEL } from '@/lib/project-sections';
import { useApp } from '@/lib/store';
import type { ViewMode } from '@/lib/types';
import { Bone, Skeleton } from './TabLayout';
import { useProjectExperience } from './useProjectExperience';

type Audience = 'personal' | 'project';
type Group = 'status' | 'section';
interface Props {
  projectId: string;
  layout: ViewMode;
  group: Group;
  completed?: { count: number; visible: boolean; toggle: () => void };
  onGroup: (group: Group) => void;
  onLayout: (layout: ViewMode) => void;
  onOpenView?: (id: string | null) => void;
  onAddSection: () => void;
}

const layouts = {
  board: { label: 'Board', icon: Columns3 },
  list: { label: 'List', icon: List },
  calendar: { label: 'Calendar', icon: CalendarDays },
  timeline: { label: 'Timeline', icon: ChartNoAxesGantt },
} as const;

export function ProjectViewOptions(props: Props) {
  const { access } = useAuth();
  const [open, setOpen] = useState(false);
  const { layout, onOpenView } = props;
  const { label, icon: Icon } = layouts[layout];
  // A section board shares the layout picker, but has no project-wide actions.
  const grouped = layout === 'list' && onOpenView;
  const title = grouped ? `List by ${props.group}` : label;
  const actions: RowAction[] = (Object.keys(layouts) as ViewMode[]).map(key => {
    const option = layouts[key];
    return { label: option.label, icon: <option.icon size={14} />, checked: key === layout, onClick: () => props.onLayout(key) };
  });
  if (grouped) {
    actions.push(
      { label: `By ${PROJECT_SECTION_LABEL.lower}`, checked: props.group === 'section', divider: true, onClick: () => props.onGroup('section') },
      { label: 'By status', checked: props.group === 'status', onClick: () => props.onGroup('status') },
    );
    if (props.completed) {
      actions.push({
        label: `Show completed (${props.completed.count})`,
        checked: props.completed.visible,
        onClick: props.completed.toggle,
      });
    }
  }
  if (onOpenView) {
    actions.push(
      { label: 'Saved views and defaults', icon: <BookMarked size={14} />, divider: true, onClick: () => setOpen(true) },
    );
    if (hasPermission(access, 'initiatives.manage')) actions.push({ label: `New ${PROJECT_SECTION_LABEL.lower}`, icon: <Plus size={14} />, divider: true, onClick: props.onAddSection });
  }
  return (
    <div data-task-view="" className="flex">
      <RowActionsMenu label={title} actions={actions} align="start"
        triggerClassName="liquid-glass h-9 !px-3 max-sm:w-9 max-sm:!px-0 justify-center inline-flex items-center gap-2 text-sm font-medium !text-zinc-200 whitespace-nowrap"
        icon={<><Icon size={16} aria-hidden="true" /><span className="max-sm:hidden">{title}</span><ChevronDown size={14} className="max-sm:hidden" aria-hidden="true" /></>} />
      {open && onOpenView && <ViewsPanel key={props.projectId} {...props} onOpenView={onOpenView} close={() => setOpen(false)} />}
    </div>
  );
}

function ViewsPanel({ projectId, layout, group, onOpenView, close }: Pick<Props, 'projectId' | 'layout' | 'group'> & {
  onOpenView: NonNullable<Props['onOpenView']>;
  close: () => void;
}) {
  const { access, teamMemberId } = useAuth();
  const { filters, getProject } = useApp();
  const project = getProject(projectId);
  const { data, save, saving, failed, reload } = useProjectExperience(projectId);
  const active = useSearchParams().get('saved');
  const titleId = useId();
  const formId = useId();
  const [name, setName] = useState('');
  const [shared, setShared] = useState(false);
  const [removing, setRemoving] = useState<{ audience: Audience; view: SavedView; revision: number } | null>(null);
  const [shown, setShown] = useState(10);
  const canManage = hasPermission(access, 'projects.manage');
  const audience = canManage && shared ? 'project' : 'personal';
  const dirty = !!name || shared;
  const { requestClose, dialog } = useDiscardGuard(dirty, close);
  const dismiss = () => { if (!saving) requestClose(); };
  const scope = scopeOfFilter(filters.assigneeIds, teamMemberId);
  const pins = data && project && resolveExperience(data, project.created_at).pins;
  const start = { layout, group, scope: scope ?? 'everyone' } as const;
  const lists = (['personal', 'project'] as const).flatMap(key =>
    (data?.[key].settings.views ?? []).map(view => ({ view, key })));
  const existing = data?.[audience].settings.views ?? [];
  const invalid = existing.length >= 30 ? 'This list has 30 views. Delete one to make room.'
    : name && !name.trim() ? 'Enter a name.'
    : existing.some(v => v.name.toLowerCase() === name.trim().toLowerCase()) ? 'This name is already in use.' : undefined;
  const discard = () => { setName(''); setShared(false); };

  async function write(key: Audience, settings: ViewSettings) {
    if (!data?.ready || saving || (key === 'project' && !canManage)) return false;
    return save({ scope: key, projectId, revision: data[key].revision, settings });
  }

  async function setStart(key: Audience, reset: boolean) {
    if (!data || (!reset && !scope)) return;
    const settings = { ...data[key].settings };
    if (reset) delete settings.start;
    else settings.start = { ...settings.start, ...start, landing: 'tasks' };
    if (await write(key, settings)) toast('success', reset ? 'Starting view reset' : 'Starting view saved');
  }

  async function addView() {
    if (!data || saving || !name.trim() || invalid) return;
    // Mine follows the viewer. A specific selection keeps its exact member IDs.
    const result = savedViewSchema.safeParse({
      id: clientUuid(), name, start,
      filters: {
        status: filters.status, priority: filters.priority, tags: filters.tags,
        assigneeIds: scope === 'mine' ? [] : filters.assigneeIds,
        initiativeIds: filters.initiativeIds, unread: filters.unread,
      },
    });
    if (!result.success) return toast('error', 'These filters cannot be saved. Narrow the selection and try again.');
    if (await write(audience, { ...data[audience].settings, views: [...existing, result.data] })) {
      discard();
      toast('success', 'View saved');
    }
  }

  async function removeView() {
    if (!removing || !data) return;
    const { audience: key, view, revision } = removing;
    setRemoving(null);
    if (data[key].revision !== revision) return toast('error', 'The list changed. Check the view and try again.');
    const settings = data[key].settings;
    if (await write(key, { ...settings, views: settings.views?.filter(v => v.id !== view.id) })) {
      if (active === view.id) onOpenView(null);
      toast('success', 'View deleted');
    }
  }

  async function copy(view: SavedView) {
    const link = new URL(`/projects/${projectId}?tab=tasks&saved=${view.id}`, window.location.origin);
    try {
      await navigator.clipboard.writeText(link.href);
      toast('success', 'View link copied');
    } catch {
      toast('error', 'Could not copy the link. Open the view and copy its address.');
    }
  }

  return (
    <TaskPanelShell
      labelledBy={titleId}
      header={<PanelHeader id={titleId} title="Saved views and defaults" detail={project?.name} onClose={dismiss} />}
      onClose={dismiss}
      footer={<SaveBar dirty={dirty} saving={dirty && saving} placement="panel" form={formId} disabled={!data?.ready || !!invalid || !name.trim()} onDiscard={discard} saveLabel={audience === 'project' ? 'Share view' : 'Create view'} />}
      after={<>{dialog}<ConfirmDialog isOpen={!!removing} title="Delete saved view?" confirmLabel="Delete view"
        message={`Delete “${removing?.view.name}”${removing?.audience === 'project' ? ' for everyone on this project' : ''}? Its link will stop working. Tasks stay unchanged.`}
        onClose={() => setRemoving(null)} onConfirm={() => void removeView()} /></>}
    >
      <div className="space-y-6 p-5">
        {failed ? <EmptyState variant="error" title="Could not load views" onRetry={reload} />
          : !data ? <Skeleton label="Loading views" className="space-y-3"><Bone className="h-4 w-36" /><Bone className="h-9 w-full" /></Skeleton>
          : !data.ready ? <EmptyState title="Views are unavailable" description="Saving views requires the pending database update." />
          : <>
            <section>
              <h3 className="text-sm font-semibold text-white">Saved views</h3>
              {lists.length === 0 ? <EmptyState compact title="No saved views" description="Save the current view below to keep it." /> : (
                <ul className="divide-y divide-white/[0.06]">
                  {lists.slice(0, shown).map(({ view, key }) => (
                    <li key={view.id} className="flex items-center gap-3 py-3">
                      <button type="button" disabled={saving || dirty} className="min-w-0 flex-1 text-left disabled:opacity-50 rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
                        onClick={() => { close(); onOpenView(view.id); }}>
                        <span className="block wrap-anywhere text-sm text-white">{view.name}</span>
                        <span className="text-xs text-zinc-400">{key === 'personal' ? 'Private' : 'Shared'} · {view.start.layout}{active === view.id ? ' · Open' : ''}</span>
                      </button>
                      <RowActionsMenu label={`Actions for ${view.name}`} actions={[
                        { label: 'Copy link', icon: <Copy size={14} />, onClick: () => void copy(view) },
                        ...(key === 'personal' || canManage ? [{
                          label: 'Delete view', variant: 'danger' as const, disabled: saving, icon: <Trash2 size={14} />,
                          onClick: () => setRemoving({ audience: key, view, revision: data[key].revision }),
                        }] : []),
                      ]} />
                    </li>
                  ))}
                </ul>
              )}
              {lists.length > shown && <ShowMore shown={shown} total={lists.length} step={10} onMore={() => setShown(n => n + 10)} />}
            </section>
            <form id={formId} className="space-y-3" onSubmit={event => { event.preventDefault(); void addView(); }}>
              <TextInput label="Save current view" placeholder="View name" value={name} onChange={setName} maxLength={60}
                disabled={saving} error={invalid} description="Includes layout, list grouping, people and filters. Search text stays out. The Me filter follows each viewer." />
              {canManage && <SubNav<Audience> label="Who can open the view" active={audience} items={[{ key: 'personal', label: 'Only me' }, { key: 'project', label: 'Project members' }]}
                onChange={key => { if (!saving) setShared(key === 'project'); }} />}
            </form>
            <section className="space-y-3">
              <h3 className="text-sm font-semibold text-white">Starting view</h3>
              <p className="text-sm text-zinc-400">
                {pins ? 'This project opens the way you last left it.' : 'Your workspace sets how projects open for everyone.'}
                {pins && <> Your usual view for every project is in <Link href={PREFERENCES_HREF} className="rounded font-medium text-brand-300 hover:text-brand-200 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500">Preferences</Link>.</>}
              </p>
              {pins && data.personal.settings.start && (
                <Button variant="secondary" size="sm" disabled={saving} onClick={() => void setStart('personal', true)}>Forget my changes here</Button>
              )}
              {canManage && <>
                <p className="text-sm text-zinc-400">
                  For everyone without a choice of their own, open Tasks as {layout === 'list' ? `a list by ${group}` : `a ${layout}`} with {scope === 'mine' ? 'their own tasks' : 'all visible tasks'}.
                  {!scope && ' Select Me in the assignee filter or clear it first.'}
                </p>
                <div className="flex flex-wrap items-center gap-2">
                  <Button variant="secondary" size="sm" disabled={saving || !scope} onClick={() => void setStart('project', false)}>Set project default</Button>
                  {data.project.settings.start && <Button variant="ghost" size="sm" disabled={saving} onClick={() => void setStart('project', true)}>Reset project default</Button>}
                </div>
              </>}
            </section>
          </>}
      </div>
    </TaskPanelShell>
  );
}
