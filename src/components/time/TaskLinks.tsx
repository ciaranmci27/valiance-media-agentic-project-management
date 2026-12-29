'use client';

import { useId, useRef, useState, type KeyboardEvent } from 'react';
import { Check, Link2, Plus, Search, X } from 'lucide-react';
import { MENU, MENU_ITEM } from '@/components/tasks/TaskFields';
import { Popover } from '@/components/ui/Popover';
import { TextInput } from '@/components/ui/inputs/TextInput';
import type { TaskChoice } from './time-form';

const SUGGESTIONS = 3;
/** Rows the menu draws at once; the search reaches the rest. */
const WINDOW = 50;
const FOCUS = 'focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500';

/**
 * The tasks time was spent on: each one named in full with a way to take it
 * off, the likely ones in one tap while none is linked (on a phone they open
 * the menu instead), and a search for the rest. Every pick is handed over at once.
 */
export function TaskLinks({ options: given, value, onChange, readOnly = false, className = '' }: {
  options: TaskChoice[];
  value: string[];
  onChange: (ids: string[]) => void;
  readOnly?: boolean;
  className?: string;
}) {
  const listId = useId();
  const anchor = useRef<HTMLButtonElement>(null);
  // The list as it was on opening, so a pick never moves the rows under the pointer. Null while closed.
  const [menu, setMenu] = useState<TaskChoice[] | null>(null);
  // Taken off here: one tap puts it back, also a removed task the choices leave out.
  const [removed, setRemoved] = useState<TaskChoice[]>([]);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);

  const options = [...given, ...removed.filter((task) => !given.some((one) => one.value === task.value))];
  const linked = value.map((id) => options.find((task) => task.value === id)).filter((task): task is TaskChoice => !!task);
  if (readOnly ? !linked.length : !options.length) return null;

  const back = readOnly ? [] : removed.filter((task) => !value.includes(task.value));
  const suggested = readOnly || linked.length ? [] : options.filter((task) => task.suggested && !back.some((one) => one.value === task.value)).slice(0, Math.max(SUGGESTIONS - back.length, 0));
  const needle = query.trim().toLowerCase();
  const choices = menu ?? [];
  const matches = needle ? choices.filter((task) => `${task.label} ${task.detail ?? ''}`.toLowerCase().includes(needle)) : choices;
  const shown = matches.slice(0, WINDOW);

  const toggle = (id: string) => {
    const off = linked.find((task) => task.value === id);
    // Kept once it is linked again: a refused save takes the link off again.
    if (off) setRemoved((before) => [...before.filter((task) => task.value !== id), off]);
    onChange(value.includes(id) ? value.filter((one) => one !== id) : [...value, id]);
  };
  const close = () => { setMenu(null); anchor.current?.focus(); };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Enter') {
      // Never the form around it.
      event.preventDefault();
      if (shown[active]) { toggle(shown[active].value); setQuery(''); setActive(0); }
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const next = Math.min(Math.max(active + (event.key === 'ArrowDown' ? 1 : -1), 0), shown.length - 1);
      setActive(Math.max(next, 0));
      document.getElementById(`${listId}-${next}`)?.scrollIntoView({ block: 'nearest' });
    }
  };

  return (
    <div className={`flex min-w-0 flex-wrap items-center gap-1.5 ${className}`} role="group" aria-label="Linked tasks">
      {linked.map((task) => (
        <span key={task.value} className={`inline-flex h-7 max-w-full items-center gap-1 rounded-full bg-white/[0.06] pl-2.5 text-xs text-zinc-200 ${readOnly ? 'pr-2.5' : 'pr-1'}`}>
          <span className="truncate">{task.label}</span>
          {!readOnly && (
            <button type="button" onClick={() => toggle(task.value)} aria-label={`Unlink ${task.label}`} className={`flex-shrink-0 rounded-full p-1 text-zinc-400 transition-colors hover:bg-white/[0.08] hover:text-zinc-100 ${FOCUS}`}>
              <X size={12} aria-hidden="true" />
            </button>
          )}
        </span>
      ))}
      {[...back, ...suggested].map((task) => (
        <button
          key={task.value} type="button" onClick={() => toggle(task.value)} aria-label={`Link ${task.label}`}
          className={`${back.includes(task) ? 'inline-flex' : 'hidden sm:inline-flex'} h-7 max-w-60 items-center gap-1 rounded-full border border-dashed border-white/[0.14] pl-2 pr-2.5 text-xs text-zinc-400 transition-colors hover:border-white/[0.24] hover:bg-white/[0.04] hover:text-zinc-200 ${FOCUS}`}
        >
          <Plus size={12} className="flex-shrink-0" aria-hidden="true" />
          <span className="truncate">{task.label}</span>
        </button>
      ))}
      {!readOnly && (
        <button
          ref={anchor} type="button" aria-haspopup="dialog" aria-expanded={!!menu}
          onClick={() => { setQuery(''); setActive(0); setMenu(menu ? null : options); }}
          className={`inline-flex h-7 items-center gap-1.5 rounded-full px-2 text-xs font-medium max-sm:-ml-2 text-zinc-400 transition-colors hover:bg-white/[0.06] hover:text-zinc-100 ${FOCUS}`}
        >
          <Link2 size={13} aria-hidden="true" />
          {linked.length ? 'Link another' : suggested.length ? <><span className="sm:hidden">Link a task</span><span className="hidden sm:inline">Other task</span></> : 'Link a task'}
        </button>
      )}
      <Popover anchorRef={anchor} open={!!menu} onClose={close} align="start" width={340} className={MENU}>
        <div className="px-2 pb-1 pt-1">
          <TextInput
            value={query} onChange={(words) => { setQuery(words); setActive(0); }} onKeyDown={onKeyDown}
            placeholder="Search tasks" leftIcon={Search} autoFocus aria-label="Search tasks"
          />
        </div>
        <div role="listbox" aria-multiselectable aria-label="Tasks" className="max-h-72 overflow-y-auto">
          {shown.map((task, i) => {
            const on = value.includes(task.value);
            return (
              <button
                key={task.value} id={`${listId}-${i}`} type="button" role="option" aria-selected={on}
                onClick={() => toggle(task.value)} onMouseMove={() => { if (active !== i) setActive(i); }}
                className={`${MENU_ITEM} ${i === active ? 'bg-white/[0.06]' : ''} ${on ? 'text-white' : 'text-zinc-300'}`}
              >
                <span className="min-w-0 flex-1">
                  <span className="block truncate">{task.label}</span>
                  {task.detail && <span className="block text-xs text-zinc-400 wrap-anywhere">{task.detail}</span>}
                </span>
                {task.done && <span className="flex-shrink-0 text-xs text-zinc-400">Done</span>}
                <Check size={14} className={`flex-shrink-0 ${on ? 'text-brand-300' : 'invisible'}`} aria-hidden="true" />
              </button>
            );
          })}
          {!shown.length && <p className="px-3 py-2 text-sm text-zinc-400">Nothing matches.</p>}
          {matches.length > WINDOW && <p className="px-3 py-2 text-xs text-zinc-400">Search to find {matches.length - WINDOW} more.</p>}
        </div>
      </Popover>
    </div>
  );
}
