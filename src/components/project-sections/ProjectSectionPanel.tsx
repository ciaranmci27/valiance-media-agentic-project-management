'use client';

import { useEffect, useRef, useMemo, useState, type ReactNode } from 'react';
import { Calendar, FileText, Users, type LucideIcon } from 'lucide-react';
import { useApp } from '@/lib/store';
import { useAuth } from '@/lib/auth-context';
import { useDemo } from '@/lib/demo-context';
import { useRead } from '@/lib/query-cache';
import { allGroupsRead } from '@/lib/reads';
import { PROJECT_SECTION_HEALTHS, PROJECT_SECTION_STATUSES, type ProjectSectionHealth, type ProjectSectionStatus } from '@/lib/types';
import {
  createProjectSectionSchema, PROJECT_SECTION_DESCRIPTION_MAX, PROJECT_SECTION_HEALTH_LABELS, PROJECT_SECTION_LABEL, PROJECT_SECTION_NAME_MAX, PROJECT_SECTION_STATUS_LABELS,
  type CreateProjectSectionInput, type ProjectSectionView, type UpdateProjectSectionInput,
} from '@/lib/project-sections';
import { EmptyState } from '@/components/ui/EmptyState';
import { SaveBar } from '@/components/ui/SaveBar';
import { NumberInput } from '@/components/ui/inputs/NumberInput';
import { TextInput } from '@/components/ui/inputs/TextInput';
import { Textarea } from '@/components/ui/inputs/Textarea';
import { Select, type SelectOption } from '@/components/ui/inputs/Select';
import { DateInput } from '@/components/ui/inputs/DateInput';
import { useDiscardGuard } from '@/components/ui/useDiscardGuard';
import { toast } from '@/components/ui/Toast';
import { TaskPanelShell } from '@/components/tasks/TaskPanelShell';
import { PanelHeader } from '@/components/ui/PanelHeader';
import { createProjectSection, updateProjectSection, writeError } from './project-section-actions';

const FORM_ID = 'section-form';

interface Fields {
  name: string;
  description: string;
  /** "m:<id>", "g:<id>", or "" for no owner. */
  owner: string;
  status: ProjectSectionStatus;
  health: ProjectSectionHealth | '';
  startDate: string;
  targetDate: string;
  order: number | '';
}

const fieldsOf = (section: ProjectSectionView | null): Fields => ({
  name: section?.name ?? '',
  description: section?.description ?? '',
  owner: section?.owner_member_id ? `m:${section.owner_member_id}` : section?.owner_group_id ? `g:${section.owner_group_id}` : '',
  status: section?.status ?? 'planned',
  health: section?.health ?? '',
  startDate: section?.start_date ?? '',
  targetDate: section?.target_date ?? '',
  order: section?.sort_order ?? '',
});

function payloadOf(fields: Fields): CreateProjectSectionInput {
  return {
    name: fields.name.trim(),
    ...(fields.order === '' ? {} : { sort_order: fields.order }),
    description: fields.description.trim(),
    owner_member_id: fields.owner.startsWith('m:') ? fields.owner.slice(2) : null,
    owner_group_id: fields.owner.startsWith('g:') ? fields.owner.slice(2) : null,
    status: fields.status,
    // Health is for an active section only.
    health: fields.status === 'active' && fields.health ? fields.health : null,
    start_date: fields.startDate || null,
    target_date: fields.targetDate || null,
  };
}

/** One group of fields, set off by a hairline like the project form's sections. */
function Section({ icon: Icon, title, children }: { icon: LucideIcon; title: string; children: ReactNode }) {
  return (
    <section className="px-5 py-5 border-t border-white/[0.06] first:border-t-0 first:pt-2">
      <h3 className="mb-4 flex items-center gap-2 text-sm font-semibold text-white">
        <Icon size={16} className="text-zinc-400" aria-hidden="true" />
        {title}
      </h3>
      <div className="space-y-4">{children}</div>
    </section>
  );
}

/**
 * A new section, or editing one, in the side panel a task opens in. The
 * panel mounts fresh on open, so a live refresh never wipes edits in
 * progress; closing with unsaved edits asks first.
 */
