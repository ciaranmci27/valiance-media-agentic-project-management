'use client';

import { Header } from '@/components/layout/Header';
import { Button } from '@/components/ui/Button';
import { useAuth } from '@/lib/auth-context';
import { useApp } from '@/lib/store';

/**
 * What a project page, or Projects, says while the workspace is set to
 * Home project only (Settings > Workspace > Projects): hidden, not deleted, with
 * the way back. Owners get Open Settings; anyone who can open the home
 * project gets a link to it, and anyone else (a guest) the Dashboard.
 */
export function HiddenByHomeOnly({ home, projectName }: {
  home: { id: string; name: string };
  /** The hidden project's name; left out on Projects itself. */
  projectName?: string;
}) {
  const { access } = useAuth();
  const { getProject, loading } = useApp();
  const isOwner = access?.role === 'owner';
  const canOpenHome = !!getProject(home.id);
  // Until the data is in, who can open the home project is unknown: say nothing yet.
  if (loading) return <div className="min-h-screen" aria-busy="true" />;
  const what = projectName ? `${projectName} is` : 'Your projects are';
  return (
    <div className="animate-fadeIn min-h-screen">
      <Header title={projectName ?? 'Projects'} subtitle="Workspace settings control which projects appear here." />
      <div className="p-6 text-center">
        <p className="text-zinc-400 mb-4">
          {what} hidden, not deleted: the workspace is set to Home project only.{' '}
          {isOwner ? 'Show your projects again from Settings.' : 'An Owner can show them again from Settings.'}
        </p>
        <div className="flex flex-wrap items-center justify-center gap-2">
          {isOwner && <Button href="/settings/workspace#projects-mode">Open Settings</Button>}
          {canOpenHome
            ? <Button variant="secondary" href={`/projects/${home.id}`}>Open {home.name}</Button>
            : <Button variant="secondary" href="/dashboard">Go to Dashboard</Button>}
        </div>
      </div>
    </div>
  );
}
