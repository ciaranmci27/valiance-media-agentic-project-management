import 'server-only';
import type { SectionMapping } from './section-mappings';
import type { SupabaseClient } from '@supabase/supabase-js';
import { ApiError, notFound } from '@/lib/api/errors';
import { upsertNotification } from '@/lib/api/notifications';
import { appKeyState } from '@/lib/crypto/app-key';
import { clearSecret, readSecret, secretStatuses, SecretError, writeSecret } from '@/lib/secrets/store';
import { cleanFileName, cleanMime, cleanTaskLink, storeTaskFileBytes } from '@/lib/task-files/service';
import { AsanaClient, AsanaError, AsanaRateLimited } from './client';
import {
  ATTACHMENT_FIELDS, classifySection, commentRow, dependencyRow, downloadable, homeProject, projectSectionRows, isComment, matchPerson, PROJECT_FIELDS,
  PROJECT_MEMBER_FIELDS, projectRow, SECTION_FIELDS, STORY_FIELDS, TASK_FIELDS, taskRow, taskSection,
  type AsanaAttachment, type AsanaProject, type AsanaSection, type AsanaStory, type AsanaTask, type AsanaUserRef, type PersonMatch, type TaskStatus,
} from './rows';
import {
  addedSentence,
  type AsanaPreview, type AsanaPreviewPerson, type AsanaPreviewProject, type ImportCounts, type ImportFailure,
  type ImportJobStatus, type ImportJobView, type ImportStatus, type ImportUnmatchedPerson,
} from './types';

/**
 * Import from Asana, on the server (Settings > Data, its v1 routes and MCP
 * tools). Who may call each function is the route's check (data.import, and
 * for the token a person only); this file does the work.
 *
 * A run moves in steps that each finish well inside a serverless call: one
 * project's own row, or one page of its tasks with their subtasks,
 * comments, attachments and dependencies. After each step the run's cursor
 * is saved, so a run stopped anywhere (a timeout, a deploy, Pause) picks up
 * at the step it was on, and every row goes in with its import entry in the
 * same transaction (pm.import_apply), so a step done twice adds nothing
 * twice.
 */

export type ImportFetch = typeof fetch;

export interface RunOptions {
  /** How long this call may work, in ms (a step that started still finishes). */
  budgetMs?: number;
  fetchImpl?: ImportFetch;
  sleep?: (ms: number) => Promise<void>;
  /** Tasks per step. */
  pageSize?: number;
}

const PAGE_SIZE = 25;
const NOTICE_CATEGORY = 'data_import';

interface JobRow {
  id: string;
  source: string;
  status: ImportJobStatus;
  created_by: string | null;
  workspace_id: string;
  workspace_name: string;
  selection: { id: string; name: string; section_mappings?: SectionMapping[]; all_sections?: boolean }[];
  people: PersonMatch[];
  cursor: Partial<Cursor>;
  restore_deleted: boolean;
  pending: ReturnType<typeof dependencyRow>[];
  counts: ImportCounts;
  failures: ImportFailure[];
  failure_count: number;
  unmatched: ImportUnmatchedPerson[];
  progress: { projects_done?: number; projects_total?: number; project_name?: string | null; tasks_seen?: number; stalls?: number };
  message: string | null;
  lease_until: string | null;
  wait_until: string | null;
  started_at: string;
  finished_at: string | null;
  updated_at: string;
}

const JOB_COLUMNS = 'id, source, status, created_by, workspace_id, workspace_name, selection, restore_deleted, people, cursor, pending, counts, failures, failure_count, unmatched, progress, message, lease_until, wait_until, started_at, finished_at, updated_at';

// ── Views ────────────────────────────────────────────────────────────────

export function jobView(row: JobRow, options: { failures?: number } = {}): ImportJobView {
  const now = Date.now();
  return {
    id: row.id,
    status: row.status,
    workspace: { id: row.workspace_id, name: row.workspace_name },
    projects: row.selection.map(({ id, name }) => ({ id, name })),
    restore_deleted: !!row.restore_deleted,
    counts: { added: row.counts?.added ?? {}, updated: row.counts?.updated ?? {}, present: row.counts?.present ?? {}, deleted: row.counts?.deleted ?? {}, skipped: row.counts?.skipped ?? {} },
    failure_count: row.failure_count,
    failures: (row.failures ?? []).slice(0, options.failures ?? 20),
    unmatched: row.unmatched ?? [],
    progress: {
      projects_done: row.progress?.projects_done ?? 0,
      projects_total: row.progress?.projects_total ?? row.selection.length,
      project_name: row.progress?.project_name ?? null,
      tasks_seen: row.progress?.tasks_seen ?? 0,
    },
    message: row.message,
    working: row.status === 'running' && !!row.lease_until && Date.parse(row.lease_until) > now,
    wait_until: row.status === 'running' && row.wait_until && Date.parse(row.wait_until) > now ? row.wait_until : null,
    started_by: row.created_by,
    started_at: row.started_at,
    finished_at: row.finished_at,
    updated_at: row.updated_at,
  };
}

async function loadJob(service: SupabaseClient, id: string): Promise<JobRow | null> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  const { data, error } = await service.from('import_jobs').select(JOB_COLUMNS).eq('id', id).maybeSingle();
  if (error) throw error;
  return data as JobRow | null;
}

async function requireJob(service: SupabaseClient, id: string): Promise<JobRow> {
  const job = await loadJob(service, id);
  if (!job) throw notFound('Import');
  return job;
}

// ── The token ────────────────────────────────────────────────────────────

async function tokenState(service: SupabaseClient): Promise<ImportStatus['token']> {
  const status = (await secretStatuses(service)).find((row) => row.name === 'asana_token');
  return { saved: status?.source === 'app', saved_at: status?.updatedAt ?? null, unreadable: !!status?.unreadable };
}

export async function importStatus(service: SupabaseClient): Promise<ImportStatus> {
  const [token, jobs] = await Promise.all([
    tokenState(service),
    service.from('import_jobs').select(JOB_COLUMNS).eq('source', 'asana').order('started_at', { ascending: false }).limit(1),
  ]);
  if (jobs.error) throw jobs.error;
  const last = (jobs.data?.[0] as JobRow | undefined) ?? null;
  const open = last && (last.status === 'running' || last.status === 'paused') ? last : null;
  return { token, app_key: appKeyState(), open_job: open ? jobView(open) : null, last_job: last ? jobView(last) : null };
}

function clientFor(token: string, options: RunOptions & { deadline?: number } = {}) {
  return new AsanaClient({ token, fetchImpl: options.fetchImpl, sleep: options.sleep, deadline: options.deadline });
}

/**
 * Saves (or replaces) the Asana token after Asana accepts it. A person's
 * own act: the routes refuse agents, so the token never passes through one.
 * Answers the status; the token itself is never answered or logged.
 */
