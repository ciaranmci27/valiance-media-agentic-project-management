'use client';

import { EmptyState } from '@/components/ui/EmptyState';
import { Button } from '@/components/ui/Button';
import { Pill } from '@/components/ui/Pill';
import { ProviderLogo } from '@/components/ui/ProviderLogo';
import { SettingsSectionHeader } from '@/components/settings/SettingsSectionHeader';
import { ICONS } from '@/lib/icons';
import { useRead } from '@/lib/query-cache';
import { formatAgo } from '@/lib/time-format';
import { addedSentence, type ImportCounts } from '@/lib/import/asana/types';
import { importStatusRead } from './import-data';

/**
 * Settings > Data: the way into Import from Asana, with where the last
 * import stands (live while one runs).
 */
/** What the last finished run did, in a few words. */
function lastSummary(counts: ImportCounts): string {
  const added = addedSentence(counts);
  const updated = addedSentence(counts, 'updated');
  if (added && updated) return `added ${added}, and updated ${updated}`;
  if (added) return `added ${added}`;
  if (updated) return `updated ${updated}`;
  return 'everything was already here';
}

export function AsanaImportSection() {
  const { data, failed, reload } = useRead(importStatusRead);
  const open = data?.open_job ?? null;
  const last = data?.last_job ?? null;
  const line = open
    ? `${open.status === 'paused' ? 'Paused' : 'Importing'}: ${open.progress.projects_done} of ${open.progress.projects_total} ${open.progress.projects_total === 1 ? 'project' : 'projects'} done.`
    : last?.status === 'finished'
      ? `Last import ${formatAgo(last.finished_at ?? last.started_at, { midSentence: true })}: ${lastSummary(last.counts)}.`
      : last
        ? `Last import ${formatAgo(last.started_at, { midSentence: true })} ${last.status === 'cancelled' ? 'was cancelled' : 'stopped partway'}. Import again to add the rest.`
        : data?.token.saved ? 'Asana is connected. Choose projects to bring over.' : 'Paste an Asana token, choose projects, and they come over with their tasks, comments and files.';

  return (
    <section id="asana-import" className="glass-card h-full rounded-xl p-4 lg:p-5 scroll-mt-6">
      <SettingsSectionHeader
        icon={ICONS.importData}
        title="Import from Asana"
        description="Run it as often as you like: it adds what is missing and updates tasks and comments from Asana, except anything changed here. It never removes anything."
        action={<Button href={open ? `/settings/import?job=${open.id}` : '/settings/import'} size="sm" variant={open ? 'secondary' : 'primary'} className="flex-shrink-0">{open ? 'Open' : 'Import'}</Button>}
      />
      {failed && !data ? <EmptyState compact variant="error" title="Could not load import status" onRetry={reload} /> : (
      <div className="mt-4 flex items-center gap-3 rounded-lg bg-white/[0.03] px-3 py-2.5">
        <ProviderLogo provider="asana" size="md" tile badge={open ? 'waiting' : last?.status === 'finished' ? 'done' : last ? 'problem' : null} decorative />
        <p className="min-w-0 flex-1 text-xs text-zinc-300">{data ? line : 'Loading'}</p>
        {open && <Pill tone={open.status === 'paused' ? 'waiting' : 'info'} dot>{open.status === 'paused' ? 'Paused' : 'Importing'}</Pill>}
      </div>
      )}
    </section>
  );
}
