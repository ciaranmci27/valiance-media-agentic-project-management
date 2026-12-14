import 'server-only';
import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import { ApiError } from '@/lib/api/errors';
import { readSecret } from '@/lib/secrets/store';
import { AsanaClient, AsanaError, AsanaRateLimited } from './client';
import { classifySection, taskSection, type AsanaTask } from './rows';
import type { ImportHeading, ImportPeople, ImportPerson, ImportPick } from './people-types';

/**
 * Import from Asana, who is who. Email matching is automatic; for anyone
 * else a person picks a teammate or Nobody, once, and every later run uses
 * it (pm.import_people, one row per pick, read and written by the server
 * only). A row with no member is Nobody: their tasks come in unassigned and
 * their comments say who wrote them. No row: email matching only. Nobody is
 * invited or made.
 *
 * Asana is only read (GET), with the saved token, through AsanaClient.
 */

const SOURCE = 'asana';

/** How long the count of who has work may read Asana, in ms; past it the counts say so. */
const COUNT_MS = 20_000;

interface PickRow { external_id: string; name: string; email: string | null; member_id: string | null; set_at: string }

export interface PeopleOptions {
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
}

async function pickRows(service: SupabaseClient): Promise<PickRow[]> {
  const { data, error } = await service.from('import_people').select('external_id, name, email, member_id, set_at').eq('source', SOURCE);
  if (error) throw error;
  return (data ?? []) as PickRow[];
}

/** Teammates an Asana person can be matched to: active people with an email, never agents. */
async function teammates(service: SupabaseClient): Promise<{ id: string; name: string; email: string }[]> {
  const { data, error } = await service.from('team_members').select('id, name, email, role, status').neq('role', 'agent').order('name');
  if (error) throw error;
  return ((data ?? []) as { id: string; name: string; email: string | null; role: string; status: string | null }[])
    .filter((m) => (m.status ?? 'active') === 'active' && m.email)
    .map((m) => ({ id: m.id, name: m.name, email: m.email! }));
}

async function client(service: SupabaseClient, options: PeopleOptions & { deadline: number }): Promise<AsanaClient> {
  const token = await readSecret(service, 'asana_token');
  if (!token) throw new ApiError(409, 'CONFLICT', 'Save an Asana token first.', { reason: 'token_missing' });
  return new AsanaClient({ token, fetchImpl: options.fetchImpl, sleep: options.sleep, deadline: options.deadline, hardDeadline: options.deadline + 15_000 });
}

function refusal(error: unknown): never {
  if (error instanceof ApiError) throw error;
  if (error instanceof AsanaRateLimited) throw new ApiError(503, 'SERVICE_UNAVAILABLE', `Asana asked us to wait ${error.retryAfterSeconds} seconds. Try again then.`, { reason: 'asana_busy', retry_after: error.retryAfterSeconds });
  if (error instanceof AsanaError) {
    if (error.status === 401) throw new ApiError(409, 'CONFLICT', 'Asana no longer accepts the saved token. Replace it in Settings > Data.', { reason: 'token_rejected' });
    if (error.status === 404 || error.status === 403) throw new ApiError(404, 'NOT_FOUND', 'Asana could not find that for this token.', { reason: 'asana_not_found' });
    throw new ApiError(502, 'BAD_GATEWAY', 'Could not reach Asana. Try again.', { reason: 'asana_unreachable' });
  }
  throw error;
}

type AsanaUser = { gid: string; name?: string | null; email?: string | null };

/**
 * Who has work in the chosen projects (an assignee of a top-level task, or
 * a project member), with how much, beside the email matches and the picks.
 * Everyone earlier imports of the workspace met and nobody matched
 * (assignees, comment authors, project members) is listed too. Changes nothing.
 */
