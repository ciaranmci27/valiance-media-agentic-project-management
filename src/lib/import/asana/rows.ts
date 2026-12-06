/**
 * How Asana's records become the app's: the one place these rules live (the
 * API docs and the import screen repeat them in short). Pure, so the tests
 * check each rule on its own.
 *
 * - A project keeps its name, notes (as its description), color (the
 *   nearest of the app's), dates and state: archived in Asana is archived
 *   here, completed is completed. Time tracking stays off.
 * - Sections: the app has no sections. A task's section name becomes one of
 *   its tags, so nothing is lost and a board can be filtered by it, and a
 *   section whose name says where work stands sets the status (Backlog;
 *   Doing or In progress; Review or QA). Completed in Asana is Done here,
 *   with when it was completed; everything else is To do.
 * - Asana tags become tags. A custom field named Priority with Low, Medium,
 *   High or Urgent (or Critical) sets the priority; every other custom field
 *   is kept as a line under the description, as are the start date (the app
 *   has no start date on tasks) and the link back to the task in Asana.
 * - Subtasks are the app's subtasks, one level deep: a subtask of a subtask
 *   joins the top task, with its own parent named in its description.
 * - Comments keep when they were written. A person matched by email is their
 *   author; anyone else's comment is written as the person who started the
 *   import and starts with "From Asana: <name>", so nobody is impersonated.
 * - People match by email only; nobody is invited or made.
 *
 * Running it again (one way, Asana to the app; the app always wins):
 * - What is missing is added. What was deleted here stays deleted unless
 *   the run brings deleted items back on purpose.
 * - A task already here takes Asana's title, status (with when it was
 *   done), due date and assignee, each only while the app still holds what
 *   the import last wrote there (pm.import_sources.snapshot). A field
 *   changed here is the app's from then on, unless it later agrees with
 *   Asana again. An assignee is one person: a task with someone else or
 *   several people assigned here keeps them.
 * - A comment already here moves to its author once they match a member
 *   (without the "From Asana" line), and takes Asana's edits, while its
 *   text is still what the import wrote. An author who matched once and
 *   is no longer on the team keeps the comment, in the form it has.
 * - Rows imported before re-runs updated anything have no snapshot: an
 *   empty assignee is filled when Asana's assignee now matches a member; a
 *   "From Asana: <name>" comment whose text is still exactly as imported
 *   (that line plus Asana's text) moves to the member who now matches,
 *   without the line; any other field is taken on only where the app
 *   already holds what the import would write now, and otherwise left
 *   alone.
 */

export interface AsanaUserRef { gid: string; name?: string | null; email?: string | null }

export interface AsanaProject {
  gid: string;
  name?: string | null;
  notes?: string | null;
  color?: string | null;
  archived?: boolean | null;
  completed?: boolean | null;
  start_on?: string | null;
  due_on?: string | null;
  due_date?: string | null;
  created_at?: string | null;
  permalink_url?: string | null;
}

export interface AsanaTask {
  gid: string;
  name?: string | null;
  notes?: string | null;
  resource_subtype?: string | null;
  assignee?: AsanaUserRef | null;
  completed?: boolean | null;
  completed_at?: string | null;
  created_at?: string | null;
  due_on?: string | null;
  due_at?: string | null;
  start_on?: string | null;
  tags?: { gid: string; name?: string | null }[] | null;
  memberships?: { project?: { gid: string } | null; section?: { gid: string; name?: string | null } | null }[] | null;
  custom_fields?: { gid: string; name?: string | null; display_value?: string | null }[] | null;
  dependencies?: { gid: string }[] | null;
  num_subtasks?: number | null;
  parent?: { gid: string; name?: string | null } | null;
  permalink_url?: string | null;
}

export interface AsanaStory {
  gid: string;
  type?: string | null;
  resource_subtype?: string | null;
  text?: string | null;
  created_at?: string | null;
  created_by?: AsanaUserRef | null;
}

export interface AsanaAttachment {
  gid: string;
  name?: string | null;
  host?: string | null;
  download_url?: string | null;
  view_url?: string | null;
  permanent_url?: string | null;
  size?: number | null;
  created_at?: string | null;
}

/** What Asana is asked for on each kind of record. */
export const PROJECT_FIELDS = 'name,notes,color,archived,completed,start_on,due_on,due_date,created_at,permalink_url';
export const TASK_FIELDS = [
  'name', 'notes', 'resource_subtype', 'assignee.name', 'assignee.email', 'completed', 'completed_at', 'created_at',
  'due_on', 'due_at', 'start_on', 'tags.name', 'memberships.project', 'memberships.section.name',
  'custom_fields.name', 'custom_fields.display_value', 'dependencies', 'num_subtasks', 'parent.name', 'permalink_url',
].join(',');
export const STORY_FIELDS = 'type,resource_subtype,text,created_at,created_by.name,created_by.email';
export const ATTACHMENT_FIELDS = 'name,host,download_url,view_url,permanent_url,size,created_at';

