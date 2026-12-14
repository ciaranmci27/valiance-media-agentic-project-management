'use client';

import { useRef, useState } from 'react';
import { useAuth } from '@/lib/auth-context';
import { useApp } from '@/lib/store';
import { canBeAssignedInProject, canManageAllTasks } from '@/lib/access-control';
import type { Task } from '@/lib/types';
import { Button } from '@/components/ui/Button';
import { DateInput } from '@/components/ui/inputs/DateInput';
import { TextInput } from '@/components/ui/inputs/TextInput';
import { PickField } from '@/components/tasks/TaskFields';

interface Draft {
  sectionId: string | null;
  title: string;
  date: string;
  people: string[];
}

/** Keep the draft with the project when the user looks at a different layout. */
export function useInlineProjectTask(projectId: string, assignMe: boolean, canCreate: boolean, sections: ReadonlyMap<string, string> | undefined, onCreated: (task: Task) => void) {
  const { team, addTask, getProject } = useApp();
  const { access, teamMemberId } = useAuth();
  const project = getProject(projectId);
  const canAssign = canManageAllTasks(access);
  const context = JSON.stringify([projectId, teamMemberId, canAssign, canCreate]);
  const [draft, setDraft] = useState<(Draft & { context: string }) | null>(null);
  const unavailable = draft?.sectionId && sections && !sections.has(draft.sectionId);
  if (draft && (draft.context !== context || unavailable)) setDraft(null);
  const [saving, setSaving] = useState(false);
  const pending = useRef(false);

  const begin = (sectionId: string | null) => {
    const me = team.find(m => m.id === teamMemberId);
    const people = teamMemberId && (!canAssign || (assignMe && me && project && canBeAssignedInProject(me, project))) ? [teamMemberId] : [];
    setDraft({ context, sectionId, people, title: '', date: '' });
  };
  if (!draft || !canCreate || draft.context !== context || unavailable) return { begin };
  const { sectionId, title, date, people } = draft;
  const assignable = team.filter(member => project && canBeAssignedInProject(member, project));
  const create = async () => {
    if (pending.current || !title.trim()) return;
    pending.current = true;
    setSaving(true);
    try {
      const result = await addTask({
        project_id: projectId, initiative_id: sectionId, title: title.trim(), status: 'todo',
        due_date: date || null, assignee_ids: people, description: '', priority: 'medium', tags: [],
        comments: [], acceptance_criteria: [], blocked_by_ids: [],
      });
      if (result) {
        setDraft(current => current === draft ? null : current);
        onCreated(result);
      }
    } finally {
      pending.current = false;
      setSaving(false);
    }
  };
  const cancel = () => setDraft(null);
  const form = (
    <form className="flex flex-wrap items-end gap-2 p-4" onSubmit={event => {
      event.preventDefault();
      void create();
    }}>
      <div className="min-w-48 basis-full sm:flex-1">
        <TextInput aria-label="New task name" autoFocus value={title} disabled={saving} onChange={title => setDraft({ ...draft, title })}
          onKeyDown={event => { if (event.key === 'Escape' && !event.defaultPrevented && !title.trim()) cancel(); }} placeholder="Task name" />
      </div>
      <div className="grid min-w-0 basis-full grid-cols-2 items-center gap-2 sm:basis-80">
        <DateInput value={date} onChange={date => setDraft({ ...draft, date })} disabled={saving} clearable placeholder="Add due date" ariaLabel="Task due date" />
        <PickField triggerClassName="block w-full truncate rounded-lg px-2 py-2 text-left text-sm hover:bg-white/[0.06]" label="Assignees" multiple
          selected={people} onChange={people => setDraft({ ...draft, people })} canEdit={canAssign && !saving}
          display={team.filter(m => people.includes(m.id)).map(m => m.name).join(', ') || 'Unassigned'}
          options={assignable.map(m => ({ value: m.id, label: m.name }))} />
      </div>
      <div className="ml-auto flex gap-2">
        <Button type="button" variant="ghost" disabled={saving} onClick={cancel}>Cancel</Button>
        <Button type="submit" disabled={saving || !title.trim()}>{saving ? 'Adding' : 'Add task'}</Button>
      </div>
    </form>
  );
  return { inline: { key: sectionId ?? 'none', form } };
}
