'use client';

import { useState } from 'react';
import Link from 'next/link';
import { LayoutTemplate, Plus } from 'lucide-react';
import { useApp } from '@/lib/store';
import { useAuth } from '@/lib/auth-context';
import { useDemo } from '@/lib/demo-context';
import { hasPermission } from '@/lib/access-control';
import { useRead } from '@/lib/query-cache';
import { taskTemplatesRead } from '@/lib/reads';
import { canWriteTemplateIn } from '@/lib/template-ui';
import { Button } from '@/components/ui/Button';
import { TaskPanelShell } from '@/components/tasks/TaskPanelShell';
import { EmptyState } from '@/components/ui/EmptyState';
import { SkeletonRows } from '@/components/ui/Skeleton';
import { PanelHeader } from '@/components/ui/PanelHeader';
import { TemplatePanel } from './TemplatePanel';
import { UseTemplatePanel } from './UseTemplatePanel';
import { TemplateRow, useTemplateRowActions } from './TemplateLibrary';
import { SchedulePanel } from '@/components/schedules/SchedulePanel';

type View = { kind: 'list' } | { kind: 'edit'; id: string | null } | { kind: 'use'; id: string } | { kind: 'schedule'; id: string };

/**
 * A project's own templates, in the side panel (from "Manage templates" at
 * the foot of its template picker): each with Use, Edit, Duplicate, Move and
 * Trash, and New template for whoever may write templates here. Editing or
 * using one takes the panel over; closing it comes back to the list.
 * Company-wide templates are kept in Settings > Templates.
 */
export function ProjectTemplatesPanel({ projectId, onClose }: { projectId: string; onClose: () => void }) {
  const { getProject } = useApp();
  const { access } = useAuth();
  const { isDemoMode } = useDemo();
  const project = getProject(projectId);
  const [view, setView] = useState<View>({ kind: 'list' });
  const list = useRead(taskTemplatesRead(isDemoMode, projectId));
  const rows = (list.data ?? []).filter((t) => t.project_id === projectId);
  const companyCount = (list.data ?? []).filter((t) => !t.project_id).length;
  // The demo opens the editor to try, with saving off.
  const canWrite = isDemoMode || canWriteTemplateIn(access, projectId);
  const canRun = hasPermission(access, 'tasks.create');
  const { actionsFor, dialogs } = useTemplateRowActions({
    onEdit: (t) => setView({ kind: 'edit', id: t.id }),
    onUse: (t) => setView({ kind: 'use', id: t.id }),
    onSchedule: (t) => setView({ kind: 'schedule', id: t.id }),
  });

  if (view.kind === 'edit') {
    return (
      <TemplatePanel
        templateId={view.id}
        projectId={projectId}
        onClose={() => setView({ kind: 'list' })}
        onUse={canRun ? (id) => setView({ kind: 'use', id }) : undefined}
        onSchedule={canRun ? (id) => setView({ kind: 'schedule', id }) : undefined}
      />
    );
  }
  if (view.kind === 'schedule') {
    return <SchedulePanel templateId={view.id} onClose={() => setView({ kind: 'list' })} />;
  }
  if (view.kind === 'use') {
    return <UseTemplatePanel templateId={view.id} projectId={projectId} onClose={() => setView({ kind: 'list' })} onDone={() => onClose()} />;
  }

  return (
    <TaskPanelShell
      labelledBy="project-templates-title"
      onClose={onClose}
      header={<PanelHeader id="project-templates-title" title="This project's templates" detail={project?.name} onClose={onClose} />}
      footer={canWrite ? (
        <div className="flex items-center justify-end gap-3 border-t border-white/[0.06] px-5 py-3">
          {list.data && <p className="mr-auto truncate text-xs text-zinc-400">{rows.length} {rows.length === 1 ? 'template' : 'templates'}</p>}
          <Button size="sm" icon={<Plus size={14} aria-hidden="true" />} onClick={() => setView({ kind: 'edit', id: null })}>New template</Button>
        </div>
      ) : undefined}
      after={dialogs}
    >
      <div className="space-y-4 px-5 pb-6">
        <p className="text-sm text-zinc-400">Playbooks that show only here and always create in this project. Use one from the Tasks toolbar.</p>
        {list.failed && !list.data ? (
          <EmptyState compact variant="error" title="Could not load the templates" onRetry={list.reload} />
        ) : !list.data ? (
          <SkeletonRows label="Loading templates" action />
        ) : rows.length === 0 ? (
          <EmptyState compact icon={<LayoutTemplate />} title="No templates for this project yet"
            description={canWrite ? 'Set up work this project repeats once, then reuse it from the Tasks toolbar.' : 'Whoever manages this project can set them up.'} />
        ) : (
          <ul className="divide-y divide-white/[0.06] rounded-lg border border-white/[0.06]">
            {rows.map((template) => (
              <TemplateRow key={template.id} template={template} showScope={false} onOpen={() => setView({ kind: 'edit', id: template.id })} actions={actionsFor(template)} />
            ))}
          </ul>
        )}
        {companyCount > 0 && (
          <p className="text-xs text-zinc-400">
            {companyCount} company-wide {companyCount === 1 ? 'template works' : 'templates work'} here too, kept in{' '}
            <Link href={`/settings/templates?project=${encodeURIComponent(projectId)}`} className="text-brand-300 underline-offset-2 hover:text-brand-200 hover:underline">Settings, Templates</Link>.
          </p>
        )}
      </div>
    </TaskPanelShell>
  );
}
