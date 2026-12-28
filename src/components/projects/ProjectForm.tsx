'use client';

import { useEffect, useRef, useState, type FormEvent, type ReactNode, type RefObject } from 'react';
import { Calendar, Clock, FileText, Plus, Users, type LucideIcon } from 'lucide-react';
import { Project } from '@/lib/types';
import { useApp } from '@/lib/store';
import { Button } from '@/components/ui/Button';
import { TextInput } from '@/components/ui/inputs/TextInput';
import { Select } from '@/components/ui/inputs/Select';
import { Textarea } from '@/components/ui/inputs/Textarea';
import { MultiSelect } from '@/components/ui/inputs/MultiSelect';
import { DateInput } from '@/components/ui/inputs/DateInput';
import { Toggle } from '@/components/ui/inputs/Toggle';
import { toast } from '@/components/ui/Toast';
import { remainingProjectDraft } from './project-edit';
import { ContactForm } from '@/components/contacts/ContactForm';
import { TaskPanelShell } from '@/components/tasks/TaskPanelShell';
import { PanelHeader } from '@/components/ui/PanelHeader';
import { useDiscardGuard } from '@/components/ui/useDiscardGuard';
import { Card, CardRow } from '@/components/ui/Card';
import { SaveBar } from '@/components/ui/SaveBar';
import { BudgetFields } from './BudgetFields';
import { ProjectColorPicker } from './ProjectColorPicker';
import { billingRights, setsTimeInBilling, tracksTime } from './billing/billing-setup';
import { useBrand } from '@/lib/brand/context';
import { useAuth } from '@/lib/auth-context';
import { useDemo } from '@/lib/demo-context';
import { useRead } from '@/lib/query-cache';
import { homeRuleMembersRead } from '@/lib/reads';
import { hasPermission, isModuleEnabled } from '@/lib/access-control';
import {
  changedFields, mergeDraft, projectPayload, projectUpdatePayload, validateProjectBasics, PROJECT_DESCRIPTION_MAX,
  type ProjectBasics, type ProjectFormRights,
} from '@/lib/project-form';

const OTHER_COLORS = ['#8B5CF6', '#EC4899', '#EF4444', '#F59E0B', '#10B981', '#06B6D4', '#3B82F6'];
const PANEL_FORM_ID = 'edit-project-form';
const SETTINGS_FORM_ID = 'project-settings-form';

const STATUS_OPTIONS = [
  { value: 'active', label: 'Active' },
  { value: 'completed', label: 'Completed' },
  { value: 'archived', label: 'Archived' },
];

/** One group of fields: a hairline section in the panel, a card on the Settings tab. */
interface FormSection {
  key: string;
  icon: LucideIcon;
  title: string;
  description?: string;
  body: ReactNode;
}

/** What the panel and the Settings tab need from a project form: its sections, state and save. */
interface ProjectFormState {
  sections: FormSection[];
  dirty: boolean;
  saving: boolean;
  message?: string;
  submit: (e: FormEvent) => void;
  discard: () => void;
  /** Dialogs that belong to the form. */
  after?: ReactNode;
}

/** One group of fields in the panel, set off by a hairline like the task panel's sections. */
function PanelSection({ icon: Icon, title, description, children }: {
  icon: LucideIcon;
  title: string;
  description?: string;
  children: ReactNode;
}) {
  return (
    <section className="px-5 py-5 border-t border-white/[0.06] first:border-t-0 first:pt-2">
      <h3 className={`flex items-center gap-2 text-sm font-semibold text-white ${description ? 'mb-1' : 'mb-4'}`}>
        <Icon size={16} className="text-zinc-400" aria-hidden="true" />
        {title}
      </h3>
      {description && <p className="mb-4 text-xs text-zinc-400">{description}</p>}
      <div className="space-y-4">{children}</div>
    </section>
  );
}

interface ProjectFormProps {
  isOpen: boolean;
  onClose: () => void;
  project: Project | null | undefined;
}

/**
 * Editing a project, in the same side panel a task opens in (from the
 * Projects list and a contact's page; a project's own page has its Settings
 * tab). New projects are set up in the guided flow (/projects/new), so this
 * only edits.
 */
export function ProjectForm({ isOpen, onClose, project }: ProjectFormProps) {
  const { getProject } = useApp();
  const { access } = useAuth();
  const live = isOpen && project ? getProject(project.id) : null;
  if (!live || (!hasPermission(access, 'projects.manage') && !membersOnly(access))) return null;
  return <ProjectEditPanel key={live.id} project={live} onClose={onClose} />;
}