export function ProjectSectionPanel({ projectId, section = null, onClose, onSaved }: {
  projectId: string;
  /** The one being edited; a new one when left out. */
  section?: ProjectSectionView | null;
  onClose: () => void;
  /** After a save: the section's id. */
  onSaved?: (sectionId: string) => void;
}) {
  const { team, getProject } = useApp();
  const { teamMemberId } = useAuth();
  const { isDemoMode } = useDemo();
  const groups = useRead(allGroupsRead(isDemoMode));
  const project = getProject(projectId);
  const editing = !!section;

  const [initial, setInitial] = useState<Fields>(() => fieldsOf(section));
  const [fields, setFields] = useState<Fields>(initial);
  const revision = useRef(0);
  const set = (patch: Partial<Fields>) => {
    revision.current++;
    setFields((current) => ({ ...current, ...patch }));
  };
  const dirty = JSON.stringify(fields) !== JSON.stringify(initial);
  const [saving, setSaving] = useState(false);
  const [showErrors, setShowErrors] = useState(false);
  const { requestClose, dialog: discardDialog } = useDiscardGuard(dirty, onClose, `Your edits to this ${PROJECT_SECTION_LABEL.lower} are not saved. Discarding them cannot be undone.`);

  const dismiss = () => { if (!saving) requestClose(); };
  const form = useRef<HTMLFormElement>(null);
  const [blocked, setBlocked] = useState(0);
  useEffect(() => {
    if (!blocked) return;
    const first = form.current?.querySelector<HTMLElement>('[aria-invalid="true"], [role="alert"]');
    first?.scrollIntoView({ block: 'center' });
    first?.focus({ preventScroll: true });
  }, [blocked]);

  const parsed = createProjectSectionSchema.safeParse(payloadOf(fields));
  const errors: Partial<Record<'name' | 'target_date' | 'sort_order' | 'owner_group_id', string>> = {};
  if (showErrors && !parsed.success) {
    for (const issue of parsed.error.issues) {
      const key = issue.path[0] as keyof typeof errors;
      if (!errors[key]) errors[key] = issue.message;
    }
  }

  // Active people first by name, then the workspace's groups.
  const ownerOptions = useMemo<SelectOption[]>(() => {
    const people = team
      .filter((member) => member.status !== 'suspended' || `m:${member.id}` === initial.owner)
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((member) => ({ value: `m:${member.id}`, label: member.name, group: 'People' }));
    const groupRows = (groups.data ?? []).map((group) => ({ value: `g:${group.id}`, label: group.name, group: 'Groups' }));
    if (initial.owner.startsWith('g:') && !groupRows.some(row => row.value === initial.owner)) {
      groupRows.push({ value: initial.owner, label: section?.owner?.name || 'Current group', group: 'Groups' });
    }
    return [{ value: '', label: 'No owner' }, ...people, ...groupRows];
  }, [team, groups.data, initial.owner, section?.owner?.name]);

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setShowErrors(true);
    if (saving || (editing && !dirty)) return;
    if (!parsed.success) { setBlocked(n => n + 1); return; }
    const submitted = revision.current;
    setSaving(true);
    try {
      if (section) {
        // Only what changed.
        const before = payloadOf(initial);
        const after = parsed.data;
        const changes = Object.fromEntries(
          (Object.keys(after) as (keyof CreateProjectSectionInput)[])
            .filter((key) => JSON.stringify(after[key] ?? null) !== JSON.stringify(before[key] ?? null))
            .map((key) => [key, after[key]]),
        ) as UpdateProjectSectionInput;
        // Changing one owner kind clears the other, so both travel together.
        if ('owner_member_id' in changes || 'owner_group_id' in changes) {
          changes.owner_member_id = after.owner_member_id ?? null;
          changes.owner_group_id = after.owner_group_id ?? null;
        }
        if (Object.keys(changes).length > 0) await updateProjectSection(projectId, section.id, changes, isDemoMode);
        toast('success', 'Saved');
        if (submitted !== revision.current) {
          setInitial(fields);
          return;
        }
        onSaved?.(section.id);
      } else {
        const created = await createProjectSection(projectId, parsed.data, { isDemo: isDemoMode, memberId: teamMemberId ?? null });
        toast('success', `${PROJECT_SECTION_LABEL.singular} created`);
        onSaved?.(created.id);
      }
      onClose();
    } catch (error) {
      toast('error', writeError(error, editing ? `Couldn't save the ${PROJECT_SECTION_LABEL.lower}` : `Couldn't create the ${PROJECT_SECTION_LABEL.lower}`));
    } finally {
      setSaving(false);
    }
  };

  const title = editing ? section.name : `New ${PROJECT_SECTION_LABEL.lower}`;

  return (
    <TaskPanelShell
      labelledBy="section-panel-title"
      onClose={dismiss}
      after={discardDialog}
      header={(
        <PanelHeader
          id="section-panel-title"
          detail={!editing && project ? `In ${project.name}` : undefined}
          title={title}
          onClose={dismiss}
        />
      )}
      footer={(
        <SaveBar placement="panel" form={FORM_ID} dirty={dirty} saving={saving}
          onDiscard={onClose} saveLabel={editing ? 'Save changes' : `Create ${PROJECT_SECTION_LABEL.lower}`}
          message={showErrors && !parsed.success ? 'Check the highlighted fields' : undefined} />
      )}
    >
      <form ref={form} id={FORM_ID} onSubmit={save} noValidate inert={!editing && saving}>
        <Section icon={FileText} title="Basics">
          <TextInput
            label="Name *"
            value={fields.name}
            onChange={(name) => set({ name: name.slice(0, PROJECT_SECTION_NAME_MAX) })}
            placeholder="Website relaunch"
            error={errors.name}
            autoFocus={!editing}
          />
          {editing && (
            <NumberInput label="Section order" description="Lower numbers appear first. Ties show the oldest section first."
              value={fields.order} onChange={order => set({ order })}
              min={0} max={1000000} precision={0} error={errors.sort_order} />
          )}
          <Textarea
            label="Description"
            value={fields.description}
            onChange={(description) => set({ description: description.slice(0, PROJECT_SECTION_DESCRIPTION_MAX) })}
            placeholder="What this work is for, and what done looks like."
            rows={3}
            autoResize
            maxHeight={320}
            maxLength={PROJECT_SECTION_DESCRIPTION_MAX}
          />
        </Section>

        <Section icon={Users} title="Owner and status">
          <Select
            label="Owner"
            visibleLabel="Owner"
            value={fields.owner}
            onChange={(owner) => set({ owner })}
            options={ownerOptions}
            searchable={ownerOptions.length > 8}
            placeholder="No owner"
            emptyText="Nobody matches."
            helperText="A person or a group answers for it."
            error={errors.owner_group_id}
          />
          {groups.loading && <p role="status" className="text-xs text-zinc-400">Loading groups. You can still choose a person.</p>}
          {(groups.failed || groups.refreshFailed) && (
            <EmptyState compact variant="error" title="Couldn’t refresh groups" description="You can still choose a person." onRetry={groups.reload} />
          )}
          <Select
            label="Status"
            value={fields.status}
            onChange={(status) => set({ status: status as ProjectSectionStatus })}
            options={PROJECT_SECTION_STATUSES.map((status) => ({ value: status, label: PROJECT_SECTION_STATUS_LABELS[status] }))}
          />
          {fields.status === 'active' && (
            <Select
              label="Health"
              value={fields.health}
              onChange={(health) => set({ health: health as ProjectSectionHealth | '' })}
              options={[
                { value: '', label: 'Not set' },
                ...PROJECT_SECTION_HEALTHS.map((health) => ({ value: health, label: PROJECT_SECTION_HEALTH_LABELS[health] })),
              ]}
              helperText="How the work is going right now."
            />
          )}
        </Section>

        <Section icon={Calendar} title="Schedule">
          <DateInput label="Start date" value={fields.startDate} onChange={(startDate) => set({ startDate })} clearable />
          <div>
            <DateInput
              label="Target date"
              value={fields.targetDate}
              onChange={(targetDate) => set({ targetDate })}
              minDate={fields.startDate || undefined}
              clearable
            />
            {errors.target_date && <p role="alert" className="mt-1.5 text-xs text-input-error">{errors.target_date}</p>}
          </div>
        </Section>
      </form>
    </TaskPanelShell>
  );
}
