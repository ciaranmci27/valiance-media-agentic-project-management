import { everydayKey, everydayRule, everydayText, fileSize, isRecordId } from './agent-write-fields';
import { isProjectViewWrite, logoTarget, reviewRoute, targetLabels, type ReviewReference } from './agent-write-targets';
import { invoiceDraftTarget } from './invoice-draft-path';
import { invoiceRequestSchema } from './schemas/assistant-invoice';
import { ASSISTANT_UPDATE_SUBJECT, assistantClientUpdate, assistantPortalUpdate } from './schemas/assistant-delivery';
import { experienceWriteSchema, type ViewSettings } from './project-experience';

/** Shared words for the gate, held approvals from older releases and the app's decision sentence. */
export function isDraftReceipt(method: unknown, path: unknown): boolean {
  return method === 'POST' && typeof path === 'string' && /^\/api\/v1\/billing\/draft-notices\/relayed\/?$/.test(path);
}

type HeldAction = { type: string; details?: Record<string, unknown> | null } | null;

/** A short notification can never stand in for the whole change: every held
 * write but a reminder receipt is read as it was sent. */
export function needsWriteReview(action?: HeldAction): boolean {
  if (action?.type !== 'agent.write') return false;
  const details = action.details;
  if (details?.personal_delivery === true) return true;
  return !isDraftReceipt(details?.method, details?.path) && Number(details?.risk_class) !== 1;
}

/** Money, access and an assistant's deliveries: the record names stay in the viewer's own review. */
export function isSensitiveWrite(action?: HeldAction): boolean {
  return needsWriteReview(action) && (action?.details?.personal_delivery === true || ![2, 3].includes(Number(action?.details?.risk_class)));
}

/** The gate found that the notification already says all of it (wholePreview),
 * so it can be decided where it is read, in a chat too. */
export function previewIsWhole(action?: HeldAction): boolean {
  return action?.details?.whole_preview === true && needsWriteReview(action) && !isSensitiveWrite(action);
}

export const RECEIPT_EFFECT = 'Future checks skip these reminders. No invoice is changed or sent.';

export function receiptSummary(body: unknown): string {
  const ids = (body as { invoice_ids?: unknown } | null)?.invoice_ids;
  const count = Array.isArray(ids) ? new Set(ids).size : 0;
  return `mark ${count ? count + ' ' : ''}draft invoice reminder${count === 1 ? '' : 's'} as passed on`;
}

/** Older releases stored the request body as JSON, sometimes cut off mid-value. */
function parsePreview(text: string): unknown {
  try { return JSON.parse(text); } catch { return null; }
}

export function heldReceipt(details: Record<string, unknown>): string | null {
  if (!isDraftReceipt(details.method, details.path)) return null;
  if (details.risk_class === 2 && typeof details.does === 'string') return details.does;
  return receiptSummary(typeof details.preview === 'string' ? parsePreview(details.preview) : null);
}

// Unknown fields get a label and a warning, never their value. The route test
// checks the actual input schemas so a new field needs an explicit decision.
const visible = new Set(`
action adjustment_type agent_activity_retention_days agent_close_policy agent_create_policy
agent_event_types agent_health_history_days agent_key_lifetime_days agent_profile agent_readable_types
agent_role agent_run_retention_days agent_self_assign all_assistants all_runtime_agents
allocated_amount allocated_hours amount amount_basis answer_buttons apply archived ask_first
ask_people_directly auto_apply auto_approve_human_hours billing_timing budget_period
budget_tokens budget_usd business_address business_email business_name business_phone cap_mode
cap_value category chat chat_retention_days close_policy combine_with_retainer completeSetup create_key
create_keys create_policy create_webhooks currency daily_usd date days_of_month default_invoice_notes
description display_name dry_run due_date effect effective_at effective_date
email_notifications_enabled enabled end_date ends_on events every_weeks expires_in_days
filter_auto_mail format give_beyond_role hourly_rate hours hours_trigger invoice_number invoice_type
is_active item_type keep key_expires_in_days key_name kind label lead_days listen locale max_attachment_mb
max_concurrent_runs max_copies max_run_spend_cents method min_amount module modules monthly_cost_usd
monthly_usd name on only_new paid_date paused payment_date payment_instructions payment_method
payment_terms payment_terms_days period_start permission permissions personal_key_lifetime_days
position profile provider rate rate_per_minute reachable_directly read_only recurrence_frequency
retention_days revision role rotate runtime_hosted runtime_model scope scopes seats self_assign
send_rate_per_minute service_end_date service_start_date start_date start_offset_hours starts_on
status stop_old_now stream_replies summary_interval_minutes timezone title tools triage_mode trigger_amount
webhook_retention_days weekStart weeks_anchor write_rate_per_minute
`.trim().split(/\s+/));

