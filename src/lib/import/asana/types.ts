/**
 * Import from Asana: what the server answers and the screens show. Pure
 * types and words, shared by the routes, the MCP tools and the browser.
 */

export const IMPORT_COUNT_TYPES = ['project', 'initiative', 'task', 'subtask', 'comment', 'file', 'link', 'dependency'] as const;
export type ImportCountType = typeof IMPORT_COUNT_TYPES[number];

export const IMPORT_TYPE_LABELS: Record<ImportCountType, { one: string; many: string }> = {
  project: { one: 'project', many: 'projects' },
  initiative: { one: 'initiative', many: 'initiatives' },
  task: { one: 'task', many: 'tasks' },
  subtask: { one: 'subtask', many: 'subtasks' },
  comment: { one: 'comment', many: 'comments' },
  file: { one: 'file', many: 'files' },
  link: { one: 'file link', many: 'file links' },
  dependency: { one: 'dependency', many: 'dependencies' },
};

export type ImportJobStatus = 'running' | 'paused' | 'cancelled' | 'finished' | 'failed';

/**
 * added; updated (already here, brought up to date from Asana); left as it
 * is because already here and current (present) or deleted here (deleted);
 * skipped (a dependency whose other task was not imported).
 */
export type ImportCounts = Record<'added' | 'updated' | 'present' | 'deleted' | 'skipped', Partial<Record<ImportCountType, number>>>;

export interface ImportFailure {
  type: string;
  id: string;
  name: string;
  reason: string;
}

export interface ImportUnmatchedPerson {
  id: string;
  name: string;
  email: string | null;
  /** Tasks and comments of theirs in this run. */
  items: number;
}

export interface ImportJobView {
  id: string;
  status: ImportJobStatus;
  /** Started with "Also bring back items deleted here". */
  restore_deleted: boolean;
  workspace: { id: string; name: string };
  projects: { id: string; name: string }[];
  counts: ImportCounts;
  failure_count: number;
  /** The first few failures (all of them: GET .../results). */
  failures: ImportFailure[];
  unmatched: ImportUnmatchedPerson[];
  progress: { projects_done: number; projects_total: number; project_name: string | null; tasks_seen: number };
  /** What it is waiting on, in plain words. */
  message: string | null;
  /** A worker has it right now. */
  working: boolean;
  /** Asana asked to wait until then. */
  wait_until: string | null;
  started_by: string | null;
  started_at: string;
  finished_at: string | null;
  updated_at: string;
}

export interface ImportStatus {
  token: { saved: boolean; saved_at: string | null; unreadable: boolean };
  app_key: 'set' | 'missing' | 'invalid';
  /** The run in progress (running or paused), or null. */
  open_job: ImportJobView | null;
  /** The newest run, open or not. */
  last_job: ImportJobView | null;
}

export interface AsanaPreviewProject {
  id: string;
  name: string;
  archived: boolean;
  /** Null when Asana did not say (its limit, or a plan without counts). */
  task_count: number | null;
  /** no: never imported; yes: imported and here; deleted: imported, then deleted here (a run leaves it). */
  imported: 'no' | 'yes' | 'deleted';
}

export interface AsanaPreviewPerson {
  id: string;
  name: string;
  email: string | null;
  member: { id: string; name: string } | null;
  /** How they match: a person picked for them in the import screen, their email, or nobody. A pick of Nobody is 'pick' with member null. */
  matched_by: 'pick' | 'email' | null;
}

export interface AsanaPreview {
  me: { name: string; email: string | null };
  workspaces: { id: string; name: string }[];
  workspace: { id: string; name: string } | null;
  projects: AsanaPreviewProject[];
  people: AsanaPreviewPerson[];
}

/** Everything added, in plain words: "2 projects, 40 tasks and 12 comments". Null when nothing was. */
export function addedSentence(counts: ImportCounts | null | undefined, bucket: keyof ImportCounts = 'added'): string | null {
  const parts = IMPORT_COUNT_TYPES
    .map((type) => [type, counts?.[bucket]?.[type] ?? 0] as const)
    .filter(([, n]) => n > 0)
    .map(([type, n]) => `${n.toLocaleString('en-US')} ${n === 1 ? IMPORT_TYPE_LABELS[type].one : IMPORT_TYPE_LABELS[type].many}`);
  if (parts.length === 0) return null;
  if (parts.length === 1) return parts[0];
  return `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
}

export function countTotal(counts: ImportCounts | null | undefined, bucket: keyof ImportCounts): number {
  return Object.values(counts?.[bucket] ?? {}).reduce((sum, n) => sum + (n ?? 0), 0);
}

/** The run is over: nothing more will happen to it. */
export function jobDone(status: ImportJobStatus): boolean {
  return status === 'finished' || status === 'cancelled' || status === 'failed';
}