export async function listImportPeople(service: SupabaseClient, input: { workspace_id: string; project_ids: string[] }, options: PeopleOptions = {}): Promise<ImportPeople> {
  const stopAt = Date.now() + COUNT_MS;
  const asana = await client(service, { ...options, deadline: stopAt });
  const seen = new Map<string, { name: string; email: string | null; tasks: number; projects: number }>();
  const meet = (user: AsanaUser | null | undefined) => {
    if (!user?.gid) return null;
    let entry = seen.get(user.gid);
    if (!entry) {
      entry = { name: user.name?.trim() || user.email?.trim() || 'Someone', email: user.email?.trim().toLowerCase() || null, tasks: 0, projects: 0 };
      seen.set(user.gid, entry);
    }
    return entry;
  };
  const headings = new Map<string, ImportHeading>();
  const details: Record<string, number> = {};
  const counted = new Set<string>();
  let complete = true;
  try {
    await Promise.all([...new Set(input.project_ids)].map(async (gid) => {
      const project = await asana.get<{ data?: { members?: AsanaUser[] } }>(`/projects/${gid}`, { opt_fields: 'members.name,members.email' });
      for (const member of project.data?.members ?? []) {
        const entry = meet(member);
        if (entry) entry.projects++;
      }
      let offset: string | null = null;
      do {
        if (Date.now() > stopAt) {
          complete = false;
          return;
        }
        const page: { data: AsanaTask[]; next: string | null } = await asana.page('/tasks', {
          project: gid,
          opt_fields: 'assignee.name,assignee.email,name,completed,start_on,due_at,resource_subtype,memberships.project.name,memberships.section.name',
        }, offset);
        for (const task of page.data) {
          const section = taskSection(task, gid);
          if (section?.name?.trim()) {
            const key = `${gid}:${section.gid}`;
            const inferred = classifySection(section.name);
            const kind = inferred.kind === 'priority' || inferred.kind === 'status' ? inferred.kind : null;
            const suggestion = inferred.kind === 'priority' ? inferred.priority
              : inferred.kind === 'status' && inferred.status !== 'done' ? inferred.status : null;
            const row: ImportHeading = headings.get(key) ?? {
              project_id: gid, section_id: section.gid, name: section.name, kind, suggestion, tasks: 0, conflicts: [], conflict_count: 0,
            };
            row.tasks++;
            if (inferred.kind === 'status' && inferred.status === 'done' && task.completed !== true) {
              row.conflict_count++;
              if (row.conflicts.length < 3) row.conflicts.push(task.name || 'Untitled task');
            }
            headings.set(key, row);
          }
          if (!counted.has(task.gid)) {
            counted.add(task.gid);
            const note = (label: string) => { details[label] = (details[label] ?? 0) + 1; };
            if (task.start_on) note('Start date');
            if (task.due_at) note('Due time');
            if ((task.memberships?.length ?? 0) > 1) note('Other projects');
            if (task.resource_subtype === 'milestone') note('Milestone');
            if (task.resource_subtype === 'approval') note('Approval');
          }
          const entry = meet(task.assignee);
          if (entry) entry.tasks++;
        }
        offset = page.next;
      } while (offset);
    }));
  } catch (error) {
    // Out of Asana's time partway: the counts so far stand, marked incomplete.
    if (error instanceof AsanaRateLimited && seen.size > 0) complete = false;
    else refusal(error);
  }

  const [members, picks, lastItems] = await Promise.all([teammates(service), pickRows(service), lastImportItems(service, input.workspace_id)]);
  const byId = new Map(members.map((m) => [m.id, m]));
  const byEmail = new Map(members.map((m) => [m.email.trim().toLowerCase(), m]));
  for (const [gid, person] of lastItems) {
    if (!seen.has(gid)) seen.set(gid, { name: person.name, email: person.email, tasks: 0, projects: 0 });
  }
  const pickOf = new Map(picks.map((row) => [row.external_id, row]));

  const people: ImportPerson[] = [];
  let matched = 0;
  const view = (gid: string, name: string, email: string | null, work: { tasks: number; projects: number }): ImportPerson => {
    const match = email ? byEmail.get(email) : undefined;
    const row = pickOf.get(gid);
    const chosen = row?.member_id ? byId.get(row.member_id) : undefined;
    const pick: ImportPick | null = row ? { member: chosen ? { id: chosen.id, name: chosen.name } : null, set_at: row.set_at } : null;
    return {
      id: gid, name, email, tasks: work.tasks, projects: work.projects, last_import_items: lastItems.get(gid)?.items ?? 0,
      email_match: match ? { id: match.id, name: match.name } : null, pick,
    };
  };
  for (const [gid, entry] of seen) {
    const person = view(gid, entry.name, entry.email, entry);
    if (person.email_match && !person.pick) matched++;
    else people.push(person);
  }
  // Picked before, with no work in these projects: still shown, so a pick can be changed.
  for (const row of picks) {
    if (!seen.has(row.external_id)) people.push(view(row.external_id, row.name, row.email, { tasks: 0, projects: 0 }));
  }
  const weight = (p: ImportPerson) => p.tasks * 1000 + p.last_import_items * 10 + p.projects;
  people.sort((a, b) => weight(b) - weight(a) || a.name.localeCompare(b.name));
  const sections = [...headings.values()].sort((a, b) => b.conflict_count - a.conflict_count || a.name.localeCompare(b.name) || a.section_id.localeCompare(b.section_id));
  return { people, matched, complete, members, sections, details };
}

/** How many of this workspace's earlier imports are read for the people they met. */
const PAST_IMPORTS = 50;

/**
 * Everyone this workspace's imports met whom nobody matched, by Asana id:
 * each with their items in the newest import that met them, so someone
 * whose work came over in an earlier run (another project, or before a
 * re-run) is still listed.
 */
