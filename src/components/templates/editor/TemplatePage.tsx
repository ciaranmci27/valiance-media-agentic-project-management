'use client';

import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { AlertTriangle, Info, LayoutTemplate, Loader2, Lock, Play } from 'lucide-react';
import { useAuth } from '@/lib/auth-context';
import { useDemo } from '@/lib/demo-context';
import { hasPermission } from '@/lib/access-control';
import { useRead } from '@/lib/query-cache';
import { taskTemplateRead } from '@/lib/reads';
import type { TaskTemplateView } from '@/lib/task-templates';
import type { TemplateDraft } from '@/lib/template-editor';
import { canSeeDelayReport, canSeeTemplateUse, stoppedSchedulesText } from '@/lib/template-ui';
import { Header, HeaderBack } from '@/components/layout/Header';
import { SchedulePanel } from '@/components/schedules/SchedulePanel';
import { AutoSave } from '@/components/ui/AutoSave';
import { Button } from '@/components/ui/Button';
import { CardRow } from '@/components/ui/Card';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { EmptyState } from '@/components/ui/EmptyState';
import { RowActionsMenu } from '@/components/ui/RowActionsMenu';
import { SkeletonRows } from '@/components/ui/Skeleton';
import { Tabs, tabId, tabPanelId } from '@/components/ui/Tabs';
import { toast } from '@/components/ui/Toast';
import { leaveField, whenSavesSettle } from '@/components/ui/pending-saves';
import { useDiscardGuard } from '@/components/ui/useDiscardGuard';
import { groupHref, templateHref, useTemplateRowActions } from '../TemplateLibrary';
import { DelayReport } from '../run/DelayReport';
import { StartedWork } from '../run/StartedWork';
import { useStartedWork } from '../run/useStartedWork';
import { UseTemplatePanel } from '../UseTemplatePanel';
import { StepsTab } from './StepsTab';
import { BasicsCard, NotesCard, TemplateSettings } from './TemplateSettings';
import { useTemplateEditor, type TemplateEditorState } from './useTemplateEditor';

type Tab = 'use' | 'delays' | 'steps' | 'settings';
const back = <HeaderBack href="/templates">Templates</HeaderBack>;
const BODY = 'space-y-6 px-4 pb-10 pt-5 lg:px-6';
const NOTICE = 'flex items-start gap-2.5 rounded-xl px-4 py-3 text-sm';

/** /templates/<id>: one template, a page of its own (DESIGN.md Rule 1's one exception: it is a workspace, not a record). */
export function TemplatePage({ templateId }: { templateId: string }) {
  const { isDemoMode } = useDemo();
  const read = useRead(taskTemplateRead(templateId, isDemoMode));
  if (read.data) return <LoadedTemplate key={read.data.id} template={read.data} />;
  return (
    <div className="min-h-screen animate-fadeIn">
      <Header back={back} title={read.failed ? 'Template unavailable' : <span className="inline-block h-7 w-56 max-w-full rounded bg-white/[0.06] align-middle motion-safe:animate-pulse"><span className="sr-only">Loading</span></span>}
        subtitle={read.failed ? 'It may be in Trash, or you may need access.' : 'Work you do again and again, ready to start.'} />
      <div className={BODY}>
        {read.failed
          ? <EmptyState framed variant="error" icon={<LayoutTemplate />} title="Could not open this template" description="Check your connection and try again. It may be in Trash, or in a project you cannot open." onRetry={read.reload} />
          : <div className="glass-card rounded-xl"><SkeletonRows label="Loading template" /></div>}
      </div>
    </div>
  );
}

/** /templates/new: everything on one page, made when its maker says so. It saves by itself from then on. */
export function NewTemplatePage({ starter, projectId, fromSection = false, notes = [] }: {
  starter: TemplateDraft | null;
  projectId: string | null;
  /** Its steps came from a section, so leaving before it is saved asks first even when nothing was edited. */
  fromSection?: boolean;
  /** What it could not bring along from where it came from. */
  notes?: readonly string[];
}) {
  const router = useRouter();
  const editor = useTemplateEditor({ template: null, starter, presetProject: projectId, onCreated: (made) => router.replace(templateHref(made.id)) });
  const { dialog } = useDiscardGuard(editor.dirty || fromSection, () => {}, 'This template is not saved yet. Discarding it cannot be undone.', { links: true });
  const create = async () => {
    await editor.create();
    // What is missing is said where it is: the first of it comes into view.
    window.setTimeout(() => document.querySelector('[data-new-template] [role="alert"]')?.scrollIntoView({ block: 'center', behavior: 'smooth' }), 60);
  };
  return (
    <div className="min-h-screen animate-fadeIn" data-new-template>
      <Header back={back} title="New template" subtitle="Set up the steps once, then start from them."
        titleAction={<Button disabled={editor.busy} onClick={() => void create()}>{editor.busy ? 'Creating' : 'Create'}</Button>} />
      <div className={BODY}>
        {editor.formError && !editor.shown.length && <p role="alert" className={`${NOTICE} bg-red-500/[0.08] text-red-300`}>{editor.formError}</p>}
        {notes.length > 0 && (
          <div className={`${NOTICE} bg-white/[0.04] text-zinc-300`}>
            <Info size={16} className="mt-0.5 flex-shrink-0 text-zinc-400" aria-hidden="true" />
            <ul className="space-y-1">{notes.map((note) => <li key={note}>{note}</li>)}</ul>
          </div>
        )}
        <div inert={editor.busy} aria-busy={editor.busy} className="space-y-6">
          <CardRow className="lg:grid-cols-2">
            <BasicsCard editor={editor} />
            <NotesCard editor={editor} />
          </CardRow>
          <StepsTab editor={editor} />
          <Leftovers editor={editor} />
        </div>
      </div>
      {dialog}
    </div>
  );
}

