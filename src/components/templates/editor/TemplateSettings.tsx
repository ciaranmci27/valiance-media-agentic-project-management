'use client';

import { useState } from 'react';
import { History, RotateCcw, SlidersHorizontal, StickyNote } from 'lucide-react';
import { useApp } from '@/lib/store';
import { useAuth } from '@/lib/auth-context';
import { invalidateTables, setReadData, useRead } from '@/lib/query-cache';
import { taskTemplateRead, templateVersionsRead, TEMPLATE_TABLES } from '@/lib/reads';
import { workspaceApi } from '@/lib/agent-workspace';
import { appLocale } from '@/lib/region';
import { TEMPLATE_DESCRIPTION_MAX, TEMPLATE_GUIDANCE_MAX, TEMPLATE_NAME_MAX, type TaskTemplateView, type TemplateVersionSummary } from '@/lib/task-templates';
import type { DayOff } from '@/lib/template-dates';
import { canWriteTemplateIn, DAY_OFF_LABEL } from '@/lib/template-ui';
import { Button } from '@/components/ui/Button';
import { Card, CardRow } from '@/components/ui/Card';
import { EmptyState } from '@/components/ui/EmptyState';
import { Pill } from '@/components/ui/Pill';
import { ShowMore } from '@/components/ui/ShowMore';
import { SkeletonRows } from '@/components/ui/Skeleton';
import { toast } from '@/components/ui/Toast';
import { Select, type SelectOption } from '@/components/ui/inputs/Select';
import { TextInput } from '@/components/ui/inputs/TextInput';
import { Textarea } from '@/components/ui/inputs/Textarea';
import type { TemplateEditorState } from './useTemplateEditor';

/** Its name, what it is for and where it can be used. */
export function BasicsCard({ editor }: { editor: TemplateEditorState }) {
  const { draft, set, moveTo, errorAt, editable, isDemoMode, template } = editor;
  const { visibleProjects: projects } = useApp();
  const { access } = useAuth();
  const scopes: SelectOption[] = [
    ...(canWriteTemplateIn(access, null) || isDemoMode || !draft.projectId ? [{ value: '', label: 'All projects', detail: 'Anyone can use it in any project' }] : []),
    ...projects
      .filter((p) => (p.status !== 'archived' && (isDemoMode || canWriteTemplateIn(access, p.id))) || p.id === draft.projectId)
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((p) => ({ value: p.id, label: `Only ${p.name}`, keywords: p.name, group: 'One project' })),
  ];
  return (
    <Card fill id="template-basics" title="About" icon={<SlidersHorizontal />}>
      <div className="space-y-4">
        <TextInput label="Name" required value={draft.name} onChange={(name) => set({ name })} placeholder="Product launch" maxLength={TEMPLATE_NAME_MAX} error={errorAt('name')} autoFocus={!template} disabled={!editable} />
        <Textarea label="When to use it" value={draft.description} onChange={(description) => set({ description })} rows={2} autoResize maxLength={TEMPLATE_DESCRIPTION_MAX} placeholder="What this is for, so people pick the right one" error={errorAt('description')} disabled={!editable} />
        <Select label="Used in" visibleLabel="Used in" value={draft.projectId ?? ''} onChange={(value) => void moveTo(value || null)} options={scopes} searchable={scopes.length > 8} error={errorAt('project_id')} disabled={!editable} />
      </div>
    </Card>
  );
}

/** The note for whoever starts it, and what happens to a date on a day off. */
export function NotesCard({ editor }: { editor: TemplateEditorState }) {
  const { draft, set, errorAt, editable } = editor;
  const project = useApp().projects.find((p) => p.id === draft.projectId);
  return (
    <Card fill id="template-notes" title="When it is used" icon={<StickyNote />}>
      <div className="space-y-4">
        <Textarea label="Note for whoever starts it" value={draft.guidance} onChange={(guidance) => set({ guidance })} rows={3} autoResize maxLength={TEMPLATE_GUIDANCE_MAX} placeholder="Set the launch date from the release plan"
          description="People read it before they start. Agents read it before they propose one." error={errorAt('guidance')} disabled={!editable} />
        <Select label="When a date lands on a day off" visibleLabel="When a date lands on a day off" value={draft.dayOff ?? ''} onChange={(value) => set({ dayOff: (value || null) as DayOff | null })} disabled={!editable} error={errorAt('day_off')}
          options={[{ value: '', label: 'As the project does', detail: 'Set with its working days' }, ...(['next', 'previous', 'keep'] as const).map((value) => ({ value, label: DAY_OFF_LABEL[value] }))]}
          description={`Days off are the weekends and holidays of ${project ? project.name : 'the project it is used in'}. Dates people type stay as typed.`} />
      </div>
    </Card>
  );
}