/** People matched by email: Asana user gid to member, with their name and email. */
export interface PersonMatch { id: string; name: string; email: string | null; member_id: string | null }

const ASANA_COLORS: Record<string, string> = {
  red: '#E8384F', orange: '#FD612C', 'yellow-orange': '#FD9A00', yellow: '#EEC300', 'yellow-green': '#A4CF30',
  green: '#62D26F', 'blue-green': '#37C5AB', aqua: '#20AAEA', blue: '#4186E0', indigo: '#7A6FF0', purple: '#AA62E3',
  magenta: '#E362E3', 'hot-pink': '#EA4E9D', pink: '#FC91AD', 'cool-gray': '#8DA3A6',
  'dark-pink': '#EA4E9D', 'dark-green': '#62D26F', 'dark-blue': '#4186E0', 'dark-red': '#E8384F', 'dark-teal': '#37C5AB',
  'dark-brown': '#8D6E63', 'dark-orange': '#FD612C', 'dark-purple': '#AA62E3', 'dark-warm-gray': '#8DA3A6',
  'light-pink': '#FC91AD', 'light-green': '#A4CF30', 'light-blue': '#20AAEA', 'light-red': '#F06A6A', 'light-teal': '#37C5AB',
  'light-brown': '#D7A97B', 'light-orange': '#FD9A00', 'light-purple': '#7A6FF0', 'light-warm-gray': '#B8C2C4', 'light-yellow': '#EEC300',
};

