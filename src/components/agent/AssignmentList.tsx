'use client';

import { ShowMore } from '@/components/ui/ShowMore';
import { EmptyState } from '@/components/ui/EmptyState';
import { Pill } from '@/components/ui/Pill';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { ChevronDown, FolderKanban, LogOut, Pause, Play, Search, Trash2 } from 'lucide-react';
import { useApp } from '@/lib/store';
import { useAuth } from '@/lib/auth-context';
import { useDemo } from '@/lib/demo-context';
import { hasPermission } from '@/lib/access-control';
import { invalidateTables } from '@/lib/query-cache';
import {
  cleanSettings, settingsDefaults, settingsSummary, validateSettings, windowOf, INSTRUCTIONS_MAX,
} from '@/lib/agents-ui';
import { fieldErrorsFrom, workspaceApi, type ProjectAgentAssignment, type SettingsField, type SettingsValues } from '@/lib/agent-workspace';
import { Button } from '@/components/ui/Button';
import { TextInput } from '@/components/ui/inputs/TextInput';
import { Select } from '@/components/ui/inputs/Select';
import { RowActionsMenu, type RowAction } from '@/components/ui/RowActionsMenu';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { toast } from '@/components/ui/Toast';
import { DEMO_NOTICE } from '@/components/agent/profile/LimitsPanel';
import { PresencePill } from '@/components/agent/AgentAvatar';
import { InstructionsField, SettingsForm } from '@/components/agent/SettingsForm';

/**
 * An agent's setups (pm.project_agents) as a calm list that holds a hundred:
 * one row per project (template, status, a settings summary), opening in place to its template, settings form and instructions, saved
 * with one PUT. Pause and resume act at once; removing the setup leaves an
 * Undo line in place for a few seconds and keeps the agent's project access
 * (a paused setup asks first: without it the agent works the project again).
 * Taking it off the project (useTakeOffProject) removes that access too, so
 * it asks first. In the demo it says changes are not saved.
 */

const PAGE = 20;
/** How long the Undo line for a removed setup stays. */
const UNDO_MS = 10_000;

export type AssignmentRow = ProjectAgentAssignment & { project_id: string; project_name?: string };

/** A template a setup can follow: its key, name and settings form. */
export interface TemplateChoice { key: string; label: string; schema: SettingsField[] }

export interface AssignmentBodyInput {
  status?: 'active' | 'paused';
  template_key?: string | null;
  settings?: SettingsValues;
  instructions?: string;
}

export async function saveAssignment(projectId: string, agentId: string, body: AssignmentBodyInput) {
  await workspaceApi(`/api/workspace/projects/${encodeURIComponent(projectId)}/agents/${encodeURIComponent(agentId)}`, { method: 'PUT', body });
  invalidateTables(['project_agents']);
}

async function removeAssignment(projectId: string, agentId: string) {
  await workspaceApi(`/api/workspace/projects/${encodeURIComponent(projectId)}/agents/${encodeURIComponent(agentId)}`, { method: 'DELETE' });
  invalidateTables(['project_agents']);
}

interface TakeOff { projectId: string; projectName: string; agentId: string; agentName: string; hasSetup: boolean | null }

/**
 * Takes an agent off a project: its project membership goes (the same
 * member change a project's Edit makes, so it needs project_members.manage
 * and a project the viewer reaches), and the database ends its setup there
 * with it. It loses access at once, so it asks first. Render `dialog` once
 * beside the rows.
 */
