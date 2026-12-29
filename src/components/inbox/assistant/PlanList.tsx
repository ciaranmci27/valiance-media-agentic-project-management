'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { AlarmClock, AlertTriangle, ArrowRight, AtSign, BellOff, CalendarSync, Check, ChevronDown, CircleCheckBig, ClipboardList, Folder, Link2, ListChecks, MessageSquareText, Paperclip, PencilLine, Undo2, UserPlus, type LucideIcon } from 'lucide-react';
import { Avatar } from '@/components/ui/Avatar';
import { Fold } from '@/components/ui/Fold';
import { Tooltip } from '@/components/ui/Tooltip';
import { DateInput } from '@/components/ui/inputs/DateInput';
import { Select } from '@/components/ui/inputs/Select';
import { ICONS } from '@/lib/icons';
import type { InboxPlanItem } from '@/lib/communications/inbox-types';
import type { PlanLine } from '@/lib/communications/live-plan';
import { FOCUS, LINK } from './AgentFace';
import { LINE_KIND_LABEL, clockWords, lineDate, lineDay, lineDetails, lineKind, lineName, lineWho, lineWords, withEdits, type LineKind } from './plan-words';
import type { PlanActions, PlanListProps } from './types';

/**
 * The plan, the same in the card and in the list's peek: a line for each
 * thing it would do, steps under their task. Click what is wrong: the date or
 * the person. Everything else about a line is in its details.
 */
export function PlanList({ lines, actions, peek = false, onHighlight, onShowInTranscript }: PlanListProps) {
  const changed = useChanged(lines);
  const line = (item: InboxPlanItem, step: boolean) => (
    <Line item={item} step={step} actions={actions} peek={peek} flash={changed.has(item.id) || actions.lit.has(item.id)} onHighlight={onHighlight} onShowInTranscript={onShowInTranscript} />
  );
  return (
    <ul>
      {lines.map(({ item, steps }) => (
        <li key={item.id}>
          {line(item, false)}
          {steps.length > 0 && (
            <ul className="pl-[26px]" aria-label={`Steps of ${lineName(item)}`}>
              {steps.map((step, index) => (
                <li key={step.id} className="relative">
                  {/* The curve from the task down to its step, and the line on to the next one. */}
                  <span aria-hidden="true" className="absolute -left-[18px] -top-[8px] h-[26px] w-3 rounded-bl-[9px] border-b border-l border-white/[0.13]" />
                  {index < steps.length - 1 && <span aria-hidden="true" className="absolute -left-[18px] bottom-0 top-0 border-l border-white/[0.13]" />}
                  {line(step, true)}
                </li>
              ))}
            </ul>
          )}
        </li>
      ))}
    </ul>
  );
}

const FLASH_MS = 2200;
const NONE: ReadonlySet<string> = new Set();

/** Lines the agent added or changed while the plan is on screen, for a moment. */
function useChanged(lines: readonly PlanLine[]): ReadonlySet<string> {
  const said = useMemo(() => new Map(lines.flatMap(({ item, steps }) => [item, ...steps]).map((item) => [item.id, JSON.stringify([
    item.label, item.title, item.due_date, item.remind_on, item.remind_at, item.suggested_assignee?.id, item.section?.id, item.body, item.changes,
  ])])), [lines]);
  const [seen, setSeen] = useState(said);
  const [changed, setChanged] = useState(NONE);
  if (said !== seen) {
    setSeen(said);
    const now = [...said].filter(([id, line]) => seen.get(id) !== line).map(([id]) => id);
    // A plan that was empty is new as a whole: nothing in it stands out.
    if (now.length && seen.size) setChanged(new Set(now));
  }
  useEffect(() => {
    if (!changed.size) return;
    const timer = window.setTimeout(() => setChanged(NONE), FLASH_MS);
    return () => window.clearTimeout(timer);
  }, [changed]);
  return changed;
}

/** A task is a clipboard here: the app's checkbox icon beside a tick reads as two checkboxes. */
const LINE_ICON: Record<LineKind, LucideIcon> = {
  task: ClipboardList, change: PencilLine, date: CalendarSync, comment: MessageSquareText, files: Paperclip, link: Link2,
  reminder: AlarmClock, reminder_done: CircleCheckBig, lead: ICONS.lead, contact: ICONS.contact, note: MessageSquareText,
  mail: AtSign, mute: BellOff, project: Folder, undo: Undo2, other: ListChecks,
};

