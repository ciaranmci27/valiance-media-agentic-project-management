'use client';

import { CornerDownRight, Plus, X } from 'lucide-react';
import { useState } from 'react';
import { TEMPLATE_SUBTASKS_MAX, TEMPLATE_TASK_DESCRIPTION_MAX, TEMPLATE_TITLE_MAX, type TemplatePriority } from '@/lib/task-templates';
import { blankSub, type DraftSub, type DraftTask } from '@/lib/template-editor';
import { countsFrom, dueOf, dueText } from '@/lib/template-due';
import { PRIORITY_OPTIONS } from '@/components/tasks/TaskFields';
import { Button } from '@/components/ui/Button';
import { IconButton } from '@/components/ui/IconButton';
import { Checkbox } from '@/components/ui/inputs/Checkbox';
import { MultiSelect } from '@/components/ui/inputs/MultiSelect';
import { NumberInput } from '@/components/ui/inputs/NumberInput';
import { Select } from '@/components/ui/inputs/Select';
import { TagsInput } from '@/components/ui/inputs/TagsInput';
import { TextInput } from '@/components/ui/inputs/TextInput';
import { Textarea } from '@/components/ui/inputs/Textarea';
import { ADD_LINK, ErrorLine, FIELD_LABEL, WarningLine } from './bits';
import { DueControl } from './DueControl';
import type { TemplateEditorState } from './useTemplateEditor';

const PRIORITIES = PRIORITY_OPTIONS.map((option) => ({ value: option.value, label: option.label, icon: <span className={`h-2 w-2 rounded-full ${option.color}`} aria-hidden="true" /> }));
/** Where a date's problem shows: anything the due control sets. */
const datePaths = (at: string) => [`${at}.due_in_days`, `${at}.start_in_days`, `${at}.anchor`, `${at}.date_rule`];