export function useTakeOffProject() {
  const { projects, updateProject } = useApp();
  const { access } = useAuth();
  const { isDemoMode } = useDemo();
  const [asking, setAsking] = useState<TakeOff | null>(null);
  const manageMembers = hasPermission(access, 'project_members.manage');
  const canTakeOff = (projectId: string) => isDemoMode || (manageMembers && projects.some((p) => p.id === projectId));

  const takeOff = async (target: TakeOff) => {
    if (isDemoMode) return void toast('info', DEMO_NOTICE);
    const project = projects.find((p) => p.id === target.projectId);
    if (!project) return void toast('error', 'You cannot change who is on that project');
    const saved = await updateProject(project.id, { member_ids: (project.member_ids ?? []).filter((id) => id !== target.agentId) });
    if (!saved) return;
    if (target.hasSetup) {
      // The database removes the setup with the membership; this covers a database before that update.
      try {
        await removeAssignment(target.projectId, target.agentId);
      } catch {
        // Already gone with the membership.
      }
    }
    invalidateTables(['project_members', 'project_agents']);
    toast('success', `${target.agentName} is off ${target.projectName}`);
  };

  const dialog = (
    <ConfirmDialog
      isOpen={!!asking}
      onClose={() => setAsking(null)}
      onConfirm={() => { if (asking) void takeOff(asking); setAsking(null); }}
      title={asking ? `Take ${asking.agentName} off ${asking.projectName}?` : 'Take it off this project?'}
      message={asking
        ? `It can no longer open ${asking.projectName} or work its tasks${asking.hasSetup === false ? '' : ', and any settings and instructions there are removed'}. Adding it back later starts a fresh setup.`
        : ''}
      confirmLabel="Take off"
      variant="danger"
    />
  );

  return { canTakeOff, request: setAsking, dialog };
}

type ProjectMembership = { id: string; name: string; status: string };
type AssignmentFlags = { suspended?: boolean; noAccess?: boolean; projectStatus?: string };