/**
 * Someone who may change who is on the project, but not the project itself,
 * gets only that: the server accepts a membership-only save from them and
 * nothing else, so offering the other fields would only fail on save.
 */
const membersOnly = (access: ReturnType<typeof useAuth>['access']) =>
  !hasPermission(access, 'projects.manage') && hasPermission(access, 'project_members.manage');

function ProjectEditPanel({ project, onClose }: { project: Project; onClose: () => void }) {
  const { access } = useAuth();
  return membersOnly(access)
    ? <ProjectMembersPanel project={project} onClose={onClose} />
    : <ProjectDetailsPanel project={project} onClose={onClose} />;
}

function ProjectMembersPanel({ project, onClose }: { project: Project; onClose: () => void }) {
  const formRef = useRef<HTMLFormElement>(null);
  const form = useProjectMembersForm(project, onClose);
  return <FormPanel form={form} formRef={formRef} project={project} title="Project members" saveLabel="Update members" onClose={onClose} />;
}

function ProjectDetailsPanel({ project, onClose }: { project: Project; onClose: () => void }) {
  const formRef = useRef<HTMLFormElement>(null);
  const form = useProjectDetailsForm(project, formRef, onClose);
  return <FormPanel form={form} formRef={formRef} project={project} title="Edit project" saveLabel="Update project" onClose={onClose} />;
}

function FormPanel({ form, formRef, project, title, saveLabel, onClose }: {
  form: ProjectFormState;
  formRef: RefObject<HTMLFormElement | null>;
  project: Project;
  title: string;
  saveLabel: string;
  onClose: () => void;
}) {
  const { requestClose, dialog } = useDiscardGuard(form.dirty || form.saving, onClose, PROJECT_DISCARD, { links: true });
  const dismiss = () => { if (!form.saving) requestClose(); };
  return (
    <TaskPanelShell
      labelledBy="edit-project-title"
      onClose={dismiss}
      after={<>{dialog}{form.after}</>}
      header={<PanelHeader id="edit-project-title" title={title} detail={project.name} onClose={dismiss} />}
      footer={<SaveBar placement="panel" form={PANEL_FORM_ID} dirty={form.dirty} saving={form.saving} saveLabel={saveLabel} message={form.message ?? 'Project changes can notify the team.'} onDiscard={form.discard} />}
    >
      <form id={PANEL_FORM_ID} ref={formRef} onSubmit={form.submit} noValidate>
        {form.sections.map(({ key, body, ...section }) => <PanelSection key={key} {...section}>{body}</PanelSection>)}
      </form>
    </TaskPanelShell>
  );
}

// Updating any project field can notify the team. Confirm the whole draft
// once so a single edit across several cards sends only one project update.
export function ProjectSettings({ project }: { project: Project }) {
  const { access } = useAuth();
  return membersOnly(access)
    ? <ProjectMembersSettings key={project.id} project={project} />
    : <ProjectDetailsSettings key={project.id} project={project} />;
}

function ProjectMembersSettings({ project }: { project: Project }) {
  const formRef = useRef<HTMLFormElement>(null);
  const form = useProjectMembersForm(project);
  return <FormCards form={form} formRef={formRef} saveLabel="Update members" />;
}

function ProjectDetailsSettings({ project }: { project: Project }) {
  const formRef = useRef<HTMLFormElement>(null);
  const form = useProjectDetailsForm(project, formRef);
  return <FormCards form={form} formRef={formRef} saveLabel="Update project" />;
}