export async function saveAsanaToken(service: SupabaseClient, token: string, memberId: string, options: RunOptions = {}): Promise<ImportStatus> {
  const value = token.trim();
  if (!value) throw new ApiError(422, 'VALIDATION_ERROR', 'Paste your Asana token.', { reason: 'token_required' });
  if (value.length > 400 || /\s/.test(value)) throw new ApiError(422, 'VALIDATION_ERROR', 'That does not look like an Asana token.', { reason: 'token_invalid' });
  if (appKeyState() !== 'set') {
    throw new ApiError(409, 'CONFLICT', 'Add your app key first: the token is saved encrypted with it (Settings > Security > Encryption).', { reason: 'app_key_missing' });
  }
  try {
    await clientFor(value, options).get('/users/me', { opt_fields: 'name' });
  } catch (error) {
    if (error instanceof AsanaError && (error.status === 401 || error.status === 403)) {
      throw new ApiError(422, 'VALIDATION_ERROR', 'Asana did not accept this token. Check it and paste it again.', { reason: 'token_rejected' });
    }
    if (error instanceof AsanaRateLimited) throw new ApiError(503, 'SERVICE_UNAVAILABLE', 'Asana is busy. Try again in a minute.', { reason: 'asana_busy' });
    throw new ApiError(502, 'BAD_GATEWAY', 'Could not reach Asana to check the token. Try again.', { reason: 'asana_unreachable' });
  }
  try {
    await writeSecret(service, 'asana_token', value, memberId);
  } catch (error) {
    if (error instanceof SecretError) throw new ApiError(error.status, error.status === 409 ? 'CONFLICT' : 'VALIDATION_ERROR', error.message);
    throw error;
  }
  return importStatus(service);
}

/** Removes the saved token. A run in progress pauses until a token is saved again. */
export async function removeAsanaToken(service: SupabaseClient): Promise<ImportStatus> {
  await clearSecret(service, 'asana_token');
  const { error } = await service.from('import_jobs')
    .update({ status: 'paused', message: 'The Asana token was removed. Save a token, then resume.', lease_until: null, updated_at: new Date().toISOString() })
    .eq('source', 'asana').eq('status', 'running');
  if (error) throw error;
  return importStatus(service);
}

async function savedToken(service: SupabaseClient): Promise<string> {
  const token = await readSecret(service, 'asana_token');
  if (!token) {
    const state = await tokenState(service);
    throw new ApiError(409, 'CONFLICT', state.unreadable
      ? 'The saved Asana token was saved under another app key. Paste it again.'
      : 'Save an Asana token first.', { reason: state.unreadable ? 'token_unreadable' : 'token_missing' });
  }
  return token;
}

function asanaRefusal(error: unknown): never {
  if (error instanceof ApiError) throw error;
  if (error instanceof AsanaRateLimited) throw new ApiError(503, 'SERVICE_UNAVAILABLE', `Asana asked us to wait ${error.retryAfterSeconds} seconds. Try again then.`, { reason: 'asana_busy', retry_after: error.retryAfterSeconds });
  if (error instanceof AsanaError) {
    if (error.status === 401) throw new ApiError(409, 'CONFLICT', 'Asana no longer accepts the saved token. Replace it in Settings > Data.', { reason: 'token_rejected' });
    if (error.status === 404 || error.status === 403) throw new ApiError(404, 'NOT_FOUND', 'Asana could not find that workspace for this token.', { reason: 'asana_not_found' });
    throw new ApiError(502, 'BAD_GATEWAY', 'Could not reach Asana. Try again.', { reason: 'asana_unreachable' });
  }
  throw error;
}

/** The workspace's time zone (the first Owner's), UTC when none or unknown. */
async function workspaceZone(service: SupabaseClient): Promise<string> {
  const { data, error } = await service.rpc('workspace_timezone');
  const zone = !error && typeof data === 'string' && data ? data : 'UTC';
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone });
    return zone;
  } catch {
    return 'UTC';
  }
}

// ── People ───────────────────────────────────────────────────────────────

async function members(service: SupabaseClient): Promise<{ id: string; name: string; email: string | null }[]> {
  const { data, error } = await service.from('team_members').select('id, name, email, role, status').neq('role', 'agent');
  if (error) throw error;
  return ((data ?? []) as { id: string; name: string; email: string | null; role: string; status: string | null }[])
    .filter((m) => (m.status ?? 'active') === 'active');
}

/**
 * The people picked in the import screen (pm.import_people): Asana user gid
 * to the member, or null for Nobody. Read once per run. Empty on a database
 * that does not have the table yet.
 */
async function personPicks(service: SupabaseClient): Promise<Map<string, string | null>> {
  const { data, error } = await service.from('import_people').select('external_id, member_id').eq('source', 'asana');
  if (error) {
    const code = (error as { code?: string }).code;
    if (code === '42P01' || code === 'PGRST205') return new Map();
    throw error;
  }
  return new Map(((data ?? []) as { external_id: string; member_id: string | null }[]).map((row) => [row.external_id, row.member_id]));
}

/**
 * Asana people matched to members: a pick wins (Nobody included), else the
 * member with their email (case aside). Nobody is invited or made.
 */
async function matchPeople(service: SupabaseClient, users: { gid: string; name?: string | null; email?: string | null }[]): Promise<AsanaPreviewPerson[]> {
  const [team, picks] = await Promise.all([members(service), personPicks(service)]);
  const byEmail = new Map(team.filter((m) => m.email).map((m) => [m.email!.trim().toLowerCase(), m]));
  const byId = new Map(team.map((m) => [m.id, m]));
  return users.map((user) => {
    const email = user.email?.trim().toLowerCase() || null;
    const name = user.name?.trim() || email || 'Someone';
    if (picks.has(user.gid)) {
      // A pick of someone no longer on the team matches nobody.
      const picked = byId.get(picks.get(user.gid) ?? '');
      return { id: user.gid, name, email, member: picked ? { id: picked.id, name: picked.name } : null, matched_by: 'pick' as const };
    }
    const member = email ? byEmail.get(email) : undefined;
    return { id: user.gid, name, email, member: member ? { id: member.id, name: member.name } : null, matched_by: member ? 'email' as const : null };
  });
}

// ── Preview ──────────────────────────────────────────────────────────────

/** How many projects get a task count in one preview (each is a call to Asana). */
const COUNTED_PROJECTS = 60;

/**
 * What the saved token sees: its workspaces, and in one of them (the first
 * unless named) every project with its task count and whether it was
 * imported before, and every person with the member they match.
 */
export async function previewAsana(service: SupabaseClient, workspaceId: string | null, options: RunOptions = {}): Promise<AsanaPreview> {
  const token = await savedToken(service);
  const client = clientFor(token, { ...options, deadline: Date.now() + 20_000 });
  try {
    const me = await client.get<{ data: { name?: string; email?: string; workspaces?: { gid: string; name?: string }[] } }>('/users/me', { opt_fields: 'name,email,workspaces.name' });
    const workspaces = (me.data.workspaces ?? []).map((w) => ({ id: w.gid, name: w.name ?? 'Workspace' }));
    const workspace = workspaceId ? workspaces.find((w) => w.id === workspaceId) ?? null : workspaces[0] ?? null;
    if (workspaceId && !workspace) throw new ApiError(404, 'NOT_FOUND', 'This token cannot see that Asana workspace.', { reason: 'asana_not_found' });
    const base = { me: { name: me.data.name ?? 'You', email: me.data.email ?? null }, workspaces, workspace };
    if (!workspace) return { ...base, projects: [], people: [] };

    const [projects, users] = await Promise.all([
      client.all<{ gid: string; name?: string; archived?: boolean }>('/projects', { workspace: workspace.id, opt_fields: 'name,archived' }, 2000),
      client.all<{ gid: string; name?: string; email?: string }>('/users', { workspace: workspace.id, opt_fields: 'name,email' }, 5000),
    ]);
    const counts = new Map<string, number | null>();
    let limited = false;
    await Promise.all(projects.slice(0, COUNTED_PROJECTS).map(async (project) => {
      if (limited) return;
      try {
        const body = await client.get<{ data: { num_tasks?: number } }>(`/projects/${project.gid}/task_counts`, { opt_fields: 'num_tasks' });
        counts.set(project.gid, typeof body.data?.num_tasks === 'number' ? body.data.num_tasks : null);
      } catch (error) {
        // Counts are a nicety: a limit or a plan without them leaves them blank.
        if (error instanceof AsanaRateLimited) limited = true;
      }
    }));
    const imported = await importedProjects(service, projects.map((p) => p.gid));
    const rows: AsanaPreviewProject[] = projects.map((p) => ({
      id: p.gid, name: p.name ?? 'Untitled project', archived: !!p.archived, task_count: counts.get(p.gid) ?? null, imported: imported.get(p.gid) ?? 'no',
    }));
    return { ...base, projects: rows, people: await matchPeople(service, users) };
  } catch (error) {
    asanaRefusal(error);
  }
}

