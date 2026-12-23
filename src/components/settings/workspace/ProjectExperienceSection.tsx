'use client';

import { useState } from 'react';
import { PanelsTopLeft } from 'lucide-react';
import { useProjectExperience } from '@/components/projects/useProjectExperience';
import { AutoSave } from '@/components/ui/AutoSave';
import { SettingsSectionHeader } from '@/components/settings/SettingsSectionHeader';
import { EmptyState } from '@/components/ui/EmptyState';
import { Button } from '@/components/ui/Button';
import { ShowMore, SHOW_MORE_STEP } from '@/components/ui/ShowMore';
import { useAuth } from '@/lib/auth-context';
import { ProjectDefaultOptions } from './ProjectDefaultOptions';
import { audienceBreakdown, changeLayout, describeStart, optionChanges, workspaceEdit, type WorkspaceEdit } from './project-defaults';
import { RadioGroup } from '@/components/ui/inputs/RadioGroup';
import { Select } from '@/components/ui/inputs/Select';
import { useDiscardGuard } from '@/components/ui/useDiscardGuard';
import { compatibility, type WorkspaceDefaults } from '@/lib/project-experience';
import { useApp } from '@/lib/store';
import { useDemo } from '@/lib/demo-context';
import { formatDateTime } from '@/lib/time-format';
import { ProjectLayoutChoices, layoutChoices } from './ProjectLayoutChoices';
import { OutcomeLine } from './OutcomeLine';

type Audience = WorkspaceEdit['apply'];

export function ProjectExperienceSection() {
  const { teamMemberId, access } = useAuth();
  const { isDemoMode } = useDemo();
  if (!teamMemberId || access?.role !== 'owner' || access.status !== 'active') return null;
  return <WorkspaceEditor key={teamMemberId + '/' + isDemoMode} />;
}