// These fields belong in an authorized review only. Even a visible name must
// not turn a notification, activity log or saved question into an address book.
const destinations = new Set(`
address aliases channel domain email handle match_role new_email overlap_hours routing_domain routing_local_part url verified workspace_id
`.trim().split(/\s+/));
const members = new Set(`
access_member_ids agent_escalate_to agent_id agent_ids assigneeIds decision_member_id default_agent_id
default_assignee_member_id escalate_to handler_member_id lead_ids member_id member_ids orchestrator_id
owner_ids owner_member_id person_id
`.trim().split(/\s+/));
const teams = new Set('agent_escalate_to_group decision_group_id default_assignee_group_id escalate_to_group group_id match_group_id owner_group_ids'.split(' '));
const projects = new Set('add default_project_id projectId project_id project_ids remove'.split(' '));
const privateFields = new Set(`
accentColor access_token after api_key assignMe assistant_setup_id avatar avatar_url
brandColor brandShades context defaults document email_notification_prefs excluded_ips external_id fields file filters
foldDone group id initiativeIds instructions invertLogoInSidebar invoice_id ip key keys landing layout limit
line_item_id member name_template notes notification_prefs owners
password pins priority profiles project_settings projects
redact_keys reference request_id retainer_id secret settings
setup_id showNameUnderLogo showSection showTags sidebarActiveProjects sidebarProjects sidebarSearch
slug start tagline tags template template_key templates time_entry_id token unread updated
username value version views webhook_events webhooks
`.trim().split(/\s+/));

const groups = new Set(['line_items', 'time_allocations', 'link_lines', 'rules', 'limits']);
const reviewGroups = new Set(['audience', 'handlers', 'identities']);

/** The draft a correction would change, as it is now. */
export type InvoiceSnapshot = {
  status: string; date: string; due_date: string | null; amount: number; currency: string; updated_at: string;
  line_items: { description?: string; amount: number; item_type?: string }[];
};

type Reviewer = {
  method: string; path: string; query?: string; invoice?: InvoiceSnapshot;
  resolve: (kind: ReviewReference, id: string, parent?: string) => string | null | undefined;
};

function referenceKind(key: string): ReviewReference | null {
  if (members.has(key)) return 'member';
  if (teams.has(key)) return 'group';
  if (projects.has(key)) return 'project';
  if (key === 'inbox_id') return 'inbox';
  if (key === 'key_ids') return 'key';
  return null;
}

export function previewFieldPolicy(key: string) {
  if (visible.has(key)) return 'value';
  if (groups.has(key)) return 'group';
  if (referenceKind(key) || key === 'ref') return 'reference';
  if (destinations.has(key) || reviewGroups.has(key)) return 'reviewer';
  if (privateFields.has(key)) return 'private';
  return 'unknown';
}