async function importedProjects(service: SupabaseClient, gids: string[]): Promise<Map<string, 'yes' | 'deleted'>> {
  const out = new Map<string, 'yes' | 'deleted'>();
  for (let i = 0; i < gids.length; i += ID_SLICE) {
    const slice = gids.slice(i, i + ID_SLICE);
    const { data, error } = await service.from('import_sources').select('external_id, entity_id').eq('source', 'asana').eq('entity_type', 'project').in('external_id', slice);
    if (error) throw error;
    const rows = (data ?? []) as { external_id: string; entity_id: string }[];
    if (rows.length === 0) continue;
    // includes-deleted: a project deleted here reads as deleted, so the preview says a run leaves it.
    const live = await service.from('projects').select('id, deleted_at').in('id', rows.map((r) => r.entity_id));
    if (live.error) throw live.error;
    const here = new Set(((live.data ?? []) as { id: string; deleted_at: string | null }[]).filter((p) => !p.deleted_at).map((p) => p.id));
    for (const row of rows) out.set(row.external_id, here.has(row.entity_id) ? 'yes' : 'deleted');
  }
  return out;
}

// ── Start, pause, resume, cancel ─────────────────────────────────────────

export interface StartInput {
  workspace_id: string;
  project_ids: string[];
  section_mappings?: SectionMapping[];
  /** Bring back what was imported before and deleted here since (only in the chosen projects). */
  restore_deleted?: boolean;
}

/**
 * A project's original import owns its section policy. An older import
 * skipped workflow headings, so inserting those on a repeat would reorder
 * the project and move its tasks. A missing old job is treated as legacy.
 */
async function legacyProjects(service: SupabaseClient, ids: string[]) {
  const projects = await readByIds<{ external_id: string; job_id: string | null }>(ids, slice =>
    service.from('import_sources').select('external_id, job_id').eq('source', 'asana').eq('entity_type', 'project').in('external_id', slice));
  const jobs = await readByIds<Pick<JobRow, 'id' | 'selection'>>(projects.flatMap(p => p.job_id ? [p.job_id] : []), slice =>
    service.from('import_jobs').select('id, selection').eq('source', 'asana').in('id', slice));
  const policies = new Map(jobs.map(j => [j.id, new Set(j.selection.filter(p => p.all_sections).map(p => p.id))]));
  return new Set(projects.filter(p => !p.job_id || !policies.get(p.job_id)?.has(p.external_id)).map(p => p.external_id));
}

export async function startAsanaImport(service: SupabaseClient, memberId: string, input: StartInput, options: RunOptions = {}): Promise<ImportJobView> {
  const ids = [...new Set(input.project_ids)];
  if (ids.length === 0) throw new ApiError(422, 'VALIDATION_ERROR', 'Choose at least one project to import.', { reason: 'nothing_selected' });
  const open = await service.from('import_jobs').select('id').eq('source', 'asana').in('status', ['running', 'paused']).limit(1);
  if (open.error) throw open.error;
  if (open.data?.length) throw new ApiError(409, 'CONFLICT', 'An import is already in progress. Resume or cancel it first.', { reason: 'import_open', job_id: open.data[0].id });

  const token = await savedToken(service);
  const client = clientFor(token, { ...options, deadline: Date.now() + 25_000 });
  let workspaceName = '';
  let selection: JobRow['selection'];
  let people: AsanaPreviewPerson[];
  try {
    const me = await client.get<{ data: { workspaces?: { gid: string; name?: string }[] } }>('/users/me', { opt_fields: 'workspaces.name' });
    const workspace = (me.data.workspaces ?? []).find((w) => w.gid === input.workspace_id);
    if (!workspace) throw new ApiError(404, 'NOT_FOUND', 'This token cannot see that Asana workspace.', { reason: 'asana_not_found' });
    workspaceName = workspace.name ?? '';
    const [projects, users] = await Promise.all([
      client.all<{ gid: string; name?: string }>('/projects', { workspace: workspace.gid, opt_fields: 'name' }, 2000),
      client.all<{ gid: string; name?: string; email?: string }>('/users', { workspace: workspace.gid, opt_fields: 'name,email' }, 5000),
    ]);
    const byId = new Map(projects.map((p) => [p.gid, p.name ?? 'Untitled project']));
    const missing = ids.filter((id) => !byId.has(id));
    if (missing.length) throw new ApiError(422, 'VALIDATION_ERROR', 'Some projects are not in that Asana workspace.', { reason: 'unknown_projects', project_ids: missing });
    const legacy = await legacyProjects(service, ids);
    selection = ids.map((id) => {
      const mappings = input.section_mappings?.filter(m => m.project_id === id);
      return { id, name: byId.get(id)!, all_sections: !legacy.has(id), ...(mappings?.length ? { section_mappings: mappings } : {}) };
    });
    people = await matchPeople(service, users);
  } catch (error) {
    asanaRefusal(error);
  }

  const { data, error } = await service.from('import_jobs').insert({
    source: 'asana',
    status: 'running',
    restore_deleted: input.restore_deleted === true,
    created_by: memberId,
    workspace_id: input.workspace_id,
    workspace_name: workspaceName,
    selection,
    people: people.map((p): PersonMatch => ({
      id: p.id, name: p.name, email: p.email, member_id: p.member?.id ?? null, member_name: p.member?.name ?? null,
      ...(p.matched_by === 'pick' && !p.member ? { nobody: true } : {}),
    })),
    cursor: { project: 0, stage: 'project', offset: null },
    progress: { projects_done: 0, projects_total: selection.length, project_name: selection[0]?.name ?? null, tasks_seen: 0 },
  }).select(JOB_COLUMNS).single();
  if (error) {
    if ((error as { code?: string }).code === '23505') throw new ApiError(409, 'CONFLICT', 'An import is already in progress. Resume or cancel it first.', { reason: 'import_open' });
    throw error;
  }
  return jobView(data as JobRow);
}

export async function getImportJob(service: SupabaseClient, id: string): Promise<ImportJobView> {
  return jobView(await requireJob(service, id));
}

async function setStatus(service: SupabaseClient, id: string, from: ImportJobStatus[], to: Partial<JobRow>): Promise<ImportJobView> {
  const job = await requireJob(service, id);
  if (!from.includes(job.status)) {
    throw new ApiError(409, 'CONFLICT', job.status === 'finished' ? 'This import has finished.' : job.status === 'cancelled' ? 'This import was cancelled.' : `This import is ${job.status}.`, { reason: `import_${job.status}` });
  }
  const { data, error } = await service.from('import_jobs').update({ ...to, updated_at: new Date().toISOString() })
    .eq('id', id).in('status', from).select(JOB_COLUMNS).maybeSingle();
  if (error) throw error;
  if (!data) return getImportJob(service, id);
  return jobView(data as JobRow);
}