/** What a line makes, at a glance, and in words on hover. Steps have none: they belong to the task above them. */
export function KindMark({ kind, on = true }: { kind: LineKind; on?: boolean }) {
  const Icon = LINE_ICON[kind];
  return (
    <Tooltip content={LINE_KIND_LABEL[kind]}>
      <span role="img" aria-label={LINE_KIND_LABEL[kind]} className={`flex h-5 w-4 flex-shrink-0 items-center justify-center text-zinc-400 transition-opacity ${on ? '' : 'opacity-50'}`}>
        <Icon size={15} aria-hidden="true" />
      </span>
    </Tooltip>
  );
}

const CHIP = 'relative -mx-0.5 rounded-md after:absolute after:-inset-y-1.5 after:inset-x-0 px-1 py-0.5 hover:bg-white/[0.07]';

function Line({ item: suggested, step, actions, peek, flash, onHighlight, onShowInTranscript }: {
  item: InboxPlanItem;
  step: boolean;
  actions: PlanActions;
  peek: boolean;
  flash: boolean;
  onHighlight?: (words: string | null) => void;
  onShowInTranscript?: (words: string) => void;
}) {
  const [more, setMore] = useState(false);
  const item = withEdits(suggested, actions.edits[suggested.id], (id) => actions.people.find((person) => person.id === id)?.name ?? null);
  const on = !actions.off.has(item.id);
  const name = lineName(item);
  const { before, name: about, after, extra } = lineWords(item);
  const editable = actions.canAct && !peek;
  const details = peek ? null : lineDetails(item);
  const failure = actions.failures[item.id];
  const point = (words: string | null) => onHighlight?.(words);
  const ink = !on ? 'text-zinc-500' : step ? 'text-zinc-300' : 'font-medium text-zinc-100';
  return (
    <div
      className={`group/line relative -mx-2 rounded-lg px-2 transition-colors ${flash ? 'bg-brand-500/[0.14] duration-700' : 'duration-150 hover:bg-white/[0.04]'}`}
      onMouseEnter={() => point(item.evidence)} onMouseLeave={() => point(null)} onFocus={() => point(item.evidence)} onBlur={() => point(null)}
    >
      <div className="flex items-start gap-2.5">
        {actions.canAct && <Tick name={name} on={on} going={actions.going} onToggle={() => actions.toggle(item.id)} />}
        <div className="flex min-w-0 flex-1 items-start gap-2 py-2">
          {!step && <KindMark kind={lineKind(item)} on={on} />}
          {/* Where the words would be left a sliver beside the date and the person, those go under them. */}
          <div className="flex min-w-0 flex-1 flex-wrap items-start gap-x-2 gap-y-1">
            <span className={`min-w-0 flex-1 basis-28 break-words text-sm leading-5 [overflow-wrap:anywhere] ${ink}`}>
              {before}{about && <b className="font-medium">{about}</b>}{after}
              {extra && <span className="font-normal text-zinc-400"> · {extra}</span>}
              {failure && <span className="block text-xs font-normal text-red-300">Did not go through: {failure}</span>}
            </span>
            <span className={`ml-auto flex h-5 flex-shrink-0 items-center gap-1.5 whitespace-nowrap text-xs leading-5 tabular-nums text-zinc-300 transition-opacity ${on ? '' : 'opacity-40'}`}>
              <LineWhen item={item} name={name} onEdit={editable ? (next) => actions.edit(item.id, next) : undefined} />
              <LinePerson item={item} name={name} actions={actions} editable={editable} />
              {details && (
                <button type="button" onClick={() => setMore((value) => !value)} aria-expanded={more} aria-label={`Details: ${name}`}
                  className={`relative -mr-1 flex h-5 w-5 items-center justify-center rounded text-zinc-500 after:absolute after:-inset-y-2.5 after:-left-1 after:-right-2 hover:text-white ${FOCUS}`}>
                  <ChevronDown size={14} className={`transition-transform motion-reduce:transition-none ${more ? 'rotate-180' : ''}`} aria-hidden="true" />
                </button>
              )}
            </span>
          </div>
        </div>
      </div>
      {details && (
        <Fold open={more}>
          <div className={`space-y-1.5 pb-3 pr-1 text-xs leading-5 [overflow-wrap:anywhere] ${actions.canAct ? 'pl-7' : step ? '' : 'pl-6'}`}>
            {details.text && <p className="max-w-[60ch] whitespace-pre-line text-zinc-300">{details.text}</p>}
            {details.check && (
              <p className="flex max-w-[60ch] items-start gap-1.5 text-amber-300">
                <AlertTriangle size={12} className="mt-1 flex-shrink-0" aria-hidden="true" />
                <span className="min-w-0"><span className="sr-only">Check this: </span>{details.check}</span>
              </p>
            )}
            {details.quote && (
              <p className="max-w-[60ch] rounded-md bg-brand-500/[0.07] px-2.5 py-1.5 text-zinc-300">
                “{details.quote}”
                {onShowInTranscript && <>{' '}<button type="button" onClick={() => onShowInTranscript(details.quote!)} className={LINK}>Show in transcript</button></>}
              </p>
            )}
            {(details.facts.length > 0 || details.taskHref) && (
              <p className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-zinc-400">
                {details.facts.map((fact) => <span key={fact}>{fact}</span>)}
                {details.taskHref && <Link href={details.taskHref} className={LINK}>Open task</Link>}
              </p>
            )}
          </div>
        </Fold>
      )}
    </div>
  );
}

