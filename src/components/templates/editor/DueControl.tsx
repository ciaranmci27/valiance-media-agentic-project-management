'use client';

import { useState } from 'react';
import { Plus, X } from 'lucide-react';
import { DATE_LIMITS_MAX, LAG_DAYS_MAX, LAG_WEEKS_MAX, WORK_DAYS_MAX } from '@/lib/template-dates';
import { dateSource, stepSource, type Draft, type DraftLag, type DraftSource, type DraftSub } from '@/lib/template-editor';
import {
  directionOf, dueOf, duePatch, inputsFor, lagOf, LAG_UNIT_LABEL, partsOf, suggestedSource, unitsLeft,
  type Direction, type Due, type LagPart, type LagUnit, type Names,
} from '@/lib/template-due';
import { daysOfParts, duePartsOf, type DueWhen } from '@/lib/template-ui';
import { Checkbox } from '@/components/ui/inputs/Checkbox';
import { NumberInput } from '@/components/ui/inputs/NumberInput';
import { Select, type SelectOption } from '@/components/ui/inputs/Select';
import { IconButton } from '@/components/ui/IconButton';
import { ErrorLine, ADD_LINK, FIELD_LABEL } from './bits';

const WHEN: { value: Direction; label: string }[] = [
  { value: 'after', label: 'After' }, { value: 'before', label: 'Before' }, { value: 'on', label: 'Same day as' },
];

/** What a step can count from: the key dates, then the steps that do not themselves count from it. */
export function sourceOptions(draft: Draft, blocked: ReadonlySet<string>): SelectOption[] {
  return [
    ...draft.keyDates.map((k) => ({ value: dateSource(k.uid) as string, label: k.label.trim() || 'Unnamed key date', group: 'Key dates' })),
    ...draft.items.filter((t) => !blocked.has(t.key)).map((t) => ({ value: stepSource(t.key) as string, label: t.title.trim() || 'Untitled step', group: 'Steps' })),
  ];
}

/**
 * One distance: how far, which way, and from what. Weeks, working days,
 * calendar days and a lead time can be added up, each once; one going the
 * other way reads "less". The first amount says which way it goes, and keeps
 * its place while it is edited.
 */