/** Stops after the step it is on; nothing is lost. */
export function pauseImport(service: SupabaseClient, id: string): Promise<ImportJobView> {
  return setStatus(service, id, ['running', 'paused'], { status: 'paused', message: null });
}

/** Picks up where it stopped. A run that is running already is left as it is (the route then nudges it on). */
export async function resumeImport(service: SupabaseClient, id: string): Promise<ImportJobView> {
  const job = await requireJob(service, id);
  if (job.status === 'running') return jobView(job);
  if (job.status === 'paused') await savedToken(service);
  return setStatus(service, id, ['paused'], { status: 'running', message: null, wait_until: null, progress: { ...job.progress, stalls: 0 } });
}

/** Ends the run. What it already added stays; a new run adds the rest. */
export function cancelImport(service: SupabaseClient, id: string): Promise<ImportJobView> {
  return setStatus(service, id, ['running', 'paused'], { status: 'cancelled', finished_at: new Date().toISOString(), lease_until: null, message: null });
}

// ── Results ──────────────────────────────────────────────────────────────

export async function importResults(service: SupabaseClient, id: string): Promise<ImportJobView> {
  return jobView(await requireJob(service, id), { failures: 500 });
}

const csvCell = (value: unknown) => {
  const text = String(value ?? '');
  // A leading = + - @ would run as a formula in a spreadsheet.
  const safe = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

/** The results as CSV: one line per count, unmatched person and failure. */
export function resultsCsv(job: ImportJobView): string {
  const lines: unknown[][] = [['section', 'type', 'count', 'asana_id', 'name', 'detail']];
  const words = { added: 'added', updated: 'updated from Asana', present: 'skipped: already here', deleted: 'skipped: deleted here', skipped: 'skipped: the other task was not imported' } as const;
  for (const bucket of ['added', 'updated', 'present', 'deleted', 'skipped'] as const) {
    for (const [type, n] of Object.entries(job.counts[bucket] ?? {})) {
      lines.push([words[bucket], type, n, '', '', '']);
    }
  }
  for (const person of job.unmatched) lines.push(['unmatched person', 'person', person.items, person.id, person.name, person.email ?? '']);
  for (const failure of job.failures) lines.push(['failed', failure.type, '', failure.id, failure.name, failure.reason]);
  if (job.failure_count > job.failures.length) lines.push(['failed', '', job.failure_count - job.failures.length, '', 'More not listed', '']);
  return lines.map((line) => line.map(csvCell).join(',')).join('\r\n') + '\r\n';
}

// ── The run ──────────────────────────────────────────────────────────────

type ApplyRow = { external_id: string; status: 'added' | 'updated' | 'present' | 'deleted' | 'again' | 'waiting' | 'failed'; entity_id: string | null; reason: string | null };
type Kind = 'project' | 'initiative' | 'task' | 'comment' | 'file' | 'dependency';

/**
 * One worker's hold on a run: its lease (every write names it, so a worker
 * that overran its lease never writes over the next one), when it must stop
 * starting new work, and whether it got anywhere.
 */
interface Worker {
  service: SupabaseClient;
  client: AsanaClient;
  jobId: string;
  lease: string;
  /** Stop starting new work after this (ms since epoch). */
  deadline: number;
  progressed: boolean;
  /** The workspace's time zone, for a task's due time. */
  zone: string;
}

/** Thrown when the run stopped under the worker (paused, cancelled, or its lease taken over). */
class Stopped extends Error {}

/**
 * Every string made safe for the database: half of an emoji (from Asana or
 * from cutting text short) is not valid JSON there, and one such character
 * refused a whole page of rows on every try.
 */
export function wellFormed(value: unknown): unknown {
  if (typeof value === 'string') return value.toWellFormed();
  if (Array.isArray(value)) return value.map(wellFormed);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, wellFormed(item)]));
  return value;
}

async function apply(worker: Worker, kind: Kind, rows: object[]): Promise<ApplyRow[]> {
  if (rows.length === 0) return [];
  const { data, error } = await worker.service.rpc('import_apply', { p_job_id: worker.jobId, p_kind: kind, p_rows: wellFormed(rows), p_lease: worker.lease });
  if (error) throw error;
  const result = data as { stopped: boolean; rows: ApplyRow[] };
  if (result.stopped) throw new Stopped();
  // Only something new or changed counts as getting further: rows seen again on a retried step are neither.
  if (result.rows.some((row) => row.status === 'added' || row.status === 'updated')) worker.progressed = true;
  return result.rows;
}

/**
 * Met for the first time in this run (added, updated or already here): what
 * the run's unmatched people are counted from, so a re-run lists everyone
 * the imported work references, each item once.
 */
const firstMet = (status: ApplyRow['status'] | undefined) => status === 'added' || status === 'updated' || status === 'present';

const kept = (row: ApplyRow | undefined) => !!row && (row.status === 'added' || row.status === 'updated' || row.status === 'present' || row.status === 'again');

function mergeUnmatched(current: ImportUnmatchedPerson[], seen: Map<string, ImportUnmatchedPerson>): ImportUnmatchedPerson[] {
  const merged = new Map(current.map((p) => [p.id, { ...p }]));
  for (const [id, person] of seen) {
    const before = merged.get(id);
    merged.set(id, before ? { ...before, items: before.items + person.items } : person);
  }
  return [...merged.values()].sort((a, b) => b.items - a.items).slice(0, 500);
}

/**
 * Writes the run's own bookkeeping, only while this worker still holds it
 * (its lease). A change of status only lands on a run still running (Pause
 * and Cancel win). Answers whether it was written.
 */
export async function saveAsWorker(service: SupabaseClient, id: string, lease: string, patch: Record<string, unknown>): Promise<boolean> {
  let query = service.from('import_jobs').update({ ...patch, updated_at: new Date().toISOString() }).eq('id', id).eq('lease_token', lease).not('lease_until', 'is', null);
  if ('status' in patch) query = query.eq('status', 'running');
  const { data, error } = await query.select('id');
  if (error) throw error;
  return (data ?? []).length > 0;
}

/** Lets the run go for the next worker, if this one still holds it. */
export async function releaseAsWorker(service: SupabaseClient, id: string, lease: string): Promise<void> {
  await service.from('import_jobs').update({ lease_until: null, lease_token: null }).eq('id', id).eq('lease_token', lease).then(() => undefined, () => undefined);
}

async function save(worker: Worker, patch: Record<string, unknown>, progressed = true) {
  if (!(await saveAsWorker(worker.service, worker.jobId, worker.lease, patch))) throw new Stopped();
  if (progressed) worker.progressed = true;
}

/**
 * Where a run is: the project (by its place in the selection) and its
 * stage (its own row and sections, its pages of tasks, then settling
 * its initiatives' status), the page and the tasks done in it. sections:
 * per Asana section of this project, whether it has tasks and whether one
 * is open, gathered page by page (seeing a page twice changes nothing).
 */
type Cursor = { project: number; stage: 'project' | 'tasks' | 'settle' | 'deps' | 'done'; offset: string | null; done?: string[]; sections?: Record<string, [boolean, boolean]> };

/** Tasks whose comments, files and dependencies are handled at once (Asana's reads run side by side). */
const DETAIL_BATCH = 4;

/** Asana answered that it cannot find this, or the token may not see it. */
const gone = (error: unknown) => error instanceof AsanaError && [403, 404].includes(error.status);