type Panel = 'use' | 'schedule';

function LoadedTemplate({ template }: { template: TaskTemplateView }) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const { access } = useAuth();
  const canRun = hasPermission(access, 'tasks.create');
  const [panel, setPanel] = useState<Panel | null>(null);
  const [opening, setOpening] = useState<Panel | null>(null);
  const editor = useTemplateEditor({ template, starter: null, presetProject: null, onCreated: () => {} });
  const { dialog: discardDialog } = useDiscardGuard(editor.dirty, () => {}, 'Your last edits to this template could not be saved. Discarding them cannot be undone.', { links: true, autoSave: true });
  // Both work from what is saved, so the last edit is let in first.
  const unsaved = editor.dirty || editor.busy;
  const openPanel = (next: Panel) => {
    if (!unsaved) { setPanel(next); return; }
    leaveField();
    setOpening(next);
  };
  const openNow = useEffectEvent(() => {
    if (unsaved) toast('warning', 'Your last edits are not saved, so this uses the template from before them.');
    setPanel(opening);
    setOpening(null);
  });
  useEffect(() => {
    if (!opening) return;
    const cancel = () => setOpening(null);
    const stop = whenSavesSettle(() => openNow());
    // Whoever goes on typing has moved on: it does not open over them later.
    document.addEventListener('pointerdown', cancel, true);
    document.addEventListener('keydown', cancel, true);
    return () => {
      stop();
      document.removeEventListener('pointerdown', cancel, true);
      document.removeEventListener('keydown', cancel, true);
    };
  }, [opening]);
  const { actionsFor, dialogs } = useTemplateRowActions({ page: true, onSchedule: () => openPanel('schedule'), onTrashed: () => router.push('/templates') });

  const steps = editor.draft.items.length;
  const seesUse = canSeeTemplateUse(access);
  const used = template.run_count > 0;
  const scope = { template_id: template.id };
  const inUse = useStartedWork(seesUse && used ? scope : null, 'in_progress').data?.counts.in_progress;
  const tabs = [
    ...(seesUse ? [{ key: 'use' as const, label: 'In use', count: inUse }] : []),
    { key: 'steps' as const, label: 'Steps', count: steps },
    ...(used && canSeeDelayReport(access) ? [{ key: 'delays' as const, label: 'Delays' }] : []),
    { key: 'settings' as const, label: 'Settings' },
  ];
  const asked = params.get('tab');
  // What it is doing, once it is doing something; how it works until then.
  const tab: Tab = tabs.find((item) => item.key === asked)?.key ?? (used && seesUse ? 'use' : 'steps');
  const setTab = (key: Tab) => window.history.pushState(null, '', `${pathname}?tab=${key}`);
  // What keeps the edits from saving, when it is on a tab that is not open.
  const problem = editor.shown.find((issue) => tabOf(issue.path) === tab) ? undefined : editor.shown[0];

  return (
    <div className="min-h-screen animate-fadeIn">
      <Header
        back={template.group ? <HeaderBack href={`${groupHref(template.group.id)}?tab=templates`}>{template.group.name}</HeaderBack> : back}
        title={editor.draft.name.trim() || template.name}
        subtitle={`${template.project_id ? `Only used in ${template.project_name ?? 'one project'}` : 'Can be used in all projects'}.`}
        wrapTitle
        titleAction={(canRun || actionsFor(template).length > 0) && (
          <div className="flex items-center gap-2">
            {actionsFor(template).length > 0 && (
              <RowActionsMenu actions={actionsFor(template)} label="Template actions" triggerClassName="liquid-glass !p-0 w-9 h-9 flex items-center justify-center !text-zinc-300" />
            )}
            {canRun && <Button icon={opening === 'use' ? <Loader2 size={15} className="animate-spin" aria-hidden="true" /> : <Play size={15} aria-hidden="true" />} onClick={() => openPanel('use')}>Use</Button>}
          </div>
        )}
      />
      <div className="px-4 pt-3 lg:px-6"><Tabs label="Template" tabs={tabs} active={tab} onChange={setTab} idPrefix="template" /></div>
      <div className={BODY}>
        {!editor.editable && (
          <div className={`${NOTICE} glass-card text-zinc-300`}>
            <Lock size={16} className="mt-0.5 flex-shrink-0 text-zinc-400" aria-hidden="true" />
            <p>{canRun ? 'You can use this template but not change it.' : 'You can read this template but not change it.'} Ask whoever manages {template.project_id ? template.project_name ?? 'its project' : 'templates'} for changes.</p>
          </div>
        )}
        {editor.conflict ? <Conflict editor={editor} />
          : editor.editable && <AutoSave className="!mt-0" value={editor.ready} dirty={editor.dirty} saving={editor.busy} paused={editor.held} onSave={() => editor.save()} onDiscard={editor.discard} discardLabel="Undo edits" />}
        {problem && (
          <div role="alert" className={`${NOTICE} flex-wrap items-center justify-between bg-red-500/[0.08] text-red-300`}>
            <p>Your last edits are not saved yet. {editor.messageOf(problem)}.</p>
            <Button variant="secondary" onClick={() => setTab(tabOf(problem.path))}>Show it</Button>
          </div>
        )}
        <div role="tabpanel" id={tabPanelId('template', tab)} aria-labelledby={tabId('template', tab)} className="space-y-6">
          {tab === 'use' && <StartedWork scope={scope} action={canRun && <Button onClick={() => openPanel('use')}>Use template</Button>} />}
          {tab === 'delays' && <DelayReport scope={scope} />}
          {tab === 'steps' && <StepsTab editor={editor} />}
          {tab === 'settings' && <TemplateSettings editor={editor} template={template} />}
          {tab !== 'use' && tab !== 'delays' && <Leftovers editor={editor} />}
        </div>
      </div>
      {dialogs}
      {discardDialog}
      <ScheduleQuestion editor={editor} />
      {panel === 'use' && <UseTemplatePanel templateId={template.id} onClose={() => setPanel(null)} />}
      {panel === 'schedule' && <SchedulePanel templateId={template.id} onClose={() => setPanel(null)} />}
    </div>
  );
}