/** A line's date: "Jan 8", or "Jan 4 to Jan 8" when it moves one. Click it to change it. */
function LineWhen({ item, name, onEdit }: { item: InboxPlanItem; name: string; onEdit?: (next: { due_date?: string | null; remind_on?: string | null; remind_at?: string | null }) => void }) {
  const date = lineDate(item);
  if (!date || (!date.to && !onEdit)) return null;
  const label = date.to ? lineDay(date.to) : '';
  const change = (value: string) => {
    if (!value && !date.clearable) return;
    // A reminder with no day has no time either; picking a day again brings the agent's time back.
    onEdit?.(date.field === 'due_date' ? { due_date: value || null } : { remind_on: value || null, remind_at: value ? undefined : null });
  };
  return (
    <>
      {date.from && <><span className="text-zinc-400">{lineDay(date.from)}</span><ArrowRight size={11} className="text-zinc-400" role="img" aria-label="to" /></>}
      {onEdit
        ? <DateInput aria-label={date.to ? `Date for ${name}, ${label}` : `Add a date to ${name}`} value={date.to ?? ''} onChange={change} compact={{ label }} clearable={date.clearable} inputClassName={CHIP} />
        : label}
      {date.to && date.time && <span className="text-zinc-400">{clockWords(date.time)}</span>}
    </>
  );
}

/** Who a line is for. A new task's person can be changed; a task that exists shows who has it. */
function LinePerson({ item, name, actions, editable }: { item: InboxPlanItem; name: string; actions: PlanActions; editable: boolean }) {
  const who = lineWho(item);
  const face = (id: string, personName: string) => <Avatar id={id} name={personName} src={actions.people.find((person) => person.id === id)?.avatar} size="xs" />;
  if (!editable || item.type !== 'create_task') {
    return who ? <Tooltip content={who.name}><span role="img" aria-label={who.name} className="flex">{face(who.id, who.name)}</span></Tooltip> : null;
  }
  const choices = actions.people.filter((person) => person.takesTasks || person.id === who?.id);
  return (
    <Select
      ariaLabel={who ? `Person for ${name}, ${who.name}` : `Give ${name} to someone`}
      value={who?.id ?? ''}
      onChange={(id) => actions.edit(item.id, { suggested_assignee_id: id || null })}
      options={choices.map((person) => ({ value: person.id, label: person.name, icon: face(person.id, person.name) }))}
      showChevron={false}
      triggerClassName="relative rounded-full! p-0 after:absolute after:-inset-x-1 after:-inset-y-2 hover:ring-2 hover:ring-white/20"
    >
      {who ? face(who.id, who.name) : (
        <span className="flex h-5 w-5 items-center justify-center rounded-full border border-dashed border-white/25 text-zinc-400"><UserPlus size={11} aria-hidden="true" /></span>
      )}
    </Select>
  );
}

/** Ticked is in, empty is out. Approving fills the ticks in. The whole left edge is the target, so it is easy to hit on a phone. */
export function Tick({ name, on, going, onToggle }: { name: string; on: boolean; going: boolean; onToggle: () => void }) {
  const look = going && on ? 'scale-110 bg-brand-500 text-white'
    : on ? 'bg-brand-500/25 text-brand-200 ring-1 ring-inset ring-brand-400/40 group-hover/tick:bg-brand-500/40'
      : 'text-transparent ring-[1.5px] ring-inset ring-white/25 group-hover/tick:ring-white/60';
  return (
    <button type="button" role="checkbox" aria-checked={on} aria-label={`Include: ${name}`} disabled={going} onClick={onToggle}
      className={`group/tick relative -my-0.5 flex h-10 w-[18px] flex-shrink-0 items-center justify-center self-start rounded after:absolute after:-inset-x-2.5 after:inset-y-0 ${FOCUS}`}>
      <span className={`flex h-[18px] w-[18px] items-center justify-center rounded-full transition-all duration-200 motion-reduce:transition-none ${look}`}>
        <Check size={11} strokeWidth={3} aria-hidden="true" />
      </span>
    </button>
  );
}
