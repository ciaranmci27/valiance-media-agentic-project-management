'use client';

import { setReadData, type Read } from '@/lib/query-cache';
import type { AsanaPreview, ImportJobView, ImportStatus } from '@/lib/import/asana/types';

/**
 * Import from Asana in the browser: one read per thing, through the shared
 * read cache. The run's row is published to live sync (import_jobs), so the
 * status and the run on screen refresh as the server moves it on; nothing
 * here polls.
 */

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
    key: `asana-import-preview:${workspaceId ?? 'first'}`,
    tables: [],
    ttlMs: 5 * 60_000,
    load: async () => parse<AsanaPreview>(await fetch(`${BASE}/sources${workspaceId ? `?workspace_id=${encodeURIComponent(workspaceId)}` : ''}`, { cache: 'no-store' })),
  };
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
  setReadData(importStatusRead, () => status);
  return status;
}

export async function removeAsanaToken(): Promise<ImportStatus> {
  const status = await parse<ImportStatus>(await send('/token', 'DELETE'));
  setReadData(importStatusRead, () => status);
  return status;
}

export async function startAsanaImport(workspaceId: string, projectIds: string[], restoreDeleted = false): Promise<ImportJobView> {
  const job = await parse<ImportJobView>(await send('/jobs', 'POST', { workspace_id: workspaceId, project_ids: projectIds, ...(restoreDeleted ? { restore_deleted: true } : {}) }));
  putJob(job);
  return job;
}

export async function importAction(id: string, action: 'pause' | 'resume' | 'cancel', options: { nudge?: boolean } = {}): Promise<ImportJobView> {
  const job = await parse<ImportJobView>(await send(`/jobs/${id}/${action}${options.nudge ? '?nudge=1' : ''}`, 'POST', {}));
  putJob(job);
  return job;
}