function FormCards({ form, formRef, saveLabel }: { form: ProjectFormState; formRef: RefObject<HTMLFormElement | null>; saveLabel: string }) {
  // Following a link away with unsaved edits asks first (the app's dialog;
  // closing or reloading the page, the browser's own). Another of the
  // project's tabs keeps the edits until the person updates or discards them.
  const { dialog: discardDialog } = useDiscardGuard(form.dirty || form.saving, () => {}, PROJECT_DISCARD, { links: true });
  const card = ({ key, icon: Icon, title, description, body }: FormSection) => (
    <Card key={key} fill title={title} icon={<Icon />} description={description}>
      <div className="space-y-4">{body}</div>
    </Card>
  );
  const [first, ...rest] = form.sections;
  return (
    <>
      <form id={SETTINGS_FORM_ID} ref={formRef} onSubmit={form.submit} noValidate>
        {/* Three cards: the tall one beside the two short ones, both sides as high. Otherwise two to a row. */}
        {rest.length === 2 ? (
          <CardRow className="lg:grid-cols-2">
            {card(first)}
            <div className="grid gap-6 lg:grid-rows-[1fr_auto]">{rest.map(card)}</div>
          </CardRow>
        ) : (
          <CardRow className={rest.length ? 'lg:grid-cols-2' : ''}>{form.sections.map(card)}</CardRow>
        )}
        <SaveBar
          dirty={form.dirty}
          saving={form.saving}
          onDiscard={form.discard}
          form={SETTINGS_FORM_ID}
          saveLabel={saveLabel}
          message={form.message ?? 'Project changes can notify the team.'}
          className="mt-4"
        />
      </form>
      {form.after}
      {discardDialog}
    </>
  );
}

/** A team member in a picker: agents say so, since taking one off ends its setup on the project. */
const memberOption = (m: { id: string; name: string; role?: string }) => ({ value: m.id, label: m.role === 'agent' ? `${m.name} (agent)` : m.name });

const PROJECT_DISCARD = 'Your edits to this project are not saved. Discarding them cannot be undone.';

/** The membership-only form: who is on the project. */
function useProjectMembersForm(project: Project, onSaved?: () => void): ProjectFormState {
  const { team, updateProject } = useApp();
  // Only what was changed is held; the rest follows the project as it is.
  const [draft, setDraft] = useState<string[] | null>(null);
  const revision = useRef(0);
  const memberIds = draft ?? project.member_ids;
  const [saving, setSaving] = useState(false);
  const dirty = JSON.stringify(memberIds) !== JSON.stringify(project.member_ids);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (saving || !dirty) return;
    const submitted = revision.current;
    setSaving(true);
    const saved = await updateProject(project.id, { member_ids: memberIds });
    setSaving(false);
    if (saved && submitted === revision.current) {
      setDraft(null);
      onSaved?.();
    }
  };

  return {
    dirty,
    saving,
    submit: (e) => void submit(e),
    discard: () => setDraft(null),
    sections: [{
      key: 'people',
      icon: Users,
      title: 'People',
      body: (
        <MultiSelect
          label="Team members"
          options={team.map(memberOption)}
          value={memberIds}
          // Set back to the project's own list, the draft goes and it follows the project again.
          onChange={(ids) => {
            revision.current++;
            setDraft(!saving && JSON.stringify(ids) === JSON.stringify(project.member_ids) ? null : ids);
          }}
          placeholder="Select team members"
          selectAll
          searchable={team.length > 4}
        />
      ),
    }],
  };
}

/** The project's own fields as the forms hold them. */
function basicsOf(project: Project, clientId: string): ProjectBasics {
  return {
    name: project.name,
    description: project.description,
    color: project.color,
    status: project.status,
    startDate: project.start_date || '',
    dueDate: project.due_date || '',
    timeTracking: tracksTime(project),
    budgetType: project.budget_type ?? '',
    budgetValue: project.budget_value != null ? String(project.budget_value) : '',
    billing: 'none',
    billingAmount: '',
    memberIds: project.member_ids,
    clientId,
  };
}