/** A project's sections in Asana's order; none when Asana will not say. */
async function projectSections(client: AsanaClient, projectGid: string): Promise<AsanaSection[]> {
  try {
    return await client.all<AsanaSection>(`/projects/${projectGid}/sections`, { opt_fields: SECTION_FIELDS }, 1000);
  } catch (error) {
    if (!gone(error)) throw error;
    return [];
  }
}

/** A project's Asana members; none when Asana will not say (members are a nicety). */
async function projectMembers(client: AsanaClient, projectGid: string): Promise<AsanaUserRef[]> {
  try {
    const rows = await client.all<{ user?: AsanaUserRef | null }>(`/projects/${projectGid}/project_memberships`, { opt_fields: PROJECT_MEMBER_FIELDS }, 2000);
    return rows.map((row) => row.user).filter((user): user is AsanaUserRef => !!user?.gid);
  } catch (error) {
    if (error instanceof AsanaRateLimited || (error instanceof AsanaError && error.status === 401)) throw error;
    if (error instanceof AsanaError) return [];
    throw error;
  }
}

/** A project's sections (one per imported Asana section), and with flags their status. */
async function applyProjectSections(worker: Worker, pick: JobRow['selection'][number], sections: AsanaSection[], flags: Cursor['sections'] | null) {
  try {
    const kept = pick.all_sections ? sections : sections.filter(s => classifySection(s.name).kind === 'initiative');
    await apply(worker, 'initiative', projectSectionRows(pick.id, kept, flags ?? null));
  } catch (error) {
    // A database from before sections were imported: the run goes on without them.
    if ((error as { code?: string })?.code === '22023') return;
    throw error;
  }
}

/**
 * Reads rows by a list of ids, a slice at a time. The list travels in the
 * request's address, and a long one (a task with hundreds of subtasks) is
 * refused as "URI too long", which stalled a real import for good.
 */
export const ID_SLICE = 100;
export async function readByIds<T>(ids: string[], read: (slice: string[]) => PromiseLike<{ data: unknown; error: unknown }>): Promise<T[]> {
  const out: T[] = [];
  const unique = [...new Set(ids)];
  for (let i = 0; i < unique.length; i += ID_SLICE) {
    const { data, error } = await read(unique.slice(i, i + ID_SLICE));
    if (error) throw error;
    out.push(...((data ?? []) as T[]));
  }
  return out;
}

/**
 * Where the page's tasks already are, for those imported before: whether
 * the task is still here, and the Asana project its project here came from
 * (null when its project here was not imported from Asana).
 */
async function placedHere(service: SupabaseClient, gids: string[]) {
  const out = new Map<string, { live: boolean; asanaProject: string | null; status?: TaskStatus }>();
  if (gids.length === 0) return out;
  const entries = await readByIds<{ external_id: string; entity_id: string; snapshot: { status?: TaskStatus } | null }>(gids, (slice) =>
    service.from('import_sources').select('external_id, entity_id, snapshot').eq('source', 'asana').eq('entity_type', 'task').in('external_id', slice));
  const byEntity = new Map(entries.map(row => [row.entity_id, row]));
  if (byEntity.size === 0) return out;
  // includes-deleted: a task deleted here is answered as not live, so it is made again only on purpose.
  const rows = await readByIds<{ id: string; project_id: string; deleted_at: string | null }>([...byEntity.keys()], (slice) =>
    service.from('tasks').select('id, project_id, deleted_at').in('id', slice));
  if (rows.length === 0) return out;
  const projects = await readByIds<{ external_id: string; entity_id: string }>(rows.map((row) => row.project_id), (slice) =>
    service.from('import_sources').select('external_id, entity_id').eq('source', 'asana').eq('entity_type', 'project').in('entity_id', slice));
  const asanaOf = new Map(projects.map((row) => [row.entity_id, row.external_id]));
  for (const row of rows) {
    const source = byEntity.get(row.id)!;
    out.set(source.external_id, {
      live: !row.deleted_at, asanaProject: asanaOf.get(row.project_id) ?? null,
      status: row.deleted_at ? undefined : source.snapshot?.status,
    });
  }
  return out;
}

/**
 * For a task with an Asana parent: the highest of its ancestors that is
 * imported already or sits in a chosen project (null: none, so the task
 * stands on its own). A task under such an ancestor is always its subtask.
 */
async function rootOf(worker: Worker, task: AsanaTask, chosen: Set<string>, seen: Map<string, { parent: string | null; chosen: boolean }>): Promise<{ gid: string; imported: boolean } | null> {
  let gid = task.parent?.gid ?? null;
  const chain: { gid: string; chosen: boolean }[] = [];
  for (let depth = 0; gid && depth < 6; depth++) {
    let info = seen.get(gid);
    if (!info) {
      try {
        const body = await worker.client.get<{ data: AsanaTask }>(`/tasks/${gid}`, { opt_fields: 'parent.name,memberships.project' });
        info = { parent: body.data.parent?.gid ?? null, chosen: (body.data.memberships ?? []).some((m) => !!m.project?.gid && chosen.has(m.project.gid)) };
      } catch (error) {
        if (!gone(error)) throw error;
        info = { parent: null, chosen: false };
      }
      seen.set(gid, info);
    }
    chain.push({ gid, chosen: info.chosen });
    gid = info.parent;
  }
  if (chain.length === 0) return null;
  const imported = new Set((await readByIds<{ external_id: string }>(chain.map((c) => c.gid), (slice) =>
    worker.service.from('import_sources').select('external_id').eq('source', 'asana').eq('entity_type', 'task').in('external_id', slice))).map((row) => row.external_id));
  for (let i = chain.length - 1; i >= 0; i--) {
    if (imported.has(chain[i].gid)) return { gid: chain[i].gid, imported: true };
    if (chain[i].chosen) return { gid: chain[i].gid, imported: false };
  }
  return null;
}

/**
 * One step: a project's own row and sections, (part of) one page of its
 * tasks, or settling its sections once its tasks are read. A page is
 * worked task by task, each task's comments, files and dependencies
 * written as soon as they are read, and the page's position saved after
 * each batch, so a step that runs out of time stops between tasks and the
 * next call picks up at the next one. Answers 'more', or 'done' at the end.
 */
