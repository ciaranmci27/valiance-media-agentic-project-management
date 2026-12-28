'use client';

import { useEffect, useState } from 'react';
import { CalendarDays } from 'lucide-react';
import { WorkingDaysFields } from '@/components/projects/WorkingDaysFields';
import { SettingsSectionHeader } from '@/components/settings/SettingsSectionHeader';
import { AutoSave } from '@/components/ui/AutoSave';
import { EmptyState } from '@/components/ui/EmptyState';
import { workspaceApi } from '@/lib/agent-workspace';
import { useDemo } from '@/lib/demo-context';
import { invalidateTables, setReadData, useRead } from '@/lib/query-cache';
import { workspaceDaysRead } from '@/lib/reads';
import { NO_WORKSPACE_DAYS, sameDays, type WorkspaceDays, type WorkspaceDaysView } from '@/lib/working-days';

/**
 * Settings > Workspace > Working days (Owners only): the weekdays and
 * holidays project and template dates follow, until a project sets its own.
 * Changing them moves no task. A demo change lasts until reload.
 */
export function WorkingDaysSection({ onDirty }: { onDirty: (dirty: boolean) => void }) {
  const { isDemoMode } = useDemo();
  const key = workspaceDaysRead(isDemoMode);
  const read = useRead(key);
  const [draft, setDraft] = useState<WorkspaceDays | null>(null);
  const [saving, setSaving] = useState(false);
  const saved = read.data?.calendar ?? NO_WORKSPACE_DAYS;
  const value = draft ?? saved;
  const dirty = draft !== null && !sameDays(draft, saved);
  const migration = read.data?.ready === false;

  useEffect(() => {
    onDirty(dirty);
    return () => onDirty(false);
  }, [dirty, onDirty]);

  const save = async () => {
    const next = value;
    setSaving(true);
    try {
      const view: WorkspaceDaysView = isDemoMode ? { ready: true, calendar: next }
        : await workspaceApi<WorkspaceDaysView>('/api/workspace/working-days', { method: 'PUT', body: { calendar: next } });
      setReadData(key, () => view);
      if (!isDemoMode) invalidateTables(['business_settings']);
      setDraft((current) => (current && !sameDays(current, next) ? current : null));
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="glass-card @container rounded-xl p-4 lg:p-5" aria-labelledby="working-days-heading">
      <SettingsSectionHeader icon={CalendarDays} headingId="working-days-heading" title="Working days"
        description="What project and template dates follow. A project can set its own on its timeline." />
      {read.failed && !read.data ? <EmptyState variant="error" title="Couldn’t load the working days" onRetry={read.reload} />
        : !read.data ? <div aria-busy="true" aria-label="Loading working days" className="h-64 rounded-xl bg-white/[0.03] motion-safe:animate-pulse" />
        : (
          <>
            {migration && (
              <p role="status" className="mb-6 rounded-lg bg-amber-500/[0.14] px-3.5 py-3 text-sm text-amber-300">
                This needs the latest database update. Apply it from Settings &gt; Updates, then come back here.
              </p>
            )}
            <WorkingDaysFields value={value} disabled={migration} onChange={(patch) => setDraft({ ...value, ...patch })}
              unset={{ label: 'Decide by template', detail: 'Next working day where steps follow each other, otherwise left as it falls' }} />
            <AutoSave dirty={dirty} saving={saving} value={value} disabled={migration || !value.weekdays.length}
              message={!value.weekdays.length ? 'Choose at least one working day.' : undefined} onSave={save} onDiscard={() => setDraft(null)} />
          </>
        )}
    </section>
  );
}