function LagFields({ from, parts, calendar, sources, inputs, onChange, label, none, firstUnit }: {
  from: DraftSource | null;
  parts: LagPart[];
  calendar: boolean;
  sources: SelectOption[];
  inputs: Draft['inputs'];
  onChange: (next: { from: DraftSource | null; parts: LagPart[]; calendar: boolean }) => void;
  /** Whose date it is, for screen readers. */
  label: string;
  /** The first choice, for a date that may be left out. */
  none?: { label: string; source: DraftSource };
  /** What the first amount counts in when there was none. */
  firstUnit: LagUnit;
}) {
  // Amounts stay where they were added, however the rule stores them.
  const [order, setOrder] = useState<LagUnit[]>(() => parts.map((part) => part.unit));
  const place = (unit: LagUnit) => { const at = order.indexOf(unit); return at < 0 ? order.length : at; };
  const rows = [...parts].sort((a, b) => place(a.unit) - place(b.unit));
  const when: Direction | 'none' = from === null ? 'none' : directionOf(rows);
  const sign = when === 'before' ? -1 : 1;
  const send = (next: LagPart[], change: Partial<{ from: DraftSource | null; calendar: boolean }> = {}) => {
    setOrder(next.map((part) => part.unit));
    onChange({ from, calendar, ...change, parts: next });
  };
  const setWhen = (value: Direction | 'none') => {
    if (value === 'none') { send([], { from: null }); return; }
    const source = from ?? none?.source ?? (sources[0].value as DraftSource);
    if (value === 'on') { send([], { from: source, calendar: false }); return; }
    if (!rows.length) {
      const unit = firstUnit;
      send([{ unit, count: (value === 'before' ? -1 : 1) * (unit === 'weeks' ? 1 : unit === 'days' ? 5 : 7) }], { from: source });
    } else if (value !== when) send(rows.map((part) => ({ ...part, count: -part.count })), { from: source });
  };
  const patch = (index: number, next: LagPart) => send(rows.map((part, i) => (i === index ? next : part)));
  const unitOptions = (part: LagPart): SelectOption[] => {
    const others = rows.filter((row) => row !== part);
    const units = unitsLeft(rows, part, inputs);
    const plural = Math.abs(part.count) === 1 && part.unit !== 'input' ? 0 : 1;
    return [
      ...units.filter((unit): unit is Exclude<LagUnit, 'input'> => unit !== 'input').map((unit) => ({ value: unit as string, label: LAG_UNIT_LABEL[unit][plural] })),
      ...(units.includes('input') ? inputsFor(others, inputs).map((input) => ({ value: `input:${input.uid}`, label: `${input.label.trim() || 'Unnamed'} lead time`, group: 'Lead times' })) : []),
    ];
  };
  const left = unitsLeft(rows, null, inputs);
  const lead = rows.find((part) => part.unit === 'input');
  // A lead time in days on its own counts working days, or every day.
  const askCalendar = !!lead && rows.length === 1 && inputs.find((input) => input.uid === lead.inputUid)?.unit === 'days';
  return (
    <div className="space-y-2">
      {rows.map((part, index) => (
        <div key={part.unit} className="flex flex-wrap items-start gap-2">
          {index > 0 && (
            <Select ariaLabel={`${label}: add or take off`} className="w-20 flex-shrink-0" value={Math.sign(part.count) === sign ? 'and' : 'less'}
              onChange={() => patch(index, { ...part, count: -part.count })} options={[{ value: 'and', label: 'and' }, { value: 'less', label: 'less' }]} />
          )}
          {part.unit !== 'input' && (
            <NumberInput className="w-20 flex-shrink-0" aria-label={`${label}: how many`} value={Math.abs(part.count)}
              min={part.unit === 'weeks' ? 0.1 : 1} max={part.unit === 'weeks' ? LAG_WEEKS_MAX : LAG_DAYS_MAX} step={1} precision={part.unit === 'weeks' ? 2 : 0} showButtons={false}
              onChange={(value) => { if (value !== '' && value > 0) patch(index, { ...part, count: Math.sign(part.count) * value }); }} />
          )}
          {/* The unit keeps its Remove beside it when the row wraps. */}
          <div className="flex min-w-44 flex-1 items-start gap-2">
            <Select ariaLabel={`${label}: weeks or days`} className="min-w-0 flex-1" value={part.unit === 'input' ? `input:${part.inputUid}` : part.unit} options={unitOptions(part)}
              onChange={(value) => {
                const way = Math.sign(part.count);
                if (value.startsWith('input:')) patch(index, { unit: 'input', count: way, inputUid: value.slice(6) });
                else {
                  const unit = value as Exclude<LagUnit, 'input'>;
                  patch(index, { unit, count: way * (part.unit === 'input' ? 1 : unit === 'weeks' ? Math.abs(part.count) : Math.max(1, Math.round(Math.abs(part.count)))) });
                }
              }} />
            {rows.length > 1 && <IconButton icon={<X />} label="Remove this amount" className="mt-0.5 flex-shrink-0" onClick={() => send(rows.filter((row) => row !== part))} />}
          </div>
        </div>
      ))}
      <div className="flex flex-wrap items-start gap-2">
        <Select ariaLabel={`${label}: before or after`} className={from === null ? 'min-w-0 flex-1' : 'min-w-40 flex-1'} value={when} onChange={(value) => setWhen(value as Direction | 'none')}
          options={[...(none ? [{ value: 'none', label: none.label }] : []), ...WHEN]} />
        {from !== null && (
          <Select ariaLabel={`${label}: counted from`} className="min-w-40 flex-[2]" value={from} onChange={(value) => onChange({ from: value as DraftSource, parts, calendar })} options={sources} searchable={sources.length > 8} />
        )}
      </div>
      {askCalendar && (
        <Checkbox label="Count weekends and holidays too" checked={calendar} onChange={(value) => onChange({ from, parts, calendar: value })} />
      )}
      {rows.length > 0 && left.length > 0 && (
        <button type="button" className={ADD_LINK} onClick={() => {
          const unit = left[0];
          send([...rows, unit === 'input' ? { unit, count: sign, inputUid: inputsFor(rows, inputs)[0].uid } : { unit, count: sign }]);
        }}>
          <Plus size={13} aria-hidden="true" />Add more time
        </button>
      )}
    </div>
  );
}

/**
 * When a step is due, in one place: how far before or after a key date or
 * another step, what it can never be before, and when it starts. Below it,
 * the same rule in words and the date it comes to.
 */