/** The tab a problem's field is on. */
const tabOf = (path: string): Tab => (/^(name|description|guidance|project_id|day_off)$/.test(path) ? 'settings' : 'steps');

/** Someone else saved it first: whose stays is asked, and nothing is saved until then. */
function Conflict({ editor }: { editor: TemplateEditorState }) {
  const { conflict, busy, blocked, formError } = editor;
  return (
    <div role="alert" className={`${NOTICE} flex-wrap bg-amber-500/[0.12] text-amber-300`}>
      <AlertTriangle size={16} className="mt-0.5 flex-shrink-0" aria-hidden="true" />
      <div className="min-w-60 flex-1">
        <p>{conflict?.by ?? 'Someone'} changed this template while you were editing it. Keeping yours makes it the newest version. Theirs stays under Versions.</p>
        {formError && <p className="mt-1 text-red-300">{formError}</p>}
      </div>
      <div className="flex flex-wrap gap-2">
        <Button variant="secondary" disabled={busy} onClick={() => void editor.openTheirs()}>Use theirs</Button>
        <Button disabled={busy || blocked} onClick={() => void editor.saveMine()}>Keep mine</Button>
      </div>
    </div>
  );
}

/** Problems no field on screen shows (a key used twice, say), and the ones on another tab. */
function Leftovers({ editor }: { editor: TemplateEditorState }) {
  const placed = (path: string) => /^(name|description|guidance|project_id|items|day_off)$/.test(path) || /^(key_dates|roles|fields|inputs)\[\d+\]\.\w+(\[\d+\])?$/.test(path) || /^items\[\d+\]/.test(path);
  const stray = editor.shown.filter((issue) => !placed(issue.path));
  if (!stray.length) return null;
  return (
    <div role="alert" className="rounded-xl bg-red-500/[0.08] px-4 py-3 text-sm text-red-300">
      <p className="font-medium">Also fix</p>
      <ul className="mt-1 space-y-0.5">{stray.map((issue) => <li key={`${issue.path}:${issue.code}`}>{issue.message}</li>)}</ul>
    </div>
  );
}

/** Keeping it to one project stops its schedules in the others: asked before it is saved. */
function ScheduleQuestion({ editor }: { editor: TemplateEditorState }) {
  const { stops, keepSchedules, stopSchedules } = editor;
  const one = stops?.total === 1;
  // The dialog closes itself after an answer: only a close without one keeps them.
  const answered = useRef(false);
  return (
    <ConfirmDialog
      isOpen={!!stops}
      onClose={() => { if (!answered.current) keepSchedules(); answered.current = false; }}
      onConfirm={() => { answered.current = true; stopSchedules(); }}
      title={one ? 'Stop its schedule?' : 'Stop its schedules?'}
      message={stops ? stoppedSchedulesText(stops) : ''}
      confirmLabel={one ? 'Stop it' : 'Stop them'}
    />
  );
}
