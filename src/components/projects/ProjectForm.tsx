'use client';

import { useEffect, useRef, useState, type FormEvent, type ReactNode, type RefObject } from 'react';
import { Calendar, ChevronDown, Clock, FileText, History, Plus, Receipt, Users, type LucideIcon } from 'lucide-react';
import { Project, ProjectBudgetHistoryEntry } from '@/lib/types';
import { useApp } from '@/lib/store';
import { Button } from '@/components/ui/Button';
import { TextInput } from '@/components/ui/inputs/TextInput';
import { Select } from '@/components/ui/inputs/Select';
import { Textarea } from '@/components/ui/inputs/Textarea';
import { MultiSelect } from '@/components/ui/inputs/MultiSelect';
import { DateInput } from '@/components/ui/inputs/DateInput';
import { Toggle } from '@/components/ui/inputs/Toggle';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { ContactForm } from '@/components/contacts/ContactForm';
import { TaskPanelShell } from '@/components/tasks/TaskPanelShell';
import { PanelHeader } from '@/components/ui/PanelHeader';
import { useDiscardGuard } from '@/components/ui/useDiscardGuard';
import { Card, CardRow } from '@/components/ui/Card';
import { SaveBar } from '@/components/ui/SaveBar';
import { ProjectColorPicker } from './ProjectColorPicker';
import { useBrand } from '@/lib/brand/context';
import { useAuth } from '@/lib/auth-context';
import { useDemo } from '@/lib/demo-context';
import { useRead } from '@/lib/query-cache';
import { homeRuleMembersRead } from '@/lib/reads';
import { hasPermission, isModuleEnabled } from '@/lib/access-control';
import { formatMoney, formatNumber, moneyAffix } from '@/lib/format';
import { appLocale } from '@/lib/region';
import { useRegion } from '@/lib/region/context';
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

function formatBudgetDisplay(val: string): string {
  if (!val) return '';
  const [intPart, decPart] = val.split('.');
  const formattedInt = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return decPart !== undefined ? `${formattedInt}.${decPart}` : formattedInt;
}

function sanitizeBudgetInput(val: string): string {
  const stripped = val.replace(/[^0-9.]/g, '');
  const parts = stripped.split('.');
  if (parts.length > 2) return parts[0] + '.' + parts.slice(1).join('');
  return stripped;
}

function formatBudgetSnapshot(type: 'hours' | 'amount' | null, value: number | null): string {
  // A budget is only meaningful when BOTH type and value are set.
  // If either is missing, treat the snapshot as "no budget".
  if (type == null || value == null) return 'None';
  if (type === 'amount') return formatMoney(value);
  return `${formatNumber(value, { maximumFractionDigits: 2 })} hrs`;
}

