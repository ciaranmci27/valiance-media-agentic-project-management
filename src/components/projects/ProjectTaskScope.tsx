'use client';

import { Check, UserRound } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { sentenceCase } from '@/components/ui/Pill';
import { NO_PROJECT_SECTION_FILTER_ID, UNASSIGNED_FILTER_ID } from '@/components/tasks/TaskFilterControl';
import { scopeOfFilter } from '@/lib/board-default';
import type { FilterState } from '@/lib/types';

export function ProjectTaskScope({ member, ids, onChange }: {
  member: string | null;
  ids: string[];
  onChange: (ids: string[]) => void;
}) {
  if (!member) return null;
  const mine = scopeOfFilter(ids, member) === 'mine';
  return (
    <Button type="button" variant={mine ? 'secondary' : 'ghost'} size="sm"
      aria-pressed={mine} onClick={() => onChange(mine ? [] : [member])}
      className="h-9 shrink-0 max-sm:px-2!" icon={mine ? <Check size={14} aria-hidden="true" /> : <UserRound size={14} aria-hidden="true" />}>
      Mine
    </Button>
  );
}

/** Search text and Mine are already visible. Name only the filters behind the button. */
export function TaskFilterSummary({ filters, member, team, sections, onClear }: {
  filters: FilterState;
  member: string | null;
  team: readonly { id: string; name: string }[];
  sections: ReadonlyMap<string, string>;
  onClear: () => void;
}) {
  const people = scopeOfFilter(filters.assigneeIds, member) ? [] : filters.assigneeIds.map(id =>
    id === UNASSIGNED_FILTER_ID ? 'Unassigned' : team.find(m => m.id === id)?.name ?? 'Unavailable member');
  const labels = [
    ...people,
    ...(filters.initiativeIds ?? []).map(id =>
      id === NO_PROJECT_SECTION_FILTER_ID ? 'No section' : sections.get(id) ?? 'Unavailable section'),
    ...filters.status.map(sentenceCase),
    ...filters.priority.map(value => sentenceCase(value) + ' priority'),
    ...filters.tags.map(tag => '#' + tag),
  ];
  if (!labels.length) return null;
  return (
    <div className="flex min-w-0 items-center gap-2 text-xs text-zinc-400">
      <span className="truncate">{labels.join(' · ')}</span>
      <Button type="button" className="shrink-0" size="sm" variant="ghost" onClick={onClear}>Clear filters</Button>
    </div>
  );
}