function WorkspaceEditor() {
  const { data, failed, loading, reload, save, saving } = useProjectExperience();
  const { isDemoMode } = useDemo();
  const [draft, setDraft] = useState<WorkspaceEdit | null>(null);
  const [selection, setSelection] = useState<{ revision: number; apply: Audience; version?: string } | null>(null);
  const [actionError, setActionError] = useState('');
  const workspace = data?.workspace;
  const revision = workspace?.revision ?? 0;
  const history = workspace?.history.slice(0, -1).reverse() ?? [];
  const latest = workspace?.history.at(-1);
  const saved = latest?.defaults ?? compatibility;
  const defaults = draft?.defaults ?? saved;
  const selected = selection?.revision === revision ? selection : null;
  const apply = draft?.apply ?? selected?.apply ?? (latest?.from ? 'new' : 'all');
  const version = selected?.version ?? '';
  const restore = version === '0' ? compatibility : history.find(item => String(item.revision) === version)?.defaults;
  const stale = !!draft && draft.revision !== workspace?.revision;
  const unavailable = failed || !data?.ready;
  // Choices stay open while one saves: the next goes out right behind it.
  const locked = unavailable || (stale && !saving);
  const blocked = locked || saving;
  const discard = () => {
    setDraft(null);
    setSelection(null);
  };
  const { dialog } = useDiscardGuard(!!draft || saving, discard, undefined, { links: true, autoSave: true });

  const change = (patch: Partial<WorkspaceDefaults>) => {
    if (!workspace || locked) return;
    setActionError('');
    setSelection({ revision, apply });
    const next = { ...defaults, ...patch };
    // Going back to the saved choice is still a change while another one is on its way.
    setDraft(workspaceEdit(workspace, next, apply) ?? (saving ? { scope: 'workspace', revision, defaults: next, apply } : null));
  };

  const saveEdit = async () => {
    if (!draft || blocked) return false;
    const next = await save(draft);
    if (!next) return false;
    // A choice made meanwhile builds on the version just saved.
    setDraft(current => current && current !== draft ? workspaceEdit(next.workspace, current.defaults, current.apply) : null);
    return true;
  };

  // Applying an existing version to more projects or restoring history is a
  // separate decision. Never enqueue either action as an automatic retry.
  const applyVersion = async (value: WorkspaceDefaults) => {
    if (draft || blocked) return;
    setActionError('');
    if (await save({ scope: 'workspace', defaults: value, revision, apply })) {
      setSelection(null);
    } else {
      setActionError('Could not apply these defaults. Check the current version and try again.');
    }
  };

  return (
    <section className="glass-card @container rounded-xl p-4 lg:p-5" aria-labelledby="project-experience-heading">
      <SettingsSectionHeader
        icon={PanelsTopLeft}
        headingId="project-experience-heading"
        title="Project experience"
        description={isDemoMode ? 'Changes last until you reload this demo.' : 'Set the starting view for projects. Changes save automatically.'}
      />
      {!data && failed ? (
        <EmptyState variant="error" compact title="Could not load project defaults" onRetry={reload} retrying={loading} />
      ) : !data ? (
        <p role="status" className="text-sm text-zinc-400">Loading project defaults</p>
      ) : !data.ready ? (
        <p role="status" className="text-sm text-zinc-400">Apply the database update in Settings &gt; Updates to change project defaults.</p>
      ) : (
        <div className="space-y-5">
          <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
            <div className="min-w-0 flex-1 basis-64">
              <p className="text-sm font-medium text-zinc-100">Apply changes to</p>
              <AudienceImpact apply={apply} overrides={data.overrides} />
            </div>
            <RadioGroup<Audience>
              ariaLabel="Apply changes to" orientation="horizontal" value={apply} disabled={blocked || !!draft}
              onChange={next => {
                setActionError('');
                setSelection({ revision, apply: next });
              }}
              options={[{ value: 'new', label: 'New projects only' }, { value: 'all', label: 'New and existing projects' }]}
            />
            {latest?.from && apply === 'all' && !draft && !version && (
              <div className="basis-full">
                <Button type="button" variant="secondary" size="sm" disabled={blocked} onClick={() => void applyVersion(saved)}>
                  Apply to existing projects
                </Button>
              </div>
            )}
          </div>
          <div className="space-y-5 border-t border-white/[0.06] pt-5">
            <ProjectLayoutChoices value={defaults} disabled={locked}
              onChange={choice => change(changeLayout(defaults, layoutChoices[choice].defaults))} />
            <ProjectDefaultOptions defaults={defaults} blocked={locked} change={change} />
          </div>
          {revision > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 border-t border-white/[0.06] pt-4">
              <div className="min-w-0 flex-1 basis-48">
                <p className="text-sm font-medium text-zinc-100">Version history</p>
                <p className="mt-0.5 text-xs text-zinc-400">Version {revision} is current. Review an earlier version before restoring it.</p>
              </div>
              <div className="w-full @lg:max-w-72">
                <Select ariaLabel="Earlier version" value={version} placeholder="Choose a version" disabled={blocked || !!draft}
                  options={[
                    ...history.map(entry => ({ value: String(entry.revision), label: `Version ${entry.revision} · ${entry.defaults.layout} · ${entry.from ? 'New since ' + formatDateTime(entry.from) : 'New and existing projects'}` })),
                    { value: '0', label: 'Original defaults · Overview first' },
                  ]}
                  onChange={value => {
                    setActionError('');
                    setSelection({ revision, apply, version: value });
                  }} />
              </div>
              {restore && (
                <div className="basis-full space-y-2">
                  <p className="text-xs text-zinc-400">{optionChanges(saved, restore).join(' · ') || describeStart(restore)}</p>
                  <p className="text-xs text-zinc-400">
                    {apply === 'new' ? 'Restore for new projects only.' : 'Restore for new and existing projects. Custom settings stay in place.'}
                  </p>
                  <Button type="button" size="sm" variant="secondary" disabled={blocked || !!draft}
                    onClick={() => void applyVersion(restore)}>
                    Restore version
                  </Button>
                </div>
              )}
            </div>
          )}
          {actionError && <OutcomeLine outcome={{ tone: 'error', text: actionError }} />}
        </div>
      )}
      {failed && data && <OutcomeLine className="mt-4" outcome={{ tone: 'error', text: 'Could not refresh project defaults.', onRetry: reload }} />}
      <AutoSave dirty={!!draft} value={draft} saving={saving} disabled={blocked} delay={0}
        onDiscard={discard} onSave={saveEdit}
        message={stale ? 'Project defaults changed elsewhere. Discard your changes to load the latest version.'
          : failed || !data?.ready ? 'Project defaults are unavailable.' : undefined} />
      {dialog}
    </section>
  );
}

function AudienceImpact({ apply, overrides }: { apply: Audience; overrides?: string[] }) {
  const { visibleProjects, loading } = useApp();
  const [shown, setShown] = useState(SHOW_MORE_STEP);
  const counts = !loading && overrides ? audienceBreakdown(visibleProjects, overrides) : null;
  return (
    <div className="mt-0.5 space-y-1 text-xs leading-relaxed text-zinc-400">
      <p aria-live="polite">
        {apply === 'new' ? 'Existing projects keep their defaults.' : 'Each project keeps its custom settings. Only the defaults it follows change.'}
      </p>
      {apply === 'all' && (counts ? (
        <>
          <p>Visible projects · {counts.inherited} use all defaults · {counts.exceptions.length} with custom settings
            {counts.unavailable > 0 && ` · ${counts.unavailable} unavailable`}
          </p>
          {counts.exceptions.length > 0 && (
            <details>
              <summary className="cursor-pointer rounded text-zinc-200 focus-visible:ring-2 focus-visible:ring-brand-500">Projects with custom settings</summary>
              <ul className="mt-2 max-h-32 divide-y divide-white/[0.06] overflow-auto">
                {counts.exceptions.slice(0, shown).map(project => <li key={project.id} className="break-words py-1">{project.name}</li>)}
              </ul>
              <ShowMore shown={shown} total={counts.exceptions.length} onMore={() => setShown(shown + SHOW_MORE_STEP)} noun="projects" />
            </details>
          )}
        </>
      ) : <p>{loading ? 'Loading project counts' : 'Project counts unavailable.'}</p>)}
    </div>
  );
}
