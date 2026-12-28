'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { useApp } from '@/lib/store';
import { useDemo } from '@/lib/demo-context';
import { useRead } from '@/lib/query-cache';
import { projectSectionsRead } from '@/lib/reads';
import { PROJECT_SECTION_LABEL } from '@/lib/project-sections';
import Modal from '@/components/ui/Modal';
import { Select } from '@/components/ui/inputs/Select';

export const fromSectionHref = (projectId: string, sectionId: string) => `/templates/new?project=${encodeURIComponent(projectId)}&section=${encodeURIComponent(sectionId)}`;

/** Picks a section of any project the person can open; its tasks become a new template's first draft. */
export function FromSectionDialog({ projectId: given, onClose, onDone }: { projectId: string | null; onClose: () => void; onDone?: () => void }) {
  const router = useRouter();
  const { visibleProjects } = useApp();
  const { isDemoMode } = useDemo();
  const [projectId, setProjectId] = useState(given ?? '');
  const [sectionId, setSectionId] = useState('');
  const sections = useRead(projectId ? projectSectionsRead(projectId, isDemoMode) : null);
  const projects = visibleProjects.filter((p) => p.status !== 'archived').sort((a, b) => a.name.localeCompare(b.name));
  const rows = [...(sections.data ?? [])].sort((a, b) => a.name.localeCompare(b.name));
  return (
    <Modal isOpen onClose={onClose} title={`From a ${PROJECT_SECTION_LABEL.lower}`} size="sm"
      primaryAction={{ label: 'Continue', disabled: !projectId || !sectionId, onClick: () => { onClose(); onDone?.(); router.push(fromSectionHref(projectId, sectionId)); } }}>
      <div className="space-y-4">
        <p className="text-sm text-zinc-400">Its tasks, people, waits and spacing become the steps. Nothing is saved until you say so.</p>
        {!given && (
          <Select label="Project" visibleLabel="Project" value={projectId} onChange={(value) => { setProjectId(value); setSectionId(''); }} placeholder="Pick a project" options={projects.map((p) => ({ value: p.id, label: p.name }))} searchable={projects.length > 8} />
        )}
        <Select label={PROJECT_SECTION_LABEL.singular} visibleLabel={PROJECT_SECTION_LABEL.singular} value={sectionId} onChange={setSectionId} disabled={!projectId || (!!sections.data && !rows.length)}
          placeholder={!projectId ? 'Pick a project first' : sections.data ? rows.length ? `Pick a ${PROJECT_SECTION_LABEL.lower}` : 'This project has none' : sections.failed ? 'Could not load them' : 'Loading'}
          options={rows.map((s) => ({ value: s.id, label: s.name }))} searchable={rows.length > 8} />
      </div>
    </Modal>
  );
}
