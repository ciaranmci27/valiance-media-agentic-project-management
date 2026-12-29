import type { ReviewReference } from './agent-write-targets';
import { formatInZone } from './time-format';

/** How a field of an internal or outward write is shown to the person who
 * decides it. A field with no rule is named and blocks the approval, so a new
 * field needs an explicit decision (verify-agent-autonomy walks the schemas). */
export type EverydayRule = 'value' | 'url' | 'map' | 'private' | 'secret' | 'file' | { ref: ReviewReference } | null;

const words = (text: string) => text.trim().split(/\s+/);

const values = new Set(words(`
  accent_color acceptance_criteria action address addressee agent_label ai_readiness alert_mode also_send_to_channel anchor apply
  assignee audience audit_interval_hours auto_merge_enabled autonomous_enabled bcc billing_address billing_email bills_client blocked body
  brief budget_type budget_value buffer_days by_when category cc change changes channel chat_enabled client_time_billing color
  company completed confidence contact content context create_initiative criterion custom_role date decision default default_work_type delay_note
  delivery_health depends_on description detail dollar_interval domain due_date due_in_days effort_estimate email email_enabled emails
  enabled end end_date end_time ends_at entity_type estimated_value evidence expires_at failure field_key fields file_path
  file_size fixed_date fixed_price flags freq goals guidance head_sha health health_note holidays hourly_rate hourly_tracking in_thread
  info_request initiative instructions integration_branch intent interval is_active is_primary is_primary_client items key kind
  label link links lost_access main match_kind match_value message milestone mime_type mode month_day month_week month_weekday
  name new_sort_order newBudget newBudgetType note notes notification_thresholds notify occurred_at occurrence_note oldBudget
  oldBudgetType options organizer original outcome owner owner_role parent_item phone pinned policy priority private production_branch
  project project_brief project_color project_description project_name provider question question_for_human questions reason
  reasoning reassign rearm_thresholds_on_budget_change recipient recipients recommended recurrence rejection_reason relation
  remind_at remind_on removed_steps repo_path require_alert_approval required restore_deleted role satisfied schedule_calendar
  scheduled_at scope section section_mappings section_order segments sent_at settles_earlier show_credentials show_files
  show_hours show_invoices show_progress show_updates skip_if_open sort_order source source_note start start_date start_in_days
  start_time starts_at status subtasks suggested_reply suggestion_queue_cap suggestions_per_cycle summary suspicious tags
  target_date task_type tax_rate template_key text thread_summary thresholdPct time_tracking_enabled timezone title to to_agent
  topic type update_type urgent value verdict visibility weekdays welcome_message what when who why work_queue work_type
  worked_until calendar_days date_rule day_off days from input not_before sign unit weeks work_days agents allow_partial attendees extra_steps dry_run
  use_workspace_days finished_on skipped with_followers update_dates follow_again date_rules delay waiting_on details needs_details correction archived position
  reason_required details_required tell_owner_after risky_ask
`));

const urls = new Set(words('avatar_url doc_url file_url logo_url pr_url url'));

/** Objects whose keys are data: template roles and values, notification kinds. */
const maps = new Set(words('chat email in_app inputs key_date_offsets key_dates metadata roles slot_overrides values'));

/** Bookkeeping: named, never shown. None of it changes what is written. */
const privates = new Set(words(`
  attempt dedupe_key expected_revision expected_version id idempotency_key instance instance_id meeting_key preview_token request_id run_id
  steps upload_id version worked_ms
`));

const refs: Record<string, ReviewReference> = Object.fromEntries(([
  ['member', `addressee_member_id agent_id asked_to assigned_to assignee_ids default_member_id member_id member_ids members
    owner_id owner_member_id person_id reviewer_id suggested_assignee_id user_id`],
  ['group', 'asked_to_group owner_group_id'],
  ['project', 'project_id project_ids'],
  ['task', 'blocked_by_ids include_task_ids parent_task_id subtask_ids task_id task_ids'],
  ['goal', 'goal_id project_goal_id'], ['initiative', 'initiative_id'], ['time', 'entry_ids'], ['invoice', 'invoiceId invoice_ids'],
  ['contact', 'contact_id'], ['lead', 'lead_id'], ['reminder', 'reminder_id'], ['entityFile', 'entity_file_id'],
  ['suggestion', 'bundle_with ids'], ['connection', 'connection_id'], ['inbox', 'inbox_id'], ['message', 'message_id source_message_id'],
  ['conversation', 'conversation_id'], ['emailFile', 'attachment_ids email_attachment_id'], ['sorted', 'triage_ids'], ['planItem', 'plan_item_id item_id replaces_item_id withdraw_item_ids'],
  ['replyPoint', 'point_id settled_reply_ids'], ['chatMessage', 'chat_message_id'], ['dateChange', 'batch'], ['delayReason', 'reason_id'], ['templateGroup', 'group_id'],
] as [ReviewReference, string][]).flatMap(([kind, keys]) => words(keys).map(key => [key, kind])));