/** Asana's named color as a hex the app stores; the app's default when it has none. */
export function projectColor(color: string | null | undefined): string {
  return (color && ASANA_COLORS[color]) || '#6366F1';
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const day = (value: string | null | undefined): string | null => {
  if (!value) return null;
  const head = value.slice(0, 10);
  return DATE.test(head) ? head : null;
};

/** A real timestamp or null (Asana sends ISO 8601). */
const stamp = (value: string | null | undefined): string | null => (value && Number.isFinite(Date.parse(value)) ? value : null);

export function projectRow(project: AsanaProject) {
  const lines = [project.notes?.trim() || '', project.permalink_url ? `Imported from Asana: ${project.permalink_url}` : 'Imported from Asana']
    .filter(Boolean);
  return {
    external_id: project.gid,
    label: project.name ?? '',
    name: (project.name ?? '').trim() || 'Untitled project',
    description: lines.join('\n\n'),
    color: projectColor(project.color),
    status: project.archived ? 'archived' : project.completed ? 'completed' : 'active',
    start_date: day(project.start_on),
    due_date: day(project.due_on ?? project.due_date),
    created_at: stamp(project.created_at),
  };
}

const NO_SECTION = /^(untitled section|\(no section\)|no section)$/i;

/** The section a task sits in within this project, if it has a real name. */
export function sectionName(task: AsanaTask, projectGid: string | null): string | null {
  const memberships = task.memberships ?? [];
  const here = memberships.find((m) => m.project?.gid === projectGid) ?? (projectGid ? null : memberships[0]);
  const name = here?.section?.name?.trim();
  return name && !NO_SECTION.test(name) ? name : null;
}

/** Status from Asana: completed is done; otherwise a section that names where work stands; else to do. */
export function taskStatus(task: AsanaTask, section: string | null): 'backlog' | 'todo' | 'in_progress' | 'in_review' | 'done' {
  if (task.completed) return 'done';
  const name = (section ?? '').toLowerCase().replace(/[^a-z ]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!name) return 'todo';
  if (/^(backlog|icebox|someday|later|ideas)$/.test(name)) return 'backlog';
  if (/^(in progress|doing|in development|working on it|wip|started|active)$/.test(name)) return 'in_progress';
  if (/^(review|in review|qa|testing|ready for review|needs review|approval)$/.test(name)) return 'in_review';
  return 'todo';
}

/** Priority from a custom field named Priority; medium otherwise. */
export function taskPriority(task: AsanaTask): 'low' | 'medium' | 'high' | 'urgent' {
  const field = (task.custom_fields ?? []).find((f) => (f.name ?? '').trim().toLowerCase() === 'priority');
  const value = (field?.display_value ?? '').trim().toLowerCase();
  if (/^(urgent|critical|highest|p0)$/.test(value)) return 'urgent';
  if (/^(high|p1)$/.test(value)) return 'high';
  if (/^(low|lowest|p3|p4)$/.test(value)) return 'low';
  return 'medium';
}

/** The task's notes, then a short block of what the app has no field for. */
export function taskDescription(task: AsanaTask, options: { parentName?: string | null } = {}): string {
  const extra: string[] = [];
  if (task.permalink_url) extra.push(`Imported from Asana: ${task.permalink_url}`);
  else extra.push('Imported from Asana');
  if (options.parentName) extra.push(`Subtask of: ${options.parentName}`);
  const start = day(task.start_on);
  if (start) extra.push(`Start date: ${start}`);
  if (task.due_at && Number.isFinite(Date.parse(task.due_at))) extra.push(`Due at: ${task.due_at}`);
  if (task.resource_subtype === 'milestone') extra.push('Asana milestone');
  if (task.resource_subtype === 'approval') extra.push('Asana approval');
  for (const field of task.custom_fields ?? []) {
    const name = (field.name ?? '').trim();
    const value = (field.display_value ?? '').trim();
    if (!name || !value || name.toLowerCase() === 'priority') continue;
    extra.push(`${name}: ${value}`);
  }
  return [task.notes?.trim() || '', extra.join('\n')].filter(Boolean).join('\n\n');
}

export function taskTags(task: AsanaTask, section: string | null): string[] {
  const tags = [...(task.tags ?? []).map((tag) => (tag.name ?? '').trim()), section ?? ''].filter(Boolean);
  return [...new Set(tags)].slice(0, 20);
}

export function matchPerson(people: Map<string, PersonMatch>, ref: AsanaUserRef | null | undefined): PersonMatch | null {
  if (!ref?.gid) return null;
  return people.get(ref.gid) ?? { id: ref.gid, name: ref.name?.trim() || 'Someone', email: ref.email?.toLowerCase() ?? null, member_id: null };
}

export function taskRow(task: AsanaTask, context: {
  projectGid: string;
  /** The top-level task it joins (a subtask of a subtask joins the top one). */
  parentGid: string | null;
  /** Its own parent's name when that is not the top task. */
  parentName?: string | null;
  people: Map<string, PersonMatch>;
}) {
  const section = context.parentGid ? null : sectionName(task, context.projectGid);
  const status = taskStatus(task, section);
  const assignee = matchPerson(context.people, task.assignee);
  return {
    external_id: task.gid,
    label: task.name ?? '',
    count_as: context.parentGid ? 'subtask' : 'task',
    project_external_id: context.projectGid,
    parent_external_id: context.parentGid,
    title: (task.name ?? '').trim() || 'Untitled task',
    description: taskDescription(task, { parentName: context.parentName }),
    status,
    priority: taskPriority(task),
    due_date: day(task.due_on ?? task.due_at),
    tags: taskTags(task, section),
    created_at: stamp(task.created_at),
    completed_at: status === 'done' ? stamp(task.completed_at) : null,
    assignee_id: assignee?.member_id ?? null,
    /** Asana's assignee, kept so a later run can tell a reassignment from a person who left the team. */
    asana_assignee: personRef(task.assignee),
  };
}

/** Only real comments: Asana's stories also log every change, which the app does not copy. */
export function isComment(story: AsanaStory): boolean {
  return story.resource_subtype === 'comment_added' || (story.type === 'comment' && !story.resource_subtype);
}

/** An Asana person as the snapshot keeps them. */
function personRef(ref: AsanaUserRef | null | undefined): { gid: string; email: string | null; name: string | null } | null {
  if (!ref?.gid) return null;
  return { gid: ref.gid, email: ref.email?.trim().toLowerCase() || null, name: ref.name?.trim() || null };
}

export function commentRow(story: AsanaStory, taskGid: string, people: Map<string, PersonMatch>) {
  const author = matchPerson(people, story.created_by);
  const text = (story.text ?? '').trim();
  const unmatched = `From Asana: ${author?.name ?? 'Someone'}\n\n${text}`;
  return {
    external_id: story.gid,
    label: text.slice(0, 80),
    task_external_id: taskGid,
    user_id: author?.member_id ?? null,
    text: author?.member_id ? text : unmatched,
    /** The text as written for an author nobody here matched: how a comment imported that way is recognized. */
    unmatched_text: unmatched,
    /** Asana's text alone: kept for a comment whose author matched once and no longer does. */
    plain_text: text,
    author: personRef(story.created_by),
    created_at: stamp(story.created_at),
  };
}

export function dependencyRow(taskGid: string, blockerGid: string) {
  return {
    external_id: `dep:${taskGid}:${blockerGid}`,
    label: '',
    task_external_id: taskGid,
    blocker_external_id: blockerGid,
  };
}

/** Whether Asana itself holds the file (so it can be copied); anything else is a link to where it lives. */
export function downloadable(attachment: AsanaAttachment): boolean {
  return attachment.host === 'asana' && !!attachment.download_url;
}
