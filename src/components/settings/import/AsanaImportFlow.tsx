'use client';

import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { Download, ExternalLink, Pause, Play, Trash2 } from 'lucide-react';
import { FlowShell, Stepper, StepPanel, StepFooter, type FlowStep } from '@/components/ui/Stepper';
import { ProviderLogo } from '@/components/ui/ProviderLogo';
import { Button } from '@/components/ui/Button';
import { Pill } from '@/components/ui/Pill';
import { Avatar } from '@/components/ui/Avatar';
import { EmptyState } from '@/components/ui/EmptyState';
import { ShowMore, SHOW_MORE_STEP } from '@/components/ui/ShowMore';
import { StatStrip } from '@/components/ui/StatStrip';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { Checkbox } from '@/components/ui/inputs/Checkbox';
import { PasswordInput } from '@/components/ui/inputs/PasswordInput';
import { Select, type SelectOption } from '@/components/ui/Select';
import { toast } from '@/components/ui/Toast';
import { Bone } from '@/components/projects/TabLayout';
import { AppKeyPointer } from '@/components/settings/SecretField';
import { loadRead, useRead, type Read } from '@/lib/query-cache';
import { formatAgo } from '@/lib/time-format';
import { ICONS } from '@/lib/icons';
import {
  addedSentence, countTotal, IMPORT_TYPE_LABELS, jobDone,
  type AsanaPreview, type ImportJobView, type ImportStatus,
} from '@/lib/import/asana/types';
import { workSentence, type ImportPeople, type ImportPerson } from '@/lib/import/asana/people-types';
import {
  importAction, importStatusRead, jobRead, peopleRead, pickImportPerson, previewRead, removeAsanaToken, resultsCsvHref, saveAsanaToken, startAsanaImport,
} from './import-data';

/**
 * Settings > Data > Import from Asana, as a guided flow (DESIGN.md Rule 18,
 * the FlowShell family): Connect (paste a token), Choose (projects), People
 * (who matches whom), Import (live progress, Pause, Resume, Cancel), Done
 * (what came over). It can run again any time: what is missing is added,
 * and tasks and comments already here are updated from Asana wherever
 * nobody changed them here (rows.ts has the rules). Nothing is removed.
 */

const STEPS: readonly FlowStep[] = [
  { key: 'connect', label: 'Connect' },
  { key: 'choose', label: 'Choose' },
  { key: 'people', label: 'Review' },
  { key: 'import', label: 'Import' },
  { key: 'done', label: 'Done' },
];
const TOKEN_HELP = 'https://app.asana.com/0/my-apps';
const PROJECTS_SHOWN = 24;
/** What has no place here, said once where projects are chosen. */
const NOT_IMPORTED = 'Not brought over: followers, likes, change history, status updates, portfolios, goals, forms and rules.';

