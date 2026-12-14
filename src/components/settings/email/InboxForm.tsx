'use client';

import { useId, useMemo, useState } from 'react';
import { AlertTriangle, ChevronDown } from 'lucide-react';
import { HandlerNotice } from './HandlerNotice';
import { handlerIssue, handlerOption, type SortingAgents } from './handler-readiness';
import { Button } from '@/components/ui/Button';
import { TextInput } from '@/components/ui/inputs/TextInput';
import { Select, type SelectOption } from '@/components/ui/inputs/Select';
import { MultiSelect } from '@/components/ui/inputs/MultiSelect';
import { Checkbox } from '@/components/ui/inputs/Checkbox';
import { RadioGroup } from '@/components/ui/inputs/RadioGroup';
import { Toggle } from '@/components/ui/inputs/Toggle';
import { NumberInput } from '@/components/ui/inputs/NumberInput';
import {
  AGENT_READABLE_TYPES,
  AUTO_APPLY_WORDS,
  type AgentReadableType,
  type InboxSettings,
  type InboxSettingsInput,
} from '@/lib/communications/inbox-types';
import { configuredRelay } from '@/lib/communications/email/relay';
import type { TeamMember } from '@/lib/types';
import type { GroupView } from '@/lib/groups';
import { ownerPickerValue, splitOwnerPicker } from '@/lib/agents-ui';

/**
 * The add/edit form for an inbox (Settings > Email > Shared inboxes).
 * It leads with the plain questions in the order people answer them: who
 * handles the mail, what the inbox is called, its address, and who else can
 * read it, then who else handles it and the defaults a request falls back
 * on. Everything technical sits under Advanced with working defaults.
 */

