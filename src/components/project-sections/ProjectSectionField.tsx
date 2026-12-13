'use client';

import { Layers } from 'lucide-react';
import { useDemo } from '@/lib/demo-context';
import { useRead } from '@/lib/query-cache';
import { projectSectionsRead } from '@/lib/reads';
import { PROJECT_SECTION_LABEL, projectSectionStatusLabel, isOpenProjectSection, sortProjectSections } from '@/lib/project-sections';
import { DetailRow, PickField } from '@/components/tasks/TaskFields';
import { Tooltip } from '@/components/ui/Tooltip';

/**
 * The Section row of a task's details (the panel, a new task's draft):
 * the project's live sections to pick from, open ones first. A subtask
 * is always in its parent's, so it shows that one and cannot change it.
 * Left out when the project has none and the task is in none.
 */
export function ProjectSectionField({ projectId, value, onChange, canEdit, inheritedFromParent = false }: {
  projectId: string;
  value: string | null | undefined;
  onChange: (sectionId: string | null) => void;
  canEdit: boolean;
  /** A subtask: its parent's section, read only. */
  inheritedFromParent?: boolean;
}) {
  const { isDemoMode } = useDemo();
  const read = useRead(projectSectionsRead(projectId, isDemoMode));
  const all = sortProjectSections(read.data ?? []);
  // One in Trash reads as none.
  const current = value ? all.find((section) => section.id === value) ?? null : null;
  if (all.length === 0) return null;

  const options = [...all.filter(isOpenProjectSection), ...all.filter((section) => !isOpenProjectSection(section))];
  const display = current ? <span className="block truncate text-zinc-200">{current.name}</span> : null;

  return (
    <DetailRow icon={Layers} label={PROJECT_SECTION_LABEL.singular}>
      {inheritedFromParent ? (
        <Tooltip content={`A subtask is in its parent's ${PROJECT_SECTION_LABEL.lower}`} className="min-w-0 max-w-full">
          <span className="block truncate py-0.5">{display ?? <span className="text-zinc-500">None</span>}</span>
        </Tooltip>
      ) : (
        <PickField
          label={PROJECT_SECTION_LABEL.singular}
          multiple={false}
          canEdit={canEdit}
          display={display}
          emptyText="None"
          selected={current ? [current.id] : []}
          options={options.map((section) => ({
            value: section.id,
            label: section.name,
            hint: isOpenProjectSection(section) ? undefined : projectSectionStatusLabel(section.status),
          }))}
          onChange={([next]) => onChange(next ?? null)}
        />
      )}
    </DetailRow>
  );
}
