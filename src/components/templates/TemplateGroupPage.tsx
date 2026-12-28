'use client';

import { useRef, useState } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { ChevronDown, Edit, FolderMinus, Folders, LayoutTemplate, Play, Plus, Trash2 } from 'lucide-react';
import { hasPermission } from '@/lib/access-control';
import { useAuth } from '@/lib/auth-context';
import { useDemo } from '@/lib/demo-context';
import { useRead, warmRead } from '@/lib/query-cache';
import { taskTemplateRead, taskTemplatesRead, templateGroupsRead, useIntent } from '@/lib/reads';
import { templateSizeLabel, type TaskTemplateSummary } from '@/lib/task-templates';
import type { TemplateGroup } from '@/lib/template-groups';
import { canSeeDelayReport, canSeeTemplateUse } from '@/lib/template-ui';
import { Header, HeaderBack } from '@/components/layout/Header';
import { SchedulePanel } from '@/components/schedules/SchedulePanel';
import { MENU, MENU_ITEM } from '@/components/tasks/TaskFields';
import { Button } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import { Popover } from '@/components/ui/Popover';
import { RowActionsMenu, type RowAction } from '@/components/ui/RowActionsMenu';
import { SkeletonRows } from '@/components/ui/Skeleton';
import { Tabs, tabId, tabPanelId } from '@/components/ui/Tabs';
import { toast } from '@/components/ui/Toast';
import { DelayReport } from './run/DelayReport';
import { count } from './run/run-words';
import { StartedWork } from './run/StartedWork';
import { useStartedWork } from './run/useStartedWork';
import { AddTemplatesDialog, RenameGroupDialog } from './TemplateGroupDialogs';
import { deleteGroup, putInGroup, sayWhy } from './template-group-actions';
import { TemplateRow, useTemplateRowActions } from './TemplateLibrary';
import { UseTemplatePanel } from './UseTemplatePanel';

type Tab = 'use' | 'delays' | 'templates';
const back = <HeaderBack href="/templates">Templates</HeaderBack>;
const BODY = 'space-y-6 px-4 pb-10 pt-5 lg:px-6';

/** /templates/groups/<id>: templates for one kind of work, everything started from them, and what delays cost it. */
export function TemplateGroupPage({ groupId }: { groupId: string }) {
  const { isDemoMode } = useDemo();
  const groups = useRead(templateGroupsRead(isDemoMode));
  const templates = useRead(taskTemplatesRead(isDemoMode));
  const group = groups.data?.find((entry) => entry.id === groupId);
  if (group && templates.data) return <Loaded group={group} templates={templates.data.filter((template) => template.group?.id === group.id)} />;
  const failed = (groups.failed && !groups.data) || (templates.failed && !templates.data);
  const gone = !!groups.data && !group;
  return (
    <div className="min-h-screen animate-fadeIn">
      <Header back={back} title={failed || gone ? 'Group unavailable' : <span className="inline-block h-7 w-56 max-w-full rounded bg-white/[0.06] align-middle motion-safe:animate-pulse"><span className="sr-only">Loading</span></span>} subtitle="Templates for the same kind of work." />
      <div className={BODY}>
        {gone ? <EmptyState framed icon={<Folders />} title="This group is not here" description="It may have been deleted, or its templates are in projects you cannot open." action={<Button href="/templates" variant="secondary">All templates</Button>} />
          : failed ? <EmptyState framed variant="error" title="Could not open this group" onRetry={() => { groups.reload(); templates.reload(); }} />
            : <div className="glass-card rounded-xl"><SkeletonRows label="Loading group" /></div>}
      </div>
    </div>
  );
}