const TYPE_LABELS: Record<AgentReadableType, string> = {
  image: 'Images',
  pdf: 'PDFs',
  text: 'Text files',
};

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const LOCAL_PART_PATTERN = /^[a-z0-9]([a-z0-9._-]{0,62}[a-z0-9])?$/;
export const HOSTNAME_PATTERN = /^(?=.{3,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

const LIMITS = {
  retention_days: { min: 1, max: 3650 },
  max_attachment_mb: { min: 1, max: 50 },
  summary_interval_minutes: { min: 5, max: 1440 },
} as const;
type LimitField = keyof typeof LIMITS;

/** Fields under Advanced: an error in one opens it. */
const ADVANCED_FIELDS = ['routing_local_part', 'routing_domain', 'retention_days', 'max_attachment_mb', 'summary_interval_minutes'] as const;

/** The relay name the server uses when it is left empty. */
function defaultLocalPart(address: string): string {
  return address.split('@')[0].trim().toLowerCase().replace(/[^a-z0-9._-]/g, '');
}

const byName = (a: TeamMember, b: TeamMember) => a.name.localeCompare(b.name);

function unique<T>(ids: T[]): T[] {
  return [...new Set(ids)];
}

/** The full input for an inbox as saved, so a single-field change keeps the rest. */
export function inboxInput(inbox: InboxSettings): InboxSettingsInput {
  return {
    name: inbox.name,
    address: inbox.address,
    routing_local_part: inbox.routing_local_part,
    routing_domain: inbox.routing_domain,
    handler_member_id: inbox.handler_member_id,
    enabled: inbox.enabled,
    retention_days: inbox.retention_days,
    max_attachment_mb: inbox.max_attachment_mb,
    agent_readable_types: inbox.agent_readable_types,
    summary_interval_minutes: inbox.summary_interval_minutes,
    filter_auto_mail: inbox.filter_auto_mail,
    triage_mode: inbox.triage_mode,
    auto_apply: inbox.auto_apply,
    access_member_ids: inbox.access_member_ids,
  };
}

export const TRIAGE_MODE_OPTIONS: SelectOption[] = [
  { value: 'legacy', label: 'Current triage' },
  { value: 'shadow', label: 'Current, with plans in shadow' },
  { value: 'plans', label: 'Plans' },
];

export type HandlerKind = 'agent' | 'person' | 'none';

export interface InboxFormState {
  /** Who handles it: an agent, a teammate, or nobody (people with access read it). */
  handler_kind: HandlerKind;
  /** Empty string = not chosen yet. */
  handler_member_id: string;
  name: string;
  address: string;
  routing_local_part: string;
  routing_domain: string;
  retention_days: number | '';
  max_attachment_mb: number | '';
  summary_interval_minutes: number | '';
  agent_readable_types: AgentReadableType[];
  filter_auto_mail: boolean;
  triage_mode: 'legacy' | 'shadow' | 'plans';
  /** Apply automatically, I can undo (off: the agent only suggests). */
  auto_apply: boolean;
  access_member_ids: string[];
  /** Who else handles it beside the main handler: member ids, and groups as group:<id>. */
  extra_handlers: string[];
  /** Who new work goes to when a request names no one: '' (the workspace Owner), a member id or group:<id>. */
  default_assignee: string;
  /** '' for none. */
  default_project_id: string;
  /** Who gets its decisions: '' (the workspace Owner), a member id or group:<id>. */
  decision_recipient: string;
}

export type InboxFormErrors = Partial<
  Record<'handler_member_id' | 'name' | 'address' | 'routing_local_part' | 'routing_domain' | LimitField, string>
>;

/** A new inbox: an agent handles it when the team has one, with triage plans (the older triage is deprecated). */
export function emptyInboxForm(team: TeamMember[]): InboxFormState {
  const agents = team.filter((m) => m.role === 'agent' && !m.delegate_of && m.status !== 'suspended');
  return {
    handler_kind: agents.length > 0 ? 'agent' : 'person',
    handler_member_id: '',
    name: '',
    address: '',
    routing_local_part: '',
    routing_domain: '',
    retention_days: 90,
    max_attachment_mb: 25,
    summary_interval_minutes: 30,
    agent_readable_types: [...AGENT_READABLE_TYPES],
    filter_auto_mail: true,
    triage_mode: 'plans',
    auto_apply: false,
    access_member_ids: [],
    extra_handlers: [],
    default_assignee: '',
    default_project_id: '',
    decision_recipient: '',
  };
}

/** A member or group default as one picker value ('' when unset). */
function pickerOf(memberId: string | null, groupId: string | null): string {
  return memberId ?? (groupId ? ownerPickerValue([], [groupId])[0] : '');
}

/** One picker value back as the member and group fields it sets (both null for ''). */
function fieldsOf(value: string): { member: string | null; group: string | null } {
  if (!value) return { member: null, group: null };
  const { ownerIds, groupIds } = splitOwnerPicker([value]);
  return { member: ownerIds[0] ?? null, group: groupIds[0] ?? null };
}

export function formFromInbox(inbox: InboxSettings, team: TeamMember[]): InboxFormState {
  const handler = inbox.handler_member_id ? team.find((m) => m.id === inbox.handler_member_id) : null;
  return {
    handler_kind: !inbox.handler_member_id ? 'none' : handler?.role === 'agent' ? 'agent' : 'person',
    handler_member_id: inbox.handler_member_id ?? '',
    name: inbox.name,
    address: inbox.address,
    routing_local_part: inbox.routing_local_part,
    routing_domain: inbox.routing_domain,
    retention_days: inbox.retention_days,
    max_attachment_mb: inbox.max_attachment_mb,
    summary_interval_minutes: inbox.summary_interval_minutes,
    agent_readable_types: [...inbox.agent_readable_types],
    filter_auto_mail: inbox.filter_auto_mail,
    triage_mode: inbox.triage_mode,
    auto_apply: inbox.auto_apply,
    access_member_ids: [...inbox.access_member_ids],
    extra_handlers: (inbox.handlers ?? []).filter((h) => !h.is_primary)
      .map((h) => pickerOf(h.member_id, h.group_id)).filter(Boolean),
    default_assignee: pickerOf(inbox.default_assignee_member_id ?? null, inbox.default_assignee_group_id ?? null),
    default_project_id: inbox.default_project_id ?? '',
    decision_recipient: pickerOf(inbox.decision_member_id ?? null, inbox.decision_group_id ?? null),
  };
}

function effectiveRouting(form: InboxFormState, relay: string) {
  return {
    local: form.routing_local_part.trim().toLowerCase() || defaultLocalPart(form.address),
    domain: form.routing_domain.trim().toLowerCase() || relay,
  };
}

export function validateInboxForm(form: InboxFormState, relay: string): InboxFormErrors {
  const errors: InboxFormErrors = {};
  if (form.handler_kind !== 'none' && !form.handler_member_id) {
    errors.handler_member_id = form.handler_kind === 'agent' ? 'Choose the agent, or pick Nobody' : 'Choose the teammate, or pick Nobody';
  }
  if (!form.name.trim()) errors.name = 'Enter a name';
  if (!EMAIL_PATTERN.test(form.address.trim())) {
    errors.address = 'Enter the address in full, such as finance@yourdomain.com';
  }
  const { local, domain } = effectiveRouting(form, relay);
  if (!local) {
    if (!errors.address) errors.routing_local_part = 'Enter a relay name';
  } else if (!LOCAL_PART_PATTERN.test(local)) {
    errors.routing_local_part = 'Use letters, numbers, dots, dashes or underscores';
  }
  if (!domain) errors.routing_domain = 'Enter a relay domain, or set one under Setup first';
  else if (!HOSTNAME_PATTERN.test(domain)) {
    errors.routing_domain = 'Enter a domain such as relay.yourdomain.com';
  }
  (Object.keys(LIMITS) as LimitField[]).forEach((field) => {
    const { min, max } = LIMITS[field];
    const value = form[field];
    if (value === '' || !Number.isInteger(value) || value < min || value > max) {
      errors[field] = `Enter a whole number from ${min} to ${max}`;
    }
  });
  return errors;
}

/**
 * The request the form saves. The form has no on/off switch: `enabled` is
 * the inbox's switch as it is now (the card's), so saving never undoes it.
 * Who gets its decisions is sent only by an Owner (`decisions`), the only
 * one who may choose it.
 */
export function inboxRequest(form: InboxFormState, enabled: boolean, { decisions: setsDecisions = true }: { decisions?: boolean } = {}): InboxSettingsInput {
  const handler = form.handler_kind === 'none' ? null : form.handler_member_id || null;
  const extras = splitOwnerPicker(form.extra_handlers.filter((value) => value !== handler));
  const assignee = fieldsOf(form.default_assignee);
  const decisions = fieldsOf(form.decision_recipient);
  return {
    name: form.name.trim(),
    address: form.address.trim().toLowerCase(),
    routing_local_part: form.routing_local_part.trim().toLowerCase(),
    routing_domain: form.routing_domain.trim().toLowerCase(),
    handler_member_id: handler,
    enabled,
    retention_days: Number(form.retention_days),
    max_attachment_mb: Number(form.max_attachment_mb),
    agent_readable_types: AGENT_READABLE_TYPES.filter((type) => form.agent_readable_types.includes(type)),
    summary_interval_minutes: Number(form.summary_interval_minutes),
    filter_auto_mail: form.filter_auto_mail,
    triage_mode: form.triage_mode,
    auto_apply: form.auto_apply,
    // The handler can always read its inbox.
    access_member_ids: unique([...form.access_member_ids, ...(handler ? [handler] : [])]),
    handlers: [...extras.ownerIds.map((member_id) => ({ member_id })), ...extras.groupIds.map((group_id) => ({ group_id }))],
    default_assignee_member_id: assignee.member,
    default_assignee_group_id: assignee.group,
    default_project_id: form.default_project_id || null,
    ...(setsDecisions ? { decision_member_id: decisions.member, decision_group_id: decisions.group } : {}),
  };
}

/** What the handler does with the mail, in a sentence; the inbox card says the same. */
export function handlerSentence(handler: Pick<TeamMember, 'name' | 'role'> | null | undefined): string {
  if (!handler) return 'Nobody handles it yet; its members read it.';
  if (handler.role === 'agent') {
    return `${handler.name} reads the mail that reaches these addresses, files it on its project and turns requests into tasks.`;
  }
  return `${handler.name} reads the mail that reaches these addresses.`;
}

export function InboxForm({
  form,
  errors,
  editing,
  relay,
  team,
  sortingAgents,
  groups = [],
  projects = [],
  canSetDecisions = false,
  saving,
  onChange,
  onSave,
  onCancel,
}: {
  form: InboxFormState;
  errors: InboxFormErrors;
  editing: InboxSettings | null;
  relay: string;
  team: TeamMember[];
  sortingAgents?: SortingAgents;
  /** Groups that can handle it, take its new work or get its decisions. */
  groups?: Pick<GroupView, 'id' | 'name'>[];
  /** Projects its default project is chosen from. */
  projects?: { id: string; name: string }[];
  /** Only an Owner chooses who gets an inbox's decisions; others do not see the field. */
  canSetDecisions?: boolean;
  saving: boolean;
  onChange: <K extends keyof InboxFormState>(field: K, value: InboxFormState[K]) => void;
  onSave: () => void;
  onCancel: () => void;
}) {
  const advancedId = useId();
  const [advancedChoice, setAdvancedChoice] = useState(false);
  const advancedError = ADVANCED_FIELDS.some((field) => errors[field]);
  const advancedOpen = advancedChoice || advancedError;

  const { local, domain } = effectiveRouting(form, relay);
  const routingChanged = editing !== null && (local !== editing.routing_local_part || domain !== editing.routing_domain);

  const agents = useMemo(() => team.filter((m) => m.role === 'agent' && !m.delegate_of && m.status !== 'suspended').sort(byName), [team]);
  const people = useMemo(() => team.filter((m) => m.role !== 'agent' && m.role !== 'guest' && m.status !== 'suspended').sort(byName), [team]);
  const handler = form.handler_kind === 'none' ? null : team.find((m) => m.id === form.handler_member_id) ?? null;

  const issue = form.handler_kind !== 'none' && form.handler_member_id ? handlerIssue(handler ?? undefined, sortingAgents) : null;
  const blocked = !!issue && form.handler_member_id !== editing?.handler_member_id;
  const handlerOptions = useMemo<SelectOption[]>(() => {
    const list = form.handler_kind === 'agent' ? agents : people;
    const options: SelectOption[] = list.map(m => handlerOption(m, sortingAgents));
    // A suspended handler an inbox already has stays shown.
    const current = team.find((m) => m.id === form.handler_member_id);
    if (current && !list.includes(current) && (current.role === 'agent') === (form.handler_kind === 'agent')) {
      options.push({ value: current.id, label: current.name, disabled: true });
    }
    return options;
  }, [form.handler_kind, form.handler_member_id, agents, people, team, sortingAgents]);

  // Everyone who can share the work, grouped: people, agents, then groups.
  const shareOptions = useMemo<SelectOption[]>(() => [
    ...people.map((m) => ({ value: m.id, label: m.name, group: 'People' })),
    ...agents.map((m) => ({ value: m.id, label: `${m.name} (agent)`, group: 'Agents' })),
    ...[...groups].sort((a, b) => a.name.localeCompare(b.name)).map((g) => ({ value: ownerPickerValue([], [g.id])[0], label: `${g.name} (group)`, group: 'Groups' })),
  ], [people, agents, groups]);
  const extraOptions = useMemo(() => shareOptions.filter(option => option.value !== handler?.id).map(option => {
    if (option.group !== 'Agents') return option;
    const problem = handlerIssue(team.find(member => member.id === option.value), sortingAgents);
    return { ...option, hint: problem ?? undefined, disabled: !!problem && !form.extra_handlers.includes(option.value) };
  }), [shareOptions, handler, team, sortingAgents, form.extra_handlers]);
  const assigneeOptions = useMemo<SelectOption[]>(() => [
    { value: '', label: 'The workspace Owner' },
    ...shareOptions.map((option) => (option.group === 'Groups' ? { ...option, label: option.label.replace(/ \(group\)$/, ' (its leads)') } : option)),
  ], [shareOptions]);
  const decisionOptions = useMemo<SelectOption[]>(() => [
    { value: '', label: 'The workspace Owner' },
    ...shareOptions.filter((option) => option.group !== 'Agents')
      .map((option) => (option.group === 'Groups' ? { ...option, label: option.label.replace(/ \(group\)$/, ' (any member)') } : option)),
  ], [shareOptions]);
  const projectOptions = useMemo<SelectOption[]>(() => [
    { value: '', label: 'None' },
    ...[...projects].sort((a, b) => a.name.localeCompare(b.name)).map((p) => ({ value: p.id, label: p.name })),
  ], [projects]);

  const accessOptions = useMemo(
    () =>
      [...team]
        .filter((m) => m.id !== (handler?.id ?? ''))
        .sort(byName)
        .map((m) => ({ value: m.id, label: m.role === 'agent' ? `${m.name} (agent)` : m.name })),
    [team, handler],
  );

  const chooseKind = (kind: HandlerKind) => {
    onChange('handler_kind', kind);
    const list = kind === 'agent' ? agents : kind === 'person' ? people : [];
    const keep = list.some((m) => m.id === form.handler_member_id);
    if (!keep) onChange('handler_member_id', '');
  };

  const chooseHandler = (id: string) => {
    onChange('handler_member_id', id);
    // A new inbox is named after its handler until it is given a name.
    const member = team.find((m) => m.id === id);
    if (member && !editing && !form.name.trim()) onChange('name', member.name);
  };

  const toggleType = (type: AgentReadableType, checked: boolean) => {
    onChange(
      'agent_readable_types',
      checked ? unique([...form.agent_readable_types, type]) : form.agent_readable_types.filter((t) => t !== type),
    );
  };

  return (
    <form
      className="mb-6 p-4 bg-white/[0.03] border border-white/[0.08] rounded-lg space-y-5 animate-slideDown"
      aria-label={editing ? `Edit ${editing.name}` : 'New inbox'}
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        if (!blocked) onSave();
      }}
    >
      <h3 className="text-sm font-medium text-white">{editing ? `Edit ${editing.name}` : 'New inbox'}</h3>

      <div className="space-y-3">
        <RadioGroup<HandlerKind>
          label="Who handles this mail"
          value={form.handler_kind}
          onChange={chooseKind}
          orientation="horizontal"
          options={[
            { value: 'agent', label: 'An agent', disabled: agents.length === 0 && form.handler_kind !== 'agent' },
            { value: 'person', label: 'A teammate' },
            { value: 'none', label: 'Nobody' },
          ]}
        />
        {form.handler_kind !== 'none' && (
          <div className="max-w-sm">
            <Select
              label={form.handler_kind === 'agent' ? 'Which agent' : 'Which teammate'}
              visibleLabel={form.handler_kind === 'agent' ? 'Which agent' : 'Which teammate'}
              value={form.handler_member_id}
              onChange={chooseHandler}
              options={handlerOptions}
              placeholder={form.handler_kind === 'agent' ? 'Choose an agent' : 'Choose a teammate'}
              emptyText={form.handler_kind === 'agent' ? 'No agents on the team yet' : 'Nobody on the team yet'}
              searchable={handlerOptions.length > 8}
              error={errors.handler_member_id}
            />
          </div>
        )}
        {issue ? <HandlerNotice issue={issue} agentId={handler?.role === 'agent' ? handler.id : undefined} /> : (
          <p className="text-xs text-zinc-400" aria-live="polite">
            {form.handler_kind === 'none' || handler ? handlerSentence(handler) : 'Choose who reads it.'}
            {form.handler_kind === 'agent' && agents.length === 0 && ' No agents on the team yet.'}
          </p>
        )}
        {form.handler_kind === 'agent' && (
          <div className="max-w-xl">
            <AutoApplyToggle checked={form.auto_apply} triageMode={form.triage_mode} onChange={(checked) => onChange('auto_apply', checked)} />
          </div>
        )}
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <TextInput
          label="Name"
          value={form.name}
          onChange={(value) => onChange('name', value)}
          placeholder="e.g. Finance"
          description="Shown in the Inbox"
          error={errors.name}
          required
        />
        <TextInput
          label="Its address"
          type="email"
          value={form.address}
          onChange={(value) => onChange('address', value)}
          placeholder="e.g. finance@yourdomain.com"
          description="What people write to"
          error={errors.address}
          autoComplete="off"
          spellCheck={false}
          required
        />
      </div>

      <div className="max-w-xl space-y-1.5">
        <MultiSelect
          label={handler ? 'Who else can read it' : 'Who can read it'}
          options={accessOptions}
          value={form.access_member_ids.filter((id) => id !== handler?.id)}
          onChange={(value) => onChange('access_member_ids', value)}
          placeholder={handler ? `Only ${handler.name}` : 'Nobody chosen'}
          searchable
        />
        {handler && <p className="text-xs text-zinc-400">{handler.name} handles it, so they can always read it.</p>}
      </div>

      <div className="max-w-xl space-y-1.5">
        <MultiSelect
          label={handler ? 'Who else handles it' : 'Who handles it'}
          options={extraOptions}
          value={form.extra_handlers.filter((value) => value !== handler?.id)}
          onChange={(value) => onChange('extra_handlers', value)}
          placeholder={handler ? `Only ${handler.name}` : 'Nobody chosen'}
          searchable
        />
        <p className="text-xs text-zinc-400">
          Agents, people or groups who share this mail. Each can always read it, and mail that names any of its agents counts as written to the agent.
          {handler?.role === 'agent' && !issue ? ` ${handler.name} still writes the reply drafts.` : ''}
        </p>
      </div>

      <fieldset className="space-y-3">
        <legend className="text-sm font-medium text-zinc-300">Defaults</legend>
        <p className="text-xs text-zinc-400 -mt-1">Used only when a request leaves the answer out. A request that names someone or a project keeps its choice.</p>
        <div className={`grid grid-cols-1 gap-4 ${canSetDecisions ? 'md:grid-cols-3' : 'md:grid-cols-2'}`}>
          <Select
            label="New work goes to"
            visibleLabel="New work goes to"
            value={form.default_assignee}
            onChange={(value) => onChange('default_assignee', value)}
            options={assigneeOptions}
            searchable={assigneeOptions.length > 8}
            description="Tasks and reminders that name no one"
          />
          <Select
            label="Default project"
            visibleLabel="Default project"
            value={form.default_project_id}
            onChange={(value) => onChange('default_project_id', value)}
            options={projectOptions}
            searchable={projectOptions.length > 8}
            description="For reminders that name no project"
          />
          {canSetDecisions && (
            <Select
              label="Decisions go to"
              visibleLabel="Decisions go to"
              value={form.decision_recipient}
              onChange={(value) => onChange('decision_recipient', value)}
              options={decisionOptions}
              searchable={decisionOptions.length > 8}
              description="Who an agent tells about this inbox"
            />
          )}
        </div>
      </fieldset>

      <div className="border-t border-white/[0.08] pt-4">
        <button
          type="button"
          onClick={() => setAdvancedChoice(!advancedOpen)}
          aria-expanded={advancedOpen}
          aria-controls={advancedId}
          className="flex w-full items-center justify-between gap-3 rounded-lg text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 focus-visible:ring-offset-2 focus-visible:ring-offset-surface"
        >
          <span className="min-w-0">
            <span className="block text-sm font-medium text-white">Advanced</span>
            <span className="block text-xs text-zinc-400">Relay address, how long mail is kept, attachments and triage. The defaults work.</span>
          </span>
          <ChevronDown
            size={16}
            aria-hidden="true"
            className={`flex-shrink-0 text-zinc-400 transition-transform motion-reduce:transition-none ${advancedOpen ? 'rotate-180' : ''}`}
          />
        </button>

        {advancedOpen && (
          <div id={advancedId} className="mt-4 space-y-5">
            <div className="space-y-2">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <TextInput
                  label="Relay name"
                  value={form.routing_local_part}
                  onChange={(value) => onChange('routing_local_part', value)}
                  placeholder={defaultLocalPart(form.address) || 'e.g. finance'}
                  description="Empty: the name of its address"
                  error={errors.routing_local_part}
                  autoComplete="off"
                  spellCheck={false}
                />
                <TextInput
                  label="Relay domain"
                  value={form.routing_domain}
                  onChange={(value) => onChange('routing_domain', value)}
                  placeholder={configuredRelay(relay) || 'Receiving subdomain'}
                  description="Empty: the relay domain under Setup"
                  error={errors.routing_domain}
                  autoComplete="off"
                  spellCheck={false}
                />
              </div>
              {configuredRelay(domain) ? (
                <p className="text-xs text-zinc-400" aria-live="polite">
                  Your mail host forwards its mail to{' '}
                  <span className="font-mono text-zinc-200 break-all">
                    {local || '<name>'}@{domain || '<domain>'}
                  </span>
                </p>
              ) : <p className="text-xs text-zinc-400">Set up a relay domain to get the forwarding address.</p>}
              {routingChanged && configuredRelay(domain) && (
                <p className="flex items-start gap-1.5 text-xs text-amber-300" role="status">
                  <AlertTriangle size={12} className="flex-shrink-0 mt-0.5" aria-hidden="true" />
                  Changing the relay address clears verification. Point the forwarder at the new one, then send the verification email again.
                </p>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <NumberInput
                label="Keep mail for"
                value={form.retention_days}
                onChange={(value) => onChange('retention_days', value)}
                min={LIMITS.retention_days.min}
                max={LIMITS.retention_days.max}
                suffix="days"
                error={errors.retention_days}
                required
              />
              <NumberInput
                label="Largest attachment"
                value={form.max_attachment_mb}
                onChange={(value) => onChange('max_attachment_mb', value)}
                min={LIMITS.max_attachment_mb.min}
                max={LIMITS.max_attachment_mb.max}
                suffix="MB"
                error={errors.max_attachment_mb}
                required
              />
              <NumberInput
                label="Summary every"
                value={form.summary_interval_minutes}
                onChange={(value) => onChange('summary_interval_minutes', value)}
                min={LIMITS.summary_interval_minutes.min}
                max={LIMITS.summary_interval_minutes.max}
                suffix="min"
                error={errors.summary_interval_minutes}
                required
              />
            </div>

            {form.handler_kind === 'agent' && (
              <fieldset>
                <legend className="text-sm font-medium text-zinc-300 mb-2">Files the agent may open</legend>
                <div className="flex flex-wrap gap-x-6 gap-y-2">
                  {AGENT_READABLE_TYPES.map((type) => (
                    <Checkbox
                      key={type}
                      label={TYPE_LABELS[type]}
                      checked={form.agent_readable_types.includes(type)}
                      onChange={(checked) => toggleType(type, checked)}
                    />
                  ))}
                </div>
              </fieldset>
            )}

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <Select
                label="Triage"
                visibleLabel="Triage"
                value={form.triage_mode}
                onChange={(value) => onChange('triage_mode', value as InboxFormState['triage_mode'])}
                options={TRIAGE_MODE_OPTIONS}
                description="Plans in shadow runs the new triage beside the current one, applying nothing, so the two can be compared."
              />
              <Toggle
                label="Filter automatic mail"
                checked={form.filter_auto_mail}
                onChange={(checked) => onChange('filter_auto_mail', checked)}
                description="Newsletters, out-of-office replies and bounces are kept but marked Filtered"
              />
            </div>
          </div>
        )}
      </div>

      <div className="flex gap-2 pt-4 border-t border-white/[0.08]">
        <Button type="submit" disabled={saving || blocked}>
          {saving ? 'Saving...' : editing ? 'Save changes' : 'Create inbox'}
        </Button>
        <Button type="button" variant="secondary" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

/**
 * Apply automatically, I can undo: the same switch on a shared inbox (here)
 * and on your own (Your inbox). Off, it reads "Ask me first". On the older
 * triage it says it covers the inbox's meetings only, since only plans
 * (and meetings, which are always planned) follow it.
 */
export function AutoApplyToggle({ checked, triageMode, onChange }: {
  checked: boolean;
  triageMode: InboxSettings['triage_mode'];
  onChange: (checked: boolean) => void;
}) {
  return (
    <Toggle
      label={<>{AUTO_APPLY_WORDS.label}<span className="ml-2 text-xs font-normal text-zinc-400">{checked ? AUTO_APPLY_WORDS.onSwitch : AUTO_APPLY_WORDS.off}</span></>}
      checked={checked}
      onChange={onChange}
      description={triageMode === 'plans' ? AUTO_APPLY_WORDS.help : `${AUTO_APPLY_WORDS.help} ${AUTO_APPLY_WORDS.olderTriage}`}
    />
  );
}