const wording = new Map(Object.entries({
  invoice_number: 'Invoice', amount: 'Amount', currency: 'Currency', status: 'Status',
  date: 'Date', due_date: 'Due', paid_date: 'Paid on', method: 'Method', budget_usd: 'Budget (USD)',
  hours: 'Hours', rate: 'Rate', role: 'Role', enabled: 'Enabled', action: 'Action',
  hourly_rate: 'Hourly rate', effective_at: 'Effective from', effective_date: 'Effective date',
  payment_date: 'Payment date', payment_method: 'Payment method', adjustment_type: 'Adjustment',
  monthly_usd: 'Budget (USD)', budget_period: 'Budget period', paused: 'Paused',
  auto_approve_human_hours: 'Automatically approve new hours', payment_terms_days: 'Payment terms in days',
  business_name: 'Business name', business_email: 'Business email', payment_terms: 'Payment terms',
  payment_instructions: 'Payment instructions', default_invoice_notes: 'Invoice notes',
  trigger_amount: 'Draft at', min_amount: 'Minimum amount', cap_mode: 'Billing cap', cap_value: 'Cap value',
  hours_trigger: 'When to draft hours', weeks_anchor: 'First week', combine_with_retainer: 'Combine with retainer',
  line_items: 'Invoice line', link_lines: 'Linked line', time_allocations: 'Time allocation',
  period_start: 'Period start', provider: 'Provider', monthly_cost_usd: 'Monthly cost (USD)', seats: 'Seats',
  daily_usd: 'Daily limit (USD)', max_run_spend_cents: 'Maximum per run (cents)', budget_tokens: 'Token budget',
  give_beyond_role: 'Grant access beyond the role', scopes: 'Access scopes', permissions: 'Permissions',
  external_id: 'External reference', fields: 'Credential fields', key: 'Key', document: 'Imported document', id: 'Record',
  owner_ids: 'Owners', agent_ids: 'Agents', member_ids: 'Members',
  add: 'Add to projects', remove: 'Remove from projects', project_ids: 'Projects', owner_group_ids: 'Owner groups',
  ref: 'Applies to', url: 'Destination URL', email: 'Email', new_email: 'New email', domain: 'Domain',
  handler_member_id: 'Handler', orchestrator_id: 'Reports to', person_id: 'Person', lead_ids: 'Group leads',
  overlap_hours: 'Hours the old key will still work', stop_old_now: 'Stop the old key now', keep: 'Key to keep', match_role: 'Role to include',
  key_ids: 'API keys', identities: 'Identity', handlers: 'Handler',
}));

// Only the everyday review uses these words.
const everydayWording = new Map(Object.entries({
  assignee_ids: 'Assignees', task_ids: 'Tasks', blocked_by_ids: 'Waits on', entry_ids: 'Time entries', ids: 'Suggestions', user_id: 'Written as',
  subtask_ids: 'Subtasks in order', content_base64: 'File content', attachment_ids: 'Attachments', triage_ids: 'Emails', cc: 'Cc', bcc: 'Bcc',
  pin: 'PIN', member_ids: 'Members', project_ids: 'Projects', project_id: 'Project', batch: 'Undo',
}));

const uuid = /\b[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}\b/i;

function labelFor(key: string): string {
  if (!/^[a-z][a-z0-9_]{0,55}$/i.test(key)) return 'Other field';
  const label = key.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/_ids?$/, '').replaceAll('_', ' ');
  return wording.get(key) ?? label[0].toUpperCase() + label.slice(1);
}

export type WriteReview = { photo?: { message: string; index: number }; action?: string; rows: { label: string; value: string }[]; hidden: string[]; blocked?: boolean };

/** Never include URL credentials, signed parameters or opaque webhook tokens.
 * When the path itself can't be shown, the reviewer cannot verify the target. */
function destinationUrl(value: unknown): { text: string; masked: boolean } | null {
  if (typeof value !== 'string') return null;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    const parts = url.pathname.split('/');
    const end = parts.findIndex(part => part.length > 24 || /[^a-zA-Z0-9_.-]/.test(part) || /\d{6}|token|secret|api[-_]?key/i.test(part));
    const path = end < 0 ? url.pathname : parts.slice(0, end).join('/') + '/…';
    return { text: url.origin + path, masked: end >= 0 || !!(url.username || url.password || url.search || url.hash) };
  } catch {
    return null;
  }
}

