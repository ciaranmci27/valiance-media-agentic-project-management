import { isDeepStrictEqual } from 'node:util';
import type { SupabaseClient } from '@supabase/supabase-js';
import { permissionLabel, type AccessContext } from '@/lib/access-control';
import { insertProject, patchProject } from '@/lib/supabase/queries';
import { accessAllows, apiKeyAllows, sanitizeProjectForAccess } from './access';
import { createProjectSchema, DELIVERY_CREATE_ERROR, deliverySchema, projectDatesSchema } from '@/lib/schemas/projects';
import { badRequest, forbidden } from './errors';

/**
 * Creating a project: the one path the screens (POST /api/workspace/projects),
 * the v1 API (POST /api/v1/projects) and one-call project setup all take, so
 * a project made any way gets the same checks.
 *
 * - From the screens: projects.manage; billing fields need billing.manage and
 *   the agent fields agents.manage (refused by name otherwise, nothing made);
 *   member_ids need project_members.manage (otherwise the creator alone is
 *   on it), and each must be an active member.
 * - Over the API: the same field rules on the key's scopes, with each field
 *   left out named in the answer (meta.ignored_fields); member_ids
 *   without project_members.manage are refused; a contact needs
 *   contacts.manage and is made inline when one is sent.
 */

export const BILLING_FIELDS = ['bills_client', 'default_work_type', 'fixed_price', 'hourly_rate', 'budget_type', 'budget_value', 'billing_address', 'billing_email', 'tax_rate', 'invoice_pdf_options', 'client_time_billing'] as const;
export const AGENT_FIELDS = ['autonomous_enabled', 'auto_merge_enabled', 'integration_branch', 'production_branch', 'suggestions_per_cycle', 'suggestion_queue_cap', 'audit_interval_hours', 'sensitive_paths', 'repo_path'] as const;
export const CORE_FIELDS = ['name', 'description', 'color', 'status', 'start_date', 'due_date', 'lead_id', 'project_brief', 'delivery_health', 'health_note', 'schedule_calendar', 'hourly_tracking', 'time_tracking_enabled'] as const;
const WRITABLE_FIELDS = new Set<string>([...CORE_FIELDS, ...BILLING_FIELDS, ...AGENT_FIELDS]);

/** What a refusal calls each of these fields. */
const FIELD_WORDS: Record<(typeof BILLING_FIELDS)[number], string> = {
  bills_client: 'whether it bills a client', default_work_type: 'the default work type', fixed_price: 'the fixed price', hourly_rate: 'the hourly rate',
  budget_type: 'the budget', budget_value: 'the budget', billing_address: 'the billing address', billing_email: 'the billing email', tax_rate: 'the tax rate',
  invoice_pdf_options: 'how invoices look', client_time_billing: 'how client time is billed',
};

/** A field left blank, null or out is the same nothing. */
const sameValue = (a: unknown, b: unknown) => {
  const plain = (value: unknown) => (value === undefined || value === '' ? null : typeof value === 'number' ? String(value) : value);
  return isDeepStrictEqual(plain(a), plain(b));
};

/**
 * The project fields of a save from the screens. A billing or agent field the
 * person may not change is dropped when it says what they were `shown` (a form
 * sends back what it was given); anything else refuses the whole save by name.
 * Compared with what they were shown, not with what is stored, so a refusal
 * never tells them a value that is hidden from them.
 */
export async function projectFieldsFor(access: AccessContext, body: Record<string, unknown>, shown: () => Promise<Record<string, unknown>>) {
  const fields = Object.fromEntries(Object.entries(body).filter(([field]) => WRITABLE_FIELDS.has(field)));
  const locked = ([[BILLING_FIELDS, 'billing.manage'], [AGENT_FIELDS, 'agents.manage']] as const)
    .filter(([, needs]) => !accessAllows(access, needs, 'app'))
    .flatMap(([names, needs]) => names.filter((field) => field in fields).map((field) => ({ field, needs })));
  if (locked.length === 0) return fields;
  const before = await shown();
  const refused = locked.filter(({ field }) => !sameValue(fields[field], before[field]));
  if (refused.length > 0) {
    const reasons = [...new Set(refused.map(({ needs }) => needs))].map((needs) => {
      const words = needs === 'agents.manage' ? ['the agent settings']
        : [...new Set(refused.filter((entry) => entry.needs === needs).map(({ field }) => FIELD_WORDS[field as keyof typeof FIELD_WORDS]))];
      return `${words.join(', ')} (needs "${permissionLabel(needs)}")`;
    });
    throw forbidden(`You can't change ${reasons.join(' or ')}. Nothing was saved.`, { reason: 'fields_not_allowed', not_allowed: refused });
  }
  for (const { field } of locked) delete fields[field];
  return fields;
}

export async function validateMemberIds(service: SupabaseClient, memberIds: string[]) {
  const uniqueIds = [...new Set(memberIds)];
  if (uniqueIds.length === 0) return uniqueIds;
  const { data, error } = await service.from('team_members').select('id').in('id', uniqueIds).eq('status', 'active');
  if (error) throw error;
  if ((data || []).length !== uniqueIds.length) throw new Error('Every assigned team member must be active');
  return uniqueIds;
}

/** A refusal of the screens' create, with the status the route answers. */
export class ProjectCreateError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