async function step(worker: Worker, job: JobRow, pageSize: number): Promise<'more' | 'done'> {
  const { client } = worker;
  const cursor: Cursor = { project: 0, stage: 'project', offset: null, ...job.cursor } as Cursor;
  const progress = { projects_done: 0, projects_total: job.selection.length, project_name: null as string | null, tasks_seen: 0, ...job.progress };
  if (cursor.stage === 'deps' || cursor.stage === 'done' || cursor.project >= job.selection.length) {
    await finish(worker, job);
    return 'done';
  }
  const pick = job.selection[cursor.project];
  const chosen = new Set(job.selection.map((p) => p.id));
  const people = new Map(job.people.map((p) => [p.id, p]));
  const nextProject = (): Cursor => ({ project: cursor.project + 1, stage: cursor.project + 1 >= job.selection.length ? 'deps' : 'project', offset: null, done: [] });

  if (cursor.stage === 'project') {
    let project: AsanaProject;
    try {
      project = (await client.get<{ data: AsanaProject }>(`/projects/${pick.id}`, { opt_fields: PROJECT_FIELDS })).data;
    } catch (error) {
      if (!gone(error)) throw error;
      const fresh = await loadJob(worker.service, worker.jobId);
      await save(worker, {
        cursor: nextProject(),
        progress: { ...progress, projects_done: progress.projects_done + 1 },
        failures: [...(fresh?.failures ?? []), { type: 'project', id: pick.id, name: pick.name, reason: 'Asana could not find this project any more' }].slice(0, 500),
        failure_count: (fresh?.failure_count ?? 0) + 1,
        message: null,
      });
      return 'more';
    }
    const members = await projectMembers(client, pick.id);
    const [row] = await apply(worker, 'project', [projectRow(project, { people, members })]);
    progress.project_name = project.name ?? pick.name;
    if (!kept(row)) {
      // Deleted here (or not made): its tasks stay out too.
      await save(worker, { cursor: nextProject(), progress: { ...progress, projects_done: progress.projects_done + 1 }, message: null });
      return 'more';
    }
    // Its Asana members nobody here matches are people the import references too.
    const unmatchedMembers = new Map<string, ImportUnmatchedPerson>();
    if (firstMet(row.status)) {
      for (const ref of members) {
        const person = matchPerson(people, ref);
        if (!person || person.member_id || person.nobody) continue;
        unmatchedMembers.set(person.id, { id: person.id, name: person.name, email: person.email, items: 0 });
      }
    }
    // Its sections first, so its tasks can join them; their status is settled once every task is read.
    await applyProjectSections(worker, pick, await projectSections(client, pick.id), null);
    await save(worker, {
      cursor: { project: cursor.project, stage: 'tasks', offset: null, done: [], sections: {} },
      progress,
      message: null,
      ...(unmatchedMembers.size ? { unmatched: mergeUnmatched(job.unmatched ?? [], unmatchedMembers) } : {}),
    });
    return 'more';
  }

  if (cursor.stage === 'settle') {
    await applyProjectSections(worker, pick, await projectSections(client, pick.id), cursor.sections ?? {});
    await save(worker, { cursor: nextProject(), progress: { ...progress, projects_done: progress.projects_done + 1 }, message: null });
    return 'more';
  }

  // One page of the project's tasks.
  let page: { data: AsanaTask[]; next: string | null };
  try {
    page = await client.page<AsanaTask>('/tasks', { project: pick.id, opt_fields: TASK_FIELDS }, cursor.offset, pageSize);
  } catch (error) {
    // Asana's page tokens expire: start the project's pages again (what is already here is skipped).
    if (error instanceof AsanaError && error.status === 400 && cursor.offset) {
      await save(worker, { cursor: { ...cursor, offset: null, done: [] }, message: null });
      return 'more';
    }
    throw error;
  }

  const placed = await placedHere(worker.service, page.data.map((task) => task.gid));
  const ancestors = new Map<string, { parent: string | null; chosen: boolean }>();
  const tops: { task: AsanaTask; projectGid: string; placementGid: string | null }[] = [];
  const subtasks: { task: AsanaTask; top: string; parentName: string | null }[] = [];
  for (const task of page.data) {
    if (task.parent?.gid) {
      // A subtask in Asana that is also in this project: a subtask here too, never a top-level copy.
      const root = await rootOf(worker, task, chosen, ancestors);
      if (root) {
        // Under an ancestor still to come in this run, it arrives with that ancestor's subtasks.
        if (root.imported) subtasks.push({ task, top: root.gid, parentName: task.parent.gid !== root.gid ? task.parent.name ?? null : null });
        continue;
      }
    }
    const here = placed.get(task.gid);
    if (here?.live) {
      // Already here: it stays in its project, taking the section of the Asana project that project came from.
      const placement = here.asanaProject && (task.memberships ?? []).some((m) => m.project?.gid === here.asanaProject) ? here.asanaProject : null;
      tops.push({ task, projectGid: here.asanaProject ?? pick.id, placementGid: placement });
      continue;
    }
    // New here: made once, in its home project (the first of its Asana projects that was chosen).
    if (homeProject(task, chosen, pick.id) !== pick.id) continue;
    tops.push({ task, projectGid: pick.id, placementGid: pick.id });
  }

  // Which sections have tasks placed in this project, and open ones, for their initiatives' status
  // (a task living in another project, or a subtask here, says nothing about them).
  const sections: Record<string, [boolean, boolean]> = { ...(cursor.sections ?? {}) };
  for (const { task, placementGid } of tops) {
    if (placementGid !== pick.id) continue;
    const section = taskSection(task, pick.id);
    if (!section) continue;
    const [, open] = sections[section.gid] ?? [false, false];
    sections[section.gid] = [true, open || !task.completed];
  }

  const collect = async (task: AsanaTask, top: string, depth: number) => {
    if (!task.num_subtasks || depth > 4) return;
    let children: AsanaTask[] = [];
    try {
      children = await client.all<AsanaTask>(`/tasks/${task.gid}/subtasks`, { opt_fields: TASK_FIELDS }, 1000);
    } catch (error) {
      if (!gone(error)) throw error;
    }
    for (const child of children) subtasks.push({ task: child, top, parentName: depth > 0 ? task.name ?? null : null });
    await Promise.all(children.map((child) => collect(child, top, depth + 1)));
  };
  const direct = subtasks.length;
  await Promise.all([
    ...tops.map(({ task }) => collect(task, task.gid, 0)),
    ...subtasks.slice(0, direct).map(({ task, top }) => collect(task, top, 1)),
  ]);

  const unmatched = new Map<string, ImportUnmatchedPerson>();
  const noteUnmatched = (ref: AsanaTask['assignee']) => {
    const person = matchPerson(people, ref);
    if (!person || person.member_id || person.nobody) return;
    const before = unmatched.get(person.id);
    unmatched.set(person.id, { id: person.id, name: person.name, email: person.email, items: (before?.items ?? 0) + 1 });
  };

  // The tasks themselves: quick, and a second time adds nothing (again).
  const mappings = job.selection.flatMap(p => p.section_mappings ?? []);
  const sectionsByProject = new Set(job.selection.filter(p => p.all_sections).map(p => p.id));
  const childPlacements = await placedHere(worker.service, subtasks.map(s => s.task.gid).filter(id => !placed.has(id)));
  const policy = (task: AsanaTask, project: string) => ({
    mappings, legacy: !sectionsByProject.has(project),
    previousStatus: (placed.get(task.gid) ?? childPlacements.get(task.gid))?.status,
  });
  const topRows = await apply(worker, 'task', tops.map(({ task, projectGid, placementGid }) => taskRow(task, { ...policy(task, placementGid ?? pick.id), projectGid, placementGid, readingGid: pick.id, parentGid: null, people, zone: worker.zone })));
  const subRows = await apply(worker, 'task', subtasks.map(({ task, top, parentName }) => taskRow(task, { ...policy(task, pick.id), projectGid: pick.id, parentGid: top, parentName, people, zone: worker.zone })));
  const all = [...tops.map((t) => t.task), ...subtasks.map((s) => s.task)];
  const outcome = new Map([...topRows, ...subRows].map((row) => [row.external_id, row]));
  for (const task of all) if (firstMet(outcome.get(task.gid)?.status)) noteUnmatched(task.assignee);

  const done = new Set(cursor.done ?? []);
  const live = all.filter((task) => kept(outcome.get(task.gid)) && !done.has(task.gid));
  const taskProject = new Map<string, string>();
  const liveIds = live.map((t) => outcome.get(t.gid)!.entity_id!).filter(Boolean);
  if (liveIds.length) {
    const rows = await readByIds<{ id: string; project_id: string }>(liveIds, (slice) =>
      worker.service.from('tasks').select('id, project_id').in('id', slice).is('deleted_at', null));
    for (const row of rows) taskProject.set(row.id, row.project_id);
  }

  let unmatchedTotal = job.unmatched ?? [];
  let pending = [...job.pending];
  // What happened before the first batch (tasks made, people met) is saved with it.
  const flush = async (extra: Record<string, unknown> = {}) => {
    unmatchedTotal = mergeUnmatched(unmatchedTotal, unmatched);
    unmatched.clear();
    await save(worker, { unmatched: unmatchedTotal, pending, message: null, ...extra });
  };

  let handled = 0;
  for (let i = 0; i < live.length; i += DETAIL_BATCH) {
    // Out of time: stop between tasks (after at least one, so every call gets somewhere).
    if (handled > 0 && Date.now() > worker.deadline) {
      await flush({ cursor: { ...cursor, done: [...done], sections } });
      return 'more';
    }
    const batch = live.slice(i, i + DETAIL_BATCH);
    const settled = await Promise.allSettled(batch.map((task) => details(worker, task, outcome.get(task.gid)!.entity_id!, taskProject, people, (ref) => noteUnmatched(ref))));
    const failed = settled.find((r): r is PromiseRejectedResult => r.status === 'rejected' && !(r.reason instanceof OutOfTime));
    if (failed) throw failed.reason;
    if (settled.some((r) => r.status === 'rejected')) {
      // Out of time inside a task's files: this batch is picked up again next call (what it wrote is skipped then).
      await flush({ cursor: { ...cursor, done: [...done], sections } });
      return 'more';
    }
    const dependencyRows = batch.flatMap((task) => (task.dependencies ?? []).map((dep) => dependencyRow(task.gid, dep.gid)));
    const dependencyResult = await apply(worker, 'dependency', dependencyRows);
    const waiting = new Set(dependencyResult.filter((r) => r.status === 'waiting').map((r) => r.external_id));
    pending = [...pending.filter((p) => !waiting.has(p.external_id)), ...dependencyRows.filter((r) => waiting.has(r.external_id))].slice(0, 5000);
    for (const task of batch) done.add(task.gid);
    handled += batch.length;
    await flush({ cursor: { ...cursor, done: [...done], sections } });
  }

  const more = page.next !== null;
  progress.tasks_seen += all.length;
  await flush({
    cursor: more
      ? { project: cursor.project, stage: 'tasks', offset: page.next, done: [], sections }
      : { project: cursor.project, stage: 'settle', offset: null, done: [], sections },
    progress,
  });
  return 'more';
}