function formatHistoryDate(iso: string): string {
  return new Date(iso).toLocaleDateString(appLocale(), {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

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
  submit: (e: FormEvent) => void;
  discard: () => void;
  /** Dialogs that belong to the form (new contact, the status confirm). */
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

/** The save bar pinned under the panel's scrolling body. */
function PanelFooter({ dirty, saving, saveLabel, onCancel }: {
  dirty: boolean;
  saving: boolean;
  saveLabel: string;
  onCancel: () => void;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 border-t border-white/[0.06] px-5 py-3">
      <p className="text-xs text-zinc-400" aria-live="polite">{dirty ? 'Unsaved changes' : ''}</p>
      <div className="ml-auto flex items-center gap-2">
        <Button type="button" variant="ghost" size="sm" onClick={onCancel}>Cancel</Button>
        <Button type="submit" form={PANEL_FORM_ID} size="sm" disabled={!dirty || saving}>
          {saving ? 'Saving' : saveLabel}
        </Button>
      </div>
    </div>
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
  if (!isOpen || !project) return null;
  return <ProjectEditPanel key={project.id} project={project} onClose={onClose} />;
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
  return <FormPanel form={form} formRef={formRef} project={project} title="Project members" saveLabel="Save members" onClose={onClose} />;
}

function ProjectDetailsPanel({ project, onClose }: { project: Project; onClose: () => void }) {
  const formRef = useRef<HTMLFormElement>(null);
  const form = useProjectDetailsForm(project, formRef, onClose);
  return <FormPanel form={form} formRef={formRef} project={project} title="Edit project" saveLabel="Save changes" onClose={onClose} />;
}

function FormPanel({ form, formRef, project, title, saveLabel, onClose }: {
  form: ProjectFormState;
  formRef: RefObject<HTMLFormElement | null>;
  project: Project;
  title: string;
  saveLabel: string;
  onClose: () => void;
}) {
  const { requestClose, dialog } = useDiscardGuard(form.dirty, onClose, PROJECT_DISCARD);
  return (
    <TaskPanelShell
      labelledBy="edit-project-title"
      onClose={requestClose}
      after={<>{dialog}{form.after}</>}
      header={<PanelHeader id="edit-project-title" title={title} detail={project.name} onClose={requestClose} />}
      footer={<PanelFooter dirty={form.dirty} saving={form.saving} saveLabel={saveLabel} onCancel={requestClose} />}
    >
      <form id={PANEL_FORM_ID} ref={formRef} onSubmit={form.submit} noValidate>
        {form.sections.map(({ key, body, ...section }) => <PanelSection key={key} {...section}>{body}</PanelSection>)}
      </form>
    </TaskPanelShell>
  );
}

/**
 * A project's settings, as its page's Settings tab: the fields the Edit
 * project panel holds, as cards two to a row from lg up, with the save bar
 * pinned to the bottom once something changed. The tab stays mounted while
 * another is open, so edits wait there; untouched fields follow live changes
 * to the project (Time's "Turn on" included), so a later save never undoes them.
 */
export function ProjectSettings({ project }: { project: Project }) {
  const { access } = useAuth();
  return membersOnly(access)
    ? <ProjectMembersSettings project={project} />
    : <ProjectDetailsSettings project={project} />;
}

function ProjectMembersSettings({ project }: { project: Project }) {
  const formRef = useRef<HTMLFormElement>(null);
  const form = useProjectMembersForm(project);
  return <FormCards form={form} formRef={formRef} saveLabel="Save members" />;
}

function ProjectDetailsSettings({ project }: { project: Project }) {
  const formRef = useRef<HTMLFormElement>(null);
  const form = useProjectDetailsForm(project, formRef);
  return <FormCards form={form} formRef={formRef} saveLabel="Save changes" />;
}

function FormCards({ form, formRef, saveLabel }: { form: ProjectFormState; formRef: RefObject<HTMLFormElement | null>; saveLabel: string }) {
  // Following a link away with unsaved edits asks first (the app's dialog;
  // closing or reloading the page, the browser's own). Another of the
  // project's tabs keeps the edits, and Discard on the bar drops them here.
  const { dialog: discardDialog } = useDiscardGuard(form.dirty, () => {}, PROJECT_DISCARD, { links: true });
  const odd = form.sections.length % 2 === 1;
  return (
    <>
      <form id={SETTINGS_FORM_ID} ref={formRef} onSubmit={form.submit} noValidate>
        <CardRow className="lg:grid-cols-2">
          {form.sections.map(({ key, icon: Icon, title, description, body }, index) => {
            // A last card on its own spans the row rather than leaving half of
            // it empty, and lays its fields out in two columns.
            const wide = odd && index === form.sections.length - 1;
            return (
              <Card key={key} fill title={title} icon={<Icon />} description={description} className={wide ? 'lg:col-span-2' : ''}>
                <div className={wide ? 'grid items-start gap-4 lg:grid-cols-2' : 'space-y-4'}>{body}</div>
              </Card>
            );
          })}
        </CardRow>
      </form>
      <SaveBar dirty={form.dirty} saving={form.saving} onDiscard={form.discard} form={SETTINGS_FORM_ID} saveLabel={saveLabel} className="mt-6" />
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
  const memberIds = draft ?? project.member_ids;
  const [saving, setSaving] = useState(false);
  const dirty = JSON.stringify(memberIds) !== JSON.stringify(project.member_ids);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    const saved = await updateProject(project.id, { member_ids: memberIds });
    setSaving(false);
    if (saved) {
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
          onChange={(ids) => setDraft(JSON.stringify(ids) === JSON.stringify(project.member_ids) ? null : ids)}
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
    timeTracking: project.time_tracking_enabled ?? project.hourly_tracking ?? false,
    clientTimeBilling: project.client_time_billing ?? (project.hourly_tracking ? 'hourly' : 'included'),
    budgetType: project.budget_type ?? '',
    budgetValue: project.budget_value != null ? String(project.budget_value) : '',
    billingAddress: project.billing_address ?? '',
    billingEmail: project.billing_email ?? '',
    taxRate: project.tax_rate != null ? String(project.tax_rate) : '',
    memberIds: project.member_ids,
    clientId,
  };
}

/** The full form: basics, people, schedule, time and budget, billing. */
function useProjectDetailsForm(project: Project, formRef: RefObject<HTMLFormElement | null>, onSaved?: () => void): ProjectFormState {
  const { team, contacts, updateProject, addProjectContact, getPrimaryClient } = useApp();
  const { access, teamMemberId } = useAuth();
  const brand = useBrand();
  // A budget is in the workspace currency; the symbol sits on the side its locale puts it.
  const region = useRegion();
  const budgetAffix = moneyAffix({ currency: region.currency, locale: region.locale });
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
  const set = (patch: Partial<ProjectBasics>) => setDraft((current) => mergeDraft(current, patch, base));
  const dirty = JSON.stringify(fields) !== JSON.stringify(base);

  const [saving, setSaving] = useState(false);
  // Problems show once a save was tried, then follow every change.
  const [showErrors, setShowErrors] = useState(false);
  const errors = showErrors ? validateProjectBasics(fields, { creating: false, rights }) : {};
  const [confirmStatusChange, setConfirmStatusChange] = useState(false);
  const [showNewContactForm, setShowNewContactForm] = useState(false);
  const [contactsCountBefore, setContactsCountBefore] = useState(contacts.length);
  // ContactForm closes from inside its own submit, so read the store's latest list, not this render's.
  const contactsRef = useRef(contacts);
  useEffect(() => {
    contactsRef.current = contacts;
  }, [contacts]);
  // The form scrolls and the save bar is pinned: after a blocked save, bring the
  // first error into view once it has rendered.
  const [errorTick, setErrorTick] = useState(0);
  useEffect(() => {
    if (!errorTick) return;
    const first = formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"], [role="alert"]');
    first?.scrollIntoView({ block: 'center' });
    if (first?.matches('input, textarea, select')) first.focus({ preventScroll: true });
  }, [errorTick, formRef]);
  const [showBudgetHistory, setShowBudgetHistory] = useState(false);
  const [budgetHistory, setBudgetHistory] = useState<ProjectBudgetHistoryEntry[] | null>(null);

  // Read again when the budget changes, so a save on the Settings tab shows in its history.
  useEffect(() => {
    if (!rights.manageBilling) return;
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(`/api/projects/${project.id}/budget-history`);
        if (!res.ok) return;
        const data = await res.json();
        if (!cancelled) setBudgetHistory(data.entries ?? []);
      } catch {
        // Silent fail: the toggle will just stay hidden.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [rights.manageBilling, project.id, project.budget_type, project.budget_value]);

  const doSave = async () => {
    setSaving(true);
    // One mapping for this form and the guided setup (lib/project-form). Only
    // what changed is sent, so a field this form did not touch is never
    // written back over a newer value.
    const self = teamMemberId || null;
    const changes = projectUpdatePayload(
      changedFields(projectPayload(fields, rights, project, self), projectPayload(base, rights, project, self)),
      rights,
    );
    const saved = Object.keys(changes).length ? await updateProject(project.id, changes) : true;
    if (saved && rights.manageContacts && fields.clientId) {
      const currentPrimary = getPrimaryClient(project.id);
      if (currentPrimary?.contact_id !== fields.clientId) {
        await addProjectContact(project.id, fields.clientId, 'Client', null, true);
      }
    }
    setSaving(false);
    // On failure the store has toasted and rolled back; keep the edits so
    // nothing typed is lost.
    if (saved) {
      setDraft(null);
      setShowErrors(false);
      onSaved?.();
    }
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setShowErrors(true);
    if (Object.keys(validateProjectBasics(fields, { creating: false, rights })).length > 0) {
      setErrorTick((t) => t + 1);
      return;
    }

    // Confirm when moving an active project to completed or archived.
    if (project.status === 'active' && fields.status !== 'active') {
      setConfirmStatusChange(true);
      return;
    }

    await doSave();
  };

  const clientOptions = [...contacts]
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((c) => ({ value: c.id, label: c.name, keywords: c.company ?? undefined, detail: c.company || undefined }));
  const showTimeAndBudget = rights.timeOn || rights.manageBilling;
  const displayName = fields.name.trim() || project.name;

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
          error={errors.name}
        />
        {/* The home project stays active: Settings > Workspace > Projects hides it instead. */}
        {!project.is_home && (
          <Select
            label="Status"
            value={fields.status}
            onChange={(status) => set({ status: status as Project['status'] })}
            options={STATUS_OPTIONS}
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

  if (rights.manageContacts || rights.manageMembers) sections.push({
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
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="mt-1.5 -ml-2.5"
              icon={<Plus size={13} aria-hidden="true" />}
              onClick={() => {
                setContactsCountBefore(contacts.length);
                setShowNewContactForm(true);
              }}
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
        <DateInput label="Start date" value={fields.startDate} maxDate={fields.dueDate || undefined} onChange={(startDate) => set({ startDate })} clearable />
        <div>
          <DateInput
            label="Due date"
            value={fields.dueDate}
            onChange={(dueDate) => set({ dueDate })}
            minDate={fields.startDate || undefined}
            clearable
          />
          {errors.dueDate && <p role="alert" className="mt-1.5 text-xs text-input-error">{errors.dueDate}</p>}
        </div>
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
            // The home project is never billed: time on it is internal.
            description={project.is_home ? 'People log hours here. Time on it is internal and never billed.' : 'People log hours here; billing can draft invoices from them.'}
          />
        )}
        {rights.timeOn && fields.timeTracking && rights.manageBilling && !project.is_home && (
          <Select
            label="Client billing"
            value={fields.clientTimeBilling}
            onChange={(value) => set({ clientTimeBilling: value as ProjectBasics['clientTimeBilling'] })}
            options={[
              { value: 'hourly', label: 'Bill tracked time to client' },
              { value: 'included', label: 'Time is included in project price' },
            ]}
            helperText="Employee pay is worked out either way. Included time never enters the client invoice queue."
          />
        )}
        {rights.manageBilling && (
          <div className="space-y-4">
            <Select
              label="Budget"
              value={fields.budgetType}
              onChange={(v) => set({ budgetType: v as ProjectBasics['budgetType'] })}
              options={[{ value: '', label: 'No budget' }, { value: 'amount', label: 'Amount' }, { value: 'hours', label: 'Hours' }]}
            />
            {fields.budgetType && (
              <TextInput
                label={fields.budgetType === 'amount' ? 'Budget amount' : 'Budget hours'}
                inputMode="decimal"
                value={formatBudgetDisplay(fields.budgetValue)}
                onChange={(v) => set({ budgetValue: sanitizeBudgetInput(v) })}
                placeholder={fields.budgetType === 'amount' ? '5,000' : '40'}
                prefix={fields.budgetType === 'amount' && budgetAffix.position === 'prefix' ? budgetAffix.symbol : undefined}
                suffix={fields.budgetType === 'amount' ? (budgetAffix.position === 'suffix' ? budgetAffix.symbol : undefined) : 'hrs'}
              />
            )}
          {budgetHistory && budgetHistory.length >= 2 && (
            <div>
              <button
                type="button"
                onClick={() => setShowBudgetHistory((prev) => !prev)}
                className="inline-flex items-center gap-1 rounded text-xs text-zinc-400 hover:text-zinc-300 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
                aria-expanded={showBudgetHistory}
              >
                <History size={12} aria-hidden="true" />
                {showBudgetHistory ? 'Hide budget history' : 'View budget history'}
                <ChevronDown
                  size={12}
                  aria-hidden="true"
                  className={`transition-transform ${showBudgetHistory ? 'rotate-180' : ''}`}
                />
              </button>
              {showBudgetHistory && (
                <div className="mt-2 rounded-lg bg-white/[0.03] overflow-hidden">
                  <ul className="divide-y divide-white/[0.06]">
                    {budgetHistory.map((entry) => {
                      const changer = entry.changed_by
                        ? (team.find((m) => m.id === entry.changed_by)?.name ?? 'Unknown')
                        : 'System';
                      return (
                        <li key={entry.id} className="px-3 py-2 text-xs">
                          <div className="flex items-center justify-between gap-3">
                            <span className="text-zinc-300 truncate">
                              <span className="text-zinc-500">
                                {formatBudgetSnapshot(entry.old_type, entry.old_value)}
                              </span>
                              <span className="mx-1.5 text-zinc-500" aria-hidden="true">→</span>
                              <span className="sr-only">to</span>
                              <span className="font-medium">
                                {formatBudgetSnapshot(entry.new_type, entry.new_value)}
                              </span>
                            </span>
                            <span className="text-zinc-400 whitespace-nowrap tabular-nums">
                              {formatHistoryDate(entry.created_at)}
                            </span>
                          </div>
                          <p className="mt-0.5 text-zinc-500">by {changer}</p>
                        </li>
                      );
                    })}
                  </ul>
                  <p className="px-3 py-1.5 text-[11px] text-zinc-500 border-t border-white/[0.06]">
                    {budgetHistory.length} change{budgetHistory.length === 1 ? '' : 's'} total
                  </p>
                </div>
              )}
            </div>
          )}
          </div>
        )}
      </>
    ),
  });

  // The home project takes no invoices, so it has nothing to bill to.
  if (rights.manageBilling && !project.is_home) sections.push({
    key: 'billing',
    icon: Receipt,
    title: 'Billing',
    description: 'Shown on invoice PDFs. Uses the primary client\'s details when blank.',
    body: (
      <>
        <Textarea
          label="Bill to address"
          value={fields.billingAddress}
          onChange={(v) => set({ billingAddress: v.slice(0, 300) })}
          placeholder={'Client name or company\nStreet address\nCity, State 12345'}
          rows={3}
          maxLength={300}
          showCharCount
        />
        <TextInput
          label="Bill to email"
          type="email"
          value={fields.billingEmail}
          onChange={(billingEmail) => set({ billingEmail })}
          placeholder="billing@client.com"
          error={errors.billingEmail}
        />
        <TextInput
          label="Tax rate"
          inputMode="decimal"
          value={fields.taxRate}
          onChange={(v) => set({ taxRate: v.replace(/[^0-9.]/g, '') })}
          placeholder="0"
          suffix="%"
        />
      </>
    ),
  });

  return {
    sections,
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
            onClose={() => {
              setShowNewContactForm(false);
              // Pick the new contact if one was added: the store puts new contacts first.
              const latest = contactsRef.current;
              if (latest.length > contactsCountBefore && latest[0]) set({ clientId: latest[0].id });
            }}
          />
        )}
        <ConfirmDialog
          isOpen={confirmStatusChange}
          onClose={() => setConfirmStatusChange(false)}
          onConfirm={doSave}
          title={fields.status === 'archived' ? 'Archive project' : 'Complete project'}
          message={
            fields.status === 'archived'
              ? `Archive "${displayName}"? It will be hidden from the sidebar and active views.`
              : `Mark "${displayName}" as completed? It will move to the completed section.`
          }
          confirmLabel={fields.status === 'archived' ? 'Archive' : 'Complete'}
          variant="default"
        />
      </>
    ),
  };
}
