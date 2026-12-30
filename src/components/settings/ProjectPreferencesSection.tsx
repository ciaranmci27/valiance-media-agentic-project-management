'use client';

import { useEffect, useRef } from 'react';
import Link from 'next/link';
import { PanelsTopLeft } from 'lucide-react';
import { useAuth } from '@/lib/auth-context';
import { PROJECT_SECTION_LABEL } from '@/lib/project-sections';
import { compatibility, type ExperienceData, type Preferences, type WorkspaceDefaults } from '@/lib/project-experience';
import { useProjectExperience } from '@/components/projects/useProjectExperience';
import { SettingsSectionHeader } from '@/components/settings/SettingsSectionHeader';
import { EmptyState } from '@/components/ui/EmptyState';
import { Bone, Skeleton } from '@/components/ui/Skeleton';
import { Select } from '@/components/ui/inputs/Select';
import { useInstantSave } from '@/components/ui/useInstantSave';

type Start = NonNullable<Preferences['start']>;
type Choice = { key: string; label: string; options: { value: string; label: string; start: Start }[] };

const by = `List by ${PROJECT_SECTION_LABEL.lower}`;
const CHOICES: Choice[] = [
  { key: 'landing', label: 'Projects open on', options: [
    { value: 'overview', label: 'Overview', start: { landing: 'overview' } },
    { value: 'tasks', label: 'Tasks', start: { landing: 'tasks' } },
  ] },
  { key: 'view', label: 'Task view', options: [
    { value: 'list-section', label: by, start: { layout: 'list', group: 'section' } },
    { value: 'list-status', label: 'List by status', start: { layout: 'list', group: 'status' } },
    { value: 'board', label: 'Board', start: { layout: 'board' } },
    { value: 'calendar', label: 'Calendar', start: { layout: 'calendar' } },
    { value: 'timeline', label: 'Timeline', start: { layout: 'timeline' } },
  ] },
  { key: 'scope', label: 'Show', options: [
    { value: 'everyone', label: 'Everyone’s tasks', start: { scope: 'everyone' } },
    { value: 'mine', label: 'My tasks', start: { scope: 'mine' } },
  ] },
  { key: 'done', label: 'Finished tasks', options: [
    { value: 'folded', label: 'Folded', start: { foldDone: true } },
    { value: 'shown', label: 'Shown', start: { foldDone: false } },
  ] },
];
const DEFAULT = 'workspace';

/** The option these settings mean, or undefined when they leave it open. */
function optionOf({ options }: Choice, start: Partial<WorkspaceDefaults>) {
  return options.find(option => (Object.entries(option.start) as [keyof Start, unknown][]).every(([key, value]) => start[key] === value));
}

/** The person's own start view for every project. A view changed inside one project is remembered there. */
export function ProjectPreferencesSection() {
  const { access } = useAuth();
  const { data, failed, loading, reload, save } = useProjectExperience();
  const choices = useInstantSave<string>('project-preferences');
  // Two quick changes: the second builds on what the first one saved.
  const latest = useRef<ExperienceData | undefined>(data);
  useEffect(() => { latest.current = data; }, [data]);
  const workspace = data?.workspace.history.at(-1)?.defaults ?? compatibility;
  const own = data?.member.settings.start ?? {};

  const choose = (choice: Choice, value: string) => void choices.save(choice.key, value, async () => {
    const now = latest.current;
    if (!now) return false;
    const start: Start = { ...now.member.settings.start };
    for (const key of choice.options.flatMap(option => Object.keys(option.start) as (keyof Start)[])) delete start[key];
    Object.assign(start, choice.options.find(option => option.value === value)?.start);
    const next = await save({ scope: 'member', revision: now.member.revision, settings: Object.keys(start).length ? { start } : {} });
    if (next) latest.current = next;
    return !!next;
  });

  return (
    <section id="project-view" className="glass-card @container scroll-mt-6 rounded-xl p-4 lg:p-5">
      <SettingsSectionHeader icon={PanelsTopLeft} title="Projects"
        description="How projects open for you. What you change inside a project is remembered for that project." />
      {!data && failed ? (
        <EmptyState variant="error" compact title="Could not load your preferences" onRetry={reload} retrying={loading} />
      ) : !data ? (
        <Skeleton label="Loading your preferences" className="grid gap-4 @sm:grid-cols-2">
          {CHOICES.map(choice => <Bone key={choice.key} className="h-14" />)}
        </Skeleton>
      ) : !data.ready ? (
        <p role="status" className="text-sm text-zinc-400">These choices need the latest database update.</p>
      ) : !workspace.pins ? (
        <p className="text-sm text-zinc-400">
          Your workspace sets how projects open for everyone.
          {access?.role === 'owner' && <> Turn on Allow personal choices in <Link href="/settings/workspace#project-experience" className="rounded font-medium text-brand-300 hover:text-brand-200 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500">Workspace settings</Link> to change that.</>}
        </p>
      ) : (
        <div className="grid gap-4 @sm:grid-cols-2">
          {CHOICES.map(choice => (
            <Select key={choice.key} label={choice.label}
              value={choices.value(choice.key, optionOf(choice, own)?.value ?? DEFAULT)}
              options={[{ value: DEFAULT, label: `Workspace default (${optionOf(choice, workspace)?.label ?? 'Board'})` },
                ...choice.options.map(({ value, label }) => ({ value, label }))]}
              onChange={value => choose(choice, value)} />
          ))}
        </div>
      )}
    </section>
  );
}
