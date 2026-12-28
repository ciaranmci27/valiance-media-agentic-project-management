'use client';

import { useEffect } from 'react';
import { CalendarDays, Hourglass, Plus, TextCursorInput, Users, X } from 'lucide-react';
import { PROJECT_SECTION_LABEL } from '@/lib/project-sections';
import { TEMPLATE_KEY_DATES_MAX, TEMPLATE_LABEL_MAX, TEMPLATE_ROLES_MAX, usedPlaceholders, type TemplateField, type TemplateFieldType } from '@/lib/task-templates';
import { TEMPLATE_INPUTS_MAX } from '@/lib/template-dates';
import { removeInput, removeKeyDate, removeRole, stepsUsingInput, uid, type DraftInput, type DraftKeyDate, type DraftRole } from '@/lib/template-editor';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { IconButton } from '@/components/ui/IconButton';
import { Pill } from '@/components/ui/Pill';
import { Checkbox } from '@/components/ui/inputs/Checkbox';
import { NumberInput } from '@/components/ui/inputs/NumberInput';
import { Select } from '@/components/ui/inputs/Select';
import { TagsInput } from '@/components/ui/inputs/TagsInput';
import { TextInput, type TextInputProps } from '@/components/ui/inputs/TextInput';
import type { TemplateEditorState } from './useTemplateEditor';

const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? '' : 's'}`;

/** One line where there is room; on a narrow card the last controls drop under the name. */
const ROW = 'flex flex-wrap items-start gap-2';
const GROW = 'min-w-36 flex-1';

function AddButton({ onClick, children }: { onClick: () => void; children: string }) {
  return <Button variant="ghost" size="sm" icon={<Plus size={14} aria-hidden="true" />} onClick={onClick}>{children}</Button>;
}

/** The name of a key date, lead time or role. A new one is saved once it is left: by a click, a tab, or the box going away. */
function NameBox({ editor: { setNaming }, id, onChange, ...box }: TextInputProps & { editor: TemplateEditorState; id: string; onChange: (label: string) => void }) {
  // A box taken away with the cursor in it never says it was left.
  useEffect(() => () => setNaming((now) => (now === id ? null : now)), [id, setNaming]);
  return <TextInput {...box} onChange={(label) => { setNaming(id); onChange(label); }}
    // Looking something up in another app is not leaving it: the cursor is still here.
    onBlur={(e) => { if (document.activeElement !== e.target) setNaming(null); }} />;
}

/** The dates a run starts from. Steps count from them; the main one is the section's target. */
export function KeyDatesCard({ editor }: { editor: TemplateEditorState }) {
  const { draft, editable, errorAt, set } = editor;
  const patch = (id: string, change: Partial<DraftKeyDate>) => set({ keyDates: draft.keyDates.map((k) => (k.uid === id ? { ...k, ...change } : k)) });
  return (
    <Card fill id="template-key-dates" title="Key dates" icon={<CalendarDays />}
      description={draft.keyDates.length > 1 ? `The main one is the ${PROJECT_SECTION_LABEL.lower}'s target.` : 'Steps count from it.'}
      action={editable && draft.keyDates.length < TEMPLATE_KEY_DATES_MAX
        ? <AddButton onClick={() => set({ keyDates: [...draft.keyDates, { uid: uid(), key: '', label: '', main: false, saved: false }] })}>Add</AddButton> : undefined}>
      <ul className="space-y-2">
        {draft.keyDates.map((keyDate, index) => (
          <li key={keyDate.uid} className="flex items-start gap-2">
            {editable ? (
              <>
                <NameBox editor={editor} id={keyDate.uid} className="min-w-0 flex-1" value={keyDate.label} onChange={(label) => patch(keyDate.uid, { label })} placeholder="Launch date" maxLength={TEMPLATE_LABEL_MAX}
                  aria-label={`Key date ${index + 1} name`} autoFocus={!keyDate.saved && !keyDate.label}
                  error={errorAt(`key_dates[${index}].label`, `key_dates[${index}].key`, `key_dates[${index}].main`)} />
                {draft.keyDates.length > 1 && (
                  <>
                    <Button variant={keyDate.main ? 'secondary' : 'ghost'} aria-pressed={keyDate.main} className="flex-shrink-0 !px-3"
                      onClick={() => set({ keyDates: draft.keyDates.map((k) => ({ ...k, main: k.uid === keyDate.uid })) })}>{keyDate.main ? 'Main' : 'Make main'}</Button>
                    <IconButton icon={<X />} label={`Remove ${keyDate.label || 'key date'}`} className="mt-0.5 flex-shrink-0"
                      onClick={() => editor.takeOut(`Removed ${keyDate.label || 'the key date'}. Its steps count from ${draft.keyDates.find((k) => k !== keyDate)!.label || 'the first key date'} now`, (d) => removeKeyDate(d, keyDate.uid))} />
                  </>
                )}
              </>
            ) : <p className="flex min-w-0 items-center gap-2 text-sm text-zinc-200"><span className="truncate">{keyDate.label}</span>{keyDate.main && draft.keyDates.length > 1 && <Pill>Main</Pill>}</p>}
          </li>
        ))}
      </ul>
    </Card>
  );
}