const PAGE = 10;

/** Every version it was saved as, by when. Restoring one saves it again as the newest, so nothing is lost. */
export function VersionsCard({ editor, template }: { editor: TemplateEditorState; template: TaskTemplateView }) {
  const { isDemoMode, editable, dirty } = editor;
  const list = useRead(templateVersionsRead(template, isDemoMode));
  const [limit, setLimit] = useState(PAGE);
  const [busy, setBusy] = useState<number | null>(null);
  const when = new Intl.DateTimeFormat(appLocale(), { dateStyle: 'medium', timeStyle: 'short' });
  const restore = async (row: TemplateVersionSummary) => {
    setBusy(row.version);
    try {
      const { notes, ...restored } = await workspaceApi<TaskTemplateView & { notes: string[] }>(`/api/workspace/task-templates/${template.id}/versions/${row.version}/restore`, { method: 'POST', body: { expected_version: template.version } });
      editor.replace(restored);
      setReadData(taskTemplateRead(template.id), () => restored);
      invalidateTables([...TEMPLATE_TABLES]);
      toast('success', `The version from ${when.format(new Date(row.saved_at))} is back`);
      for (const note of notes ?? []) toast('warning', note);
    } catch (error) {
      toast('error', error instanceof Error ? error.message : 'Could not restore this version');
    } finally {
      setBusy(null);
    }
  };
  const rows = list.data ?? [];
  return (
    <Card id="template-versions" title="Versions" icon={<History />} description="Work already started keeps the version it started with." bodyClassName="pb-2">
      {list.failed && !list.data ? <EmptyState compact variant="error" title="Could not load the versions" onRetry={list.reload} />
        : !list.data ? <div className="px-4 lg:px-5"><SkeletonRows label="Loading versions" /></div>
        : (
          <ul className="divide-y divide-white/[0.06]">
            {rows.slice(0, limit).map((row) => (
              <li key={row.version} className="flex min-h-14 items-center justify-between gap-3 px-4 py-2.5 lg:px-5">
                <div className="min-w-0">
                  <p className="flex flex-wrap items-center gap-2 text-sm font-medium text-zinc-100">{when.format(new Date(row.saved_at))}{row.current && <Pill tone="info">Current</Pill>}</p>
                  <p className="mt-0.5 break-words text-xs text-zinc-400">{[!row.current && row.name !== template.name ? row.name : null, row.saved_by_name ?? 'Someone', `${row.item_count} ${row.item_count === 1 ? 'step' : 'steps'}`].filter(Boolean).join(' · ')}</p>
                </div>
                {editable && !isDemoMode && !row.current && (
                  <Button variant="secondary" icon={<RotateCcw size={13} aria-hidden="true" />} disabled={dirty || busy !== null} aria-label={`Restore the version from ${when.format(new Date(row.saved_at))}`} onClick={() => void restore(row)}>{busy === row.version ? 'Restoring' : 'Restore'}</Button>
                )}
              </li>
            ))}
          </ul>
        )}
      <div className="px-4 lg:px-5"><ShowMore shown={Math.min(limit, rows.length)} total={rows.length} step={PAGE} noun="versions" onMore={() => setLimit((n) => n + PAGE)} /></div>
    </Card>
  );
}

export function TemplateSettings({ editor, template }: { editor: TemplateEditorState; template: TaskTemplateView }) {
  return (
    <div className="space-y-6">
      <CardRow className="lg:grid-cols-2">
        <BasicsCard editor={editor} />
        <NotesCard editor={editor} />
      </CardRow>
      <VersionsCard editor={editor} template={template} />
    </div>
  );
}