export function DueControl({ draft, step, index, blocked, names, onChange, label, error, summary, compact = false }: {
  draft: Draft;
  step: DraftSub;
  /** Its place among the steps (a subtask: its parent's). */
  index: number;
  /** Steps it cannot count from. */
  blocked: ReadonlySet<string>;
  names: Names;
  onChange: (patch: Partial<DraftSub>) => void;
  label: string;
  error?: string;
  summary?: React.ReactNode;
  /** A subtask: without limits until it has one. */
  compact?: boolean;
}) {
  const due = dueOf(step, draft.keyDates);
  const sources = sourceOptions(draft, blocked);
  const update = (change: Partial<Due>) => onChange(duePatch(step, { ...due, ...change }));
  // Templates that count plain days keep offering them; every other starts in working days.
  const everyone = draft.items.flatMap((t) => [t, ...t.subtasks]);
  const firstUnit: LagUnit = everyone.some((s) => !s.date_rule && s.due_in_days) ? 'calendar_days' : 'days';
  const start = duePartsOf(due.startInDays);
  const onKeyDate = due.from === null || due.from.startsWith('date:');
  const startChoice = due.workDays ? 'work' : due.startInDays != null ? start.when : 'none';
  // A start given as days from a key date stays editable where the step has one.
  const plainStart = due.startInDays != null || due.from === null;
  const startOptions: SelectOption[] = [
    { value: 'none', label: 'No start date' },
    ...(due.from ? [{ value: 'work', label: 'Takes working days' }] : []),
    ...(plainStart && onKeyDate ? [
      { value: 'before', label: 'Days before the key date' }, { value: 'after', label: 'Days after the key date' }, { value: 'on', label: 'On the key date' },
    ] : []),
  ];
  const setLimit = (at: number, limit: DraftLag | null) => update({ limits: limit ? due.limits.map((l, i) => (i === at ? limit : l)) : due.limits.filter((_, i) => i !== at) });
  return (
    <div className="space-y-3">
      <div>
        <p className={FIELD_LABEL}>Due</p>
        <LagFields from={due.from} parts={due.parts} calendar={due.calendar} sources={sources} inputs={draft.inputs} firstUnit={firstUnit} label={`${label} due`}
          none={{ label: 'No due date', source: suggestedSource(draft, index) }}
          onChange={(next) => update({ ...next, ...(next.from === null ? { limits: [], workDays: null } : {}) })} />
        <ErrorLine message={error} />
        {summary}
      </div>
      {due.limits.map((limit, at) => (
        <div key={at} className="rounded-lg bg-white/[0.03] p-3">
          <div className="mb-2 flex items-center justify-between gap-2">
            <p className="text-sm font-medium text-zinc-200">Not before</p>
            <IconButton icon={<X />} label="Remove this limit" size="sm" onClick={() => setLimit(at, null)} />
          </div>
          <LagFields from={limit.from} parts={partsOf(limit)} calendar={limit.calendar_days !== undefined} sources={sources} inputs={draft.inputs} firstUnit="days" label={`${label} limit ${at + 1}`}
            onChange={(next) => setLimit(at, lagOf(next.from ?? limit.from, next.parts, next.calendar))} />
        </div>
      ))}
      {due.from && due.limits.length < DATE_LIMITS_MAX && (!compact || due.limits.length > 0) && sources.length > 1 && (
        <button type="button" className={ADD_LINK} onClick={() => update({ limits: [...due.limits, { from: (sources.find((s) => s.value !== due.from && !due.limits.some((l) => l.from === s.value)) ?? sources[0]).value as DraftSource }] })}>
          <Plus size={13} aria-hidden="true" />Never before another date
        </button>
      )}
      <div>
        <p className={FIELD_LABEL}>Start</p>
        <div className="flex items-start gap-2">
          {startChoice === 'work' && (
            <NumberInput className="w-20 flex-shrink-0" aria-label={`${label}: working days it takes`} value={due.workDays ?? 1} min={1} max={WORK_DAYS_MAX} precision={0} showButtons={false}
              onChange={(value) => { if (value !== '' && value >= 1) update({ workDays: Math.round(value) }); }} />
          )}
          {(startChoice === 'before' || startChoice === 'after') && (
            <NumberInput className="w-20 flex-shrink-0" aria-label={`${label}: days to its start`} value={start.count} min={1} max={LAG_DAYS_MAX} precision={0} showButtons={false}
              onChange={(value) => { if (value !== '' && value >= 1) update({ startInDays: daysOfParts(startChoice, value) }); }} />
          )}
          <Select ariaLabel={`${label}: when it starts`} className="min-w-0 flex-1" value={startChoice} options={startOptions}
            onChange={(value) => update(value === 'work' ? { workDays: 5, startInDays: null } : { workDays: null, startInDays: value === 'none' ? null : daysOfParts(value as DueWhen, start.count) })} />
        </div>
        {(startChoice === 'before' || startChoice === 'after' || startChoice === 'on') && (
          <p className="mt-1 text-xs text-zinc-400">Counted from {names.source(dateSource(step.anchorUid ?? draft.keyDates[0].uid))}.</p>
        )}
      </div>
    </div>
  );
}