/** One task's comments and files, each written as soon as it is read; files already imported are never fetched again. */
async function details(worker: Worker, task: AsanaTask, entityId: string, taskProject: Map<string, string>, people: Map<string, PersonMatch>, noteUnmatched: (ref: AsanaStory['created_by']) => void) {
  const { client, service } = worker;
  let stories: AsanaStory[] = [];
  let attachments: AsanaAttachment[] = [];
  try {
    [stories, attachments] = await Promise.all([
      client.all<AsanaStory>(`/tasks/${task.gid}/stories`, { opt_fields: STORY_FIELDS }, 2000),
      client.all<AsanaAttachment>('/attachments', { parent: task.gid, opt_fields: ATTACHMENT_FIELDS }, 200),
    ]);
  } catch (error) {
    // Gone from Asana, or out of the token's reach, since the page was read.
    if (!(error instanceof AsanaError) || ![403, 404].includes(error.status)) throw error;
    return;
  }
  const comments = await apply(worker, 'comment', stories.filter(isComment).map((story) => commentRow(story, task.gid, people)));
  const met = new Set(comments.filter((r) => firstMet(r.status)).map((r) => r.external_id));
  for (const story of stories) if (met.has(story.gid)) noteUnmatched(story.created_by);

  if (attachments.length === 0) return;
  const mapped = new Map((await readByIds<{ external_id: string; snapshot: { retry_download?: boolean } | null }>(attachments.map((a) => a.gid), (slice) =>
    service.from('import_sources').select('external_id, snapshot').eq('source', 'asana').in('external_id', slice))).map((row) => [row.external_id, row.snapshot]));
  // Files already here are only counted (never fetched again), unless their download failed before.
  const here: object[] = [];
  const projectId = taskProject.get(entityId) ?? null;
  for (const attachment of attachments) {
    const retry = mapped.has(attachment.gid) && mapped.get(attachment.gid)?.retry_download === true && downloadable(attachment) && !!projectId;
    if (mapped.has(attachment.gid) && !retry) {
      here.push({ external_id: attachment.gid, label: attachment.name ?? '', task_external_id: task.gid });
      continue;
    }
    // A download needs time to finish: past the deadline it waits for the next call (the task is not marked done).
    if (Date.now() > worker.deadline && worker.progressed) throw new OutOfTime();
    const got = retry ? await storedFile(service, client, attachment, task.gid, projectId!) : await fileRow(service, client, attachment, task.gid, projectId);
    const row = got === 'too_large' ? null : got;
    // A retry over the size cap: it stays a plain link, never fetched again.
    if (retry && got === 'too_large') {
      const { error } = await service.from('import_sources').update({ snapshot: {} }).eq('source', 'asana').eq('external_id', attachment.gid);
      if (error) throw error;
    }
    // A retry that fails again: the link stays, counted as already here.
    if (row) await apply(worker, 'file', [row]);
    else if (retry) here.push({ external_id: attachment.gid, label: attachment.name ?? '', task_external_id: task.gid });
  }
  await apply(worker, 'file', here);
}

/** A task's files ran past the deadline: the step stops and the task is picked up again next call. */
class OutOfTime extends Error {}

function fileBase(attachment: AsanaAttachment, taskGid: string) {
  let name: string;
  try {
    name = cleanFileName(attachment.name || 'Attachment');
  } catch {
    name = 'Attachment';
  }
  return { external_id: attachment.gid, label: name, task_external_id: taskGid, name, created_at: attachment.created_at ?? null };
}

/**
 * An Asana-held file's bytes copied into the task's files, as a row: null
 * when they could not be fetched or stored, 'too_large' past the size cap.
 */
async function storedFile(service: SupabaseClient, client: AsanaClient, attachment: AsanaAttachment, taskGid: string, projectId: string) {
  const base = fileBase(attachment, taskGid);
  const got = await client.download(attachment.download_url!);
  if (got === 'too_large') return 'too_large' as const;
  if (!got || got.bytes.length === 0) return null;
  const mime = cleanMime(got.contentType, base.name);
  try {
    const stored = await storeTaskFileBytes(service, projectId, got.bytes, mime, base.name);
    return { ...base, count_as: 'file', kind: 'upload', storage_path: stored.path, sha256: stored.sha256, mime_type: mime, file_size: got.bytes.length };
  } catch {
    // Storage refused it.
    return null;
  }
}

/**
 * An attachment as a row: its bytes copied when Asana holds them, otherwise
 * a link to where it lives. An Asana-held file under the size cap that
 * could not be copied is a link marked retry_download, so a later run tries
 * again; one over the cap stays a link.
 */
async function fileRow(service: SupabaseClient, client: AsanaClient, attachment: AsanaAttachment, taskGid: string, projectId: string | null) {
  const base = fileBase(attachment, taskGid);
  let retry = false;
  if (downloadable(attachment) && projectId) {
    const stored = await storedFile(service, client, attachment, taskGid, projectId);
    if (stored && stored !== 'too_large') return stored;
    retry = stored === null;
  }
  const address = attachment.permanent_url || attachment.view_url || (downloadable(attachment) ? null : attachment.download_url);
  if (!address) return null;
  try {
    return { ...base, count_as: 'link', kind: 'link', url: cleanTaskLink(address), mime_type: 'text/uri-list', file_size: 0, ...(retry ? { retry_download: true } : {}) };
  } catch {
    return null;
  }
}

