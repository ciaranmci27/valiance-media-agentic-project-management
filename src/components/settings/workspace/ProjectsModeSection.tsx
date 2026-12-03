'use client';

import { useState } from 'react';
import { FolderKanban } from 'lucide-react';
import { SettingsSectionHeader } from '@/components/settings/SettingsSectionHeader';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { RadioGroup } from '@/components/ui/inputs/RadioGroup';
import { toast } from '@/components/ui/Toast';
import { useBrand } from '@/lib/brand/context';
import { useDemo } from '@/lib/demo-context';
import { useApp } from '@/lib/store';
import { workspaceApi } from '@/lib/agent-workspace';
import { invalidateTables, setReadData, useRead } from '@/lib/query-cache';
import { projectsModeRead } from '@/lib/reads';
import {
  projectsModeConfirm, projectsModeConsequence, projectsModeLabel, projectsModeToast, SELECTABLE_PROJECTS_MODES,
  type ProjectsModeView, type SelectableProjectsMode,
} from '@/lib/home-project';

/**
 * Settings > Workspace (Owners only), under Features: whether the workspace
 * has a home project, a project named after it for work that belongs to no
 * client project yet (internal tasks, a lead's follow-up, reminders). The
 * choices name the concept ("home project"), since the project carries the
 * company's own name; the descriptions name it once.
 * Projects + home project (the default) shows it first in Projects and in
 * every project picker; Projects only hides it, never deletes it, and asks
 * first. Home project only shows nothing else: the sidebar lists the home
 * project's tabs in place of Projects, and the other projects are hidden,
 * not deleted (it asks first too). Coming back from it applies at once and
 * says what returned.
 */
export function ProjectsModeSection() {
  const { isDemoMode } = useDemo();
  const brand = useBrand();
  const { refreshData } = useApp();
  const read = useRead(projectsModeRead(isDemoMode));
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState<SelectableProjectsMode | null>(null);

  const state = read.data;
  const homeName = state?.home_project?.name || brand.name;
  const current: SelectableProjectsMode = state?.mode ?? 'projects_and_home';

  const save = async (mode: SelectableProjectsMode) => {
    setBusy(true);
    try {
      const next = await workspaceApi<ProjectsModeView>('/api/workspace/projects-mode', { method: 'PUT', body: { mode } });
      setReadData(projectsModeRead(isDemoMode), () => next);
      invalidateTables(['business_settings', 'projects', 'tasks']);
      // The home project and its tasks appear or disappear everywhere at once.
      await refreshData(['projects', 'tasks', 'businessSettings']);
      toast('success', projectsModeToast(current, next.mode, next.home_project?.name || homeName));
    } catch (error) {
      toast('error', error instanceof Error ? error.message : 'Could not change it. Try again.');
    } finally {
      setBusy(false);
    }
  };

  // Hiding anything asks first, with exactly what happens; showing applies at once.
  const choose = (mode: SelectableProjectsMode) => {
    if (mode === current) return;
    if (projectsModeConsequence(mode, homeName)) setConfirming(mode);
    else void save(mode);
  };

  const DESCRIPTIONS: Record<SelectableProjectsMode, string> = {
    projects_and_home: `Your home project comes first in Projects and in every project picker. It has no client portal or invoices, and time on it is internal. The Inbox files work with no matching project there.`,
    projects_only: 'Only your projects. The home project is hidden, not deleted.',
    home_only: `Only your home project. The sidebar lists its tabs in place of Projects, and every project picker offers it alone. Your other projects are hidden, not deleted.`,
  };
  const confirm = confirming ? projectsModeConfirm(confirming, homeName) : null;

  return (
    <section className="glass-card rounded-xl p-4 lg:p-5" aria-labelledby="projects-mode-heading">
      <SettingsSectionHeader
        icon={FolderKanban}
        headingId="projects-mode-heading"
        title="Projects"
        description={`A home project holds work that belongs to no client project yet: internal tasks, follow-ups and reminders. Yours is ${homeName}.`}
      />
      {!state ? (
        <p className="text-sm text-zinc-400" role="status">{read.failed ? 'Could not load the setting.' : 'Loading'}</p>
      ) : !state.ready ? (
        <p role="status" className="rounded-lg bg-amber-500/[0.14] px-3.5 py-3 text-sm text-amber-300">
          This needs the latest database update. Apply it from Settings &gt; Updates, then come back here.
        </p>
      ) : (
        <div className="space-y-4">
          <RadioGroup<SelectableProjectsMode>
            ariaLabel="Projects"
            value={current}
            onChange={choose}
            disabled={busy || isDemoMode}
            options={SELECTABLE_PROJECTS_MODES.map((mode) => ({
              value: mode,
              label: projectsModeLabel(mode),
              description: DESCRIPTIONS[mode],
            }))}
          />
          <p className="text-xs text-zinc-500">
            Rename {homeName} from its project settings. Until you do, it follows the workspace name in Brand.
          </p>
        </div>
      )}

      <ConfirmDialog
        isOpen={!!confirming}
        onClose={() => setConfirming(null)}
        onConfirm={() => {
          const mode = confirming;
          setConfirming(null);
          if (mode) void save(mode);
        }}
        title={confirm?.title ?? ''}
        message={confirming ? projectsModeConsequence(confirming, homeName) ?? '' : ''}
        confirmLabel={confirm?.action ?? ''}
        variant="default"
      />
    </section>
  );
}
