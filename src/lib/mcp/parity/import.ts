import { z } from 'zod';
import { routeTool, type PmTool } from '../core';
import { id } from './shared';

const asanaId = (what: string) => z.string().trim().regex(/^\d{1,40}$/, `${what} is an Asana id (digits)`);
const NEVER = 'One way, and the app always wins: it adds what is missing and updates tasks (title, status, due date, assignee) and comments (author once matched, text) already here, each field only while it still holds what the import wrote, never one changed here. Nothing is removed, and anything imported and then deleted here stays deleted.';

/**
 * Import from Asana (Settings > Data): the same routes and permission
 * (data.import) as the screen. Saving or removing the Asana token stays REST
 * only and people only: a token is a secret that never passes through an
 * AI model.
 */
export const IMPORT_TOOLS: PmTool[] = [
  routeTool({
    name: 'get_asana_import',
    lead: 'See whether Asana is connected and how the import is doing.',
    detail: 'Answers token { saved, saved_at, unreadable } (never the token), app_key, open_job (the run in progress, or null) and last_job. A person saves the token in Settings > Data (or PUT /api/v1/imports/asana/token with their own key).',
    input: z.object({}).strict(),
    permission: 'data.import',
    method: 'GET',
    path: '/api/v1/imports/asana',
    request: () => ({}),
  }),
  routeTool({
    name: 'preview_asana_import',
    lead: 'List the Asana projects and people the saved token sees.',
    detail: 'workspace_id picks the Asana workspace (default the first). Answers workspaces, projects [{ id, name, archived, task_count, imported: no|yes|deleted }] and people [{ id, name, email, member }] (matched by email; nobody is invited). Changes nothing. 409 token_missing without a saved token.',
    input: z.object({ workspace_id: asanaId('workspace_id').optional() }).strict(),
    permission: 'data.import',
    method: 'GET',
    path: '/api/v1/imports/asana/sources',
    request: ({ workspace_id }) => ({ query: workspace_id ? { workspace_id } : {} }),
  }),
  routeTool({
    name: 'start_asana_import',
    lead: 'Import chosen Asana projects into the app.',
    detail: `project_ids from preview_asana_import, in workspace_id. Runs in the background: follow it with get_asana_import_job. ${NEVER} restore_deleted true (default false) imports again, in the chosen projects only, what was imported before and deleted here since; what was deleted stays in Trash. One import at a time (409 import_open).`,
    input: z.object({ workspace_id: asanaId('workspace_id'), project_ids: z.array(asanaId('project_id')).min(1).max(500), restore_deleted: z.boolean().optional() }).strict(),
    permission: 'data.import',
    method: 'POST',
    path: '/api/v1/imports/asana/jobs',
    request: (body) => ({ body }),
  }),
  routeTool({
    name: 'get_asana_import_job',
    lead: "Follow an Asana import's progress.",
    detail: 'status running, paused, cancelled, finished or failed; progress { projects_done, projects_total, project_name, tasks_seen }; counts { added, updated, present, deleted } per type; failure_count and the first failures; unmatched people; message (what it waits on).',
    input: z.object({ job_id: id('job_id') }).strict(),
    permission: 'data.import',
    method: 'GET',
    path: '/api/v1/imports/asana/jobs/{id}',
    request: ({ job_id }) => ({ params: { id: job_id } }),
  }),
  routeTool({
    name: 'pause_asana_import',
    lead: 'Pause an Asana import.',
    detail: 'It stops after the step it is on; nothing is lost. Answers the import.',
    input: z.object({ job_id: id('job_id') }).strict(),
    permission: 'data.import',
    method: 'POST',
    path: '/api/v1/imports/asana/jobs/{id}/pause',
    idempotent: true,
    request: ({ job_id }) => ({ params: { id: job_id } }),
  }),
  routeTool({
    name: 'resume_asana_import',
    lead: 'Resume a paused Asana import.',
    detail: 'It picks up where it stopped. Answers the import.',
    input: z.object({ job_id: id('job_id') }).strict(),
    permission: 'data.import',
    method: 'POST',
    path: '/api/v1/imports/asana/jobs/{id}/resume',
    idempotent: true,
    request: ({ job_id }) => ({ params: { id: job_id } }),
  }),
  routeTool({
    name: 'cancel_asana_import',
    lead: 'Cancel an Asana import.',
    detail: 'What it already added stays; a new import adds the rest. Answers the import.',
    input: z.object({ job_id: id('job_id') }).strict(),
    permission: 'data.import',
    method: 'POST',
    path: '/api/v1/imports/asana/jobs/{id}/cancel',
    destructive: true,
    idempotent: true,
    request: ({ job_id }) => ({ params: { id: job_id } }),
  }),
  routeTool({
    name: 'get_asana_import_results',
    lead: "Read an Asana import's full results.",
    detail: 'As get_asana_import_job, with every failure (up to 500) and its reason. As a CSV file: GET /api/v1/imports/asana/jobs/{id}/results?format=csv.',
    input: z.object({ job_id: id('job_id') }).strict(),
    permission: 'data.import',
    method: 'GET',
    path: '/api/v1/imports/asana/jobs/{id}/results',
    request: ({ job_id }) => ({ params: { id: job_id } }),
  }),
];