/**
 * Dependencies left waiting, then the end: the run is finished and its
 * starter hears once. A dependency whose other task is in a project not
 * chosen is skipped (counted, not a failure).
 */
async function finish(worker: Worker, job: JobRow) {
  if (job.pending.length) {
    const result = await apply(worker, 'dependency', job.pending);
    const waiting = result.filter((r) => r.status === 'waiting').length;
    if (waiting) {
      const fresh = await loadJob(worker.service, worker.jobId);
      const counts = fresh?.counts ?? job.counts;
      const skipped = { ...(counts.skipped ?? {}), dependency: (counts.skipped?.dependency ?? 0) + waiting };
      await save(worker, { counts: { ...counts, skipped }, pending: [] });
    }
  }
  const { data, error } = await worker.service.from('import_jobs')
    .update({ status: 'finished', finished_at: new Date().toISOString(), cursor: { stage: 'done' }, pending: [], lease_until: null, lease_token: null, message: null, updated_at: new Date().toISOString() })
    .eq('id', worker.jobId).eq('status', 'running').eq('lease_token', worker.lease).select(JOB_COLUMNS).maybeSingle();
  if (error) throw error;
  if (!data) throw new Stopped();
  worker.progressed = true;
  const done = data as JobRow;
  if (done.created_by) {
    const added = addedSentence(done.counts);
    const updated = addedSentence(done.counts, 'updated');
    const failed = done.failure_count > 0 ? ` ${done.failure_count} could not be imported.` : '';
    const from = done.workspace_name || 'Asana';
    const said = added && updated ? `Added ${added}, and updated ${updated}, from ${from}.`
      : added ? `Added ${added} from ${from}.`
        : updated ? `Updated ${updated} from ${from}.`
          : `Nothing new to add or update from ${from}.`;
    await upsertNotification(worker.service, {
      userId: done.created_by,
      title: added || updated ? 'Asana import finished' : 'Asana import: everything was already here',
      message: `${said}${failed}`,
      link: `/settings/import?job=${done.id}`,
      entityType: null,
      entityId: null,
      category: NOTICE_CATEGORY,
    }).catch((noticeError) => console.error('[import] summary notice failed', noticeError));
  }
}

export type RunOutcome = 'done' | 'more' | 'stopped' | 'busy' | 'waiting';

/** How long one call works, by default: well inside a 60 second function, with time left to save. */
export const RUN_BUDGET_MS = 40_000;
/** After the budget, a request still in flight may take this long; the lease covers both. */
const GRACE_MS = 10_000;
/** Calls in a row that got no further before a run is marked failed. */
const MAX_STALLS = 6;

/**
 * Moves a run on for up to `budgetMs`, then stops starting new work (a
 * request already in flight gets GRACE_MS more, and every request's time
 * is cut to that), holding its lease so no other worker moves it meanwhile.
 * A short Retry-After is waited out; a long one stops the run until then
 * (wait_until). A token Asana no longer accepts pauses it with a message.
 * Calls that get no further (Asana busy or failing, the same step breaking
 * again) are counted, and after MAX_STALLS in a row the run is marked
 * failed with the reason.
 */
export async function runImport(service: SupabaseClient, jobId: string, options: RunOptions = {}): Promise<RunOutcome> {
  const budget = Math.max(0, options.budgetMs ?? RUN_BUDGET_MS);
  const started = Date.now();
  const { data: lease, error: claimError } = await service.rpc('import_job_claim', { p_job_id: jobId, p_seconds: Math.ceil((budget + GRACE_MS) / 1000) + 30 });
  if (claimError) throw claimError;
  if (!lease) return 'busy';
  const leaseValue = String(lease);
  let outcome: RunOutcome = 'more';
  let cause: string | null = null;
  const token = await readSecret(service, 'asana_token');
  if (!token) {
    await saveAsWorker(service, jobId, leaseValue, { status: 'paused', message: 'There is no Asana token saved. Save one, then resume.' });
    await releaseAsWorker(service, jobId, leaseValue);
    return 'stopped';
  }
  const worker: Worker = {
    service,
    jobId,
    lease: leaseValue,
    deadline: started + budget,
    progressed: false,
    zone: await workspaceZone(service),
    client: new AsanaClient({ token, fetchImpl: options.fetchImpl, sleep: options.sleep, deadline: started + budget, hardDeadline: started + budget + GRACE_MS }),
  };
  try {
    do {
      const job = await loadJob(service, jobId);
      if (!job || job.status !== 'running' || job.lease_until === null) {
        outcome = 'stopped';
        break;
      }
      outcome = await step(worker, job, options.pageSize ?? PAGE_SIZE);
    } while (outcome === 'more' && Date.now() < worker.deadline);
  } catch (error) {
    if (error instanceof Stopped) {
      outcome = 'stopped';
    } else if (error instanceof AsanaRateLimited) {
      const until = new Date(Date.now() + error.retryAfterSeconds * 1000).toISOString();
      await saveAsWorker(service, jobId, leaseValue, { wait_until: until, message: 'Asana asked us to slow down. It carries on by itself in a moment.' });
      cause = 'Asana kept asking us to wait';
      outcome = 'waiting';
    } else if (error instanceof AsanaError && error.status === 401) {
      await saveAsWorker(service, jobId, leaseValue, { status: 'paused', message: 'Asana no longer accepts the saved token. Replace it, then resume.' });
      outcome = 'stopped';
    } else {
      console.error('[import] a step failed', error instanceof Error ? error.message : error);
      await saveAsWorker(service, jobId, leaseValue, {
        wait_until: new Date(Date.now() + 60_000).toISOString(),
        message: 'Something went wrong talking to Asana. It tries again in a minute.',
      });
      cause = error instanceof AsanaError ? (error.status ? `Asana answered ${error.status}` : 'Asana could not be reached') : 'the same step kept failing';
      outcome = 'waiting';
    }
  }
  try {
    if (outcome !== 'done' && outcome !== 'stopped') {
      const job = await loadJob(service, jobId);
      const stalls = worker.progressed ? 0 : (job?.progress?.stalls ?? 0) + 1;
      if (stalls >= MAX_STALLS) {
        await saveAsWorker(service, jobId, leaseValue, {
          status: 'failed',
          finished_at: new Date().toISOString(),
          progress: { ...job?.progress, stalls },
          message: `It stopped after ${stalls} tries in a row without getting further (${cause ?? 'no reason given'}). What it added stays; start a new import to add the rest.`,
        });
        outcome = 'stopped';
      } else if ((job?.progress?.stalls ?? 0) !== stalls) {
        await saveAsWorker(service, jobId, leaseValue, { progress: { ...job?.progress, stalls } });
      }
    }
  } finally {
    await releaseAsWorker(service, jobId, leaseValue);
  }
  return outcome;
}

/** The run in progress, if any is waiting for a worker (the scheduler's call). */
export async function runOpenImport(service: SupabaseClient, options: RunOptions = {}): Promise<{ job_id: string | null; outcome: RunOutcome | null }> {
  const { data, error } = await service.from('import_jobs').select('id').eq('status', 'running').order('started_at').limit(1);
  if (error) throw error;
  const id = (data?.[0] as { id: string } | undefined)?.id ?? null;
  if (!id) return { job_id: null, outcome: null };
  return { job_id: id, outcome: await runImport(service, id, options) };
}