async function lastImportItems(service: SupabaseClient, workspaceId: string): Promise<Map<string, { name: string; email: string | null; items: number }>> {
  const { data, error } = await service.from('import_jobs').select('unmatched').eq('source', SOURCE).eq('workspace_id', workspaceId)
    .order('started_at', { ascending: false }).limit(PAST_IMPORTS);
  if (error) throw error;
  const out = new Map<string, { name: string; email: string | null; items: number }>();
  for (const job of (data ?? []) as { unmatched?: { id: string; name: string; email: string | null; items: number }[] | null }[]) {
    for (const p of job.unmatched ?? []) {
      if (!out.has(p.id)) out.set(p.id, { name: p.name, email: p.email?.toLowerCase() ?? null, items: p.items });
    }
  }
  return out;
}

export interface SavedPick {
  id: string;
  name: string;
  email: string | null;
  member: { id: string; name: string } | null;
  set_at: string;
}

/**
 * Picks who an Asana person is here: a teammate, or Nobody (null). Their
 * name and email come from Asana, so the pick reads right later without
 * asking it again. The next run assigns their tasks and comments by it,
 * wherever the import's own values still stand.
 */
export async function setImportPerson(service: SupabaseClient, externalId: string, memberId: string | null, setBy: string, options: PeopleOptions = {}): Promise<SavedPick> {
  let member: { id: string; name: string } | null = null;
  if (memberId) {
    const found = (await teammates(service)).find((m) => m.id === memberId);
    if (!found) throw new ApiError(422, 'VALIDATION_ERROR', 'Pick an active teammate (not an agent), or Nobody.', { reason: 'unknown_member' });
    member = { id: found.id, name: found.name };
  }
  let user: AsanaUser;
  try {
    const asana = await client(service, { ...options, deadline: Date.now() + 15_000 });
    user = (await asana.get<{ data: AsanaUser }>(`/users/${externalId}`, { opt_fields: 'name,email' })).data;
  } catch (error) {
    refusal(error);
  }
  const email = user.email?.trim().toLowerCase() || null;
  const row = { source: SOURCE, external_id: externalId, name: user.name?.trim() || email || 'Someone', email, member_id: member?.id ?? null, set_by: setBy, set_at: new Date().toISOString() };
  const { data, error } = await service.from('import_people').upsert(row, { onConflict: 'source,external_id' }).select('external_id, name, email, set_at').single();
  if (error) throw error;
  const saved = data as { external_id: string; name: string; email: string | null; set_at: string };
  return { id: saved.external_id, name: saved.name, email: saved.email, member, set_at: saved.set_at };
}

/** Drops a pick: that person goes back to email matching only. Answers whether there was one. */
export async function clearImportPerson(service: SupabaseClient, externalId: string): Promise<{ id: string; cleared: boolean }> {
  const { data, error } = await service.from('import_people').delete().eq('source', SOURCE).eq('external_id', externalId).select('external_id');
  if (error) throw error;
  return { id: externalId, cleared: (data ?? []).length > 0 };
}

// ── What the routes read ──────────────────────────────────────────────────

const ASANA_ID = /^\d{1,40}$/;

/** PUT .../people/{id}: a teammate's id, or null for Nobody. */
export const pickSchema = z.object({ member_id: z.string().uuid('member_id is a teammate id, or null for Nobody').nullable() }).strict();

/** GET .../people: ?workspace_id=...&project_ids=1,2,3 (the projects to import, up to 500). */
export function peopleQuery(params: URLSearchParams): { workspace_id: string; project_ids: string[] } {
  const workspace = params.get('workspace_id')?.trim() ?? '';
  const ids = (params.get('project_ids') ?? '').split(',').map((id) => id.trim()).filter(Boolean);
  if (!ASANA_ID.test(workspace)) throw new ApiError(422, 'VALIDATION_ERROR', 'workspace_id is an Asana workspace id.', { reason: 'workspace_required' });
  if (ids.length === 0) throw new ApiError(422, 'VALIDATION_ERROR', 'Choose at least one project (project_ids).', { reason: 'nothing_selected' });
  if (ids.length > 500 || !ids.every((id) => ASANA_ID.test(id))) throw new ApiError(422, 'VALIDATION_ERROR', 'project_ids is up to 500 Asana project ids, comma separated.', { reason: 'project_ids_invalid' });
  return { workspace_id: workspace, project_ids: ids };
}

/** The Asana person a pick route names. */
export function personId(value: string): string {
  if (!ASANA_ID.test(value)) throw new ApiError(404, 'NOT_FOUND', 'No such Asana person.', { reason: 'asana_not_found' });
  return value;
}