/** What a record named by entity_type and entity_id is. */
const entities: Record<string, ReviewReference> = {
  task: 'task', project: 'project', lead: 'lead', comment: 'comment', member: 'member', contact: 'contact', suggestion: 'suggestion', goal: 'goal',
};

export function everydayRule(key: string, value?: unknown, record: Record<string, unknown> = {}, path = ''): EverydayRule {
  // A few names mean something else on one route.
  if (key === 'id' && /\/schedule\/?$/.test(path)) return { ref: 'task' };
  if ((key === 'add' || key === 'remove') && /\/agent-activities\//.test(path)) return 'value';
  if (key === 'lead_id' && /\/projects(?:\/[^/]+)?\/?$/.test(path)) return { ref: 'member' };
  // Using a template and changing what it started: what happens to each step is the change itself.
  if (/\/task-templates\/(?:[^/]+\/run|runs\/[^/]+\/change)\/?$/.test(path)) {
    if (key === 'steps') return 'value';
    if (key === 'step' || key === 'follow_again') return (Array.isArray(value) ? value : [value]).every(isRecordId) ? { ref: 'task' } : 'value';
  }
  // Asana's own numbers, as its links show them.
  if ((key === 'project_id' || key === 'project_ids' || key === 'section_id' || key === 'workspace_id') && /\/imports\/asana\//.test(path)) return 'value';
  if (key === 'entity_id') {
    const kind = entities[String(record.entity_type)];
    return kind ? { ref: kind } : null;
  }
  if (key === 'link' && typeof value === 'string') return 'url';
  if (key === 'content_base64') return 'file';
  // Whether it is set or cleared is said, never what it is.
  if (key === 'pin') return 'secret';
  if (maps.has(key) && value && typeof value === 'object' && !Array.isArray(value)) return 'map';
  if (key === 'key_dates' || key === 'roles' || key === 'inputs') return 'value';
  if (Object.hasOwn(refs, key)) return { ref: refs[key] };
  if (urls.has(key)) return 'url';
  if (values.has(key)) return 'value';
  return privates.has(key) ? 'private' : null;
}

/** The schema check asks by name alone: maps and lists of records are walked by their own fields. */
export const hasEverydayRule = (key: string) => maps.has(key) || key === 'entity_id' || key === 'add' || key === 'remove'
  || key === 'section_id' || key === 'workspace_id' || key === 'step' || everydayRule(key) !== null;

/** Text that carries a credential, a signed link or characters that reorder
 * what is read is never repeated: the reviewer is told, and cannot approve it. */
const unsafe = /\b(?:pk|sk|rk)_(?:live|test)_\w|\b(?:ghp|gho|ghs|github_pat|xox[abprs]|AKIA)[\w-]{12}|\bBearer\s+(?=\S*\d)[\w.~+/-]{16}|-----BEGIN [A-Z ]*PRIVATE KEY|\beyJ[\w-]{10,}\.eyJ|[?&#](?:access_token|api_?key|auth|code|key|password|secret|sig|signature|token|x-amz-[a-z-]+)=[^\s&]|:\/\/[^\s/@:]+:[^\s/@]+@|[\u202A-\u202E\u2066-\u2069]/i;
const secretName = /secret|token|password|passcode|api_?key|credential/i;
const uuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
const moment = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})$/;

export const isRecordId = (value: unknown): boolean => typeof value === 'string' && uuid.test(value.trim());

/** One submitted value, whole and exactly as written. Null: it must not be shown. */
export function everydayText(value: unknown): string | null {
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (typeof value === 'number') return String(value);
  if (typeof value !== 'string' || isRecordId(value) || unsafe.test(value)) return null;
  if (moment.test(value) && !Number.isNaN(Date.parse(value))) return `${formatInZone(value, undefined, 'UTC')} UTC`;
  return value.trim();
}

/** A free-form key, such as a template role. Null: it could name a secret. */
export function everydayKey(key: string): string | null {
  return /^[\w .:-]{1,80}$/.test(key) && !secretName.test(key) && !uuid.test(key) ? key.replaceAll('_', ' ') : null;
}

/** What is known about a file sent as text: its size, never its content. */
export function fileSize(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const bytes = Math.floor(value.replace(/=+$/, '').length * 3 / 4);
  return bytes < 1024 ? `${bytes} bytes` : `${(bytes / 1024).toFixed(0)} KB`;
}
