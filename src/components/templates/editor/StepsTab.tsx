'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, Copy, CornerDownRight, GripVertical, ListChecks, Plus, Trash2, X } from 'lucide-react';
import { useApp } from '@/lib/store';
import { useMedia } from '@/lib/use-media';
import { useRead } from '@/lib/query-cache';
import { useBillingToday, workspaceDaysRead } from '@/lib/reads';
import { planRun, runDatesOf, TEMPLATE_ITEMS_MAX, type TemplateTask } from '@/lib/task-templates';
import { addDays, MONDAY_TO_FRIDAY, workCalendar } from '@/lib/work-calendar';
import { duplicateStep, insertStep, moved, removeStep, type DraftTask } from '@/lib/template-editor';
import { dueOf, dueText } from '@/lib/template-due';
import { projectDays } from '@/lib/working-days';
import { parseDateOnly } from '@/lib/date-utils';
import { appLocale } from '@/lib/region';
import { Button } from '@/components/ui/Button';
import { Card, CardRow } from '@/components/ui/Card';
import { IconButton } from '@/components/ui/IconButton';
import { Pill } from '@/components/ui/Pill';
import { RowActionsMenu } from '@/components/ui/RowActionsMenu';
import { DateInput } from '@/components/ui/inputs/DateInput';
import { ErrorLine } from './bits';
import { StepEditor } from './StepEditor';
import { FieldsCard, KeyDatesCard, LeadTimesCard, RolesCard } from './TemplateCards';
import type { TemplateEditorState } from './useTemplateEditor';
import { useRowDrag } from './useRowDrag';

const dayLabel = (date: string) => parseDateOnly(date).toLocaleDateString(appLocale(), { weekday: 'short', month: 'short', day: 'numeric' });
const longDayLabel = (date: string) => parseDateOnly(date).toLocaleDateString(appLocale(), { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });

/** The step's description, subtasks and people, for someone who cannot change it. */
function StepDetails({ editor, task }: { editor: TemplateEditorState; task: DraftTask }) {
  return (
    <div className="space-y-3 text-sm text-zinc-300">
      <p className="whitespace-pre-line break-words">{task.description || <span className="text-zinc-400">No description.</span>}</p>
      {task.subtasks.length > 0 && (
        <ul className="space-y-2">
          {task.subtasks.map((subtask) => (
            <li key={subtask.uid} className="flex items-start gap-2">
              <CornerDownRight size={14} className="mt-0.5 flex-shrink-0 text-zinc-500" aria-hidden="true" />
              <span className="min-w-0 break-words">{subtask.title}<span className="block text-xs text-zinc-400">{[editor.whoLabel(subtask), dueText(dueOf(subtask, editor.draft.keyDates), editor.names)].join(' · ')}</span></span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/**
 * What the template makes: its key dates, lead times and roles, then its
 * steps in order, each with who does it, what it is dated from and the date
 * that comes to with the example dates. A step opens beside the list on a
 * wide screen and under its row on a narrow one.
 */
export function StepsTab({ editor }: { editor: TemplateEditorState }) {
  const { draft, doc, editable, errorAt, issuesUnder, messageOf, names, whoLabel, template } = editor;
  const { projects } = useApp();
  const today = useBillingToday();
  const wide = useMedia('(min-width: 1280px)');
  const [openId, setOpenId] = useState<string | null>(() => (template || draft.items[0]?.title ? null : draft.items[0]?.uid ?? null));
  const openIndex = draft.items.findIndex((t) => t.uid === openId);
  const opened = draft.items[openIndex];
  const [said, setSaid] = useState('');

  // ── The example dates ────────────────────────────────────────────────
  const workspaceDays = useRead(workspaceDaysRead(editor.isDemoMode)).data?.calendar ?? null;
  const own = projects.find((p) => p.id === draft.projectId)?.schedule_calendar;
  const calendar = useMemo(() => projectDays(own, workspaceDays), [own, workspaceDays]);
  const work = useMemo(() => workCalendar(calendar ?? MONDAY_TO_FRIDAY), [calendar]);
  const [examples, setExamples] = useState<Record<string, string>>({});
  // The next working day, then eight weeks between one key date and the next: only to show what the rules do.
  const exampleOf = (id: string, index: number) => {
    if (examples[id]) return examples[id];
    const first = examples[draft.keyDates[0].uid] ?? work.after(today, 1) ?? today;
    return index ? addDays(first, index * 56) : first;
  };
  const exampleKey = JSON.stringify(draft.keyDates.map((k, i) => exampleOf(k.uid, i)));
  const plan = useMemo(() => {
    const dates = JSON.parse(exampleKey) as string[];
    try {
      const run = runDatesOf({ inputs: doc.inputs, day_off: doc.day_off, items: doc.items }, {}, calendar);
      return planRun(doc.items as TemplateTask[], {
        keyDates: Object.fromEntries(doc.key_dates.map((k, i) => [k.key, dates[i]])), defaultAnchor: doc.key_dates[0].key, values: {}, runnerId: null, ...run.dates,
      });
    } catch {
      // Something is half typed: the dates come back with it.
      return null;
    }
  }, [doc, exampleKey, calendar]);
  const plannedOf = (index: number, subtask?: number) => (subtask === undefined ? plan?.[index] : plan?.[index]?.subtasks[subtask]);
  const dateWords = (index: number, subtask?: number) => {
    const planned = plannedOf(index, subtask);
    if (!planned?.due_date) return null;
    return `${planned.start_date && planned.start_date !== planned.due_date ? `${longDayLabel(planned.start_date)} to ` : ''}${longDayLabel(planned.due_date)}`;
  };

  // ── Changing the list ─────────────────────────────────────────────────
  const focusTitle = useRef(false);
  const open = (id: string | null, typing = false) => { focusTitle.current = typing; setOpenId(id); };
  useEffect(() => {
    if (!focusTitle.current || !openId) return;
    focusTitle.current = false;
    document.getElementById('step-title')?.focus();
  }, [openId]);
  const full = draft.items.length >= TEMPLATE_ITEMS_MAX;
  const add = (after: string | null) => {
    if (full) return;
    const next = insertStep(draft, after);
    editor.change(() => next.draft);
    open(next.uid, true);
  };
  const copy = (id: string) => {
    if (full) return;
    const next = duplicateStep(draft, id);
    editor.change(() => next.draft);
    open(next.uid, true);
  };
  const remove = (task: DraftTask) => {
    if (openId === task.uid) setOpenId(null);
    editor.takeOut(`Removed ${task.title.trim() || 'the step'}`, (d) => removeStep(d, task.uid));
  };
  const move = (from: number, to: number, by: 'drag' | 'keys' | 'menu' = 'menu') => {
    if (to < 0 || to >= draft.items.length) return;
    editor.set({ items: moved(draft.items, from, to) });
    setSaid(`${draft.items[from].title.trim() || 'The step'} is now ${to + 1} of ${draft.items.length}`);
    // The row moves under the keyboard: the focus goes along with it.
    if (by === 'keys') requestAnimationFrame(() => document.getElementById(`step-handle-${draft.items[from].uid}`)?.focus());
  };
  const { listRef, drag, handle } = useRowDrag(draft.items.length, move);

  const editorPane = opened && (
    editable
      ? <StepEditor key={opened.uid} editor={editor} task={opened} index={openIndex} dateOf={(subtask) => dateWords(openIndex, subtask)} />
      : <StepDetails editor={editor} task={opened} />
  );
  const total = doc.items.reduce((sum, task) => sum + 1 + task.subtasks.length, 0);

  return (
    <div className="space-y-6">
      {/* What each use asks for: when on the left, who and what on the right. */}
      <CardRow className="lg:grid-cols-2">
        <KeyDatesCard editor={editor} />
        <RolesCard editor={editor} />
        <LeadTimesCard editor={editor} />
        <FieldsCard editor={editor} />
      </CardRow>

      <div className={wide && opened ? 'grid grid-cols-[minmax(0,1fr)_minmax(380px,420px)] items-start gap-6' : ''}>
        <Card id="template-steps" title="Steps" icon={<ListChecks />} afterTitle={<span className="text-xs font-normal tabular-nums text-zinc-400">{total === draft.items.length ? draft.items.length : `${draft.items.length}, ${total} tasks`}</span>}
          bodyClassName="pb-2" toolbar mobileActionRow
          action={
            <div className="flex flex-wrap items-center gap-2 max-sm:w-full">
              <span className="text-xs text-zinc-400 max-sm:w-full">Example dates</span>
              {draft.keyDates.map((keyDate, index) => (
                <DateInput key={keyDate.uid} className="w-36 max-sm:flex-1" ariaLabel={`Example ${keyDate.label || 'key date'}`} title={keyDate.label} value={exampleOf(keyDate.uid, index)}
                  onChange={(value) => { if (value) setExamples((current) => ({ ...current, [keyDate.uid]: value })); }} />
              ))}
            </div>
          }>
          <ol ref={listRef} className="@container divide-y divide-white/[0.06] border-t border-white/[0.06]">
            {draft.items.map((task, index) => {
              const isOpen = task.uid === openId;
              const problem = issuesUnder(`items[${index}]`)[0];
              const due = dueOf(task, draft.keyDates);
              const planned = plannedOf(index);
              const waits = task.depends_on.map((key) => names.source(`step:${key}`));
              const dragging = drag?.from === index;
              const line = drag && drag.to === index && drag.from !== index ? (drag.from < index ? 'after' : 'before') : null;
              const title = task.title.trim();
              return (
                <li key={task.uid} data-row={index} className={`relative ${isOpen ? 'bg-white/[0.04]' : ''} ${dragging ? 'opacity-50' : ''}`}>
                  {line && <span className={`absolute inset-x-0 z-10 h-0.5 bg-brand-400 ${line === 'after' ? '-bottom-px' : '-top-px'}`} aria-hidden="true" />}
                  <div className="flex items-start gap-1 px-2 py-2.5 lg:px-3">
                    {editable ? (
                      <button type="button" id={`step-handle-${task.uid}`} {...handle(index)} aria-label={`Move ${title || `step ${index + 1}`}, ${index + 1} of ${draft.items.length}. Use the arrow keys.`}
                        className="mt-px flex h-7 w-7 flex-shrink-0 cursor-grab items-center justify-center rounded-md text-zinc-500 transition-colors hover:bg-white/[0.06] hover:text-zinc-200 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 active:cursor-grabbing">
                        <GripVertical size={15} aria-hidden="true" />
                      </button>
                    ) : <span className="w-2" />}
                    <button type="button" onClick={() => open(isOpen ? null : task.uid)} aria-expanded={isOpen}
                      className="grid min-w-0 flex-1 grid-cols-[minmax(0,1fr)_auto] gap-x-4 gap-y-0.5 rounded-md px-1.5 py-1 text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 @2xl:grid-cols-[minmax(0,5fr)_minmax(0,5fr)_7rem]">
                      <span className="col-start-1 row-start-1 min-w-0">
                        <span className={`block break-words text-sm font-medium ${title ? 'text-zinc-100' : 'text-zinc-400'}`}><span className="tabular-nums text-zinc-500">{index + 1}. </span>{title || 'Untitled step'}</span>
                        <span className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-zinc-400">
                          <span className="truncate">{whoLabel(task)}</span>
                          {task.subtasks.length > 0 && <span>{task.subtasks.length} {task.subtasks.length === 1 ? 'subtask' : 'subtasks'}</span>}
                          {task.milestone && <Pill>Milestone</Pill>}
                        </span>
                      </span>
                      <span className="col-span-2 col-start-1 row-start-2 min-w-0 break-words text-xs text-zinc-400 @2xl:col-span-1 @2xl:col-start-2 @2xl:row-start-1 @2xl:text-sm @2xl:text-zinc-300">
                        {dueText(due, names)}
                        {waits.length > 0 && <span className="mt-0.5 block text-xs text-zinc-400">Waits on {waits.join(', ')}</span>}
                      </span>
                      <span className="col-start-2 row-start-1 text-right text-sm tabular-nums text-zinc-200 @2xl:col-start-3">
                        {planned?.due_date ? <><span className="sr-only">Example: </span>{dayLabel(planned.due_date)}</> : <span className="text-zinc-500">{due.from ? 'Not yet' : 'None'}</span>}
                      </span>
                    </button>
                    {editable && (
                      <RowActionsMenu label={`Actions for ${title || `step ${index + 1}`}`} actions={[
                        { label: 'Add a step after', icon: <Plus size={14} />, onClick: () => add(task.uid), disabled: full },
                        { label: 'Duplicate', icon: <Copy size={14} />, onClick: () => copy(task.uid), disabled: full },
                        { label: 'Move up', icon: <ArrowUp size={14} />, divider: true, onClick: () => move(index, index - 1), disabled: index === 0 },
                        { label: 'Move down', icon: <ArrowDown size={14} />, onClick: () => move(index, index + 1), disabled: index === draft.items.length - 1 },
                        { label: 'Remove', icon: <Trash2 size={14} />, variant: 'danger', divider: true, onClick: () => remove(task), disabled: draft.items.length === 1 },
                      ]} />
                    )}
                  </div>
                  {problem && !isOpen && <div className="-mt-1.5 pb-2.5 pl-12 pr-4"><ErrorLine message={messageOf(problem)} /></div>}
                  {isOpen && !wide && <div className="border-t border-white/[0.06] px-4 pb-5 pt-4">{editorPane}</div>}
                </li>
              );
            })}
          </ol>
          {editable && (
            <div className="px-3 pt-2 lg:px-4">
              <Button variant="ghost" icon={<Plus size={16} aria-hidden="true" />} onClick={() => add(null)} disabled={full}>Add step</Button>
              {full && <p className="mt-1 px-1 text-xs text-zinc-400">A template has {TEMPLATE_ITEMS_MAX} steps at most.</p>}
            </div>
          )}
          <div className="px-4"><ErrorLine message={errorAt('items')} /></div>
          <p className="sr-only" role="status">{said}</p>
        </Card>
        {wide && opened && (
          <section aria-label={opened.title.trim() || `Step ${openIndex + 1}`} className="glass-card sticky top-20 max-h-[calc(100dvh-6rem)] overflow-y-auto rounded-xl">
            <div className="flex items-center justify-between gap-2 px-5 pt-4">
              <h2 className="text-sm font-semibold text-white">Step {openIndex + 1} of {draft.items.length}</h2>
              <IconButton icon={<X />} label="Close" onClick={() => { const id = opened.uid; setOpenId(null); requestAnimationFrame(() => document.getElementById(`step-handle-${id}`)?.focus()); }} />
            </div>
            <div className="px-5 pb-5 pt-3">{editorPane}</div>
          </section>
        )}
      </div>
    </div>
  );
}