/** The full form: basics, people, schedule. How it bills, its time and its budget are in the Billing window, for whoever can change them there. */
function useProjectDetailsForm(project: Project, formRef: RefObject<HTMLFormElement | null>, onSaved?: () => void): ProjectFormState {
  const { team, contacts, portalSettings, updateProject, addProjectContact, getPrimaryClient } = useApp();
  const { access, teamMemberId } = useAuth();
  const brand = useBrand();
  // The brand color last; a brand color that matches another swatch shows once.
  const projectColors = [...new Set([...OTHER_COLORS, brand.colors.brand[500]])];
  const rights: ProjectFormRights = {
    manageBilling: hasPermission(access, 'billing.manage'),
    manageMembers: hasPermission(access, 'project_members.manage'),
    manageContacts: hasPermission(access, 'contacts.manage'),
    // Time tracking is a module: switched off, its toggle is hidden and a save
    // leaves the project's stored setting as it was.
    timeOn: isModuleEnabled(access, 'time'),
  };
  // On the home project, the people its rule added come back if unticked: they are locked.
  const { isDemoMode } = useDemo();
  const homeRule = new Set(useRead(project.is_home ? homeRuleMembersRead(project.id, isDemoMode) : null).data ?? []);
  const peopleOption = (m: { id: string; name: string; role?: string }) => {
    const option = memberOption(m);
    if (!homeRule.has(m.id)) return option;
    return {
      ...option,
      disabled: true,
      hint: m.role === 'agent' ? `On ${project.name} while it handles a shared inbox` : `On ${project.name} while active on the team`,
    };
  };

  // Only the fields changed are held, over the project as it is now: a live
  // refresh never wipes an edit, and never leaves an untouched field stale.
  const base = basicsOf(project, getPrimaryClient(project.id)?.contact_id || '');
  const [draft, setDraft] = useState<Partial<ProjectBasics> | null>(null);
  const fields: ProjectBasics = { ...base, ...draft };
  // A field set back to the project's value leaves the draft and follows the project again.
  // Track each later edit even when it matches the optimistic store value.
  const duringSave = useRef<Partial<ProjectBasics> | null>(null);
  // The client choice the last save could not make. Saving again is safe.
  const [unsavedClient, setUnsavedClient] = useState('');
  const set = (patch: Partial<ProjectBasics>) => {
    if (duringSave.current) {
      Object.assign(duringSave.current, patch);
      setDraft(current => ({ ...current, ...patch }));
    } else {
      setDraft(current => mergeDraft(current, patch, base));
    }
  };
  const dirty = JSON.stringify(fields) !== JSON.stringify(base);

  const [saving, setSaving] = useState(false);
  // Problems show once a save was tried, then follow every change.
  const [showErrors, setShowErrors] = useState(false);
  const errors = showErrors ? validateProjectBasics(fields, { creating: false, rights }) : {};
  const [showNewContactForm, setShowNewContactForm] = useState(false);
  // Bring the first error into view after a blocked update.
  const [errorTick, setErrorTick] = useState(0);
  useEffect(() => {
    if (!errorTick) return;
    const first = formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"], [role="alert"]');
    first?.scrollIntoView({ block: 'center' });
    if (first?.matches('input, textarea, select')) first.focus({ preventScroll: true });
  }, [errorTick, formRef]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (duringSave.current || !dirty) return;
    setShowErrors(true);
    if (Object.keys(validateProjectBasics(fields, { creating: false, rights })).length > 0) {
      setErrorTick(t => t + 1);
      return;
    }
    const edits: Partial<ProjectBasics> = {};
    duringSave.current = edits;
    setSaving(true);
    try {
      const self = teamMemberId || null;
      const changes = projectUpdatePayload(
        changedFields(projectPayload(fields, rights, project, self), projectPayload(base, rights, project, self)),
        rights,
      );
      if (Object.keys(changes).length && !await updateProject(project.id, changes)) return;
      if (changes.status) {
        toast('success', `${fields.name} marked ${changes.status}`, {
          action: { label: 'Undo', onClick: () => { void updateProject(project.id, { status: project.status }); } },
        });
      }
      const link = rights.manageContacts && fields.clientId && fields.clientId !== base.clientId;
      const linked = !link || await addProjectContact(project.id, fields.clientId, 'Client', null, true);
      const remaining = remainingProjectDraft(fields, edits, linked);
      setDraft(remaining);
      setUnsavedClient(linked ? '' : fields.clientId);
      if (!linked) setErrorTick(t => t + 1);
      if (!remaining) {
        setShowErrors(false);
        onSaved?.();
      }
    } finally {
      duringSave.current = null;
      setSaving(false);
    }
  };

  const clientOptions = [...contacts]
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((c) => ({ value: c.id, label: c.name, keywords: c.company ?? undefined, detail: c.company || undefined }));
  const showTimeAndBudget = (rights.timeOn || rights.manageBilling) && !setsTimeInBilling(billingRights(access), project);

  const sections: FormSection[] = [{
    key: 'basics',
    icon: FileText,
    title: 'Basics',
    body: (
      <>
        <TextInput
          label="Project name *"
          value={fields.name}
          onChange={(name) => set({ name })}
          placeholder="Website refresh"
          description={fields.name.trim() !== base.name && portalSettings?.some(portal => portal.project_id === project.id)
            ? 'Renaming this project can change its client portal link.' : undefined}
          error={errors.name}
        />
        {/* The home project stays active: Settings > Workspace > Projects hides it instead. */}
        {!project.is_home && (
          <Select
            label="Status"
            value={fields.status}
            onChange={(status) => set({ status: status as Project['status'] })}
            options={STATUS_OPTIONS}
            helperText={fields.status === project.status ? undefined : fields.status === 'archived'
              ? 'Archiving hides this project from the sidebar and active views.'
              : fields.status === 'completed' ? 'This moves the project to Completed.' : 'This returns the project to active views.'}
          />
        )}
        <Textarea
          label="Description"
          value={fields.description}
          onChange={(v) => set({ description: v.slice(0, PROJECT_DESCRIPTION_MAX) })}
          placeholder="One line on what this project is."
          rows={2}
          maxLength={PROJECT_DESCRIPTION_MAX}
          showCharCount
          error={errors.description}
        />
        <ProjectColorPicker
          value={fields.color}
          onChange={(color) => set({ color })}
          presets={projectColors}
          clearable
          optional
        />
      </>
    ),
  }];

  if ((rights.manageContacts && !project.is_home) || rights.manageMembers) sections.push({
    key: 'people',
    icon: Users,
    title: 'People',
    body: (
      <>
        {/* The home project is internal: it has no client. */}
        {rights.manageContacts && !project.is_home && (
          <div>
            <Select
              label="Primary client"
              visibleLabel="Primary client"
              value={fields.clientId}
              onChange={(clientId) => set({ clientId })}
              searchable
              placeholder="Find a contact"
              options={clientOptions}
              emptyText="No contacts match."
            />
            {unsavedClient && fields.clientId === unsavedClient && (
              <p role="alert" className="mt-1.5 text-xs text-input-error">
                The primary client couldn’t be saved. Save again to retry.
              </p>
            )}
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="mt-1.5 -ml-2.5"
              icon={<Plus size={13} aria-hidden="true" />}
              onClick={() => setShowNewContactForm(true)}
            >
              New contact
            </Button>
          </div>
        )}
        {rights.manageMembers && (
          <MultiSelect
            label="Team members"
            options={team.map(peopleOption)}
            description={homeRule.size ? `Everyone active on the team, and agents that handle a shared inbox, are on ${project.name} by rule. Add others here.` : undefined}
            value={fields.memberIds}
            onChange={(memberIds) => set({ memberIds })}
            placeholder="Select team members"
            selectAll
            searchable={team.length > 4}
          />
        )}
      </>
    ),
  });

  sections.push({
    key: 'schedule',
    icon: Calendar,
    title: 'Schedule',
    body: (
      <>
        <div className="@container">
          <div className="grid grid-cols-1 items-start gap-4 @sm:grid-cols-2">
            <DateInput label="Start date" value={fields.startDate} maxDate={fields.dueDate || undefined} onChange={(startDate) => set({ startDate })} clearable />
            <DateInput label="Due date" value={fields.dueDate} minDate={fields.startDate || undefined} onChange={(dueDate) => set({ dueDate })} clearable />
          </div>
        </div>
        {errors.dueDate && <p role="alert" className="text-xs text-input-error">{errors.dueDate}</p>}
      </>
    ),
  });

  if (showTimeAndBudget) sections.push({
    key: 'time',
    icon: Clock,
    title: rights.timeOn && rights.manageBilling ? 'Time and budget' : rights.timeOn ? 'Time' : 'Budget',
    body: (
      <>
        {rights.timeOn && (
          <Toggle
            checked={fields.timeTracking}
            onChange={(timeTracking) => set({ timeTracking })}
            label="Track time on this project"
            description="People log hours here."
          />
        )}
        {rights.manageBilling && (
          <BudgetFields type={fields.budgetType} value={fields.budgetValue} onChange={set} projectId={project.id} />
        )}
      </>
    ),
  });

  return {
    sections,
    message: rights.manageBilling && (fields.budgetType !== base.budgetType || fields.budgetValue !== base.budgetValue)
      ? 'Budget changes can notify the team and client.'
      : undefined,
    dirty,
    saving,
    submit: (e) => void handleSubmit(e),
    discard: () => {
      setDraft(null);
      setShowErrors(false);
    },
    after: (
      <>
        {rights.manageContacts && (
          <ContactForm
            isOpen={showNewContactForm}
            onCreated={clientId => set({ clientId })}
            onClose={() => setShowNewContactForm(false)}
          />
        )}
      </>
    ),
  };
}