export function AssignmentList({ rows, memberships, canEdit, templateLabels, empty, templates, flags, openProject }: {
  rows: AssignmentRow[];
  /** A profile also lists projects without a loaded setup in the same search and page. */
  memberships?: { projects: ProjectMembership[]; render: (project: ProjectMembership) => ReactNode };
  canEdit: boolean;
  templateLabels: ReadonlyMap<string, string>;
  empty: ReactNode;
  /** The templates a setup can switch to ("Set up as"); left out, the template is not offered for change. */
  templates?: readonly TemplateChoice[];
  /** States the row carries beyond its own: the agent is suspended, or has lost its project access. */
  flags?: (row: AssignmentRow) => AssignmentFlags;
  /** The project a link came for (?project=): its row starts open and in view. */
  openProject?: string | null;
}) {
  const [q, setQ] = useState('');
  const keyOf = (r: AssignmentRow) => `${r.project_id}:${r.agent_id}`;
  const linkedRow = openProject ? rows.find((r) => r.project_id === openProject) : undefined;
  const [openKey, setOpenKey] = useState<string | null>(() => (linkedRow ? keyOf(linkedRow) : null));
  const [removed, setRemoved] = useState<AssignmentRow | null>(null);
  const [confirmPaused, setConfirmPaused] = useState<{ row: AssignmentRow; run: () => void } | null>(null);
  const takeOff = useTakeOffProject();
  const { isDemoMode } = useDemo();

  // The Undo line goes after a few seconds; leaving the page takes it too.
  useEffect(() => {
    if (!removed) return;
    const timer = window.setTimeout(() => setRemoved(null), UNDO_MS);
    return () => window.clearTimeout(timer);
  }, [removed]);

  const projects = memberships?.projects;
  const count = rows.length + (projects?.length ?? 0);
  const filtered = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const list: (AssignmentRow | ProjectMembership)[] = [...rows, ...(projects ?? [])];
    const title = (r: AssignmentRow | ProjectMembership) => ('agent_id' in r ? r.project_name ?? '' : r.name);
    const matches = needle ? list.filter((r) => 'agent_id' in r
      ? [r.project_name, r.template_key && templateLabels.get(r.template_key)]
        .some((v) => typeof v === 'string' && v.toLowerCase().includes(needle))
      : r.name.toLowerCase().includes(needle)) : list;
    return matches.sort((a, b) => Number(a.status === 'paused') - Number(b.status === 'paused')
      || title(a).localeCompare(title(b)));
  }, [rows, projects, q, templateLabels]);
  // A linked project past the first page shows with the pages before it.
  const [pages, setPages] = useState(() => Math.max(1, Math.ceil((filtered.findIndex((r) => ('agent_id' in r ? r.project_id : r.id) === openProject) + 1) / PAGE)));
  const { shown } = windowOf(filtered, pages, PAGE);
  const list = useRef<HTMLUListElement>(null);
  useEffect(() => {
    if (openProject) list.current?.querySelector(`[data-project="${CSS.escape(openProject)}"]`)?.scrollIntoView({ block: 'start' });
  }, [openProject]);

  const undoRemove = async () => {
    if (!removed) return;
    if (isDemoMode) return void toast('info', DEMO_NOTICE);
    const row = removed;
    setRemoved(null);
    try {
      await saveAssignment(row.project_id, row.agent_id, { status: row.status, template_key: row.template_key, settings: row.settings, instructions: row.instructions });
    } catch (error) {
      toast('error', error instanceof Error ? error.message : 'Could not put it back');
    }
  };

  return (
    <div>
      {(count > 6 || q) && (
        <div className="mb-4 px-4 lg:px-5">
          <div className="w-full sm:w-64">
            <TextInput
              type="search"
              aria-label="Search projects"
              placeholder="Search projects"
              value={q}
              onChange={(v) => { setQ(v); setPages(1); }}
              leftIcon={Search}
              clearable
            />
          </div>
        </div>
      )}

      {removed && (
        <p role="status" className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl bg-white/[0.04] px-4 py-2.5 text-sm text-zinc-300">
          Removed the setup on {removed.project_name ?? 'the project'}. It keeps its access.
          <button type="button" onClick={undoRemove} className="rounded font-medium text-brand-300 hover:text-brand-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500">Undo</button>
        </p>
      )}

      {count === 0 ? empty : filtered.length === 0 ? (
        <EmptyState compact framed variant="filtered" title="No matching projects" onClearFilters={() => { setQ(''); setPages(1); }} />
      ) : (
        <ul ref={list} className="divide-y divide-white/[0.06] border-t border-white/[0.06]">
          {shown.map((row) => !('agent_id' in row) ? memberships?.render(row) : (
            <AssignmentItem
              key={keyOf(row)}
              row={row}
              canEdit={canEdit}
              templateLabel={row.template_key ? templateLabels.get(row.template_key) ?? row.template_key : null}
              templates={templates}
              flags={flags?.(row) ?? {}}
              open={openKey === keyOf(row)}
              onToggle={() => setOpenKey(openKey === keyOf(row) ? null : keyOf(row))}
              onRemoved={() => { setRemoved(row); setOpenKey(null); }}
              confirmPausedRemove={(run) => setConfirmPaused({ row, run })}
              onTakeOff={takeOff.canTakeOff(row.project_id)
                ? () => takeOff.request({ projectId: row.project_id, projectName: row.project_name ?? 'this project', agentId: row.agent_id, agentName: row.agent_name, hasSetup: true })
                : undefined}
            />
          ))}
        </ul>
      )}
      <ShowMore shown={shown.length} total={filtered.length} step={PAGE} noun="projects" onMore={() => setPages(pages + 1)} />
      {takeOff.dialog}
      <ConfirmDialog
        isOpen={!!confirmPaused}
        onClose={() => setConfirmPaused(null)}
        onConfirm={() => { confirmPaused?.run(); setConfirmPaused(null); }}
        title={confirmPaused ? `Remove the paused setup on ${confirmPaused.row.project_name ?? 'this project'}?` : 'Remove the paused setup?'}
        message={confirmPaused
          ? `The pause lives on the setup. Without it, ${confirmPaused.row.agent_name} keeps its access and starts working ${confirmPaused.row.project_name ?? 'this project'} again. To stop it here, keep the setup paused, or take it off the project.`
          : ''}
        confirmLabel="Remove and let it work"
      />
    </div>
  );
}

