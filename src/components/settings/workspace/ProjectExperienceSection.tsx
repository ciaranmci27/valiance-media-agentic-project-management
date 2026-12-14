'use client';

import { useRef, useState } from 'react';
import { PanelsTopLeft } from 'lucide-react';
import { useProjectExperience } from '@/components/projects/useProjectExperience';
import { SettingsSaveBar } from '@/components/settings/SettingsSaveBar';
import { SettingsSectionHeader } from '@/components/settings/SettingsSectionHeader';
import { EmptyState } from '@/components/ui/EmptyState';
import { Button } from '@/components/ui/Button';
import { ShowMore, SHOW_MORE_STEP } from '@/components/ui/ShowMore';
import { useAuth } from '@/lib/auth-context';
import { ProjectDefaultOptions } from './ProjectDefaultOptions';
import { audienceBreakdown, changeLayout, describeStart } from './project-defaults';
import { RadioGroup } from '@/components/ui/inputs/RadioGroup';
import { Select } from '@/components/ui/inputs/Select';
import { useDiscardGuard } from '@/components/ui/useDiscardGuard';
import { compatibility, type WorkspaceDefaults } from '@/lib/project-experience';
import { useApp } from '@/lib/store';
import { useDemo } from '@/lib/demo-context';
import { formatDateTime } from '@/lib/time-format';
import { ProjectLayoutChoices, layoutChoices, sameDefaults } from './ProjectLayoutChoices';
import { ProjectLayoutPreview } from './ProjectLayoutPreview';
import { OutcomeLine } from './OutcomeLine';

type Audience = 'all' | 'new';
interface Draft {
  revision: number;
  defaults: WorkspaceDefaults;
  apply: Audience;
}

export function ProjectExperienceSection() {
  const { teamMemberId, access } = useAuth();
  const { isDemoMode } = useDemo();
  if (!teamMemberId || access?.role !== 'owner') return null;
  return <WorkspaceEditor key={teamMemberId + '/' + isDemoMode} />;
}

