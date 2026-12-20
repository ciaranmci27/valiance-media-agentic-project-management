'use client';

import { Suspense } from 'react';
import { AsanaImportFlow } from '@/components/settings/import/AsanaImportFlow';
import { Header, HeaderBack } from '@/components/layout/Header';
import { EmptyState } from '@/components/ui/EmptyState';
import { useAuth } from '@/lib/auth-context';
import { useDemo } from '@/lib/demo-context';
import { hasPermission } from '@/lib/access-control';

/**
 * Import from Asana (Settings > Data): a guided flow on its own page, as
 * setting up a project is. Whoever holds Import data (Owners by default).
 * Reads ?job= (the summary notice links a run), so it needs Suspense.
 */
export default function ImportPage() {
  const { access } = useAuth();
  const { isDemoMode } = useDemo();
  if (!access) return <div className="min-h-screen" aria-busy="true" />;
  if (isDemoMode || !hasPermission(access, 'data.import')) {
    return (
      <div className="min-h-screen">
        <Header title="Import from Asana" subtitle="Bring projects, tasks, comments and files over from Asana."
          back={<HeaderBack href="/settings">Settings</HeaderBack>} />
        <EmptyState
          framed
          title={isDemoMode ? 'Importing is off in the demo' : 'Importing needs permission'}
          description={isDemoMode ? 'The demo workspace has no database to import into.' : 'Ask an Owner for Import data, or to run the import for you.'}
        />
      </div>
    );
  }
  return (
    <Suspense fallback={null}>
      <AsanaImportFlow />
    </Suspense>
  );
}
