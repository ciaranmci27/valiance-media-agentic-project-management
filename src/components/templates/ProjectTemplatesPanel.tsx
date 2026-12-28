'use client';

import { useState } from 'react';
import { LayoutTemplate, Search } from 'lucide-react';
import { useApp } from '@/lib/store';
import { useAuth } from '@/lib/auth-context';
import { useDemo } from '@/lib/demo-context';
import { hasPermission } from '@/lib/access-control';
import { useRead } from '@/lib/query-cache';
import { taskTemplatesRead } from '@/lib/reads';
import { canWriteTemplateIn } from '@/lib/template-ui';
import type { TaskTemplateSummary } from '@/lib/task-templates';
import { Button } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import { PanelHeader } from '@/components/ui/PanelHeader';
import { SkeletonRows } from '@/components/ui/Skeleton';
import { TextInput } from '@/components/ui/inputs/TextInput';
import { SchedulePanel } from '@/components/schedules/SchedulePanel';
import { TaskPanelShell } from '@/components/tasks/TaskPanelShell';
import { NewTemplateMenu } from './NewTemplateMenu';
import { TemplateRow, useTemplateRowActions } from './TemplateLibrary';
import { UseTemplatePanel } from './UseTemplatePanel';

type View = { kind: 'list' } | { kind: 'use'; id: string } | { kind: 'schedule'; id: string };

/**
 * The templates usable in a project, in the side panel (the Tasks toolbar's
 * Templates): its own first, then the ones for all projects, each with Use.
 * Using or scheduling one takes the panel over; closing that comes back to
 * the list. A template's name opens its page.
 */
export function ProjectTemplatesPanel({ projectId, onClose }: { projectId: string; onClose: () => void }) {
  const { getProject } = useApp();
  const { access } = useAuth();
  const { isDemoMode } = useDemo();
  const project = getProject(projectId);
  const [view, setView] = useState<View>({ kind: 'list' });
  const [query, setQuery] = useState('');
  const list = useRead(taskTemplatesRead(isDemoMode, projectId));
  const all = list.data ?? [];
  const canWrite = isDemoMode || canWriteTemplateIn(access, projectId);
  const canRun = hasPermission(access, 'tasks.create');
  const { actionsFor, dialogs } = useTemplateRowActions({ projectId, onSchedule: (t) => setView({ kind: 'schedule', id: t.id }) });

  if (view.kind === 'schedule') return <SchedulePanel templateId={view.id} onClose={() => setView({ kind: 'list' })} />;
  if (view.kind === 'use') return <UseTemplatePanel templateId={view.id} projectId={projectId} onClose={() => setView({ kind: 'list' })} onDone={onClose} />;

  const needle = query.trim().toLowerCase();
  const rows = needle ? all.filter((t) => `${t.name} ${t.description}`.toLowerCase().includes(needle)) : all;
  const group = (id: string, label: string, templates: TaskTemplateSummary[]) => templates.length > 0 && (
    <section aria-labelledby={id}>
      <h3 id={id} className="mb-2 text-sm font-semibold text-white">{label}</h3>
      <ul className="divide-y divide-white/[0.06] rounded-lg border border-white/[0.06]">
        {templates.map((template) => (
          <TemplateRow key={template.id} template={template} showScope={false} actions={actionsFor(template)}
            action={canRun && <Button variant="secondary" aria-label={`Use ${template.name}`} onClick={() => setView({ kind: 'use', id: template.id })}>Use</Button>} />
        ))}
      </ul>
    </section>
  );

  return (
    <TaskPanelShell
      labelledBy="project-templates-title"
      onClose={onClose}
      header={<PanelHeader id="project-templates-title" title="Templates" detail={project?.name} onClose={onClose} />}
      footer={canWrite ? (
        <div className="flex items-center justify-end border-t border-white/[0.06] px-5 py-3"><NewTemplateMenu projectId={projectId} /></div>
      ) : undefined}
      after={dialogs}
    >
      <div className="space-y-6 px-5 pb-6 pt-2">
        {list.failed && !list.data ? (
          <EmptyState compact variant="error" title="Could not load the templates" onRetry={list.reload} />
        ) : !list.data ? (
          <SkeletonRows label="Loading templates" action />
        ) : all.length === 0 ? (
          <EmptyState compact icon={<LayoutTemplate />} title="No templates yet"
            description={canWrite ? 'Set up work you do again and again once, then start it from here.' : 'Whoever manages this project can set them up.'} />
        ) : (
          <>
            {all.length > 6 && <TextInput type="search" value={query} onChange={setQuery} placeholder="Search" leftIcon={Search} aria-label="Search templates" clearable />}
            {rows.length === 0 && <EmptyState compact variant="filtered" title="No templates match" onClearFilters={() => setQuery('')} />}
            {group('project-templates-own', 'Only this project', rows.filter((t) => t.project_id === projectId))}
            {group('project-templates-all', 'All projects', rows.filter((t) => !t.project_id))}
          </>
        )}
      </div>
    </TaskPanelShell>
  );
}