/**
 * The screens' create (POST /api/workspace/projects): the caller already
 * holds projects.manage. Answers the project as the caller may see it, with
 * member_ids. Throws ProjectCreateError, or ApiError for a field they may
 * not set.
 */
export async function createProjectFromSession(
  service: SupabaseClient,
  access: AccessContext,
  memberId: string,
  body: Record<string, unknown>,
): Promise<Record<string, unknown> & { id: string }> {
  if (typeof body.name !== 'string' || !body.name.trim()) throw new ProjectCreateError('Project name is required', 400);

  if (Object.keys(deliverySchema.shape).some(field => field in body)) throw new ProjectCreateError(DELIVERY_CREATE_ERROR, 422);
  const dates = projectDatesSchema.safeParse(body);
  if (!dates.success) throw new ProjectCreateError(dates.error.issues[0].message, 400);
  const canAssign = accessAllows(access, 'project_members.manage', 'app');
  const requestedMembers = Array.isArray(body.member_ids) ? body.member_ids.filter((id): id is string => typeof id === 'string') : [];
  const projectData = await projectFieldsFor(access, body, async () => ({ bills_client: false, default_work_type: 'client', ...CREATE_DEFAULTS }));
  let memberIds: string[];
  try {
    memberIds = await validateMemberIds(service, canAssign ? requestedMembers : [memberId]);
  } catch (error) {
    throw new ProjectCreateError(error instanceof Error ? error.message : 'Invalid team member assignment', 422);
  }
  Object.assign(projectData, dates.data);
  delete projectData.member_ids;
  projectData.created_by = memberId;

  try {
    const project = await insertProject(service, projectData as never, memberIds);
    const patchedFields = Object.fromEntries([...BILLING_FIELDS, ...AGENT_FIELDS, 'time_tracking_enabled']
      .filter((field) => field in projectData)
      .map((field) => [field, projectData[field]]));
    const result = Object.keys(patchedFields).length > 0
      ? await patchProject(service, project.id, patchedFields, undefined)
      : project;
    return sanitizeProjectForAccess({ ...result, member_ids: memberIds } as unknown as Record<string, unknown>, access) as Record<string, unknown> & { id: string };
  } catch (error) {
    throw new ProjectCreateError(error instanceof Error ? error.message : 'Failed to create project', 500);
  }
}

/** What the create schema fills in: a field at its default was not lost when it is left alone. */
const CREATE_DEFAULTS: Record<string, unknown> = createProjectSchema.parse({ name: 'Defaults' });

/** A field a write left alone, and the permission it needs (null: a project has no such field). */
export interface IgnoredField { field: string; needs: string | null }

/**
 * The API's create (POST /api/v1/projects), on a body already parsed by
 * createProjectSchema. Answers the project, and what it left alone (the
 * same meta.ignored_fields a project update answers). Throws ApiError.
 */
export async function createProjectFromApi(
  supabase: SupabaseClient,
  ctx: { access: AccessContext; scopes: string[]; teamMemberId: string; principalPersonal?: boolean },
  body: Record<string, unknown>,
): Promise<{ project: Record<string, unknown> & { id: string }; ignored: IgnoredField[] }> {
  const { access, scopes, teamMemberId } = ctx;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the parsed body is read field by field
  const { member_ids, contact_id, contact, ...projectData } = body as any;
  // The create schema fills in [] when no members were requested. A
  // personal assistant may create the project without a membership grant.
  if (Array.isArray(member_ids) && (!ctx.principalPersonal || member_ids.length > 0)
    && !apiKeyAllows(access, scopes, 'project_members.manage')) {
    throw forbidden('Assigning project members requires the project_members.manage API scope');
  }
  if (contact && contact_id) throw badRequest('Send contact_id for a contact that exists, or contact to make one. Not both.', { reason: 'two_contacts' });
  if (contact && !apiKeyAllows(access, scopes, 'contacts.manage')) {
    throw forbidden('Creating a project contact requires the contacts.manage API scope');
  }
  const ignored: IgnoredField[] = [];
  const leaveAlone = (fields: readonly string[], needs: string) => {
    for (const field of fields) {
      if ((projectData[field] ?? null) !== (CREATE_DEFAULTS[field] ?? null)) ignored.push({ field, needs });
      delete projectData[field];
    }
  };
  if (!apiKeyAllows(access, scopes, 'billing.manage')) leaveAlone(BILLING_FIELDS, 'billing.manage');
  if (!apiKeyAllows(access, scopes, 'agents.manage')) leaveAlone(AGENT_FIELDS, 'agents.manage');

  // Resolve contact: use existing contact_id, or create a new contact inline
  let resolvedContactId = contact_id || null;
  if (!resolvedContactId && contact) {
    const { data: newContact, error: contactError } = await supabase
      .from('contacts')
      .insert({
        name: contact.name,
        email: contact.email || '',
        phone: contact.phone || '',
        company: contact.company || '',
        color: projectData.color,
        created_by: teamMemberId || null,
      })
      .select()
      .single();

    if (contactError) throw contactError;
    resolvedContactId = newContact.id;
  }

  const project = await insertProject(supabase, projectData, member_ids || [], resolvedContactId);
  return { project: project as unknown as Record<string, unknown> & { id: string }, ignored };
}