function WorkspaceEditor() {
  const [open, setOpen] = useState(false);
  const section = useRef<HTMLElement>(null);
  const { data, failed, loading, reload, save, saving } = useProjectExperience();
  const { isDemoMode } = useDemo();
  const [draft, setDraft] = useState<Draft | null>(null);
  const [published, setPublished] = useState<string | null>(null);
  const workspace = data?.workspace;
  const latest = workspace?.history.at(-1);
  const saved = latest?.defaults ?? compatibility;
  const savedApply = latest?.from ? 'new' : 'all';
  const defaults = draft?.defaults ?? saved;
  const apply = draft?.apply ?? savedApply;
  const stale = !!draft && draft.revision !== workspace?.revision;
  const dirty = !!draft && (!sameDefaults(defaults, saved) || apply !== savedApply || stale);
  const discard = () => {
    setDraft(null);
    section.current?.querySelector<HTMLElement>('#project-experience-heading')?.focus();
  };
  const { dialog, requestClose } = useDiscardGuard(dirty, () => { setOpen(false); setDraft(null); }, 'Your project defaults have not been published.', { links: true });
  const blocked = stale || saving || failed || !data?.ready;

  const change = (next: Partial<WorkspaceDefaults>, audience = apply) => {
    if (!workspace || blocked) return;
    setPublished(null);
    const updated = { ...defaults, ...next };
    setDraft(sameDefaults(updated, saved) && audience === savedApply
      ? null : { revision: draft?.revision ?? workspace.revision, defaults: updated, apply: audience });
  };

  const publish = async () => {
    if (!dirty || !draft || blocked) return;
    if (await save({ scope: 'workspace', ...draft })) {
      discard();
      setOpen(false);
      setPublished(isDemoMode ? 'Published in this demo until reload.' : apply === 'new' ? 'Published for new projects.' : 'Published for all inheriting projects.');
    }
  };

  const history = open ? workspace?.history.slice(0, -1).reverse() ?? [] : [];
  const revision = workspace?.revision ?? 0;
  const summary = latest
    ? (latest.from ? 'New projects only' : 'All inheriting projects') + ' · ' + describeStart(saved)
    : 'Overview opens first. Projects keep their current behavior until you publish.';

  return (
    <section ref={section} className="glass-card @container rounded-xl p-4 lg:p-5" aria-labelledby="project-experience-heading">
      <SettingsSectionHeader
        icon={PanelsTopLeft}
        headingId="project-experience-heading"
        focusableHeading
        title="Project experience"
        description={data?.ready ? open ? 'Current defaults · ' + summary : summary : 'Choose how projects open.'}
        action={data?.ready && (
          <Button type="button" size="sm" variant="secondary" disabled={saving}
            aria-expanded={open} aria-controls="project-defaults-editor"
            onClick={() => {
              if (open) requestClose();
              else { setPublished(null); setOpen(true); }
            }}>
            {open ? 'Close editor' : 'Edit defaults'}
          </Button>
        )}
      />
      {!data && failed ? (
        <EmptyState variant="error" compact title="Could not load project defaults" onRetry={reload} retrying={loading} />
      ) : !data ? (
        <p role="status" className="text-sm text-zinc-400">Loading project defaults</p>
      ) : !data.ready ? (
        <p role="status" className="text-sm text-zinc-400">Apply the database update in Settings &gt; Updates to publish project defaults.</p>
      ) : (
        <div id="project-defaults-editor" hidden={!open}>
          {open && (
            <div className="grid items-start gap-6 @3xl:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)]">
              <div className="min-w-0 space-y-4">
                <ProjectLayoutChoices value={defaults} disabled={blocked}
                  onChange={choice => change(changeLayout(defaults, layoutChoices[choice].defaults))} />
                <div className="divide-y divide-white/[0.06] border-y border-white/[0.06]">
                  <ProjectDefaultOptions saved={saved} defaults={defaults} blocked={blocked} change={change} />
                  {revision > 0 && (
                    <details>
                      <summary className="cursor-pointer rounded-lg py-2 text-sm font-medium text-zinc-200 focus-visible:ring-2 focus-visible:ring-brand-500">
                        Version history · Version {revision} live
                      </summary>
                      <div className="pb-3 pt-2">
                        <Select size="sm" label="Preview an earlier version" value="" placeholder="Choose a version" disabled={blocked || dirty}
                          options={[
                            ...history.map(entry => ({ value: String(entry.revision), label: `Version ${entry.revision} · ${entry.defaults.layout} · ${entry.from ? 'New since ' + formatDateTime(entry.from) : 'All projects'}` })),
                            { value: '0', label: 'Original defaults · Overview first' },
                          ]}
                          onChange={value => {
                            const entry = history.find(item => String(item.revision) === value);
                            change(entry?.defaults ?? compatibility);
                          }}
                          helperText={dirty ? 'Publish or discard your changes to preview another version.'
                            : 'Restoring a version copies its settings. Choose which projects get them before publishing.'} />
                      </div>
                    </details>
                  )}
                </div>
                <RadioGroup<Audience>
                  label="Apply to" orientation="horizontal" value={apply} disabled={blocked}
                  onChange={next => change({}, next)}
                  options={[{ value: 'new', label: 'New projects only' }, { value: 'all', label: 'All inheriting projects' }]}
                />
                <PublishImpact apply={apply} overrides={data.overrides} pins={defaults.pins} />
              </div>
              <ProjectLayoutPreview defaults={defaults} />
            </div>
          )}
        </div>
      )}
      {published && <OutcomeLine className="mt-4" outcome={{ tone: 'done', text: published }} />}
      {stale && <OutcomeLine className="mt-4" outcome={{ tone: 'error', text: 'A new version was published. Discard your changes to load it.' }} />}
      {failed && data && <OutcomeLine className="mt-4" outcome={{ tone: 'error', text: 'Could not refresh project defaults.', onRetry: reload }} />}
      <SettingsSaveBar dirty={dirty} saving={saving} disabled={blocked} onDiscard={discard} onSave={publish}
        message={apply === 'new' ? 'New projects only' : 'All inheriting projects'} saveLabel="Publish" />
      {dialog}
    </section>
  );
}

function PublishImpact({ apply, overrides, pins }: { apply: Audience; overrides?: string[]; pins: boolean }) {
  const { visibleProjects, loading } = useApp();
  const [shown, setShown] = useState(SHOW_MORE_STEP);
  const counts = !loading && overrides ? audienceBreakdown(visibleProjects, overrides) : null;
  return (
    <div className="space-y-2 text-xs leading-relaxed text-zinc-400">
      <p aria-live="polite">
        {apply === 'new' ? 'Existing projects keep their defaults.' : 'New and existing projects use these defaults for options they haven’t set themselves.'}
        {' '}{pins ? 'Personal pins take priority.' : 'Personal pins are ignored.'}
      </p>
      {apply === 'all' && (counts ? (
        <>
          <p>Visible projects · {counts.inherited} inherit all settings · {counts.exceptions.length} have custom settings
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
      <p>Features, access, tasks and manual order stay the same.</p>
    </div>
  );
}
