'use client';

import { useId, useState } from 'react';
import { ClipboardList, Flag } from 'lucide-react';
import { useAuth } from '@/lib/auth-context';
import { useDemo } from '@/lib/demo-context';
import { useApp } from '@/lib/store';
import { formatCalendarDay, formatDateTime } from '@/lib/time-format';
import type { Project, TeamMember } from '@/lib/types';
import { useProjectSectionNames } from '@/components/project-sections/useProjectSectionNames';
import { TaskPanelShell } from '@/components/tasks/TaskPanelShell';
import { PanelHeader } from '@/components/ui/PanelHeader';
import { Pill } from '@/components/ui/Pill';
import { SaveBar } from '@/components/ui/SaveBar';
import { ShowMore } from '@/components/ui/ShowMore';
import { useDiscardGuard } from '@/components/ui/useDiscardGuard';
import { Select } from '@/components/ui/inputs/Select';
import { Textarea } from '@/components/ui/inputs/Textarea';
import { CardAction, RailCard } from './TabLayout';
import { deliveryChanges, deliveryRows, deliveryValues, placeInProject, projectPeople } from './project-delivery';

const health = {
  on_track: { label: 'On track', tone: 'good' },
  at_risk: { label: 'At risk', tone: 'waiting' },
  off_track: { label: 'Off track', tone: 'problem' },
} as const;

function DeliveryPanel({ project, people, close }: { project: Project; people: TeamMember[]; close: () => void }) {
  const title = useId();
  const { updateProject } = useApp();
  const { isDemoMode } = useDemo();
  const [initial] = useState(() => deliveryValues(project));
  const [draft, setDraft] = useState(initial);
  const [saving, setSaving] = useState(false);
  const changes = deliveryChanges(initial, draft);
  const dirty = !!Object.keys(changes).length;
  const conflict = !saving && !!Object.keys(deliveryChanges(initial, project)).length;
  const { requestClose, dialog } = useDiscardGuard(dirty, close);
  const dismiss = () => { if (!saving) requestClose(); };
  const missing = draft.lead_id && !people.some(m => m.id === draft.lead_id) ? draft.lead_id : null;
  const invalid = !!missing && initial.lead_id !== missing;
  const save = async () => {
    if (!dirty || conflict || invalid || saving) return;
    setSaving(true);
    try {
      const stamp = isDemoMode && ('delivery_health' in changes || 'health_note' in changes);
      if (await updateProject(project.id, stamp ? { ...changes, health_updated_at: new Date().toISOString() } : changes)) close();
    } finally {
      setSaving(false);
    }
  };

  return (
    <TaskPanelShell labelledBy={title} kind="form" onClose={dismiss} after={dialog}
      header={<PanelHeader id={title} title="Project brief and health" detail={project.name} onClose={dismiss} />}
      footer={<SaveBar placement="panel" dirty={dirty} saving={saving} disabled={invalid || conflict}
        saveLabel="Update delivery" message={conflict ? 'This update has changed.' : 'Project updates can notify the team.'}
        onSave={() => void save()} onDiscard={close} />}>
      <div className="space-y-5 p-5">
        {conflict && <p role="alert" className="text-sm text-amber-300">Someone changed this update. Copy your edits and reopen the panel for the latest version.</p>}
        <Select label="Project lead" visibleLabel="Project lead" value={draft.lead_id ?? ''} disabled={saving}
          searchable={people.length > 7} onChange={id => setDraft({ ...draft, lead_id: id || null })}
          description={people.length ? undefined : 'Add people in project settings to choose a lead.'}
          error={invalid ? 'Choose a current project member.' : undefined}
          options={[
            { value: '', label: 'No lead' },
            ...(missing ? [{ value: missing, label: 'Unavailable lead', disabled: true }] : []),
            ...people.map(m => ({ value: m.id, label: m.name })),
          ]} />
        <Textarea label="Project brief" value={draft.project_brief} onChange={project_brief => setDraft({ ...draft, project_brief })}
          rows={5} maxLength={4000} disabled={saving} placeholder="What are we delivering, for whom, and what does success look like?" />
        <Select label="Delivery health" visibleLabel="Delivery health" value={draft.delivery_health ?? ''} disabled={saving}
          onChange={value => setDraft({ ...draft, delivery_health: value ? value as keyof typeof health : null })}
          options={[{ value: '', label: 'No status' }, ...Object.entries(health).map(([value, item]) => ({ value, label: item.label }))]} />
        <Textarea label="Internal update" value={draft.health_note} onChange={health_note => setDraft({ ...draft, health_note })}
          rows={4} maxLength={2000} disabled={saving} placeholder="What changed, what comes next and which decisions are needed?"
          description="Replaces the current update on Overview. This stays off the client portal." />
      </div>
    </TaskPanelShell>
  );
}