/** How long something takes, asked or changed on each run: a supplier's lead time, say. */
export function LeadTimesCard({ editor }: { editor: TemplateEditorState }) {
  const { draft, editable, errorAt, set } = editor;
  const patch = (id: string, change: Partial<DraftInput>) => set({ inputs: draft.inputs.map((input) => (input.uid === id ? { ...input, ...change } : input)) });
  return (
    <Card fill id="template-lead-times" title="Lead times" icon={<Hourglass />} description="Time that varies, such as printing."
      action={editable && draft.inputs.length < TEMPLATE_INPUTS_MAX
        ? <AddButton onClick={() => set({ inputs: [...draft.inputs, { uid: uid(), key: '', label: '', unit: 'weeks', saved: false }] })}>Add</AddButton> : undefined}>
      {draft.inputs.length === 0 && <p className="text-sm text-zinc-400">None yet. Steps count fixed times.</p>}
      <ul className="space-y-3">
        {draft.inputs.map((input, index) => {
          const using = stepsUsingInput(draft, input.uid);
          if (!editable) {
            return (
              <li key={input.uid} className="flex items-baseline justify-between gap-3 text-sm text-zinc-200">
                <span className="truncate">{input.label}</span>
                <span className="flex-shrink-0 text-zinc-400">{input.default != null ? `${input.default} ${input.unit}` : 'Asked each time'}</span>
              </li>
            );
          }
          return (
            <li key={input.uid} className="space-y-1">
              <div className={ROW}>
                <NameBox editor={editor} id={input.uid} className={GROW} value={input.label} onChange={(label) => patch(input.uid, { label })} placeholder="Printing" maxLength={TEMPLATE_LABEL_MAX}
                  aria-label={`Lead time ${index + 1} name`} autoFocus={!input.saved && !input.label} error={errorAt(`inputs[${index}].label`, `inputs[${index}].key`)} />
                <NumberInput className="w-20 flex-shrink-0" aria-label={`Usual time for ${input.label || 'this lead time'}`} placeholder="Usual" value={input.default ?? ''}
                  precision={input.unit === 'weeks' ? 2 : 0} showButtons={false} onChange={(value) => patch(input.uid, { default: value === '' ? null : value })} />
                <Select className="w-24 flex-shrink-0" ariaLabel={`Unit for ${input.label || 'this lead time'}`} value={input.unit} options={[{ value: 'weeks', label: 'weeks' }, { value: 'days', label: 'days' }]}
                  onChange={(unit) => patch(input.uid, { unit: unit as DraftInput['unit'], ...(unit === 'days' && input.default != null ? { default: Math.round(input.default) } : {}) })} />
                {input.default == null && (
                  <Checkbox className="mt-2" label="Required" checked={input.required !== false} onChange={(required) => patch(input.uid, { required: required ? undefined : false })} />
                )}
                <span className="ml-auto mt-0.5 flex-shrink-0"><IconButton icon={<X />} label={`Remove ${input.label || 'lead time'}`}
                  onClick={() => editor.takeOut(`Removed ${input.label || 'the lead time'}${using ? ` from ${count(using, 'step')}` : ''}`, (d) => removeInput(d, input.uid))} /></span>
              </div>
              {errorAt(`inputs[${index}].default`, `inputs[${index}].unit`) && <p role="alert" className="text-xs text-red-300">{errorAt(`inputs[${index}].default`, `inputs[${index}].unit`)}</p>}
              {!using && <p className="text-xs text-zinc-400">Not used yet. Pick it in a step’s due date.</p>}
            </li>
          );
        })}
      </ul>
    </Card>
  );
}