function displayValue(key: string, value: unknown): string | null {
  if (value === null) return 'Clear';
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (typeof value === 'number') return String(value);
  if (typeof value !== 'string' || uuid.test(value) || /^\s*[{[]/.test(value)) return null;
  if (key === 'cap_mode' && value === 'none') return 'No cap';
  return value.trim() || 'Clear';
}

const startLabels: Record<keyof NonNullable<ViewSettings['start']>, string> = {
  landing: 'Open first', layout: 'Layout', group: 'Group by', scope: 'Show tasks',
  foldDone: 'Fold completed tasks', priority: 'Show priority', updated: 'Show last update',
  showTags: 'Show tags', showSection: 'Show section', assignMe: 'Suggest task creator as assignee',
};

/** A shared view replaces the project settings document. Make resets explicit
 * and interpret only this route's strictly validated layout and filters. */
function projectViewRows(body: unknown, add: (label: string, value: string | null) => void,
  resolve: (kind: ReviewReference, id: string, parent?: string) => string | null) {
  const parsed = experienceWriteSchema.safeParse(body);
  if (!parsed.success || parsed.data.scope === 'workspace') {
    // Only a person can set workspace defaults, even on a legacy request.
    add(parsed.success && parsed.data.scope === 'workspace' ? 'Workspace defaults (owner only)' : 'Shared project settings', null);
    return;
  }
  const words = (value: string) => value[0].toUpperCase() + value.slice(1).replaceAll('_', ' ');
  if (parsed.data.scope === 'member') {
    add('Who sees it', 'Only the agent itself, in every project');
    for (const [key, value] of Object.entries(parsed.data.settings.start ?? {})) {
      add(startLabels[key as keyof typeof startLabels], typeof value === 'boolean' ? (value ? 'Yes' : 'No') : words(value));
    }
    return;
  }
  const { projectId, settings } = parsed.data;
  const project = resolve('project', projectId);
  add('Project', project);
  if (parsed.data.scope === 'personal') add('Who sees it', 'Only the agent itself');
  // Still collect the references on the first pass, before names are loaded.
  const show = (label: string, value: string | null) => {
    if (project) add(label, value?.trim() && !/[\r\n]|:\/\//.test(value) && !uuid.test(value) ? value : null);
  };
  function start(prefix: string, layout: ViewSettings['start']) {
    if (!layout || !Object.keys(layout).length) return show('Starting view', 'Use workspace defaults');
    for (const [key, value] of Object.entries(layout)) {
      const text = typeof value === 'boolean' ? (value ? 'Yes' : 'No')
        : value === 'mine' ? 'Each person’s own tasks' : words(value);
      show(prefix + startLabels[key as keyof typeof startLabels], text);
    }
  }
  start('', settings.start);
  const specified = Object.keys(settings.start ?? {}).length;
  if (specified > 0 && specified < Object.keys(startLabels).length) {
    show('Other starting settings', 'Reset to workspace defaults');
  }
  const views = settings.views ?? [];
  show('Shared views after this change', views.length ? String(views.length) : 'None');
  views.forEach(({ name, start: layout, filters }, index) => {
    const prefix = 'View ' + (index + 1) + ' · ';
    show(prefix + 'Name', name);
    start(prefix, layout);
    const list = (label: string, values: (string | null)[]) => {
      if (values.length) show(prefix + label, values.includes(null) ? null : values.join(', '));
    };
    list('Status', filters.status.map(words));
    list('Priority', filters.priority.map(words));
    list('Tags', filters.tags);
    list('Assignees', filters.assigneeIds.map(id => id === '__unassigned__' ? 'Unassigned' : resolve('member', id)));
    list('Sections', (filters.initiativeIds ?? []).map(id => id === '__no_initiative__' ? 'No section' : resolve('initiative', id, projectId.toLowerCase())));
    if (filters.unread !== undefined) show(prefix + 'Unread only', filters.unread ? 'Yes' : 'No');
  });
}

const lineTypes: Record<string, string> = {
  fixed: 'Fixed price', reimbursement: 'Reimbursement, no tax', hourly: 'Hourly', recurring: 'Recurring',
};

/** An assistant's invoice request, one row per line with its type first, so a
 * description can never pass for a type. A correction shows before and after,
 * and is blocked once the draft is no longer the one it was written for. */
function invoiceRows(body: unknown, path: string, now: InvoiceSnapshot | undefined, add: (label: string, value: string | null) => void) {
  const parsed = invoiceRequestSchema(path).safeParse(body);
  if (!parsed.success) return add('Invoice details', null);
  const next = parsed.data;
  const editing = !!invoiceDraftTarget(path)?.invoice;
  if (editing && !now) return add('Current draft', null);
  if (now && 'version' in next && (now.status !== 'draft' || Date.parse(now.updated_at) !== Date.parse(next.version as string))) {
    add('Out of date', 'This draft changed after the request. Reject it and ask again.');
    return add('Changes', null);
  }
  const money = (amount: number) => `${next.currency} ${Number(amount).toFixed(2)}`;
  const words = (line: InvoiceSnapshot['line_items'][number]) => [
    lineTypes[line.item_type ?? 'fixed'] ?? 'Other', money(line.amount), (line.description ?? '').replace(/\s+/g, ' ').trim(),
  ].join(' · ');
  const show = (label: string, after: string, before: string | undefined) => {
    if (before === undefined || before === after) return add(label, after);
    add(`${label} (before)`, before);
    add(`${label} (after)`, after);
  };
  show('Date', next.date, now?.date);
  show('Due', next.due_date ?? 'No due date', now && (now.due_date ?? 'No due date'));
  const count = Math.max(next.line_items.length, now?.line_items.length ?? 0);
  for (let i = 0; i < count; i++) {
    const after = next.line_items[i], before = now?.line_items[i];
    const label = `Invoice line ${i + 1}`;
    if (!after) add(`${label} (removed)`, words(before!));
    else if (now && !before) add(`${label} (new)`, words(after));
    else show(label, words(after), before && words(before));
  }
  show('Total before tax', money(next.amount), now && money(now.amount));
}

/** Render submitted values without exposing nested credentials or raw references.
 * Keep each invoice line together and make even a partial review explicit. */
export function reviewWrite(body: unknown, reviewer?: Reviewer): WriteReview {
  const rows: WriteReview['rows'] = [];
  const hidden = new Set<string>();
  let blocked = false;
  const withhold = (label: string) => {
    hidden.add(label);
    blocked = true;
  };
  const route = reviewer && reviewRoute(reviewer.method, reviewer.path);
  // A held body is at most 256 KB, so an everyday change is always shown whole.
  let remaining = route?.everyday ? 300_000 : 12000;
  const rowLimit = route?.everyday ? 1000 : 120;
  const add = (label: string, value: string | null) => {
    if (value === null || value.length + label.length > remaining || rows.length >= rowLimit) {
      withhold(label);
      return;
    }
    rows.push({ label, value });
    remaining -= label.length + value.length;
  };
  const resolve = (kind: ReviewReference, value: unknown, parent?: string) => {
    if (typeof value !== 'string' || value.length !== 36 || !uuid.test(value)) return null;
    const name = reviewer?.resolve(kind, value.toLowerCase(), parent);
    return name?.trim() || null;
  };
  if (reviewer && !route) withhold('Action');
  if (reviewer && route) {
    if (route.logo) add('Logo', logoTarget(reviewer.query ?? ''));
    let parent: string | undefined;
    let parentsVisible = true;
    for (const { kind, id } of route.targets) {
      const name = reviewer.resolve(kind, id, parent)?.trim() || null;
      parentsVisible = parentsVisible && !!name;
      add(targetLabels[kind], parentsVisible ? name : null);
      parent = id;
    }
  }
  const targetCount = rows.length;
  function visit(record: unknown, prefix: string, depth: number) {
    if (!record || typeof record !== 'object' || Array.isArray(record) || depth > 3) {
      withhold(prefix.trim() || 'Request details');
      return;
    }
    for (const [key, value] of Object.entries(record)) {
      const label = prefix + labelFor(key);
      const policy = previewFieldPolicy(key);
      const identityRef = key === 'external_id' && reviewer?.path.replace(/\/$/, '') === '/api/v1/identities';
      if (policy === 'unknown') {
        withhold(label);
      } else if (policy === 'private' && !identityRef) {
        hidden.add(label);
        // Unstructured imports and settings may include access changes or
        // credentials. A label cannot substitute for verifying those changes.
        if (['document', 'settings', 'project_settings', 'template', 'assistant_setup_id', 'setup_id'].includes(key)) blocked = true;
      } else if (!reviewer && (policy === 'reference' || policy === 'reviewer')) {
        hidden.add(label);
      } else if (value === null || (Array.isArray(value) && value.length === 0)) {
        if (key === 'project_ids' && reviewer?.path.startsWith('/api/v1/webhook-endpoints')) {
          add(label, value === null ? 'All projects' : 'No projects');
        } else {
          add(label, key === 'audience' ? 'Everyone with access' : 'Clear');
        }
      } else if (key === 'url') {
        const url = destinationUrl(value);
        add(label, url?.text ?? null);
        if (url?.masked) withhold('Parts of the URL');
      } else if (policy === 'reference') {
        const kind = key === 'ref' ? (record as { kind?: unknown }).kind : referenceKind(key);
        if (kind === 'role') add(label, displayValue(key, value));
        else if (kind === 'member' || kind === 'group' || kind === 'project' || kind === 'inbox' || kind === 'key') {
          const ids = Array.isArray(value) ? value : [value];
          const names = ids.slice(0, 200).map(id => resolve(kind, id));
          add(label, ids.length > 200 || names.includes(null) ? null : names.join(', '));
        } else withhold(label);
      } else if (policy === 'group' || reviewGroups.has(key)) {
        if (Array.isArray(value)) {
          value.slice(0, 120).forEach((item, i) => visit(item, `${label} ${i + 1} · `, depth + 1));
          if (value.length > 120) withhold(label);
        } else if (typeof value === 'object' && Object.keys(value).length === 0) {
          add(label, 'Empty');
        } else {
          visit(value, label + ' · ', depth + 1);
        }
      } else if (Array.isArray(value)) {
        const values = value.map(item => displayValue(key, item));
        add(label, values.includes(null) ? null : values.join(', '));
      } else {
        add(label, displayValue(key, value));
      }
    }
  }
  /** An internal or outward change: everything sent, each reference by its name. */
  function everyday(record: unknown, prefix: string, depth: number) {
    if (!record || typeof record !== 'object' || Array.isArray(record) || depth > 6) return withhold(prefix.trim() || 'Request details');
    const none = reviewer?.method === 'POST' ? 'None' : 'Clear';
    const map = (value: object, label: string, key: string, level: number) => {
      for (const [name, item] of Object.entries(value)) {
        const said = everydayKey(name);
        const row = `${label} · ${said ?? 'Other field'}`;
        if (!said || level > 6) withhold(row);
        else if (item === null || item === '') add(row, none);
        else if (isRecordId(item)) {
          const rule = everydayRule(name);
          const kind = rule && typeof rule === 'object' ? rule.ref : key === 'roles' || key === 'values' ? 'member' : null;
          add(row, kind && resolve(kind, item));
        } else if (Array.isArray(item)) {
          const texts = item.map(everydayText);
          add(row, texts.includes(null) ? null : texts.join(', ') || none);
        } else if (typeof item === 'object') map(item, row, key, level + 1);
        else add(row, everydayText(item));
      }
    };
    for (const [key, value] of Object.entries(record)) {
      const label = prefix + (everydayWording.get(key) ?? labelFor(key));
      const rule = everydayRule(key, value, record as Record<string, unknown>, reviewer?.path);
      if (rule === null) withhold(label);
      else if (rule === 'private') hidden.add(label);
      else if (rule === 'file') {
        const size = fileSize(value);
        add(label, size && `${size}. The content is not shown here.`);
      } else if (value === null || value === '' || (Array.isArray(value) && value.length === 0)) add(label, none);
      else if (rule === 'secret') add(label, 'Set to a new value, not shown here');
      else if (rule === 'map') map(value as object, label, key, depth);
      else if (typeof rule === 'object') {
        const ids = Array.isArray(value) ? value : [value];
        const names = ids.slice(0, 500).map(id => resolve(rule.ref, id));
        add(label, ids.length > 500 || names.includes(null) ? null : names.join(', '));
      } else if (isRecordId(value)) add(label, key === 'assignee' ? resolve('member', value) : null);
      else if (Array.isArray(value)) {
        if (value.some(item => item && typeof item === 'object')) value.forEach((item, i) => everyday(item, `${label} ${i + 1} · `, depth + 1));
        else {
          const texts = value.map(everydayText);
          add(label, texts.includes(null) ? null : texts.join(texts.some(text => text!.includes(',')) ? '\n' : ', '));
        }
      } else if (typeof value === 'object') everyday(value, label + ' · ', depth + 1);
      else add(label, everydayText(value));
    }
  }
  if (reviewer && isProjectViewWrite(reviewer.method, reviewer.path)) projectViewRows(body, add, resolve);
  else if (reviewer && reviewer.method === 'POST' && invoiceDraftTarget(reviewer.path)) invoiceRows(body, reviewer.path, reviewer.invoice, add);
  else if (reviewer && /\/client-notifications\/?$/.test(reviewer.path)) {
    const email = assistantClientUpdate.safeParse(body);
    if (!email.success) {
      // A company agent may send the other kinds, in words an assistant may not use.
      add('Delivery', 'Email to the project’s client.');
      everyday(body, '', 0);
    } else {
      add('To', email.data.recipient);
      add('Subject', ASSISTANT_UPDATE_SUBJECT);
      add('Message', email.data.summary);
      add('Delivery', 'Email only. No attachments, portal link or automatic billing details.');
    }
  } else if (reviewer && /\/portal\/updates\/?$/.test(reviewer.path)) {
    const post = assistantPortalUpdate.safeParse(body);
    add('Audience', 'Everyone with access to this project’s client portal');
    if (!post.success) everyday(body, '', 0);
    else {
      add('Type', post.data.update_type);
      add('Title', post.data.title);
      if (post.data.content) add('Message', post.data.content);
    }
  } else if (route?.everyday) {
    if (body !== null && body !== undefined) everyday(body, '', 0);
  } else if (body !== null && body !== undefined) visit(body, '', 0);
  const names = [...hidden];
  if (rows.length === targetCount && names.length > 0) blocked = true;
  return { ...(route && { action: route.action }), rows, hidden: names.length > 12 ? [...names.slice(0, 12), `${names.length - 12} more fields`] : names,
    ...(blocked ? { blocked: true } : {}) };
}

/** Whether a notification already says the whole change: one text, uncut, on
 * the one record its summary names. `actor` may sign it with its own id. */
export function wholePreview(write: { method: string; path: string; body: unknown; actor: string }, preview: string | null): boolean {
  if (!preview || !write.body || typeof write.body !== 'object' || Array.isArray(write.body)) return false;
  const sent = Object.entries(write.body).filter(([key, value]) => !(key === 'user_id' && value === write.actor));
  if (sent.length !== 1 || typeof sent[0][1] !== 'string' || sent[0][1].replace(/\s+/g, ' ').trim() !== preview) return false;
  const review = reviewWrite(Object.fromEntries(sent), { ...write, resolve: () => 'Record' });
  return !review.blocked && !review.hidden.length && reviewRoute(write.method, write.path)?.targets.length === 1;
}

/** The names of what else a write sends, for a notification that shows one text of it. */
export function otherFields(body: Record<string, unknown>, shown: string): string[] {
  return Object.keys(body).filter(key => key !== shown && key !== 'user_id').map(key => everydayWording.get(key) ?? labelFor(key));
}

export function reviewText(review: WriteReview): string {
  return review.rows.map(row => `${row.label}: ${row.value}`).join(' · ');
}

export function legacyWriteReview(value: unknown): WriteReview | null {
  if (typeof value !== 'string' || !/^[\[{]/.test(value.trim())) return null;
  const body = parsePreview(value);
  return body ? reviewWrite(body) : { rows: [], hidden: ['Full request'] };
}

export function readablePreview(value: unknown): string | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  const text = value.trim();
  if (/^(?:\{|\[\s*["{\[\d])/.test(text)) {
    return reviewText(reviewWrite(parsePreview(text))) || 'Ask the agent for details before approving.';
  }
  return text.replace(new RegExp(uuid, 'gi'), '(reference)').replace(/\s+/g, ' ');
}
