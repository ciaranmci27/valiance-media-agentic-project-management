'use client';

import { useRef, useState } from 'react';
import { Loader2, Plus, X } from 'lucide-react';
import type { Reminder } from '@/lib/types';
import { Button } from '@/components/ui/Button';
import { TextInput } from '@/components/ui/inputs/TextInput';
import { DateInput } from '@/components/ui/inputs/DateInput';
import { TimeInput } from '@/components/ui/inputs/TimeInput';
import { addDays, dayKey, nextMonday, type ReminderOwnerChoice } from '@/lib/reminders';
import { ReminderOwnerPicker } from './ReminderOwnerPicker';

export interface ReminderDraft {
  title: string;
  remind_on: string | null;
  remind_at: string | null;
  /** Someone else it is for; left out, it is the writer's own. */
  owner_id?: string;
}

export type AddReminder = (draft: ReminderDraft) => Promise<Reminder | undefined>;

const blank = { title: '', date: '', time: '', ownerId: '' };

// Each edit creates a new draft. A late confirmation only clears its own version.
export function settleReminderDraft(current: typeof blank, submitted: typeof blank, saved: boolean) {
  return saved && current === submitted ? blank : current;
}

interface ReminderComposerProps {
  onAdd: AddReminder;
  placeholder?: string;
  /** Start with the date row showing (the Reminders page). */
  expanded?: boolean;
  /** Focus the text field on mount (opened from an "Add reminder" row). */
  autoFocus?: boolean;
  /** Escape on an empty field calls this, to fold the composer away. */
  onCancel?: () => void;
  /** Who it can be for, me first (a reminder on a task or project, for someone who may name others): shows the For picker. */
  ownerChoices?: ReminderOwnerChoice[] | null;
}

/**
 * Type the step, press Enter. A date and a time are optional: the date row
 * appears once there is text, with one-tap Today / Tomorrow / Monday.
 */
export function ReminderComposer({ onAdd, placeholder = 'Add a reminder...', expanded = false, autoFocus = false, onCancel, ownerChoices }: ReminderComposerProps) {
  const [draft, setDraft] = useState(blank);
  const { title, date, time, ownerId } = draft;
  const [failed, setFailed] = useState<typeof blank | null>(null);
  const [saving, setSaving] = useState(false);
  const pending = useRef(false);
  const edit = (patch: Partial<typeof blank>) => {
    setDraft(current => ({ ...current, ...patch }));
    setFailed(null);
  };
  const setDate = (value: string) => edit(value ? { date: value } : { date: '', time: '' });
  const me = ownerChoices?.[0]?.id ?? '';
  const forId = ownerId || me;

  const showWhen = expanded || title.trim().length > 0 || !!date;
  const today = dayKey(new Date());
  const quick = [
    { label: 'Today', value: today },
    { label: 'Tomorrow', value: addDays(today, 1) },
    { label: 'Monday', value: nextMonday(new Date()) },
  ];

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim() || pending.current) return;
    pending.current = true;
    setSaving(true);
    setFailed(null);
    let saved = false;
    try {
      saved = !!(await onAdd({
        title: title.trim(),
        remind_on: date || null,
        remind_at: date && time ? `${time}:00` : null,
        ...(ownerChoices && forId && forId !== me ? { owner_id: forId } : {}),
      }));
    } catch {
      // Treat a rejected request like the store's unsuccessful result.
    } finally {
      pending.current = false;
      setSaving(false);
      setDraft(current => settleReminderDraft(current, draft, saved));
      if (!saved) setFailed(draft);
    }
  };

  return (
    <form onSubmit={submit} className="space-y-2">
      <div className="flex items-center gap-2">
        <TextInput
          value={title}
          onChange={title => edit({ title })}
          placeholder={placeholder}
          aria-label="New reminder"
          size="sm"
          className="flex-1 min-w-0"
          autoFocus={autoFocus}
          onKeyDown={(e) => {
            if (e.key === 'Escape' && onCancel && !saving && !title.trim()) {
              e.preventDefault();
              onCancel();
            }
          }}
        />
        <button
          type="submit"
          aria-label={saving ? 'Adding reminder' : 'Add reminder'}
          aria-busy={saving}
          disabled={saving || !title.trim()}
          className="p-1 rounded text-zinc-500 hover:text-brand-300 hover:bg-brand-500/15 disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-zinc-500 transition-colors flex-shrink-0 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
        >
          {saving
            ? <Loader2 size={16} className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
            : <Plus size={16} aria-hidden="true" />}
        </button>
      </div>

      {showWhen && (
        <div className="flex flex-wrap items-center gap-1.5">
          {quick.map((q) => (
            <button
              key={q.label}
              type="button"
              onClick={() => setDate(date === q.value ? '' : q.value)}
              aria-pressed={date === q.value}
              className={`px-2 py-1 rounded-md text-xs transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 ${
                date === q.value
                  ? 'bg-brand-500/20 text-brand-200'
                  : 'text-zinc-400 hover:text-zinc-200 hover:bg-white/[0.06]'
              }`}
            >
              {q.label}
            </button>
          ))}
          <DateInput
            value={date}
            onChange={setDate}
            placeholder="Pick a date"
            ariaLabel="Reminder date"
            size="sm"
            clearable
            className="w-36"
          />
          {date && (
            <div className="flex items-center gap-1">
              <TimeInput value={time} onChange={time => edit({ time })} placeholder="Any time" size="sm" minuteStep={15} className="w-28" />
              {time && (
                <button
                  type="button"
                  onClick={() => edit({ time: '' })}
                  aria-label="Remove the time"
                  className="p-1 rounded text-zinc-500 hover:text-zinc-300 hover:bg-white/[0.06] focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
                >
                  <X size={12} aria-hidden="true" />
                </button>
              )}
            </div>
          )}
          {!date && <span className="text-xs text-zinc-500">No date: it waits on the list.</span>}
          {ownerChoices && ownerChoices.length > 1 && (
            <div className="ml-auto">
              <ReminderOwnerPicker choices={ownerChoices} value={forId} onChange={ownerId => edit({ ownerId })} />
            </div>
          )}
        </div>
      )}
      {failed && (
        <div role="alert" className="flex flex-wrap items-center gap-2 text-xs text-red-300">
          {failed === draft ? (
            <>
              Could not add this reminder.
              <Button type="submit" variant="secondary" size="sm">Try again</Button>
            </>
          ) : 'The previous reminder could not be added. Your edits are still here.'}
        </div>
      )}
    </form>
  );
}