function AssignmentItem({ row, canEdit, templateLabel, templates, flags, open, onToggle, onRemoved, confirmPausedRemove, onTakeOff }: {
  row: AssignmentRow;
  canEdit: boolean;
  templateLabel: string | null;
  templates?: readonly TemplateChoice[];
  flags: AssignmentFlags;
  open: boolean;
  onToggle: () => void;
  onRemoved: () => void;
  /** Asks before removing a paused setup (removing it lifts the pause). */
  confirmPausedRemove: (run: () => void) => void;
  /** Present when the viewer may take the agent off this project (its access goes too). */
  onTakeOff?: () => void;
}) {
  const { isDemoMode } = useDemo();
  const [templateKey, setTemplateKey] = useState<string>(row.template_key ?? '');
  const [settings, setSettings] = useState<SettingsValues>(row.settings ?? {});
  const [instructions, setInstructions] = useState(row.instructions ?? '');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<'save' | 'status' | 'remove' | null>(null);
  const templateChanged = templateKey !== (row.template_key ?? '');
  const schemaFor = (key: string | null) => (key === (row.template_key ?? null) || (!key && !row.template_key) ? row.settings_schema ?? [] : templates?.find((t) => t.key === key)?.schema ?? []);
  const schema = schemaFor(templateKey || null);
  const dirty = templateChanged
    || JSON.stringify(cleanSettings(settings)) !== JSON.stringify(cleanSettings(row.settings ?? {}))
    || instructions !== (row.instructions ?? '');
  const paused = row.status === 'paused';
  const panelId = `assignment-${row.project_id}-${row.agent_id}`;
  const templateName = (key: string) => templates?.find((t) => t.key === key)?.label ?? key;

  const pickTemplate = (key: string) => {
    setTemplateKey(key);
    setErrors({});
    // A new template starts its settings over, from its own defaults (the server does the same).
    setSettings(key === (row.template_key ?? '') ? row.settings ?? {} : settingsDefaults(schemaFor(key || null)));
  };

  const save = async () => {
    if (isDemoMode) return void toast('info', DEMO_NOTICE);
    const local = validateSettings(schema, settings);
    if (instructions.length > INSTRUCTIONS_MAX) local.instructions = `Keep instructions under ${INSTRUCTIONS_MAX} characters.`;
    setErrors(local);
    if (Object.keys(local).length) return;
    setBusy('save');
    try {
      await saveAssignment(row.project_id, row.agent_id, {
        ...(templateChanged ? { template_key: templateKey || null } : {}),
        settings: cleanSettings(settings),
        instructions: instructions.trim(),
      });
      toast('success', templateChanged ? `Saved. ${row.agent_name} now works here as ${templateKey ? templateName(templateKey) : 'no template'}.` : 'Saved');
    } catch (error) {
      setErrors(fieldErrorsFrom(error));
      toast('error', error instanceof Error ? error.message : 'Could not save');
    } finally {
      setBusy(null);
    }
  };

  const setStatus = async (status: 'active' | 'paused') => {
    if (isDemoMode) return void toast('info', DEMO_NOTICE);
    setBusy('status');
    try {
      await saveAssignment(row.project_id, row.agent_id, { status });
    } catch (error) {
      toast('error', error instanceof Error ? error.message : 'Could not change it');
    } finally {
      setBusy(null);
    }
  };

  const remove = async () => {
    if (isDemoMode) return void toast('info', DEMO_NOTICE);
    setBusy('remove');
    try {
      await removeAssignment(row.project_id, row.agent_id);
      onRemoved();
    } catch (error) {
      toast('error', error instanceof Error ? error.message : 'Could not remove it');
      setBusy(null);
    }
  };

  const title = row.project_name ?? 'Project';

  return (
    <li data-project={row.project_id} className={`scroll-mt-4 ${paused || flags.noAccess ? 'bg-white/[0.01]' : ''}`}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3.5 sm:flex-nowrap sm:px-5">
        <FolderKanban size={16} aria-hidden="true" className="shrink-0 text-zinc-400" />
        <div className="min-w-0 flex-1 basis-44 sm:basis-0">
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
            <Link href={`/projects/${row.project_id}`} className="min-w-0 wrap-anywhere rounded text-sm font-semibold text-white hover:text-brand-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500">{title}</Link>
            {paused && <PresencePill presence="paused" />}
            {!paused && !flags.noAccess && <Pill tone="good">Set up</Pill>}
            {flags.projectStatus === 'archived' && <Pill tone="neutral">Archived</Pill>}
            {flags.projectStatus === 'completed' && <Pill tone="neutral">Completed</Pill>}
            {flags.suspended && <Pill tone="problem">Suspended</Pill>}
            {flags.noAccess && <Pill tone="waiting">No access</Pill>}
          </div>
          <p className="mt-0.5 wrap-anywhere text-xs text-zinc-500">
            {flags.noAccess
              ? 'Not on the project any more, so it cannot work here. Remove the setup, or add it back under project members.'
              : [templateLabel ?? 'No template', settingsSummary(row.settings_schema ?? [], row.settings ?? {}), row.instructions?.trim() ? 'Has instructions' : null].filter(Boolean).join(' · ')}
          </p>
        </div>
        <div className="ml-auto flex flex-shrink-0 items-center gap-1">
          <Button
            size="sm"
            variant="secondary"
            onClick={onToggle}
            aria-expanded={open}
            aria-controls={panelId}
          >
            {canEdit ? 'Settings' : 'Details'}
            <ChevronDown size={14} className={`transition-transform duration-200 ${open ? 'rotate-180' : ''}`} aria-hidden="true" />
          </Button>
          {(canEdit || onTakeOff) && (
            <RowActionsMenu
              label={`Actions for ${title}`}
              actions={[
                ...(canEdit ? [
                  paused
                    ? { label: 'Resume on this project', icon: <Play size={14} />, onClick: () => void setStatus('active') }
                    : { label: 'Pause on this project', icon: <Pause size={14} />, onClick: () => void setStatus('paused') },
                  {
                    label: 'Remove setup (it keeps access)',
                    icon: <Trash2 size={14} />,
                    divider: true,
                    onClick: () => (paused ? confirmPausedRemove(() => void remove()) : void remove()),
                  },
                ] : []) satisfies RowAction[],
                ...(onTakeOff ? [{ label: 'Take off this project', icon: <LogOut size={14} />, variant: 'danger' as const, divider: !canEdit, onClick: onTakeOff }] : []),
              ]}
            />
          )}
        </div>
      </div>
      {open && (
        <div id={panelId} className="animate-slideDown border-t border-white/[0.04] bg-white/[0.015] px-4 pb-5 pt-4 sm:px-5">
          {templates && canEdit && (
            <div className="mb-4 max-w-sm">
              <Select
                label="Set up as"
                visibleLabel="Set up as"
                value={templateKey}
                onChange={pickTemplate}
                options={[{ value: '', label: 'No template' }, ...templates.map((t) => ({ value: t.key, label: t.label }))]}
                searchable={templates.length > 7}
                disabled={busy !== null}
              />
              {templateChanged && (
                <p className="mt-1.5 text-xs text-amber-300">Its settings start over from {templateKey ? `the ${templateName(templateKey)} template` : 'nothing'}. Save to switch.</p>
              )}
            </div>
          )}
          <SettingsForm schema={schema} values={settings} onChange={setSettings} errors={errors} disabled={!canEdit || busy !== null} idPrefix={panelId} />
          <div className="mt-4">
            <InstructionsField id={`${panelId}-instructions`} value={instructions} onChange={setInstructions} error={errors.instructions} disabled={!canEdit || busy !== null} />
          </div>
          {canEdit && (
            <div className="mt-4 flex items-center justify-end gap-2">
              {dirty && (
                <Button variant="ghost" size="sm" onClick={() => { setTemplateKey(row.template_key ?? ''); setSettings(row.settings ?? {}); setInstructions(row.instructions ?? ''); setErrors({}); }}>
                  Discard
                </Button>
              )}
              <Button size="sm" onClick={save} disabled={!dirty || busy !== null}>{busy === 'save' ? 'Saving' : 'Save'}</Button>
            </div>
          )}
        </div>
      )}
    </li>
  );
}
