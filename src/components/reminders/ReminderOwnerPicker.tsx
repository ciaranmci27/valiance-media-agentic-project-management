'use client';

import { ChevronDown } from 'lucide-react';
import { useApp } from '@/lib/store';
import { useAuth } from '@/lib/auth-context';
import { canManageAllTasks } from '@/lib/access-control';
import { reminderOwnerChoices, type ReminderOwnerChoice } from '@/lib/reminders';
import { Avatar } from '@/components/ui/Avatar';
import { PickField } from '@/components/tasks/TaskFields';

/**
 * Who a reminder on a task or project can be for, as the signed-in person
 * may give it (lib/reminders.ts): null when it can only be their own.
 */
export function useReminderOwnerChoices(projectId: string | null | undefined, currentOwnerId?: string | null): ReminderOwnerChoice[] | null {
  const { team, getProject } = useApp();
  const { teamMemberId, access } = useAuth();
  const project = projectId ? getProject(projectId) : undefined;
  return reminderOwnerChoices({ meId: teamMemberId, canGiveOthers: canManageAllTasks(access), project, team, currentOwnerId });
}

/** "For me" or "For Mia", with their face: what the picker shows. */
export function reminderOwnerWords(choice: Pick<ReminderOwnerChoice, 'isMe' | 'name'>): string {
  return choice.isMe ? 'For me' : `For ${choice.name}`;
}

/**
 * The "For" picker: the assignee picker (PickField) as a small control that
 * sits with a reminder's other small controls. Picking saves at once.
 */
export function ReminderOwnerPicker({ choices, value, onChange, defaultOpen = false, onClose, variant = 'chip' }: {
  choices: ReminderOwnerChoice[];
  value: string;
  onChange: (ownerId: string) => void;
  defaultOpen?: boolean;
  onClose?: () => void;
  /** chip: in the composer's row of controls; meta: in a row's quiet meta line. */
  variant?: 'chip' | 'meta';
}) {
  const current = choices.find((c) => c.id === value) ?? choices[0];
  const trigger = variant === 'chip'
    ? 'inline-flex items-center gap-1.5 h-6 pl-1 pr-1.5 rounded-md text-xs text-zinc-300 hover:text-zinc-100 hover:bg-white/[0.06] transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500'
    : 'inline-flex items-center gap-1 rounded text-xs text-zinc-400 hover:text-zinc-200 hover:underline underline-offset-2 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500';
  return (
    <PickField
      label="Who it is for"
      multiple={false}
      canEdit
      className="min-w-0 max-w-full flex-shrink-0"
      triggerClassName={`max-w-full ${trigger}`}
      defaultOpen={defaultOpen}
      onClose={onClose}
      selected={[current.id]}
      display={(
        <>
          <Avatar name={current.name} src={current.avatar || undefined} size="xs" />
          <span className="truncate max-w-[10rem]">{reminderOwnerWords(current)}</span>
          {variant === 'chip' && <ChevronDown size={12} className="text-zinc-500 flex-shrink-0" aria-hidden="true" />}
        </>
      )}
      options={choices.map((c) => ({
        value: c.id,
        label: c.isMe ? 'Me' : c.name,
        leading: <Avatar name={c.name} src={c.avatar || undefined} size="xs" />,
        hint: c.isAgent ? 'Agent' : undefined,
      }))}
      onChange={(next) => { if (next[0] && next[0] !== value) onChange(next[0]); }}
    />
  );
}
