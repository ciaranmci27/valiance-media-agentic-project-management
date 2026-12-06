import type { EndpointDoc } from '../docs-data';

const SCOPE = ['data.import (Owners by default)'];
const idParam = { name: 'id', type: 'uuid', required: true, description: 'The import' };
const NEVER = 'One way, Asana to here, and the app always wins. Running it again adds what is missing and brings tasks and comments already here up to date: a task\'s title, status, due date and assignee, and a comment\'s author (once their email matches a member, without the "From Asana" line) and text, each only while it still holds what the import wrote; a field someone changed here is never overwritten. Projects, files and dependencies already here are left as they are, no row is removed, and anything imported and then deleted here stays deleted unless restore_deleted is true.';
const MAPPING = 'Projects keep their name, notes, color, dates and archived or completed state (time tracking off; the person who started it and every matched assignee become members). Asana sections have no match here: a task\'s section becomes one of its tags, and a section named like Backlog, In progress or Review sets its status; completed is Done. Asana tags are tags; a Priority custom field sets the priority; other custom fields, the start date and the link back to Asana are lines under the description. Subtasks are subtasks, one level deep. Comments keep their time and author when the author\'s email matches a member; otherwise they are written as the person who started the import, starting "From Asana: <name>". Files Asana holds are copied into task files; others are links. Dependencies are blockers.';
const JOB = 'Answers the import: { id, status (running, paused, cancelled, finished, failed), workspace, projects, progress { projects_done, projects_total, project_name, tasks_seen }, restore_deleted, counts { added, updated, present, deleted, skipped } per type (project, task, subtask, comment, file, link, dependency; skipped: a dependency whose other task was not imported), failure_count, failures (the first 20), unmatched [{ id, name, email, items }], message, working, wait_until, started_by, started_at, finished_at }.';

/** Import from Asana (Settings > Data). */
export const IMPORT_ENDPOINTS: EndpointDoc[] = [
  {
    method: 'GET', path: '/api/v1/imports/asana', group: 'Import', scopes: SCOPE,
    description: 'Import from Asana: token { saved, saved_at, unreadable } (never the token), app_key (set, missing, invalid: the token is saved encrypted with it), open_job (the run in progress, or null) and last_job, each as GET .../jobs/:id answers. MCP: get_asana_import.',
  },
  {
    method: 'PUT', path: '/api/v1/imports/asana/token', group: 'Import', scopes: [...SCOPE, 'a person, never an agent (403 people_only)'],
    description: 'Saves (or replaces) the Asana personal access token an import reads with, after Asana accepts it (422 token_rejected), encrypted with the app key (409 app_key_missing without it). Never answered back or logged; the audit row names the change only. Answers as GET /api/v1/imports/asana.',
    body: [{ name: 'token', type: 'string', required: true, description: 'An Asana personal access token (Asana: My settings > Apps > Developer apps)' }],
    restOnly: 'It carries a secret, the Asana token, which never passes through an MCP tool call or an AI model (tools.ts: what handles a credential stays off MCP).',
  },
  {
    method: 'DELETE', path: '/api/v1/imports/asana/token', group: 'Import', scopes: [...SCOPE, 'a person, never an agent (403 people_only)'],
    description: 'Removes the saved Asana token. A run in progress pauses until a token is saved again. Answers as GET /api/v1/imports/asana.',
    restOnly: 'Saving and removing the Asana token is a person\'s own call on a secret, kept off MCP with PUT (tools.ts: what handles a credential stays off MCP).',
  },
  {
    method: 'GET', path: '/api/v1/imports/asana/sources', group: 'Import', scopes: SCOPE,
    description: 'What the saved token sees, changing nothing: me, workspaces, workspace (workspace_id, else the first), projects [{ id, name, archived, task_count (null when Asana did not say), imported: no, yes or deleted }] and people [{ id, name, email, member: { id, name } | null }] matched by email (nobody is invited or made). 409 token_missing without a saved token. MCP: preview_asana_import.',
    queryParams: [{ name: 'workspace_id', type: 'string', description: 'The Asana workspace (digits); default the first' }],
  },
  {
    method: 'POST', path: '/api/v1/imports/asana/jobs', group: 'Import', scopes: SCOPE,
    description: `Starts importing the chosen projects with the saved token, in the background in short steps that pick up where they stopped (within a page too); Asana's rate limit is waited out. ${NEVER} ${MAPPING} Imported rows send no per-item notices, webhooks or activity lines; the person who started it gets one summary notice. One import at a time (409 import_open). ${JOB} MCP: start_asana_import.`,
    body: [
      { name: 'workspace_id', type: 'string', required: true, description: 'The Asana workspace' },
      { name: 'project_ids', type: 'string[]', required: true, description: 'Asana project ids in it, 1 to 500' },
      { name: 'restore_deleted', type: 'boolean', required: false, description: 'Default false. True: what was imported before and then deleted here is imported again, in these projects only (the deleted record stays in Trash)' },
    ],
  },
  {
    method: 'GET', path: '/api/v1/imports/asana/jobs/:id', group: 'Import', scopes: SCOPE,
    description: `One import. ${JOB} MCP: get_asana_import_job.`,
    params: [idParam],
  },
  {
    method: 'POST', path: '/api/v1/imports/asana/jobs/:id/pause', group: 'Import', scopes: SCOPE,
    description: 'Pauses after the step it is on; nothing is lost (409 once finished or cancelled). Answers the import. MCP: pause_asana_import.',
    params: [idParam],
  },
  {
    method: 'POST', path: '/api/v1/imports/asana/jobs/:id/resume', group: 'Import', scopes: SCOPE,
    description: 'Resumes a paused import where it stopped (409 token_missing without a token); a running one no worker has is moved on. Answers the import. MCP: resume_asana_import.',
    params: [idParam],
  },
  {
    method: 'POST', path: '/api/v1/imports/asana/jobs/:id/cancel', group: 'Import', scopes: SCOPE,
    description: 'Cancels the import. What it already added stays; a new import adds the rest. Answers the import. MCP: cancel_asana_import.',
    params: [idParam],
  },
  {
    method: 'GET', path: '/api/v1/imports/asana/jobs/:id/results', group: 'Import', scopes: SCOPE,
    description: 'The results: as GET .../jobs/:id with every failure (up to 500) and its reason. ?format=csv answers them as a CSV file (added and updated per type, skipped because already here or deleted here, unmatched people, failures). MCP: get_asana_import_results.',
    params: [idParam],
    queryParams: [{ name: 'format', type: 'csv', description: 'Answer a CSV file instead of JSON' }],
  },
];
