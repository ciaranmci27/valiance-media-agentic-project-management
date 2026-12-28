'use client';

import { useState } from 'react';
import { useDemo } from '@/lib/demo-context';
import { useRead } from '@/lib/query-cache';
import { sectionTemplateRead } from '@/lib/reads';
import { PROJECT_SECTION_LABEL } from '@/lib/project-sections';
import { Header, HeaderBack } from '@/components/layout/Header';
import { EmptyState } from '@/components/ui/EmptyState';
import { SkeletonRows } from '@/components/ui/Skeleton';
import { NewTemplatePage } from './TemplatePage';

/** A new template that starts as a section's tasks. Later changes to the section never touch what is being edited. */
export function NewFromSection({ projectId, sectionId }: { projectId: string; sectionId: string }) {
  const { isDemoMode } = useDemo();
  const read = useRead(sectionTemplateRead(projectId, sectionId, isDemoMode));
  const [first, setFirst] = useState(read.data);
  if (!first && read.data) setFirst(read.data);
  const made = first ?? read.data;
  if (made && made.template.items.length) return <NewTemplatePage starter={made.template} notes={made.notes} projectId={projectId} fromSection />;
  const label = PROJECT_SECTION_LABEL.lower;
  return (
    <div className="min-h-screen animate-fadeIn">
      <Header back={<HeaderBack href="/templates">Templates</HeaderBack>} title="New template" subtitle={`Made from a ${label} that went well.`} />
      <div className="px-4 pb-10 pt-5 lg:px-6">
        {made ? <EmptyState framed title={`This ${label} has no tasks`} description="A template needs at least one. Add tasks to it first, or start from scratch." />
          : read.failed ? <EmptyState framed variant="error" title={`Could not read the ${label}`} description="It may be in Trash, or you may need access to all its tasks." onRetry={read.reload} />
          : <div className="glass-card rounded-xl"><SkeletonRows label={`Reading the ${label}`} /></div>}
      </div>
    </div>
  );
}