/** Everything about one step. The same fields a task has, with a rule where a task has a date. */
export function StepEditor({ editor, task, index, dateOf }: {
  editor: TemplateEditorState;
  task: DraftTask;
  index: number;
  /** The example date it comes to (its subtask's, by place), in words. */
  dateOf: (subtask?: number) => string | null;
}) {
  const { draft, errorAt, issuesUnder, warningsUnder, messageOf, patchTask, patchSub, whoOptions, whoPatch, whoValue, names } = editor;
  const [openSub, setOpenSub] = useState<string | null>(null);
  const at = `items[${index}]`;
  const dateError = (path: string) => errorAt(...datePaths(path)) ?? (() => { const found = issuesUnder(`${path}.date_rule`)[0]; return found && messageOf(found); })();
  const inWords = (step: DraftSub, subtask?: number, warning?: string) => {
    const due = dueOf(step, draft.keyDates);
    if (!due.from) return null;
    const date = dateOf(subtask);
    return (
      <>
        {(due.parts.length > 1 || due.limits.length > 0) && <p className="mt-1.5 text-xs text-zinc-400">{dueText(due, names)}.</p>}
        {date && <p className="mt-1.5 text-xs text-zinc-400">With the example dates: <span className="font-medium text-zinc-200">{date}</span></p>}
        <WarningLine message={warning} />
      </>
    );
  };
  const waitsError = (() => { const found = issuesUnder(`${at}.depends_on`)[0]; return found && messageOf(found); })();
  const setSubs = (subtasks: DraftSub[]) => patchTask(task.uid, { subtasks });
  return (
    <div className="space-y-4">
      <TextInput label="Step" value={task.title} onChange={(title) => patchTask(task.uid, { title })} placeholder="Book the hall" maxLength={TEMPLATE_TITLE_MAX} error={errorAt(`${at}.title`)} id="step-title" />
      <Select label="Who does it" visibleLabel="Who does it" value={whoValue(task)} onChange={(value) => patchTask(task.uid, whoPatch(value))} options={whoOptions} searchable={whoOptions.length > 8}
        error={errorAt(`${at}.role`, `${at}.assignee`)} />
      <DueControl key={task.uid} draft={draft} step={task} index={index} blocked={countsFrom(draft, task.key)} names={names} label={`Step ${index + 1}`} onChange={(patch) => patchTask(task.uid, patch)}
        error={dateError(at)} summary={inWords(task, undefined, warningsUnder(`${at}.date_rule`)[0]?.message)} />
      {draft.items.length > 1 && (
        <div>
          <MultiSelect label="Waits on" placeholder="Nothing" value={task.depends_on} onChange={(depends_on) => patchTask(task.uid, { depends_on })}
            options={draft.items.filter((t) => t.uid !== task.uid).map((t) => ({ value: t.key, label: t.title.trim() || 'Untitled step' }))} searchable={draft.items.length > 8} />
          {waitsError ? <ErrorLine message={waitsError} /> : <WarningLine message={warningsUnder(`${at}.depends_on`)[0]?.message} />}
        </div>
      )}
      <Textarea label="Description" value={task.description} onChange={(description) => patchTask(task.uid, { description })} rows={3} autoResize maxLength={TEMPLATE_TASK_DESCRIPTION_MAX}
        description="Type {client} here or in the title to ask for it each time." placeholder="Steps, links, anything worth knowing" error={errorAt(`${at}.description`)} />
      <div className="grid grid-cols-2 items-start gap-3">
        <Select label="Priority" visibleLabel="Priority" value={task.priority} onChange={(value) => patchTask(task.uid, { priority: value as TemplatePriority })} options={PRIORITIES} />
        <NumberInput label="Buffer days" value={task.buffer_days ?? 0} min={0} max={365} precision={0} showButtons={false} onChange={(value) => patchTask(task.uid, { buffer_days: value === '' ? 0 : value })} error={errorAt(`${at}.buffer_days`)} />
      </div>
      <TagsInput label="Tags" value={task.tags.join(',')} onChange={(value) => patchTask(task.uid, { tags: value.split(',').map((tag) => tag.trim()).filter(Boolean) })} placeholder="Add a tag" error={errorAt(`${at}.tags`)} />
      <Checkbox label="Milestone" checked={!!task.milestone} onChange={(milestone) => patchTask(task.uid, { milestone })} />
      <div>
        <p className={FIELD_LABEL}>Subtasks</p>
        <ul className="space-y-2">
          {task.subtasks.map((subtask, j) => {
            const path = `${at}.subtasks[${j}]`;
            const open = openSub === subtask.uid;
            const problem = issuesUnder(path)[0];
            return (
              <li key={subtask.uid} className={open ? 'rounded-lg bg-white/[0.03] p-3' : ''}>
                <div className="flex items-start gap-2">
                  {!open && <CornerDownRight size={14} className="mt-2.5 flex-shrink-0 text-zinc-500" aria-hidden="true" />}
                  <TextInput className="min-w-0 flex-1" value={subtask.title} onChange={(title) => patchSub(task.uid, subtask.uid, { title })} placeholder="Subtask" aria-label={`Subtask ${j + 1}`} maxLength={TEMPLATE_TITLE_MAX} error={errorAt(`${path}.title`)} />
                  <Button variant="ghost" className="flex-shrink-0 !px-2.5" aria-expanded={open} aria-label={`${open ? 'Close' : 'Edit'} ${subtask.title || 'subtask'}`} onClick={() => setOpenSub(open ? null : subtask.uid)}>{open ? 'Close' : 'Edit'}</Button>
                  <IconButton className="mt-0.5 flex-shrink-0" icon={<X />} label={`Remove ${subtask.title || 'subtask'}`} onClick={() => setSubs(task.subtasks.filter((s) => s.uid !== subtask.uid))} />
                </div>
                {!open && (
                  <p className="mt-1 pl-6 text-xs text-zinc-400">{[editor.whoLabel(subtask), dueText(dueOf(subtask, draft.keyDates), names)].join(' · ')}</p>
                )}
                {!open && problem && !errorAt(`${path}.title`) && <div className="pl-6"><ErrorLine message={messageOf(problem)} /></div>}
                {open && (
                  <div className="mt-3 space-y-3">
                    <Select label="Who does it" visibleLabel="Who does it" value={whoValue(subtask)} onChange={(value) => patchSub(task.uid, subtask.uid, whoPatch(value))} options={whoOptions} searchable={whoOptions.length > 8} error={errorAt(`${path}.role`, `${path}.assignee`)} />
                    <DueControl compact draft={draft} step={subtask} index={index + 1} blocked={new Set()} names={names} label={`Subtask ${j + 1}`} onChange={(patch) => patchSub(task.uid, subtask.uid, patch)}
                      error={dateError(path)} summary={inWords(subtask, j)} />
                    <Textarea label="Description" value={subtask.description} onChange={(description) => patchSub(task.uid, subtask.uid, { description })} rows={2} autoResize maxLength={TEMPLATE_TASK_DESCRIPTION_MAX} error={errorAt(`${path}.description`)} />
                    <Select label="Priority" visibleLabel="Priority" value={subtask.priority} onChange={(value) => patchSub(task.uid, subtask.uid, { priority: value as TemplatePriority })} options={PRIORITIES} />
                  </div>
                )}
              </li>
            );
          })}
        </ul>
        {task.subtasks.length < TEMPLATE_SUBTASKS_MAX && (
          <button type="button" className={`${ADD_LINK} mt-1.5`} onClick={() => setSubs([...task.subtasks, { ...blankSub(), anchorUid: task.anchorUid }])}><Plus size={13} aria-hidden="true" />Add subtask</button>
        )}
      </div>
    </div>
  );
}