export function AsanaImportFlow() {
  const router = useRouter();
  const search = useSearchParams();
  const status = useRead(importStatusRead);
  const [step, setStep] = useState(0);
  const [locked, setLocked] = useState(false);
  const [reached, setReached] = useState(0);
  const [workspaceId, setWorkspaceId] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [jobId, setJobId] = useState<string | null>(search.get('job'));

  const go = (index: number) => {
    setStep(index);
    setReached((r) => Math.max(r, index));
    if (typeof window !== 'undefined') window.scrollTo({ top: 0 });
  };

  // A run in progress (or the one a link names) opens on its progress.
  const openJob = status.data?.open_job ?? null;
  useEffect(() => {
    const id = jobId ?? openJob?.id ?? null;
    if (id && step < 3) {
      setJobId(id);
      setStep(3);
      setReached(4);
    }
    // Only when what is open changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openJob?.id, jobId]);

  const jobResult = useRead(jobId ? jobRead(jobId) : null);
  const job = jobResult.data ?? null;
  useEffect(() => {
    if (job && jobDone(job.status) && step === 3) go(4);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [job?.status]);

  const restart = () => {
    setJobId(null);
    setSelected(new Set());
    router.replace('/settings/import');
    // The preview's Imported marks changed with the run.
    void loadRead(previewRead(workspaceId), { force: true }).catch(() => undefined);
    setReached(1);
    go(1);
  };

  return (
    <FlowShell
      title="Import from Asana"
      subtitle="Bring projects, tasks, comments and files over from Asana."
      exitHref="/settings/data"
      exitLabel={step >= 3 ? 'Close' : 'Cancel'}
      stepper={<Stepper steps={STEPS} current={step} reached={jobId || !status.data?.token.saved ? 0 : selected.size ? reached : Math.min(reached, 1)} onJump={jobId || locked ? undefined : (i) => { if (i < 3) setStep(i); }} label="Import steps" />}
    >
      {status.loading ? (
        <StepSkeleton />
      ) : status.failed || !status.data ? (
        <EmptyState variant="error" title="Could not load the import" description="Check your connection, then try again." onRetry={status.reload} />
      ) : jobId && jobResult.failed && !job ? (
        <>
          <EmptyState variant="error" title="Could not load this import" onRetry={jobResult.reload} />
          <Button variant="secondary" href="/settings/data">Current import status</Button>
        </>
      ) : step === 0 ? (
        <ConnectStep status={status.data} busy={locked} setBusy={setLocked} onChanged={() => {
          setWorkspaceId(null);
          setSelected(new Set());
          setReached(0);
        }} onNext={() => go(1)} />
      ) : step === 1 ? (
        <ChooseStep workspaceId={workspaceId} onWorkspace={(id) => { setReached(1); setWorkspaceId(id); setSelected(new Set()); }} selected={selected} onSelected={setSelected} onBack={() => setStep(0)} onNext={() => go(2)} />
      ) : step === 2 ? (
        <PeopleStep locked={locked} setLocked={setLocked} workspaceId={workspaceId} selected={selected} onBack={() => setStep(1)} onStarted={(started) => { setJobId(started.id); router.replace(`/settings/import?job=${started.id}`); go(3); }} />
      ) : step === 3 ? (
        job ? <ProgressStep job={job} /> : <StepSkeleton />
      ) : job ? (
        <DoneStep job={job} onAgain={restart} />
      ) : <StepSkeleton />}
    </FlowShell>
  );
}

function StepSkeleton() {
  return (
    <div className="space-y-4" aria-busy="true">
      <Bone className="h-6 w-56" />
      <Bone className="h-4 w-96 max-w-full" />
      <Bone className="h-40 w-full" />
    </div>
  );
}

// ── Connect ──────────────────────────────────────────────────────────────

function ConnectStep({ status, onNext, busy, setBusy, onChanged }: {
  status: ImportStatus; onNext: () => void; busy: boolean; setBusy: (value: boolean) => void; onChanged: () => void;
}) {
  const [replacing, setReplacing] = useState(false);
  const [value, setValue] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const saved = status.token.saved;
  const editing = !saved || replacing;

  const save = async (event?: FormEvent) => {
    event?.preventDefault();
    if (!value.trim()) {
      setError('Paste your Asana token.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await saveAsanaToken(value.trim());
      onChanged();
      setValue('');
      setReplacing(false);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Not saved. Try again.');
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    setConfirmRemove(false);
    setBusy(true);
    try {
      await removeAsanaToken();
      onChanged();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Not removed. Try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <StepPanel stepKey="connect" title="Connect your Asana account" description="The import reads Asana with a personal access token. It is checked with Asana, saved encrypted, and never shown again.">
      {status.app_key !== 'set' && <div className="mb-5"><AppKeyPointer invalid={status.app_key === 'invalid'} lead={status.app_key === 'invalid' ? 'Your app key is not valid, so the token cannot be saved yet. ' : 'The token is saved encrypted with your app key: add it first. '} /></div>}
      <div className="glass-card rounded-xl p-4 lg:p-5">
        <div className="flex flex-wrap items-start gap-4">
          <ProviderLogo provider="asana" size="lg" tile badge={saved ? 'done' : status.token.unreadable ? 'problem' : null} decorative />
          <div className="min-w-[12rem] flex-1">
            <p className="text-sm font-semibold text-white">{saved ? 'Asana is connected' : status.token.unreadable ? 'Save your Asana token again' : 'Paste an Asana token'}</p>
            <p className="mt-0.5 text-xs text-zinc-400">
              {saved
                ? `Token saved ${status.token.saved_at ? formatAgo(status.token.saved_at, { midSentence: true }) : ''}. Asana sees what its owner sees.`
                : status.token.unreadable
                  ? 'It was saved under a different app key, so it cannot be read.'
                  : 'Use an account that can see every project you want to bring over.'}
            </p>
          </div>
          {saved && !replacing && (
            <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto sm:flex-shrink-0">
              <Button size="sm" variant="secondary" onClick={() => setReplacing(true)} disabled={busy || status.app_key !== 'set'}>Replace</Button>
              <Button size="sm" variant="ghost" icon={<Trash2 size={13} aria-hidden="true" />} onClick={() => setConfirmRemove(true)} disabled={busy}>{busy ? 'Removing' : 'Remove'}</Button>
            </div>
          )}
        </div>
        {editing && (
          <form onSubmit={(event) => void save(event)} className="mt-5 space-y-3 border-t border-white/[0.06] pt-5">
            <ol className="space-y-1.5 text-sm text-zinc-300">
              <li>1. In Asana, open <a href={TOKEN_HELP} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-medium text-brand-300 underline underline-offset-2 hover:decoration-2">My apps <ExternalLink size={12} aria-hidden="true" /></a> (Settings, then Apps, then Developer apps).</li>
              <li>2. Choose Create new token, name it for this app, and copy it.</li>
              <li>3. Paste it here.</li>
            </ol>
            <PasswordInput
              id="asana-token"
              label={saved ? 'New Asana token' : 'Asana token'}
              value={value}
              onChange={(next) => { setValue(next); setError(null); }}
              placeholder="Paste it here"
              autoComplete="off"
              spellCheck={false}
              disabled={busy || status.app_key !== 'set'}
              error={error ?? undefined}
            />
            <div className="flex flex-wrap items-center gap-2">
              <Button type="submit" size="sm" disabled={busy || status.app_key !== 'set'}>{busy ? 'Checking' : saved ? 'Save new token' : 'Connect Asana'}</Button>
              {replacing && <Button type="button" size="sm" variant="ghost" onClick={() => { setReplacing(false); setValue(''); setError(null); }} disabled={busy}>Cancel</Button>}
            </div>
          </form>
        )}
      </div>
      <StepFooter onNext={onNext} nextLabel="Choose projects" nextDisabled={!saved || busy || editing} error={saved || !editing ? error : null} />
      <ConfirmDialog
        isOpen={confirmRemove}
        onClose={() => setConfirmRemove(false)}
        onConfirm={() => { void remove(); }}
        title="Remove the token?"
        message="Imports stop reading Asana until a token is saved again. An import in progress pauses. What was imported stays."
        confirmLabel="Remove"
      />
    </StepPanel>
  );
}

// ── Choose ───────────────────────────────────────────────────────────────

function usePreview(workspaceId: string | null) {
  return useRead(previewRead(workspaceId));
}

function ChooseStep({ workspaceId, onWorkspace, selected, onSelected, onBack, onNext }: {
  workspaceId: string | null;
  onWorkspace: (id: string) => void;
  selected: Set<string>;
  onSelected: (next: Set<string>) => void;
  onBack: () => void;
  onNext: () => void;
}) {
  const preview = usePreview(workspaceId);
  const [shown, setShown] = useState(PROJECTS_SHOWN);
  const data = preview.data;
  const projects = data?.projects ?? [];
  const allSelected = projects.length > 0 && projects.every((p) => selected.has(p.id));
  const someSelected = projects.some((p) => selected.has(p.id));
  const toggle = (id: string) => {
    const next = new Set(selected);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    onSelected(next);
  };
  const tasks = projects.filter((p) => selected.has(p.id)).reduce((sum, p) => sum + (p.task_count ?? 0), 0);

  return (
    <StepPanel stepKey="choose" title="Choose what to bring over" description="Pick the Asana projects to import. Importing again adds missing work and updates tasks and comments unless you changed them here.">
      {preview.loading ? <StepSkeleton /> : preview.failed || !data ? (
        <EmptyState variant="error" title="Could not read Asana" description="Asana did not answer. Try again in a moment." onRetry={preview.reload} />
      ) : (
        <div className="space-y-4">
          {data.workspaces.length > 1 && (
            <div className="max-w-sm">
              <Select label="Asana workspace" value={data.workspace?.id ?? ''} onChange={onWorkspace} options={data.workspaces.map((w) => ({ value: w.id, label: w.name }))} />
            </div>
          )}
          {projects.length === 0 ? (
            <EmptyState framed title="No projects in this workspace" description="Projects this Asana account can see show here. Try another workspace or token." />
          ) : (
            <div className="glass-card overflow-hidden rounded-xl">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.06] px-4 py-3">
                <Checkbox
                  checked={allSelected}
                  indeterminate={!allSelected && someSelected}
                  onChange={() => onSelected(allSelected ? new Set() : new Set(projects.map((p) => p.id)))}
                  label={<span className="text-sm font-medium text-white">All {projects.length} projects</span>}
                />
                <span className="text-xs text-zinc-400 tabular-nums">{selected.size === 0 ? 'None chosen' : `${selected.size} chosen${tasks ? `, about ${tasks.toLocaleString('en-US')} tasks` : ''}`}</span>
              </div>
              <ul className="divide-y divide-white/[0.06]" aria-label="Asana projects">
                {projects.slice(0, shown).map((project) => (
                  <li key={project.id} className="flex items-center gap-3 px-4 py-3">
                    <Checkbox
                      checked={selected.has(project.id)}
                      onChange={() => toggle(project.id)}
                      className="min-w-0 flex-1"
                      label={<span className="block truncate text-sm text-white">{project.name}</span>}
                      description={<span className="text-[11px] text-zinc-500 tabular-nums">{project.task_count === null ? 'Task count not available' : `${project.task_count.toLocaleString('en-US')} ${project.task_count === 1 ? 'task' : 'tasks'}`}</span>}
                    />
                    <div className="flex flex-shrink-0 flex-wrap justify-end gap-1.5">
                      {project.archived && <Pill>Archived</Pill>}
                      {project.imported === 'yes' && <Pill tone="good" dot>Imported</Pill>}
                      {project.imported === 'deleted' && <Pill tone="waiting" dot>Deleted here</Pill>}
                    </div>
                  </li>
                ))}
              </ul>
              {projects.length > shown && (
                <div className="border-t border-white/[0.06] px-4 py-2">
                  <ShowMore shown={shown} total={projects.length} onMore={() => setShown((n) => n + SHOW_MORE_STEP)} />
                </div>
              )}
              <p className="border-t border-white/[0.06] px-4 py-2.5 text-xs text-zinc-400">{NOT_IMPORTED}</p>
            </div>
          )}
          {projects.some((p) => p.imported === 'deleted') && (
            <p className="text-xs text-zinc-400">A project marked Deleted here was imported and then deleted in this app: importing again leaves it deleted.</p>
          )}
        </div>
      )}
      <StepFooter onBack={onBack} onNext={onNext} nextLabel="Review import" nextDisabled={selected.size === 0} error={null}
        extra={selected.size === 0 && projects.length > 0 ? <span className="text-xs text-zinc-400">Choose at least one project</span> : undefined} />
    </StepPanel>
  );
}

// ── People ───────────────────────────────────────────────────────────────

const NOBODY = 'nobody';
const PEOPLE_HELP = 'Matched by email automatically. Pick a teammate for anyone else, or leave them as Nobody: their tasks come in unassigned and their comments say who wrote them.';

function PeopleStep({ workspaceId, selected, onBack, onStarted, locked, setLocked }: {
  locked: boolean;
  setLocked: (locked: boolean) => void;
  workspaceId: string | null;
  selected: Set<string>;
  onBack: () => void;
  onStarted: (job: ImportJobView) => void;
}) {
  const preview = usePreview(workspaceId);
  const workspace = preview.data?.workspace ?? null;
  const read = useMemo(() => (workspace ? peopleRead(workspace.id, [...selected]) : null), [workspace, selected]);
  const people = useRead(read);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [restore, setRestore] = useState(false);

  const [mapped, setMapped] = useState(new Set<string>());
  const [shown, setShown] = useState(SHOW_MORE_STEP);
  const headings = people.data?.sections ?? [];
  const projects = new Map(preview.data?.projects.map(p => [p.id, p.name]));
  const keyOf = (s: ImportPeople['sections'][number]) => JSON.stringify([s.project_id, s.section_id, s.name]);
  const choices = headings.filter(s => s.suggestion && mapped.has(keyOf(s)));
  const ready = !locked && selected.size > 0 && !!workspace && !!people.data && !people.loading && !people.failed && !preview.loading && !preview.failed;

  const start = async () => {
    const data = preview.data as AsanaPreview | undefined;
    if (!data?.workspace || !ready || busy) return;
    setBusy(true);
    setLocked(true);
    setError(null);
    try {
      const mappings = choices.map(({ project_id, section_id, name }) => ({ project_id, section_id, name }));
      onStarted(await startAsanaImport(data.workspace.id, [...selected], restore, mappings));
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'It did not start. Try again.');
      setBusy(false);
    } finally {
      setLocked(false);
    }
  };

  return (
    <StepPanel stepKey="people" title="Review import" description={PEOPLE_HELP}>
      {preview.loading || (read && people.loading) ? <StepSkeleton /> : !workspace || people.failed || !people.data || !read ? (
        <EmptyState variant="error" title="Could not read Asana" description="Asana did not answer. Try again in a moment." onRetry={workspace ? people.reload : preview.reload} />
      ) : (
        <>
          <PeoplePicker read={read} data={people.data} locked={locked} setLocked={setLocked} onError={setError} />
          <div className="glass-card mt-6 overflow-hidden rounded-xl">
            <div className="space-y-2 p-4">
              <h3 className="text-sm font-semibold text-white">Sections and task details</h3>
              <p className="text-sm text-zinc-400">New projects keep named sections in order. Only Asana completion marks tasks done. You can also use a heading to set an open status or a new task’s priority. A priority field takes precedence.</p>
              {preview.data?.projects.some(p => selected.has(p.id) && p.imported === 'yes') && (
                <p className="text-xs text-zinc-400">Repeat imports keep existing priorities and previous status choices. Older projects keep their original section rules. Tasks previously marked done by a Done heading can stay done even if Asana lists them as open.</p>
              )}
              <p className="text-xs text-zinc-400">Preview from project task lists. Nested tasks and empty sections may be missing. New tasks keep start dates and milestones on the schedule. Descriptions also show these details, due times, other projects and approvals.</p>
              {Object.entries(people.data.details ?? {}).map(([label, count]) => (
                <p key={label} className="text-xs text-zinc-400">{label} · {count} {count === 1 ? 'task' : 'tasks'}</p>
              ))}
              {!people.data.complete && <p role="status" className="text-xs text-amber-300">Asana returned a partial preview. Unseen headings follow the project’s existing import rules.</p>}
              {choices.length >= 500 && <p role="status" className="text-xs text-amber-300">Up to 500 headings can set task fields per run.</p>}
            </div>
            <ul className="divide-y divide-white/[0.06]">
              {headings.slice(0, shown).map(s => {
                const key = keyOf(s);
                const label = <span className="break-words text-sm text-white">{s.name} · {projects.get(s.project_id)} · {s.tasks} {s.tasks === 1 ? 'task' : 'tasks'}</span>;
                return (
                  <li key={key} className="px-4 py-3">
                    {s.suggestion && s.name.length <= 500 ? (
                      <Checkbox
                        checked={mapped.has(key)}
                        disabled={busy || (!mapped.has(key) && choices.length >= 500)}
                        onChange={checked => setMapped(current => {
                          const next = new Set(current);
                          if (checked) next.add(key);
                          else next.delete(key);
                          return next;
                        })}
                        label={label}
                        description={`Also set ${s.kind} to ${s.suggestion.replaceAll('_', ' ')}${s.kind === 'priority' ? ' on new tasks' : ''}`}
                      />
                    ) : label}
                    {s.conflict_count > 0 && (
                      <p className="mt-1 text-xs text-amber-300">{s.conflict_count} still open in Asana · {s.conflicts.join(', ')}{s.conflict_count > s.conflicts.length ? ' and more' : ''}</p>
                    )}
                  </li>
                );
              })}
            </ul>
            {headings.length > shown && <ShowMore shown={shown} total={headings.length} onMore={() => setShown(n => n + SHOW_MORE_STEP)} />}
          </div>
        </>
      )}
      <div className="mt-6 rounded-xl border border-white/[0.08] px-4 py-3">
        <Checkbox
          checked={restore}
          onChange={setRestore}
          label={<span className="text-sm text-white">Also bring back items deleted here</span>}
          description={<span className="text-xs text-zinc-400">Off: anything imported before and then deleted in this app stays deleted. On: it is imported again, in the projects you chose only. What you deleted stays in Trash.</span>}
        />
      </div>
      <StepFooter onBack={onBack} onNext={() => void start()} nextLabel={`Import ${selected.size} ${selected.size === 1 ? 'project' : 'projects'}`} busy={locked} busyLabel={busy ? "Starting" : "Saving assignment"} nextDisabled={!ready} error={error} />
    </StepPanel>
  );
}

/**
 * The people email matching misses, and anyone picked before, each with a
 * teammate or Nobody. A pick saves at once, with Undo, and every later
 * import uses it.
 */
function PeoplePicker({ read, data, locked, setLocked, onError }: {
  read: Read<ImportPeople>; data: ImportPeople; locked: boolean;
  setLocked: (locked: boolean) => void; onError: (message: string | null) => void;
}) {
  const available = useRef(false);
  useEffect(() => {
    available.current = !locked;
    return () => { available.current = false; };
  }, [locked]);
  const [shown, setShown] = useState(PROJECTS_SHOWN);
  const latest = useRef(data);
  useEffect(() => { latest.current = data; }, [data]);
  const options = useMemo<SelectOption[]>(() => [
    { value: NOBODY, label: 'Nobody', detail: 'Unassigned; comments name them' },
    ...data.members.map((m) => ({ value: m.id, label: m.name, detail: m.email, keywords: m.email })),
  ], [data.members]);
  const valueOf = (person: ImportPerson) => (person.pick ? person.pick.member?.id ?? NOBODY : person.email_match?.id ?? NOBODY);

  const choose = async (person: ImportPerson, value: string) => {
    if (!available.current || value === valueOf(person)) return;
    available.current = false;
    setLocked(true);
    onError(null);
    const memberId = value === NOBODY ? null : value;
    const before = person.pick;
    const name = memberId ? data.members.find((m) => m.id === memberId)?.name ?? 'them' : null;
    try {
      await pickImportPerson(read, latest.current, person.id, memberId);
      toast('success', name ? `${person.name}'s work goes to ${name}` : `${person.name}'s work comes in unassigned`, {
        action: {
          label: 'Undo',
          onClick: () => {
            if (!available.current) {
              toast('error', 'Return to review and wait for any changes to finish before undoing.');
              return;
            }
            available.current = false;
            setLocked(true);
            onError(null);
            void pickImportPerson(read, latest.current, person.id, before ? before.member?.id ?? null : undefined)
              .catch(() => onError(`Could not undo the assignment for ${person.name}. Check the selection before importing.`))
              .finally(() => setLocked(false));
          },
        },
      });
    } catch (failure) {
      onError(`${person.name}: ${failure instanceof Error ? failure.message : 'Assignment not saved. Try again.'}`);
    } finally {
      setLocked(false);
    }
  };

  if (data.people.length === 0) {
    return (
      <EmptyState
        framed
        title="Everyone is matched"
        description={data.matched
          ? `${data.matched === 1 ? 'The 1 person' : `All ${data.matched} people`} with work in these projects ${data.matched === 1 ? 'matches' : 'match'} a teammate by email.`
          : 'Nobody has work in these projects in Asana, so there is no one to match.'}
      />
    );
  }

  return (
    <div className="glass-card overflow-hidden rounded-xl">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.06] px-4 py-3">
        <span className="text-sm font-medium text-white">{data.people.length === 1 ? '1 person to check' : `${data.people.length} people to check`}</span>
        {data.matched > 0 && <span className="text-xs text-zinc-400 tabular-nums">{data.matched === 1 ? '1 more matched by email' : `${data.matched} more matched by email`}</span>}
      </div>
      <ul className="divide-y divide-white/[0.06]" aria-label="Asana people">
        {data.people.slice(0, shown).map((person) => {
          const work = workSentence(person);
          return (
            <li key={person.id} className="flex flex-wrap items-center gap-3 px-4 py-3">
              <Avatar name={person.name} id={person.id} size="sm" />
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm text-white">{person.name}</p>
                <p className="truncate text-[11px] text-zinc-500 tabular-nums">{[person.email ?? 'No email in Asana', work].filter(Boolean).join(' · ')}</p>
              </div>
              <div className="w-full sm:w-60">
                <Select
                  disabled={locked}
                  ariaLabel={`Who ${person.name} is here`}
                  size="sm"
                  searchable={options.length > 8}
                  value={valueOf(person)}
                  onChange={(value) => void choose(person, value)}
                  options={options}
                />
              </div>
            </li>
          );
        })}
      </ul>
      {data.people.length > shown && (
        <div className="border-t border-white/[0.06] px-4 py-2">
          <ShowMore shown={shown} total={data.people.length} onMore={() => setShown((n) => n + SHOW_MORE_STEP)} />
        </div>
      )}
      {!data.complete && (
        <p className="border-t border-white/[0.06] px-4 py-2.5 text-xs text-zinc-400">Asana took too long to count every task, so counts are at least these.</p>
      )}
    </div>
  );
}

// ── Import ───────────────────────────────────────────────────────────────

/** Four numbers in one strip (Rule 16): subtasks count with tasks, links with files; dependencies are in the sentence above. */
function countsStats(job: ImportJobView) {
  const n = (type: keyof typeof IMPORT_TYPE_LABELS) => job.counts.added[type] ?? 0;
  const plain = (value: number) => value.toLocaleString('en-US');
  return [
    { label: 'Projects', value: plain(n('project')) },
    { label: 'Tasks', value: plain(n('task') + n('subtask')), context: n('subtask') ? `${plain(n('subtask'))} of them subtasks` : undefined },
    { label: 'Comments', value: plain(n('comment')) },
    { label: 'Files', value: plain(n('file') + n('link')), context: n('link') ? `${plain(n('link'))} as links` : undefined },
  ];
}

function ProgressStep({ job }: { job: ImportJobView }) {
  const [busy, setBusy] = useState<'pause' | 'resume' | 'cancel' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const running = job.status === 'running';
  const total = Math.max(job.progress.projects_total, 1);
  const pct = Math.min(100, Math.round((job.progress.projects_done / total) * 100));
  const updatedSoFar = countTotal(job.counts, 'updated');

  // Nobody is moving it (no scheduler on this install, or a worker ended):
  // while this page is open, it nudges the run on. The server ignores a
  // nudge while a worker holds it.
  useEffect(() => {
    if (!running || job.working || job.wait_until) return;
    const timer = window.setTimeout(() => { void importAction(job.id, 'resume', { nudge: true }).catch(() => undefined); }, 4000);
    return () => window.clearTimeout(timer);
  }, [running, job.working, job.wait_until, job.updated_at, job.id]);
  // Waiting on Asana: look again once the wait is over.
  useEffect(() => {
    if (!running || !job.wait_until) return;
    const ms = Math.max(1000, Date.parse(job.wait_until) - Date.now() + 1000);
    const timer = window.setTimeout(() => { void importAction(job.id, 'resume', { nudge: true }).catch(() => undefined); }, Math.min(ms, 5 * 60_000));
    return () => window.clearTimeout(timer);
  }, [running, job.wait_until, job.id]);

  const act = async (action: 'pause' | 'resume' | 'cancel') => {
    setConfirmCancel(false);
    setBusy(action);
    setError(null);
    try {
      await importAction(job.id, action);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'That did not work. Try again.');
    } finally {
      setBusy(null);
    }
  };

  return (
    <StepPanel stepKey="import" title={running ? 'Importing from Asana' : 'Import paused'} description={running ? 'It runs on its own in the background: you can close this page and come back. Nothing changed here is overwritten, and nothing is removed.' : 'Nothing is lost. Resume picks up where it stopped.'}>
      <div className="glass-card rounded-xl p-4 lg:p-5">
        <div className="flex flex-wrap items-start gap-4">
          <ProviderLogo provider="asana" size="lg" tile badge={running ? 'waiting' : 'problem'} decorative />
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <p className="text-sm font-semibold text-white">{job.workspace.name || 'Asana'}</p>
              {running ? <Pill tone="info" dot>{job.wait_until ? 'Waiting on Asana' : 'Importing'}</Pill> : <Pill tone="waiting" dot>Paused</Pill>}
            </div>
            <p className="mt-0.5 text-xs text-zinc-400 tabular-nums">
              {job.progress.projects_done} of {job.progress.projects_total} {job.progress.projects_total === 1 ? 'project' : 'projects'} done
              {job.progress.project_name && running && job.progress.projects_done < job.progress.projects_total ? `. Now: ${job.progress.project_name}` : ''}
              {job.progress.tasks_seen ? `. ${job.progress.tasks_seen.toLocaleString('en-US')} tasks read` : ''}
              {updatedSoFar ? `. ${updatedSoFar.toLocaleString('en-US')} updated from Asana` : ''}
            </p>
          </div>
          <div className="flex flex-shrink-0 flex-wrap items-center gap-2">
            {running
              ? <Button size="sm" variant="secondary" icon={<Pause size={13} aria-hidden="true" />} onClick={() => void act('pause')} disabled={busy !== null}>{busy === 'pause' ? 'Pausing' : 'Pause'}</Button>
              : <Button size="sm" icon={<Play size={13} aria-hidden="true" />} onClick={() => void act('resume')} disabled={busy !== null}>{busy === 'resume' ? 'Resuming' : 'Resume'}</Button>}
            <Button size="sm" variant="ghost" onClick={() => setConfirmCancel(true)} disabled={busy !== null}>Cancel import</Button>
          </div>
        </div>
        <div className="mt-4 h-1.5 overflow-hidden rounded-full bg-white/[0.06]" role="progressbar" aria-label="Projects done" aria-valuemin={0} aria-valuemax={job.progress.projects_total} aria-valuenow={job.progress.projects_done}>
          <div className="h-full rounded-full bg-brand-400 transition-[width] duration-500 motion-reduce:transition-none" style={{ width: `${Math.max(pct, running ? 3 : 0)}%` }} />
        </div>
        {job.message && <p className="mt-3 text-xs text-amber-300">{job.message}</p>}
        {error && <p role="alert" className="mt-3 text-xs text-red-300">{error}</p>}
      </div>
      <StatStrip className="mt-6" label="Added so far" stats={countsStats(job)} />
      <ConfirmDialog
        isOpen={confirmCancel}
        onClose={() => setConfirmCancel(false)}
        onConfirm={() => { void act('cancel'); }}
        title="Cancel this import?"
        message="It stops for good. What it already added stays, and a new import adds the rest."
        confirmLabel="Cancel import"
      />
    </StepPanel>
  );
}

// ── Done ─────────────────────────────────────────────────────────────────

function DoneStep({ job, onAgain }: { job: ImportJobView; onAgain: () => void }) {
  const [shown, setShown] = useState(20);
  const added = addedSentence(job.counts);
  const updated = addedSentence(job.counts, 'updated');
  const present = countTotal(job.counts, 'present');
  const deleted = countTotal(job.counts, 'deleted');
  const skippedLinks = job.counts.skipped?.dependency ?? 0;
  const nothingNew = !added && !updated && job.status === 'finished';
  const title = job.status === 'cancelled' ? 'Import cancelled' : job.status === 'failed' ? 'Import stopped partway' : nothingNew ? 'Everything is already here' : 'Imported from Asana';
  const lead = job.status === 'cancelled'
    ? `What it added stays${added ? `: ${added}` : ''}. Import again to add the rest.`
    : job.status === 'failed'
      ? `${job.message ?? 'It could not finish.'}${added ? ` It added ${added}.` : ''}`
      : nothingNew
        ? 'Nothing in the chosen projects is missing or out of date here. Run it again after more work lands in Asana.'
        : `${added ? `Added ${added}` : ''}${added && updated ? ', and updated ' : updated ? 'Updated ' : ''}${updated ?? ''}. Open Projects to see them.`;
  const ImportIcon = ICONS.importData;

  return (
    <StepPanel stepKey="done" title={title} description={lead}>
      <div className="glass-card rounded-xl p-4 lg:p-5">
        <div className="flex flex-wrap items-center gap-4">
          <ProviderLogo provider="asana" size="lg" tile badge={job.status === 'finished' ? 'done' : 'problem'} decorative />
          <div className="min-w-0 flex-1">
            <p className="text-sm font-semibold text-white">{job.workspace.name || 'Asana'}</p>
            <p className="mt-0.5 text-xs text-zinc-400">
              {job.projects.length} {job.projects.length === 1 ? 'project' : 'projects'} chosen{job.finished_at ? `, ${formatAgo(job.finished_at, { midSentence: true })}` : ''}
              {present ? `. ${present.toLocaleString('en-US')} ${present === 1 ? 'item was' : 'items were'} already here` : ''}{deleted ? `. ${deleted.toLocaleString('en-US')} left out, deleted here` : ''}
              {skippedLinks ? `. ${skippedLinks.toLocaleString('en-US')} ${skippedLinks === 1 ? 'dependency' : 'dependencies'} skipped: the other task was not imported` : ''}
            </p>
          </div>
          <div className="flex flex-shrink-0 flex-wrap items-center gap-2">
            <Button size="sm" variant="secondary" href={resultsCsvHref(job.id)} icon={<Download size={13} aria-hidden="true" />}>Download results</Button>
            <Button size="sm" variant="ghost" icon={<ImportIcon size={13} aria-hidden="true" />} onClick={onAgain}>Import again</Button>
          </div>
        </div>
      </div>
      {added && <StatStrip className="mt-6" label="Added" stats={countsStats(job)} />}

      {job.unmatched.length > 0 && (
        <section className="mt-6" aria-labelledby="import-unmatched">
          <h3 id="import-unmatched" className="text-sm font-semibold text-white">Not matched to anyone here</h3>
          <p className="mt-0.5 text-xs text-zinc-400">Their tasks are unassigned, and their comments start with their name. Add them in Team with the same email and import again: their tasks and comments move to them.</p>
          <ul className="glass-card mt-3 divide-y divide-white/[0.06] overflow-hidden rounded-xl">
            {job.unmatched.slice(0, 20).map((person) => (
              <li key={person.id} className="flex items-center gap-3 px-4 py-3">
                <Avatar name={person.name} id={person.id} size="sm" />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm text-white">{person.name}</p>
                  <p className="truncate text-[11px] text-zinc-500">{person.email ?? 'No email in Asana'}</p>
                </div>
                <span className="text-xs text-zinc-400 tabular-nums">{person.items} {person.items === 1 ? 'item' : 'items'}</span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {job.failure_count > 0 && (
        <section className="mt-6" aria-labelledby="import-failures">
          <h3 id="import-failures" className="text-sm font-semibold text-white">{job.failure_count.toLocaleString('en-US')} could not be imported</h3>
          <p className="mt-0.5 text-xs text-zinc-400">Each with its reason. The download has them all.</p>
          <ul className="glass-card mt-3 divide-y divide-white/[0.06] overflow-hidden rounded-xl">
            {job.failures.slice(0, shown).map((failure) => (
              <li key={`${failure.type}:${failure.id}`} className="px-4 py-3">
                <p className="text-sm text-white">{failure.name || `Asana ${failure.type} ${failure.id}`}</p>
                <p className="mt-0.5 text-[11px] text-zinc-500">{IMPORT_TYPE_LABELS[failure.type as keyof typeof IMPORT_TYPE_LABELS]?.one ?? failure.type}: {failure.reason}</p>
              </li>
            ))}
          </ul>
          {job.failures.length > shown && <ShowMore shown={shown} total={job.failures.length} onMore={() => setShown((n) => n + SHOW_MORE_STEP)} />}
        </section>
      )}
      <StepFooter onNext={() => { window.location.href = '/projects'; }} nextLabel="Open projects" />
    </StepPanel>
  );
}