/** Who does what, by role: each run picks the people. */
export function RolesCard({ editor }: { editor: TemplateEditorState }) {
  const { draft, editable, errorAt, set, memberOptions } = editor;
  const patch = (id: string, change: Partial<DraftRole>) => set({ roles: draft.roles.map((role) => (role.uid === id ? { ...role, ...change } : role)) });
  return (
    <Card fill id="template-roles" title="Roles" icon={<Users />} description="Each use picks who fills them."
      action={editable && draft.roles.length < TEMPLATE_ROLES_MAX
        ? <AddButton onClick={() => set({ roles: [...draft.roles, { uid: uid(), key: '', label: '', required: false, owner: false, default_member_id: null, saved: false }] })}>Add</AddButton> : undefined}>
      {draft.roles.length === 0 && <p className="text-sm text-zinc-400">None yet. Steps go to a person, or whoever starts it.</p>}
      <ul className="space-y-3">
        {draft.roles.map((role, index) => {
          const using = draft.items.flatMap((t) => [t, ...t.subtasks]).filter((t) => t.roleUid === role.uid).length;
          if (!editable) {
            return (
              <li key={role.uid} className="flex items-baseline justify-between gap-3 text-sm text-zinc-200">
                <span className="truncate">{role.label}</span>
                <span className="min-w-0 truncate text-zinc-400">{memberOptions.find((o) => o.value === role.default_member_id)?.label ?? 'Picked each time'}{role.owner ? ', owns the work' : ''}</span>
              </li>
            );
          }
          return (
            <li key={role.uid} className={ROW}>
                <NameBox editor={editor} id={role.uid} className={GROW} value={role.label} onChange={(label) => patch(role.uid, { label })} placeholder="Designer" maxLength={TEMPLATE_LABEL_MAX}
                  aria-label={`Role ${index + 1} name`} autoFocus={!role.saved && !role.label} error={errorAt(`roles[${index}].label`, `roles[${index}].key`)} />
                <Select className={GROW} ariaLabel={`Usual person for ${role.label || 'this role'}`} value={role.default_member_id ?? ''} onChange={(value) => patch(role.uid, { default_member_id: value || null })}
                  options={[{ value: '', label: 'Nobody usual' }, ...memberOptions]} searchable={memberOptions.length > 8} error={errorAt(`roles[${index}].default_member_id`)} />
                <Checkbox className="mt-2 flex-shrink-0" label="Required" checked={role.required} onChange={(required) => patch(role.uid, { required })} />
                <span className="ml-auto mt-0.5 flex-shrink-0"><IconButton icon={<X />} label={`Remove ${role.label || 'role'}`}
                  onClick={() => editor.takeOut(`Removed ${role.label || 'the role'}${using ? ` from ${count(using, 'step')}` : ''}`, (d) => removeRole(d, role.uid))} /></span>
            </li>
          );
        })}
      </ul>
      {editable && draft.roles.length > 0 && (
        <Select className="mt-4 border-t border-white/[0.06] pt-4" label="Who owns the work" visibleLabel="Who owns the work" description="Answers for it, and accepts dates that move earlier. Each use can change it."
          value={draft.roles.find((role) => role.owner)?.uid ?? ''} onChange={(value) => set({ roles: draft.roles.map((role) => ({ ...role, owner: role.uid === value })) })}
          options={[{ value: '', label: 'Whoever starts it' }, ...draft.roles.filter((role) => role.label.trim()).map((role) => ({ value: role.uid, label: role.label }))]} />
      )}
    </Card>
  );
}

const FIELD_TYPES: { value: TemplateFieldType; label: string }[] = [
  { value: 'text', label: 'Text' }, { value: 'date', label: 'Date' }, { value: 'member', label: 'Person or agent' }, { value: 'choice', label: 'Choice' },
];

/** The fill-ins: every {word} in a title or description, asked for on each run. */
export function FieldsCard({ editor }: { editor: TemplateEditorState }) {
  const { draft, doc, editable, errorAt, set } = editor;
  const fields = doc.fields;
  const used = usedPlaceholders(doc.items);
  const patch = (key: string, change: Partial<TemplateField>) => set({ labels: fields.map((field) => (field.key === key ? { ...field, ...change } : field)) });
  return (
    <Card fill id="template-fields" title="Details" icon={<TextCursorInput />} description="These replace the {words} in titles and descriptions.">
      {fields.length === 0 && <p className="text-sm text-zinc-400">{editable ? 'None yet. Type a word in braces, like {product}, in any step.' : 'None. Nothing else is asked.'}</p>}
      <ul className="space-y-3">
        {fields.map((field, index) => (editable ? (
          <li key={field.key} className="space-y-2">
            <div className={ROW}>
              <TextInput className={GROW} aria-label={`What {${field.key}} is called`} value={field.label} onChange={(label) => patch(field.key, { label })} maxLength={60} error={errorAt(`fields[${index}].label`, `fields[${index}].key`)} />
              <Select className={GROW} ariaLabel={`Type of ${field.label || field.key}`} value={field.type ?? 'text'} options={FIELD_TYPES} error={errorAt(`fields[${index}].type`)}
                onChange={(value) => patch(field.key, { type: value as TemplateFieldType, options: value === 'choice' ? field.options ?? [] : undefined })} />
              <Checkbox className="mt-2 flex-shrink-0" label="Required" checked={field.required !== false} onChange={(required) => patch(field.key, { required: required ? undefined : false })} />
              {used.has(field.key)
                // Its place is kept, so every row's controls line up. It goes when no step uses it.
                ? <span className="ml-auto w-8 flex-shrink-0" aria-hidden="true" />
                : <span className="ml-auto mt-0.5 flex-shrink-0"><IconButton icon={<X />} label={`Remove ${field.label || field.key}`} onClick={() => set({ labels: draft.labels.filter((f) => f.key !== field.key) })} /></span>}
            </div>
            {!used.has(field.key) && <p className="text-xs text-zinc-400">Not used in any step.</p>}
            {field.type === 'choice' && (
              <TagsInput label={`Choices for ${field.label || field.key}`} value={(field.options ?? []).join(',')} onChange={(value) => patch(field.key, { options: value.split(',').map((v) => v.trim()).filter(Boolean) })}
                placeholder="Add a choice" error={errorAt(`fields[${index}].options`)} />
            )}
          </li>
        ) : <li key={field.key} className="text-sm text-zinc-200">{field.label}{field.required === false && <span className="text-zinc-400">, optional</span>}</li>))}
      </ul>
    </Card>
  );
}