export function ProjectDelivery({ project, canEdit }: { project: Project; canEdit: boolean }) {
  const { team } = useApp();
  const people = projectPeople(team, project);
  const [editing, setEditing] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const lead = people.find(m => m.id === project.lead_id);
  const status = project.delivery_health && health[project.delivery_health];
  const hasContent = project.lead_id || status || project.project_brief || project.health_note;
  if (!canEdit && !hasContent) return null;
  const long = (project.project_brief?.length ?? 0) + (project.health_note?.length ?? 0) > 280 ||
    [project.project_brief, project.health_note].some(text => text && text.split('\n').length > 4);
  return (
    <RailCard title="Project brief" icon={<ClipboardList size={16} className="text-zinc-400" aria-hidden="true" />}
      action={canEdit && <CardAction onClick={() => setEditing(true)}>{hasContent ? 'Update' : 'Set up'}</CardAction>}>
      <div className="space-y-3 text-sm text-zinc-300">
        {!hasContent && <p className="text-zinc-400">Set a lead, describe the goal and share a team update.</p>}
        {project.lead_id && <p className="break-words"><span className="text-zinc-400">Lead · </span>{lead?.name ?? 'Unavailable member'}</p>}
        {project.project_brief && <p className={`whitespace-pre-wrap break-words ${long && !expanded ? 'line-clamp-4' : ''}`}>{project.project_brief}</p>}
        {(status || project.health_note) && (
          <div className="space-y-2 border-t border-white/[0.06] pt-3">
            <div className="flex flex-wrap items-center gap-2 text-xs text-zinc-400">
              {status ? <Pill dot tone={status.tone}>{status.label}</Pill> : 'Internal update'}
              {project.health_updated_at && <time dateTime={project.health_updated_at}>{formatDateTime(project.health_updated_at)}</time>}
            </div>
            {project.health_note && <p className={`whitespace-pre-wrap break-words ${long && !expanded ? 'line-clamp-4' : ''}`}>{project.health_note}</p>}
          </div>
        )}
        {long && <CardAction aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>{expanded ? 'Show less' : 'Read more'}</CardAction>}
      </div>
      {editing && canEdit && <DeliveryPanel project={project} people={people} close={() => setEditing(false)} />}
    </RailCard>
  );
}

export function ProjectRisks({ projectId, today, onOpenTask }: { projectId: string; today: string; onOpenTask: (id: string) => void }) {
  const { tasks, getTeamMember } = useApp();
  const { teamMemberId } = useAuth();
  const sections = useProjectSectionNames();
  const [shown, setShown] = useState(5);
  const rows = deliveryRows(tasks, projectId, teamMemberId, today);
  if (!rows.length) return null;
  return (
    <RailCard icon={<Flag size={16} className="text-zinc-400" aria-hidden="true" />} title="Risks and reviews"
      action={<span className="text-xs tabular-nums text-zinc-400">{rows.length}</span>}>
      <ul className="divide-y divide-white/[0.06]">
        {rows.slice(0, shown).map(({ task, overdue, blocked, review, mine }) => {
          const reviewer = task.reviewer_id && getTeamMember(task.reviewer_id);
          const detail = [
            placeInProject(task, sections, tasks),
            overdue && task.due_date && `Overdue since ${formatCalendarDay(task.due_date)}`,
            blocked && 'Blocked',
            review && (mine ? 'Your review' : reviewer ? `Reviewer · ${reviewer.name}` : 'Needs a reviewer'),
          ].filter(Boolean).join(' · ');
          return (
            <li key={task.id}>
              <button type="button" className="flex w-full items-center gap-3 rounded-lg py-2 text-left hover:bg-white/[0.04] focus-visible:ring-2 focus-visible:ring-brand-500"
                onClick={() => onOpenTask(task.id)}>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm text-zinc-200">{task.title}</span>
                  <span className="block break-words text-xs text-zinc-400">{detail}</span>
                </span>
                <Pill dot tone={overdue ? 'problem' : blocked ? 'waiting' : 'info'}>{overdue ? 'Overdue' : blocked ? 'Blocked' : 'In review'}</Pill>
              </button>
            </li>
          );
        })}
      </ul>
      <ShowMore shown={shown} total={rows.length} step={5} onMore={() => setShown(n => n + 5)} />
    </RailCard>
  );
}
