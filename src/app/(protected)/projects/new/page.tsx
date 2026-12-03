'use client';

import { Suspense, useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { ProjectSetupFlow } from '@/components/projects/setup/ProjectSetupFlow';
import { useApp } from '@/lib/store';
import { HiddenByHomeOnly } from '@/components/projects/HiddenByHomeOnly';

/** Set up a project: basics, brief, agents, people. Reads ?client= (from a contact), so it needs a Suspense boundary. */
export default function NewProjectPage() {
  const { homeOnly, getProject, loading } = useApp();
  const router = useRouter();
  // <name> only (Settings > Workspace > Projects): a new project would be
  // hidden at once, so setup opens the home project instead. Converting a
  // lead still makes one (its dialog says it stays hidden).
  const homeOnlyId = homeOnly && getProject(homeOnly.id) ? homeOnly.id : null;
  useEffect(() => {
    if (homeOnlyId) router.replace(`/projects/${homeOnlyId}`);
  }, [homeOnlyId, router]);
  // Whether someone can open the home project is known only once the data is in.
  if (homeOnlyId || (homeOnly && loading)) return <div className="min-h-screen" aria-busy="true" />;
  if (homeOnly) return <HiddenByHomeOnly home={homeOnly} />;
  return (
    <Suspense fallback={null}>
      <ProjectSetupFlow />
    </Suspense>
  );
}
