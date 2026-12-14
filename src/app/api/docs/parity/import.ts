import type { EndpointDoc } from '../docs-data';

const SCOPE = ['data.import (Owners by default)'];
const idParam = { name: 'id', type: 'uuid', required: true, description: 'The import' };
const NEVER = 'One way, Asana to here, and the app always wins. Running it again adds what is missing and brings what is already here up to date: a task\'s title, description, status, start and due dates, milestone flag, assignee and section, a comment\'s author (once they match a member, without the "From Asana" line) and text, and a section\'s name, order and status, each only while it still holds what the import wrote; a field someone changed here is never overwritten. A project gains its Asana members who match; projects, files and dependencies are otherwise left as they are, no row is removed, and anything imported and then deleted here stays deleted unless restore_deleted is true. A task already here stays in its project.';
const MAPPING = 'Projects keep their name, notes, color, dates and archived or completed state (time tracking off; the person who started it, its Asana members who match and every matched assignee become members). New projects keep all named headings in Asana order. Repeats keep the original section policy, previous status choices and existing priorities. Older imports can keep inferred completion under Done headings. Only explicitly completed tasks become done. Selected headings also set open statuses or priorities for new tasks. Priority fields take precedence. A task in several chosen projects is made once, in the first of its projects chosen; a task whose Asana parent is imported is always a subtask. New tasks keep their start and due dates and milestone flag. Asana tags are tags; a Priority, Priority level or Criticality custom field sets the priority. Descriptions and comments keep their formatting as text: links as [text](url), lists, headings, @mentions by name, inline images as [image: name]. Under the description: the link back to Asana, its other projects, start date, due time, milestone or approval, custom type and every other custom field. Subtasks are subtasks, one level deep. People match by the pick made for them (a member, or Nobody), else by email; comments keep their time and a matched author, otherwise they are written as the person who started the import, starting "From Asana: <name>". Files Asana holds are copied into task files; others are links. Dependencies are blockers. Followers, likes, history, status updates, portfolios, goals, forms and rules are not imported.';
const JOB = 'Answers the import: { id, status (running, paused, cancelled, finished, failed), workspace, projects, progress { projects_done, projects_total, project_name, tasks_seen }, restore_deleted, counts { added, updated, present, deleted, skipped } per type (project, initiative (a section), task, subtask, comment, file, link, dependency; skipped: a dependency whose other task was not imported), failure_count, failures (the first 20), unmatched [{ id, name, email, items }], message, working, wait_until, started_by, started_at, finished_at }.';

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
    description: 'What the saved token sees, changing nothing: me, workspaces, workspace (workspace_id, else the first), projects [{ id, name, archived, task_count (null when Asana did not say), imported: no, yes or deleted }] and people [{ id, name, email, member: { id, name } | null, matched_by: pick, email or null }] matched by the pick made for them (a member, or Nobody), else by email (nobody is invited or made). 409 token_missing without a saved token. MCP: preview_asana_import.',
    queryParams: [{ name: 'workspace_id', type: 'string', description: 'The Asana workspace (digits); default the first' }],
  },
  {
    method: 'GET', path: '/api/v1/imports/asana/people', group: 'Import', scopes: SCOPE,
    description: 'Who is who for the chosen projects, before an import, changing nothing: people [{ id, name, email, tasks (top-level tasks assigned in those projects), projects (those projects they are a member of), last_import_items (their tasks and comments the newest import of this workspace met unmatched), email_match: { id, name } | null, pick: { member: { id, name } | null (Nobody), set_at } | null }]: everyone with work there whom no teammate\'s email matches, then everyone picked before, most work first. Also matched (how many with work matched by email), complete (false when Asana\'s time ran out: counts are at least these) and members (who can be picked: active people, never agents). 409 token_missing without a saved token. Includes sections found in the task lists with project_id, section_id, name, suggestion, kind, tasks, conflict_count and up to three example conflicts. Details lists counts of fields stored in descriptions. MCP: list_asana_import_people.',
    queryParams: [
      { name: 'workspace_id', type: 'string', description: 'Required: the Asana workspace (digits)' },
      { name: 'project_ids', type: 'string', description: 'Required: Asana project ids, comma separated, 1 to 500' },
    ],
  },
  {
    method: 'PUT', path: '/api/v1/imports/asana/people/:id', group: 'Import', scopes: SCOPE,
    description: 'Picks who an Asana person (:id, their Asana user id) is here: a teammate, or Nobody (member_id null: their tasks come in unassigned and their comments say who wrote them). Their name and email are read from Asana (404 asana_not_found). A pick wins over email matching and every later import uses it, changing an assignee or comment author only where the import\'s own value still stands. Nobody is invited or made. 422 unknown_member for anyone not an active person. Answers { id, name, email, member: { id, name } | null, set_at }. MCP: set_asana_import_person.',
    params: [{ name: 'id', type: 'string', required: true, description: 'The Asana user id (digits)' }],
    body: [{ name: 'member_id', type: 'uuid | null', required: true, description: 'The teammate, or null for Nobody' }],
  },
  {
    method: 'DELETE', path: '/api/v1/imports/asana/people/:id', group: 'Import', scopes: SCOPE,
    description: 'Drops an Asana person\'s pick: back to email matching only. Answers { id, cleared } (false when there was none). MCP: clear_asana_import_person.',
    params: [{ name: 'id', type: 'string', required: true, description: 'The Asana user id (digits)' }],
  },
  {
    method: 'POST', path: '/api/v1/imports/asana/jobs', group: 'Import', scopes: SCOPE,
    description: `Starts importing the chosen projects with the saved token, in the background in short steps that pick up where they stopped (within a page too); Asana's rate limit is waited out. ${NEVER} ${MAPPING} Imported rows send no per-item notices, webhooks or activity lines; the person who started it gets one summary notice. One import at a time (409 import_open). ${JOB} MCP: start_asana_import.`,
    body: [
      { name: 'workspace_id', type: 'string', required: true, description: 'The Asana workspace' },
      { name: 'project_ids', type: 'string[]', required: true, description: 'Asana project ids in it, 1 to 500' },
      { name: 'section_mappings', type: 'object[]', required: false, description: 'Up to 500 { project_id, section_id, name } entries from the people preview. Only unchanged headings with a suggestion set task fields for this run.' },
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
