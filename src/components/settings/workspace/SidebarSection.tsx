'use client';

import { useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { PanelLeft, RotateCw } from 'lucide-react';
import { SettingsSectionHeader } from '@/components/settings/SettingsSectionHeader';
import { Button } from '@/components/ui/Button';
import { RadioGroup } from '@/components/ui/inputs/RadioGroup';
import { useDemo } from '@/lib/demo-context';
import { useRead } from '@/lib/query-cache';
import { useBrand } from '@/lib/brand/context';
import { SwitchRow } from './BrandSection';
import { OutcomeLine, type Outcome } from './OutcomeLine';
import { saveBrand, settingsFromBrand, workspaceBrandRead, type SidebarField, type SidebarInput } from './brand-settings';

const DESCRIPTION = 'What the sidebar shows under your logo, how it lists your projects and whether it shows Search, for everyone in the workspace.';

/** The line a change leaves, by what it changed to. */
function changedText<K extends SidebarField>(field: K, value: SidebarInput[K]): string {
  if (field === 'showNameUnderLogo') return value ? 'Your name now shows under the logo.' : 'Your name no longer shows under the logo.';
  if (field === 'sidebarProjects') return value === 'menu' ? 'Projects now opens a menu of your active projects.' : 'Projects now opens the Projects page.';
  if (field === 'sidebarSearch') return value ? 'Search now shows in the sidebar.' : 'Search no longer shows in the sidebar. Ctrl K or Cmd K still opens it.';
  return value ? 'Your active projects now show in the sidebar.' : 'Your active projects no longer show in the sidebar.';
}

/**
 * Settings > Workspace > Sidebar (Owners only): whether the name shows under
 * the logo, whether Projects opens its page or a menu, whether the
 * active projects get a section of their own, and whether Search shows. Each change saves at once and
 * leaves one line with Undo. It writes the same brand record as Brand, but
 * sends only the field it changed, so an unsaved Brand draft (or a Brand
 * save) never loses or overwrites it. How the logo itself renders (invert)
 * stays in Brand, beside the logos.
 */
export function SidebarSection() {
  const router = useRouter();
  const live = useBrand();
  const { isDemoMode } = useDemo();
  const read = useRead(isDemoMode ? null : workspaceBrandRead);

  const local = isDemoMode || read.data?.status === 'local';
  const migration = read.data?.status === 'migration' ? read.data.message : null;
  const ready = read.data?.status === 'ready' ? read.data.data : null;

  // The demo workspace has no database: its "saved" options live here.
  const [localValues, setLocalValues] = useState<Partial<SidebarInput>>({});
  // A change on its way to the server shows at once.
  const [pending, setPending] = useState<Partial<SidebarInput>>({});
  const [saving, setSaving] = useState(false);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  // Each change gets a number, so a slow save never overwrites the line of a newer one.
  const changeCount = useRef(0);

  const stored = local ? { ...settingsFromBrand(live), ...localValues } : ready?.settings;
  const values: SidebarInput | null = stored ? {
    showNameUnderLogo: pending.showNameUnderLogo ?? stored.showNameUnderLogo,
    sidebarProjects: pending.sidebarProjects ?? stored.sidebarProjects,
    sidebarActiveProjects: pending.sidebarActiveProjects ?? stored.sidebarActiveProjects,
    sidebarSearch: pending.sidebarSearch ?? stored.sidebarSearch,
  } : null;
  const locked = !!migration || saving;

  const UNDONE = 'Undone. The sidebar is back as it was.';
  const change = async <K extends SidebarField>(field: K, value: SidebarInput[K], previous: SidebarInput[K], text = changedText(field, value)) => {
    if (value === previous) return;
    const count = ++changeCount.current;
    // An undo is not undone again: its line has no Undo, like Brand's.
    const isUndo = text === UNDONE;
    const undo = isUndo ? undefined : () => { void change(field, previous, value, UNDONE); };
    if (local) {
      setLocalValues((current) => ({ ...current, [field]: value }));
      setOutcome({ tone: 'done', text: `${text} The demo workspace keeps it until you reload.`, onUndo: undo });
      return;
    }
    setPending((current) => ({ ...current, [field]: value }));
    setOutcome(null);
    setSaving(true);
    const result = await saveBrand({ [field]: value } as Partial<SidebarInput>);
    setSaving(false);
    setPending((current) => {
      const next = { ...current };
      delete next[field];
      return next;
    });
    if (count !== changeCount.current) return;
    if (result.ok) {
      setOutcome({ tone: 'done', text, onUndo: undo });
      router.refresh();
    } else if (result.migration) {
      setOutcome(null);
    } else {
      setOutcome({
        tone: 'error',
        text: `Not saved, so nothing changed. ${result.message}`,
        onRetry: () => { void change(field, value, previous, text); },
      });
    }
  };

  return (
    <section className="glass-card rounded-xl p-4 lg:p-5" aria-labelledby="sidebar-heading">
      <SettingsSectionHeader icon={PanelLeft} headingId="sidebar-heading" title="Sidebar" description={DESCRIPTION} />

      {!local && read.loading ? (
        <p className="text-sm text-zinc-400" role="status">Loading</p>
      ) : !local && read.failed ? (
        <div role="alert" className="flex flex-wrap items-center gap-3 rounded-lg bg-red-500/[0.1] px-3.5 py-3">
          <p className="min-w-0 flex-1 text-sm text-zinc-200">Couldn&apos;t load the sidebar options.</p>
          <Button size="sm" variant="secondary" onClick={read.reload} icon={<RotateCw size={13} aria-hidden="true" />}>Try again</Button>
        </div>
      ) : migration ? (
        <p role="status" className="rounded-lg bg-amber-500/[0.14] px-3.5 py-3 text-sm text-amber-300">
          {migration} The sidebar options can be set once the database is up to date.
        </p>
      ) : values ? (
        <>
          <ul className="divide-y divide-white/[0.06]">
            <SwitchRow
              label="Show the name under the logo"
              description="Prints your name in small letters under the logo, for a mark without words."
              checked={values.showNameUnderLogo}
              disabled={locked}
              onChange={(next) => { void change('showNameUnderLogo', next, values.showNameUnderLogo); }}
            />
            <li className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3 py-4">
              <div className="min-w-0 flex-1 basis-64">
                <p className="text-sm font-medium text-zinc-100">Projects item</p>
                <p className="mt-0.5 text-xs leading-relaxed text-zinc-400">
                  Page opens the Projects page, for many client projects. Menu folds every active project under Projects, so a team with a few opens one from anywhere.
                </p>
              </div>
              <RadioGroup
                ariaLabel="Projects item"
                orientation="horizontal"
                className="mt-0.5 flex-shrink-0"
                value={values.sidebarProjects}
                disabled={locked}
                onChange={(next) => { void change('sidebarProjects', next, values.sidebarProjects); }}
                options={[
                  { value: 'list', label: 'Page' },
                  { value: 'menu', label: 'Menu' },
                ]}
              />
            </li>
            <SwitchRow
              label="Show active projects"
              description="Lists your first five active projects in their own section below the menu, one click from any page."
              checked={values.sidebarActiveProjects}
              disabled={locked}
              onChange={(next) => { void change('sidebarActiveProjects', next, values.sidebarActiveProjects); }}
            />
            <SwitchRow
              label="Show Search"
              description="Puts Search under Notifications, for mouse and phone. Ctrl K or Cmd K opens search either way."
              checked={values.sidebarSearch}
              disabled={locked}
              onChange={(next) => { void change('sidebarSearch', next, values.sidebarSearch); }}
            />
          </ul>
          {outcome && <OutcomeLine outcome={outcome} busy={saving} className="mt-4" />}
        </>
      ) : null}
    </section>
  );
}
