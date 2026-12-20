'use client';

import { setReadData, type Read } from '@/lib/query-cache';
import type { AsanaPreview, ImportJobView, ImportStatus } from '@/lib/import/asana/types';
import type { SectionMapping } from '@/lib/import/asana/section-mappings';
import type { ImportPeople, ImportPick } from '@/lib/import/asana/people-types';

/**
 * Import from Asana in the browser: one read per thing, through the shared
 * read cache. The run's row is published to live sync (import_jobs), so the
 * status and the run on screen refresh as the server moves it on; nothing
 * here polls.
 */

// A replacement can see different projects and people under the same IDs.
// Keep late answers scoped to the connection that requested them.
let connectionRevision = 0;
const BASE = '/api/workspace/imports/asana';

export class ImportRequestError extends Error {
  constructor(message: string, public reason: string | null, public status: number) {
    super(message);
  }
}

async function parse<T>(response: Response): Promise<T> {
  const payload = await response.json().catch(() => ({})) as { data?: T; error?: { message?: string; details?: { reason?: string } } | string };
  if (!response.ok) {
    const error = typeof payload.error === 'string' ? { message: payload.error } : payload.error;
    throw new ImportRequestError(error?.message || 'Could not reach the server. Try again in a moment.', (error as { details?: { reason?: string } } | undefined)?.details?.reason ?? null, response.status);
  }
  return payload.data as T;
}

const send = (path: string, method: 'POST' | 'PUT' | 'DELETE', body?: unknown) =>
  fetch(`${BASE}${path}`, { method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body), cache: 'no-store' });

export const importStatusRead: Read<ImportStatus> = {
  key: 'asana-import-status',
  tables: ['import_jobs'],
  ttlMs: 30_000,
  load: async () => parse<ImportStatus>(await fetch(BASE, { cache: 'no-store' })),
};

/** What the token sees in one workspace (null: the first). Asana is the source, so a few minutes keeps it. */
export function previewRead(workspaceId: string | null): Read<AsanaPreview> {
  return {
    key: `asana-import-preview:${connectionRevision}:${workspaceId ?? 'first'}`,
    tables: [],
    ttlMs: 5 * 60_000,
    load: async () => parse<AsanaPreview>(await fetch(`${BASE}/sources${workspaceId ? `?workspace_id=${encodeURIComponent(workspaceId)}` : ''}`, { cache: 'no-store' })),
  };
}

/** Who is who for the chosen projects. Picks change it here only, so it keeps while the step is open. */
export function peopleRead(workspaceId: string, projectIds: string[]): Read<ImportPeople> {
  const ids = [...projectIds].sort().join(',');
  return {
    key: `asana-import-people:${connectionRevision}:${workspaceId}:${ids}`,
    tables: [],
    ttlMs: 5 * 60_000,
    load: async () => parse<ImportPeople>(await fetch(`${BASE}/people?workspace_id=${encodeURIComponent(workspaceId)}&project_ids=${encodeURIComponent(ids)}`, { cache: 'no-store' })),
  };
}

/**
 * Picks a teammate (or Nobody, null) for one Asana person; undefined drops
 * the pick, back to email matching. The list on screen changes at once and
 * goes back if the server says no.
 */
export async function pickImportPerson(read: Read<ImportPeople>, current: ImportPeople, personId: string, memberId: string | null | undefined): Promise<void> {
  const before = current.people.find((p) => p.id === personId)?.pick ?? null;
  const chosen = memberId ? current.members.find((m) => m.id === memberId) : undefined;
  const put = (pick: ImportPick | null) => setReadData(read, (data) => {
    const base = data ?? current;
    return { ...base, people: base.people.map((p) => (p.id === personId ? { ...p, pick } : p)) };
  });
  put(memberId === undefined ? null : { member: chosen ? { id: chosen.id, name: chosen.name } : null, set_at: new Date().toISOString() });
  try {
    if (memberId === undefined) await parse(await send(`/people/${personId}`, 'DELETE'));
    else await parse(await send(`/people/${personId}`, 'PUT', { member_id: memberId }));
  } catch (error) {
    put(before);
    throw error;
  }
}

export function jobRead(id: string): Read<ImportJobView> {
  return {
    key: `asana-import-job:${id}`,
    tables: ['import_jobs'],
    ttlMs: 10_000,
    load: async () => parse<ImportJobView>(await fetch(`${BASE}/jobs/${id}/results`, { cache: 'no-store' })),
  };
}

export const resultsCsvHref = (id: string) => `${BASE}/jobs/${id}/results?format=csv`;

function putJob(job: ImportJobView) {
  setReadData(jobRead(job.id), () => job);
  setReadData(importStatusRead, (current) => current
    ? { ...current, last_job: job, open_job: job.status === 'running' || job.status === 'paused' ? job : null }
    : current as unknown as ImportStatus);
}

export async function saveAsanaToken(token: string): Promise<ImportStatus> {
  const status = await parse<ImportStatus>(await send('/token', 'PUT', { token }));
  connectionRevision++;
  setReadData(importStatusRead, () => status);
  return status;
}

export async function removeAsanaToken(): Promise<ImportStatus> {
  const status = await parse<ImportStatus>(await send('/token', 'DELETE'));
  connectionRevision++;
  setReadData(importStatusRead, () => status);
  return status;
}

export async function startAsanaImport(workspaceId: string, projectIds: string[], restoreDeleted = false, mappings: SectionMapping[] = []): Promise<ImportJobView> {
  const job = await parse<ImportJobView>(await send('/jobs', 'POST', { workspace_id: workspaceId, project_ids: projectIds, ...(mappings.length ? { section_mappings: mappings } : {}), ...(restoreDeleted ? { restore_deleted: true } : {}) }));
  putJob(job);
  return job;
}

export async function importAction(id: string, action: 'pause' | 'resume' | 'cancel', options: { nudge?: boolean } = {}): Promise<ImportJobView> {
  const job = await parse<ImportJobView>(await send(`/jobs/${id}/${action}${options.nudge ? '?nudge=1' : ''}`, 'POST', {}));
  putJob(job);
  return job;
}
