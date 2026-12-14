'use client';

import { useState } from 'react';
import { Eye } from 'lucide-react';
import { canManageAllTasks } from '@/lib/access-control';
import { useAuth } from '@/lib/auth-context';
import { useApp } from '@/lib/store';
import type { Task } from '@/lib/types';
import { projectPeople } from '@/components/projects/project-delivery';
import { Select } from '@/components/ui/inputs/Select';
import { DetailRow } from './TaskFields';

export function TaskReviewer({ task }: { task: Task }) {
  const { access } = useAuth();
  const { team, updateTask } = useApp();
  const [saving, setSaving] = useState(false);
  const editable = canManageAllTasks(access);
  if (!editable && !task.reviewer_id) return null;
  const people = projectPeople(team, { member_ids: task.assignee_ids });
  const current = people.find(person => person.id === task.reviewer_id);
  const missing = !current ? task.reviewer_id : null;
  const change = async (value: string) => {
    if (saving || !editable || (value && !people.some(m => m.id === value))) return;
    setSaving(true);
    try {
      await updateTask(task.id, { reviewer_id: value || null });
    } finally {
      setSaving(false);
    }
  };

  return (
    <DetailRow icon={Eye} label="Reviewer">
      {editable && (people.length || task.reviewer_id) ? (
        <Select ariaLabel="Reviewer" size="sm" compact value={task.reviewer_id ?? ''}
          ariaDisabled={saving} searchable={people.length > 7} onChange={value => void change(value)}
          options={[
            { value: '', label: 'No reviewer' },
            ...(missing ? [{ value: missing, label: 'Unavailable reviewer', disabled: true }] : []),
            ...people.map(m => ({ value: m.id, label: m.name })),
          ]} />
      ) : (
        <span className="text-sm text-zinc-400">{current?.name ?? (missing ? 'Unavailable reviewer' : 'Assign a person first')}</span>
      )}
    </DetailRow>
  );
}