function Loaded({ group, templates }: { group: TemplateGroup; templates: TaskTemplateSummary[] }) {
  const router = useRouter();
  const pathname = usePathname();
  const asked = useSearchParams().get('tab');
  const { access } = useAuth();
  const { isDemoMode } = useDemo();
  const canRun = hasPermission(access, 'tasks.create');
  const canManage = isDemoMode || hasPermission(access, 'templates.manage');
  const seesUse = canSeeTemplateUse(access);
  const [dialog, setDialog] = useState<'rename' | 'add' | null>(null);
  const [using, setUsing] = useState<string | null>(null);
  const [scheduling, setScheduling] = useState<string | null>(null);
  const { actionsFor, dialogs } = useTemplateRowActions({ onSchedule: (template) => setScheduling(template.id) });
  const scope = { group_id: group.id };
  const inUse = useStartedWork(seesUse ? scope : null, 'in_progress').data?.counts.in_progress ?? group.in_use;

  const tabs = [
    ...(seesUse ? [{ key: 'use' as const, label: 'In use', count: inUse }] : []),
    ...(canSeeDelayReport(access) ? [{ key: 'delays' as const, label: 'Delays' }] : []),
    { key: 'templates' as const, label: 'Templates', count: templates.length },
  ];
  const tab: Tab = tabs.find((item) => item.key === asked)?.key ?? (templates.length ? tabs[0].key : 'templates');
  const setTab = (key: Tab) => window.history.pushState(null, '', `${pathname}?tab=${key}`);
  const menu: RowAction[] = canManage ? [
    { label: 'Add templates', icon: <Plus size={14} />, onClick: () => setDialog('add') },
    { label: 'Rename', icon: <Edit size={14} />, onClick: () => setDialog('rename') },
    { label: 'Delete group', description: 'Its templates stay', icon: <Trash2 size={14} />, variant: 'danger', divider: true, onClick: () => void deleteGroup(group, isDemoMode).then((done) => { if (done) router.push('/templates'); }) },
  ] : [];
  const takeOut = (template: TaskTemplateSummary): RowAction => ({
    label: 'Take out of this group', icon: <FolderMinus size={14} />,
    onClick: () => void putInGroup([template.id], null, isDemoMode).then(({ failed, error }) => {
      if (failed) toast('error', sayWhy(error, 'Could not take it out'));
      else toast('success', `Took ${template.name} out of ${group.name}`, { action: { label: 'Undo', onClick: () => void putInGroup([template.id], group.id, isDemoMode).then((again) => { if (again.failed) toast('error', sayWhy(again.error, 'Could not put it back')); }) } });
    }),
  });

  return (
    <div className="min-h-screen animate-fadeIn">
      <Header back={back} title={group.name} wrapTitle subtitle={count(templates.length, 'template')}
        titleAction={(menu.length > 0 || (canRun && templates.length > 0)) && (
          <div className="flex items-center gap-2">
            {menu.length > 0 && <RowActionsMenu actions={menu} label="Group actions" triggerClassName="liquid-glass !p-0 w-9 h-9 flex items-center justify-center !text-zinc-300" />}
            {canRun && templates.length > 0 && <UseFromGroup templates={templates} onPick={setUsing} />}
          </div>
        )}
      />
      {tabs.length > 1 && <div className="px-4 pt-3 lg:px-6"><Tabs label="Group" tabs={tabs} active={tab} onChange={setTab} idPrefix="group" /></div>}
      <div className={BODY} {...(tabs.length > 1 ? { role: 'tabpanel', id: tabPanelId('group', tab), 'aria-labelledby': tabId('group', tab) } : {})}>
        {tab === 'use' && <StartedWork scope={scope} showTemplate />}
        {tab === 'delays' && <DelayReport scope={scope} />}
        {tab === 'templates' && (templates.length ? (
          <ul className="glass-card divide-y divide-white/[0.06] overflow-hidden rounded-xl" aria-label="Templates">
            {templates.map((template) => (
              <TemplateRow key={template.id} template={template} actions={[...actionsFor(template), ...(canManage ? [takeOut(template)] : [])].sort((a, b) => Number(a.variant === 'danger') - Number(b.variant === 'danger'))}
                action={canRun && <Button variant="secondary" aria-label={`Use ${template.name}`} onClick={() => setUsing(template.id)}>Use</Button>} />
            ))}
          </ul>
        ) : <EmptyState framed icon={<LayoutTemplate />} title="No templates in it yet" description="Put templates for the same kind of work together, to see all of it in one place." action={canManage && <Button icon={<Plus size={15} aria-hidden="true" />} onClick={() => setDialog('add')}>Add templates</Button>} />)}
      </div>
      {dialogs}
      {dialog === 'rename' && <RenameGroupDialog group={group} onClose={() => setDialog(null)} />}
      {dialog === 'add' && <AddTemplatesDialog group={group} onClose={() => setDialog(null)} />}
      {using && <UseTemplatePanel templateId={using} onClose={() => setUsing(null)} />}
      {scheduling && <SchedulePanel templateId={scheduling} onClose={() => setScheduling(null)} />}
    </div>
  );
}

/** Starts one of its templates: straight away when there is only one. */
function UseFromGroup({ templates, onPick }: { templates: TaskTemplateSummary[]; onPick: (id: string) => void }) {
  const { isDemoMode } = useDemo();
  const anchor = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const intent = useIntent();
  const one = templates.length === 1;
  return (
    <div ref={anchor} className="inline-flex">
      <Button icon={<Play size={15} aria-hidden="true" />} aria-label={one ? `Use ${templates[0].name}` : 'Use a template'} onClick={() => (one ? onPick(templates[0].id) : setOpen((was) => !was))}
        aria-expanded={one ? undefined : open} aria-haspopup={one ? undefined : 'menu'}>
        Use{!one && <ChevronDown size={14} className="ml-1 inline" aria-hidden="true" />}
      </Button>
      <Popover anchorRef={anchor} open={open} onClose={() => setOpen(false)} align="end" width={300} className={MENU} role="menu">
        {templates.map((template) => (
          <button key={template.id} type="button" role="menuitem" onClick={() => { setOpen(false); onPick(template.id); }} {...intent(() => void warmRead(taskTemplateRead(template.id, isDemoMode)))} className={`${MENU_ITEM} text-zinc-200`}>
            <LayoutTemplate size={15} className="flex-shrink-0 text-brand-300" aria-hidden="true" />
            <span className="min-w-0"><span className="block truncate">{template.name}</span><span className="block truncate text-xs text-zinc-400">{templateSizeLabel(template)}</span></span>
          </button>
        ))}
      </Popover>
    </div>
  );
}
