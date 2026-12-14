/**
 * How Asana's records become the app's: the one place these rules live (the
 * API docs and the import screen repeat them in short). Pure, so the tests
 * check each rule on its own.
 *
 * - A project keeps its name, notes (as its description, formatting kept),
 *   color (the nearest of the app's), dates and state: archived in Asana is
 *   archived here, completed is completed. Time tracking stays off. Its
 *   Asana members who match a member here join it (nobody is removed).
 * - New projects keep every named section. Older projects still skip
 *   headings they used as workflow labels. For this run,
 *   an exact heading can supply an open status or a new task priority. Only
 *   explicit completion in Asana can mark a task done.
 * - A task in several chosen Asana projects is made once, in its home
 *   project: the first of its Asana projects among those chosen, whatever
 *   order they run in. A task already here stays where it is. A task whose
 *   Asana parent is imported is always a subtask, never a top-level copy.
 * - Asana tags become tags. A custom field named Priority, Priority level or
 *   Criticality sets the priority. The description keeps Asana's formatting
 *   as plain text (links as [text](url), lists, headings, @mentions), then
 *   a block of source details: the link back to Asana, the
 *   other projects it is in, start date, due time, milestone or approval,
 *   custom type, and every other custom field.
 * - Subtasks are the app's subtasks, one level deep: a subtask of a subtask
 *   joins the top task, with its own parent named in its description.
 * - Comments keep when they were written, and their formatting. A person
 *   matched (a pick in the import screen, else email) is their author;
 *   anyone else's comment is written as the person who started the import
 *   and starts with "From Asana: <name>", so nobody is impersonated.
 * - Nobody is invited or made.
 *
 * Running it again (one way, Asana to the app; the app always wins):
 * - What is missing is added. What was deleted here stays deleted unless
 *   the run brings deleted items back on purpose.
 * - A task already here takes Asana's title, description, status (with
 *   when it was done), start and due dates, milestone flag, assignee and
 *   section, each only while
 *   the app still holds what the import last wrote there
 *   (pm.import_sources.snapshot). A field changed here is the app's from
 *   then on, unless it later agrees with Asana again. An assignee is one
 *   person: a task with someone else or several people assigned here keeps
 *   them. A section's name, order and status follow Asana the same way.
 * - A comment already here moves to its author once they match a member
 *   (without the "From Asana" line), and takes Asana's edits, while its
 *   text is still what the import wrote. An author who matched once and
 *   is no longer on the team keeps the comment, in the form it has.
 * - Rows imported before re-runs updated anything have no snapshot: an
 *   empty assignee or section is filled when Asana now has one; a
 *   "From Asana: <name>" comment whose text is still exactly as imported
 *   (that line plus Asana's text) moves to the member who now matches,
 *   without the line; any other field is taken on only where the app
 *   already holds what the import would write now, and otherwise left
 *   alone (old section tags and old-style descriptions stay).
 */

import type { SectionMapping } from './section-mappings';
import { formatInZone } from '@/lib/time-format';

export interface AsanaUserRef { gid: string; name?: string | null; email?: string | null }

export interface AsanaProject {
  gid: string;
  name?: string | null;
  notes?: string | null;
  html_notes?: string | null;
  color?: string | null;
  archived?: boolean | null;
  completed?: boolean | null;
  start_on?: string | null;
  due_on?: string | null;
  due_date?: string | null;
  created_at?: string | null;
  permalink_url?: string | null;
}

export interface AsanaSection { gid: string; name?: string | null }

export interface AsanaTask {
  gid: string;
  name?: string | null;
  notes?: string | null;
  html_notes?: string | null;
  resource_subtype?: string | null;
  approval_status?: string | null;
  assignee?: AsanaUserRef | null;
  completed?: boolean | null;
  completed_at?: string | null;
  created_at?: string | null;
  due_on?: string | null;
  due_at?: string | null;
  start_on?: string | null;
  tags?: { gid: string; name?: string | null }[] | null;
  memberships?: { project?: { gid: string; name?: string | null } | null; section?: { gid: string; name?: string | null } | null }[] | null;
  custom_fields?: { gid: string; name?: string | null; display_value?: string | null; date_value?: { date?: string | null; date_time?: string | null } | null }[] | null;
  custom_type?: { gid?: string; name?: string | null } | null;
  custom_type_status_option?: { gid?: string; name?: string | null } | null;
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
  html_text?: string | null;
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
export const PROJECT_FIELDS = 'name,notes,html_notes,color,archived,completed,start_on,due_on,due_date,created_at,permalink_url';
export const TASK_FIELDS = [
  'name', 'notes', 'html_notes', 'resource_subtype', 'approval_status', 'assignee.name', 'assignee.email', 'completed', 'completed_at', 'created_at',
  'due_on', 'due_at', 'start_on', 'tags.name', 'memberships.project.name', 'memberships.section.name',
  'custom_fields.name', 'custom_fields.display_value', 'custom_fields.date_value', 'custom_type.name', 'custom_type_status_option.name',
  'dependencies', 'num_subtasks', 'parent.name', 'permalink_url',
].join(',');
export const STORY_FIELDS = 'type,resource_subtype,text,html_text,created_at,created_by.name,created_by.email';
export const ATTACHMENT_FIELDS = 'name,host,download_url,view_url,permanent_url,size,created_at';
export const SECTION_FIELDS = 'name';
export const PROJECT_MEMBER_FIELDS = 'user.name,user.email';

/**
 * An Asana person and who they are here: a member picked for them in the
 * import screen, else the member with their email. nobody: picked as
 * "Nobody" (no member, and no email match either).
 */
export interface PersonMatch { id: string; name: string; email: string | null; member_id: string | null; member_name?: string | null; nobody?: boolean }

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

// ── Rich text ────────────────────────────────────────────────────────────

/**
 * A link as the app's text writes it: [text](url), the bare url when the
 * text is the url, or "text: url" when brackets would break it (a ] in the
 * text, a bracket or space in the url).
 */
export function linkText(text: string, url: string): string {
  const label = text.replace(/\s+/g, ' ').trim();
  if (!label || label === url) return url;
  if (label.includes(']') || /[\s()[\]]/.test(url)) return `${label}: ${url}`;
  return `[${label}](${url})`;
}

interface HtmlNode { tag: string; attrs: Record<string, string>; children: (HtmlNode | string)[] }

const VOID_TAGS = new Set(['br', 'hr', 'img', 'input', 'meta', 'link', 'wbr', 'col', 'area', 'base', 'embed', 'source', 'track', 'param']);
const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, name: string) => {
    if (name[0] === '#') {
      const code = name[1] === 'x' || name[1] === 'X' ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    return ENTITIES[name.toLowerCase()] ?? whole;
  });
}

const TAG = /<(\/?)([a-zA-Z][a-zA-Z0-9-]*)((?:\s+[^\s"'=<>/]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'<>=`]+))?)*)\s*(\/?)>/y;
const ATTR = /([^\s"'=<>/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'<>=`]+)))?/g;

/** Asana's rich text as a tree; null when it does not parse (a broken tag, a closing tag with no opening one). */
function parseHtml(html: string): HtmlNode | null {
  const root: HtmlNode = { tag: '#root', attrs: {}, children: [] };
  const stack: HtmlNode[] = [root];
  let at = 0;
  while (at < html.length) {
    const lt = html.indexOf('<', at);
    if (lt < 0) {
      stack[stack.length - 1].children.push(decodeEntities(html.slice(at)));
      break;
    }
    if (lt > at) stack[stack.length - 1].children.push(decodeEntities(html.slice(at, lt)));
    if (html.startsWith('<!--', lt)) {
      const end = html.indexOf('-->', lt + 4);
      if (end < 0) return null;
      at = end + 3;
      continue;
    }
    if (html.startsWith('<!', lt) || html.startsWith('<?', lt)) {
      const end = html.indexOf('>', lt);
      if (end < 0) return null;
      at = end + 1;
      continue;
    }
    TAG.lastIndex = lt;
    const match = TAG.exec(html);
    if (!match) return null;
    at = TAG.lastIndex;
    const [, closing, rawTag, rawAttrs, selfClosing] = match;
    const tag = rawTag.toLowerCase();
    if (closing) {
      if (VOID_TAGS.has(tag)) continue;
      const index = stack.map((node) => node.tag).lastIndexOf(tag);
      if (index < 1) return null;
      stack.length = index;
      continue;
    }
    const attrs: Record<string, string> = {};
    for (const attr of rawAttrs.matchAll(ATTR)) attrs[attr[1].toLowerCase()] = decodeEntities(attr[2] ?? attr[3] ?? attr[4] ?? '');
    const node: HtmlNode = { tag, attrs, children: [] };
    stack[stack.length - 1].children.push(node);
    if (!VOID_TAGS.has(tag) && !selfClosing) stack.push(node);
  }
  return root;
}

const BLOCK_TAGS = new Set(['p', 'div', 'pre', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'section', 'article', 'header', 'footer']);
const SAFE_URL = /^(https?:|mailto:)/i;

interface RenderContext {
  people: Map<string, PersonMatch>;
  lists: { ordered: boolean; n: number }[];
}

class Out {
  text = '';
  push(value: string) { this.text += value; }
  /** Starts a new line unless at the start of one. */
  line() { if (this.text && !this.text.endsWith('\n')) this.text += '\n'; }
}

const oneLine = (value: string) => value.replace(/\s*\n\s*/g, ' ').trim();

function renderInline(nodes: (HtmlNode | string)[], context: RenderContext): string {
  return renderSpaced(nodes, context).text;
}

/** Inline text on one line, trimmed, and whether a space stood at either edge (kept outside a link). */
function renderSpaced(nodes: (HtmlNode | string)[], context: RenderContext): { text: string; before: string; after: string } {
  const out = new Out();
  for (const child of nodes) renderNode(child, out, context);
  const text = oneLine(out.text);
  return { text, before: text && /^\s/.test(out.text) ? ' ' : '', after: text && /\s$/.test(out.text) ? ' ' : '' };
}

function renderNode(node: HtmlNode | string, out: Out, context: RenderContext): void {
  if (typeof node === 'string') {
    out.push(node);
    return;
  }
  const { tag, attrs, children } = node;
  const all = () => { for (const child of children) renderNode(child, out, context); };
  // Whitespace between list items and table cells is markup, not text.
  const blocks = () => { for (const child of children) if (typeof child !== 'string' || child.trim()) renderNode(child, out, context); };
  switch (tag) {
    case 'br':
      out.push('\n');
      return;
    case 'hr':
      out.line();
      out.push('\n');
      return;
    case 'img': {
      const name = (attrs.alt || attrs.title || attrs['data-asana-name'] || '').trim();
      out.push(`[image: ${name || 'image'}]`);
      return;
    }
    case 'a': {
      const href = (attrs.href ?? '').trim();
      // "the<a> list</a>": the space stays, outside the link.
      const { text, before, after } = renderSpaced(children, context);
      if (attrs['data-asana-type'] === 'user') {
        const person = attrs['data-asana-gid'] ? context.people.get(attrs['data-asana-gid']) : undefined;
        const name = (person?.member_id && person.member_name) || text.replace(/^@/, '').trim() || person?.name || 'someone';
        out.push(`${before}@${name}${after}`);
        return;
      }
      if (!href || !SAFE_URL.test(href)) {
        out.push(`${before}${text}${after}`);
        return;
      }
      out.push(`${before}${linkText(text, href)}${after}`);
      return;
    }
    case 'ul':
    case 'ol': {
      out.line();
      context.lists.push({ ordered: tag === 'ol', n: 0 });
      blocks();
      context.lists.pop();
      out.line();
      return;
    }
    case 'li': {
      out.line();
      const list = context.lists[context.lists.length - 1];
      const indent = '  '.repeat(Math.max(0, context.lists.length - 1));
      if (list) list.n += 1;
      out.push(`${indent}${list?.ordered ? `${list.n}. ` : '- '}`);
      all();
      out.line();
      return;
    }
    case 'blockquote': {
      const inner = new Out();
      for (const child of children) renderNode(child, inner, context);
      const lines = inner.text.replace(/\n{3,}/g, '\n\n').trim().split('\n');
      out.line();
      out.push(lines.map((line) => (line ? `> ${line}` : '>')).join('\n'));
      out.line();
      return;
    }
    case 'table':
    case 'thead':
    case 'tbody':
    case 'tfoot':
      out.line();
      blocks();
      out.line();
      return;
    case 'tr': {
      const cells = children.filter((child): child is HtmlNode => typeof child !== 'string' && (child.tag === 'td' || child.tag === 'th'));
      out.line();
      out.push(cells.map((cell) => renderInline(cell.children, context)).join(' | '));
      out.line();
      return;
    }
    default:
      if (BLOCK_TAGS.has(tag)) {
        out.line();
        all();
        out.line();
        return;
      }
      // Bold, italic, underline, strike, code, body and anything unknown: their text.
      all();
  }
}

/**
 * Asana's rich text (html_notes, html_text) as the app's plain text: links
 * as [text](url), lists as "- " and "1. " lines, headings and paragraphs on
 * their own lines, tables as "a | b" rows, quotes as "> " lines, @mentions
 * by name (the member's when matched), inline images as [image: name] (the
 * file itself comes over with the files). Null when it does not parse.
 */
export function htmlToText(html: string, people: Map<string, PersonMatch> = new Map()): string | null {
  const tree = parseHtml(html);
  if (!tree) return null;
  const out = new Out();
  renderNode(tree, out, { people, lists: [] });
  return out.text
    .replace(/ /g, ' ')
    .split('\n').map((line) => line.replace(/[ \t]+$/, '')).join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** The rich text when Asana sent it and it parses, else Asana's plain text. */
export function richText(html: string | null | undefined, plain: string | null | undefined, people: Map<string, PersonMatch> = new Map()): string {
  if (html && html.trim()) {
    const text = htmlToText(html, people);
    if (text !== null) return text;
  }
  return (plain ?? '').trim();
}

// ── Projects ─────────────────────────────────────────────────────────────

export function projectRow(project: AsanaProject, options: { people?: Map<string, PersonMatch>; members?: AsanaUserRef[] } = {}) {
  const people = options.people ?? new Map<string, PersonMatch>();
  const notes = richText(project.html_notes, project.notes, people);
  const lines = [notes, project.permalink_url ? `Imported from Asana: ${project.permalink_url}` : 'Imported from Asana'].filter(Boolean);
  const memberIds = [...new Set((options.members ?? []).map((ref) => matchPerson(people, ref)?.member_id).filter((id): id is string => !!id))];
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
    /** Its Asana members who match a member here: they join it, new or not (nobody is removed). */
    member_ids: memberIds,
  };
}

// ── Sections ─────────────────────────────────────────────────────────────

export type TaskStatus = 'backlog' | 'todo' | 'in_progress' | 'in_review' | 'done';
type TaskPriority = 'low' | 'medium' | 'high' | 'urgent';

/** Case, accents, emoji and punctuation set aside ("On-hold 🚧" reads "on hold"); a "/" is kept. */
function fold(name: string): string {
  return name.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/[^a-z0-9/]+/g, ' ').replace(/\s*\/\s*/g, '/').replace(/\s+/g, ' ').trim();
}

const STATUS_WORDS: [TaskStatus, string[]][] = [
  ['backlog', ['backlog', 'icebox', 'someday', 'later', 'ideas', 'on hold', 'hold', 'parked', 'deferred', 'waiting', 'potential']],
  ['todo', ['to do', 'todo', 'queue', 'new requests', 'not started', 'up next', 'next', 'por hacer']],
  ['in_progress', ['in progress', 'in process', 'doing', 'in development', 'working on it', 'wip', 'started', 'active', 'ongoing', 'en progreso', 'en curso']],
  ['in_review', ['review', 'in review', 'qa', 'testing', 'ready for review', 'ready to review', 'needs review', 'approval', 'waiting on approval', 'en revision']],
  ['done', ['done', 'completed', 'complete', 'finished', 'shipped', 'hecho', 'completado']],
];
const STATUS_BY_WORD = new Map(STATUS_WORDS.flatMap(([status, words]) => words.map((word) => [word, status] as const)));
const PRIORITY_SECTIONS = new Map<string, TaskPriority>([
  ['urgent', 'urgent'], ['high priority', 'high'], ['important', 'high'], ['medium priority', 'medium'], ['low priority', 'low'], ['low priotity', 'low'],
]);
const NOTHING_SECTIONS = new Set([
  'untitled section', 'seccion sin nombre', 'section sans titre', 'unbenannter abschnitt', 'secao sem titulo', 'sezione senza titolo', 'no section',
  // The due-date buckets of Asana's My Tasks style views.
  'overdue', 'due this week', 'due this month', 'no due date', 'scheduled later',
]);

export type SectionKind =
  | { kind: 'none' }
  | { kind: 'status'; status: TaskStatus }
  | { kind: 'priority'; priority: TaskPriority }
  | { kind: 'initiative'; name: string };

/**
 * Suggest a mapping for the preview. This never decides placement.
 */
export function classifySection(name: string | null | undefined): SectionKind {
  const raw = (name ?? '').trim();
  if (!raw) return { kind: 'none' };
  const folded = fold(raw);
  const whole = folded.replace(/\//g, ' ');
  if (NOTHING_SECTIONS.has(whole)) return { kind: 'none' };
  for (const part of [whole, ...folded.split('/').map((p) => p.trim()).filter(Boolean)]) {
    const status = STATUS_BY_WORD.get(part);
    if (status) return { kind: 'status', status };
  }
  const priority = PRIORITY_SECTIONS.get(whole);
  if (priority) return { kind: 'priority', priority };
  return { kind: 'initiative', name: Array.from(raw).slice(0, 120).join('').trim() };
}

/** The section a task sits in within this Asana project. */
export function taskSection(task: AsanaTask, projectGid: string | null): { gid: string; name: string | null } | null {
  if (!projectGid) return null;
  const section = (task.memberships ?? []).find((m) => m.project?.gid === projectGid)?.section;
  return section?.gid ? { gid: section.gid, name: section.name ?? null } : null;
}

/**
 * The project sections imported from Asana, in Asana's order. With
 * `flags` (per section: has tasks, has an open task), each carries its
 * status: done when it has tasks and Asana has completed them all, else
 * active. Without, the rows only make the missing ones (create_only).
 */
export function projectSectionRows(projectGid: string, sections: AsanaSection[], flags: Record<string, [boolean, boolean]> | null = null) {
  const rows: { external_id: string; label: string; project_external_id: string; name: string; sort_order: number; status?: 'active' | 'done'; create_only?: boolean }[] = [];
  for (const section of sections) {
    const name = Array.from(section.name?.trim() ?? '').slice(0, 120).join('').trim();
    if (!name) continue;
    const row: (typeof rows)[number] = { external_id: section.gid, label: name, project_external_id: projectGid, name, sort_order: rows.length };
    if (flags) {
      const [seen, open] = flags[section.gid] ?? [false, false];
      row.status = seen && !open ? 'done' : 'active';
    } else {
      // Before the project's tasks: only the missing ones are made, so its tasks can join them.
      row.create_only = true;
    }
    rows.push(row);
  }
  return rows;
}

// ── Tasks ────────────────────────────────────────────────────────────────

/** A heading can suggest an open status. Only Asana can mark work done. */
export function taskStatus(task: AsanaTask, section: string | null, mapped = false): TaskStatus {
  if (task.completed === true) return 'done';
  if (!mapped) return 'todo';
  const made = classifySection(section);
  return made.kind === 'status' && made.status !== 'done' ? made.status : 'todo';
}

const PRIORITY_FIELDS = ['priority', 'priority level', 'criticality'];
const PRIORITY_RANK: TaskPriority[] = ['low', 'medium', 'high', 'urgent'];

function priorityWord(value: string): TaskPriority | null {
  let best: TaskPriority | null = null;
  for (const part of value.split(',')) {
    const word = fold(part);
    const found: TaskPriority | null = /^(urgent|critical|highest|p0)$/.test(word) ? 'urgent'
      : /^(high|p1)$/.test(word) ? 'high'
        : /^(medium|normal|p2)$/.test(word) ? 'medium'
          : /^(low|lowest|p3|p4)$/.test(word) ? 'low' : null;
    if (found && (!best || PRIORITY_RANK.indexOf(found) > PRIORITY_RANK.indexOf(best))) best = found;
  }
  return best;
}

/** The custom field that sets the priority: the first named Priority, Priority level or Criticality whose value is one. */
function priorityField(task: AsanaTask): { gid: string; priority: TaskPriority } | null {
  for (const field of task.custom_fields ?? []) {
    if (!PRIORITY_FIELDS.includes(fold(field.name ?? ''))) continue;
    const priority = priorityWord(field.display_value ?? '');
    if (priority) return { gid: field.gid, priority };
  }
  return null;
}

/** Priority from a priority custom field, else a priority section; medium otherwise. */
export function taskPriority(task: AsanaTask, section: string | null = null, mapped = false): TaskPriority {
  const field = priorityField(task);
  if (field) return field.priority;
  if (!mapped) return 'medium';
  const made = classifySection(section);
  return made.kind === 'priority' ? made.priority : 'medium';
}

const APPROVALS: Record<string, string> = { approved: 'approved', pending: 'pending', rejected: 'rejected', changes_requested: 'changes requested' };

/** A time of day in a zone: "14:30 (UTC)". */
function timeIn(value: string, zone: string): string | null {
  const when = new Date(value);
  if (!Number.isFinite(when.getTime())) return null;
  try {
    return `${new Intl.DateTimeFormat('en-GB', { timeZone: zone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(when)} (${zone})`;
  } catch {
    return `${new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(when)} (UTC)`;
  }
}

/**
 * Keep source details under the description for older imports, in
 * this order: the link back to Asana, the parent when it is not the top
 * task, the other Asana projects, start date, due time, milestone or
 * approval, custom type, then every other custom field with a value.
 */
export function detailLines(task: AsanaTask, options: { parentName?: string | null; projectGid?: string | null; zone?: string } = {}): string[] {
  const lines = [task.permalink_url ? `From Asana: ${linkText('Open in Asana', task.permalink_url)}` : 'From Asana'];
  if (options.parentName) lines.push(`Subtask of: ${options.parentName}`);
  const others = [...new Set((task.memberships ?? [])
    .filter((m) => m.project?.gid && m.project.gid !== options.projectGid)
    .map((m) => (m.project?.name ?? '').trim()).filter(Boolean))];
  if (others.length) lines.push(`Also in: ${others.join(', ')}`);
  const start = day(task.start_on);
  if (start) lines.push(`Start date: ${start}`);
  const due = task.due_at ? timeIn(task.due_at, options.zone ?? 'UTC') : null;
  if (due) lines.push(`Due at: ${due}`);
  if (task.resource_subtype === 'milestone') lines.push('Milestone');
  if (task.resource_subtype === 'approval') lines.push(`Approval: ${APPROVALS[task.approval_status ?? ''] ?? 'pending'}`);
  const type = (task.custom_type?.name ?? '').trim();
  if (type) {
    const state = (task.custom_type_status_option?.name ?? '').trim();
    lines.push(`Type: ${type}${state ? ` (${state})` : ''}`);
  }
  const priority = priorityField(task);
  for (const field of task.custom_fields ?? []) {
    const name = (field.name ?? '').trim();
    const value = fieldValue(field, options.zone ?? 'UTC');
    if (!name || !value || field.gid === priority?.gid) continue;
    lines.push(`${name}: ${value}`);
  }
  return lines;
}

const ISO_MOMENT = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?$/;

/**
 * A custom field's value as text. A date reads the way the app writes
 * dates ("Jul 5, 2024", always with the year: it is kept in a description),
 * with its time in the workspace's zone only when Asana has one. Asana
 * sends a plain date as midnight UTC ("2024-07-05T00:00:00.000Z"): a date.
 */
export function fieldValue(field: { display_value?: string | null; date_value?: { date?: string | null; date_time?: string | null } | null }, zone = 'UTC'): string {
  const moment = (field.date_value?.date_time ?? '').trim();
  const date = (field.date_value?.date ?? '').trim();
  const shown = (field.display_value ?? '').trim();
  const value = moment || date || shown;
  const match = ISO_MOMENT.exec(value);
  if (!match || !Number.isFinite(Date.parse(value))) return shown;
  const [, year, month, dayOf, hour, minute, second] = match;
  const dateOnly = !moment && (!hour || (Number(hour) === 0 && Number(minute) === 0 && !Number(second ?? 0)));
  if (dateOnly) return formatInZone(Date.UTC(Number(year), Number(month) - 1, Number(dayOf)), { year: 'numeric', month: 'short', day: 'numeric' }, 'UTC');
  try {
    return `${formatInZone(value, { year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }, zone)} (${zone})`;
  } catch {
    return `${formatInZone(value, { year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }, 'UTC')} (UTC)`;
  }
}

/** The task's notes (formatting kept), a blank line, then the details block. */
export function taskDescription(task: AsanaTask, options: { parentName?: string | null; projectGid?: string | null; zone?: string; people?: Map<string, PersonMatch> } = {}): string {
  const notes = richText(task.html_notes, task.notes, options.people);
  return [notes, detailLines(task, options).join('\n')].filter(Boolean).join('\n\n');
}

/** Asana's tags (sections are no longer tags). */
export function taskTags(task: AsanaTask): string[] {
  const tags = (task.tags ?? []).map((tag) => (tag.name ?? '').trim()).filter(Boolean);
  return [...new Set(tags)].slice(0, 20);
}

export function matchPerson(people: Map<string, PersonMatch>, ref: AsanaUserRef | null | undefined): PersonMatch | null {
  if (!ref?.gid) return null;
  return people.get(ref.gid) ?? { id: ref.gid, name: ref.name?.trim() || 'Someone', email: ref.email?.toLowerCase() ?? null, member_id: null };
}

/**
 * The home project of a task new here: the first of its Asana projects
 * among those chosen, whatever order they run in (the project being read
 * when none is).
 */
export function homeProject(task: AsanaTask, chosen: Set<string>, reading: string): string {
  for (const membership of task.memberships ?? []) {
    const gid = membership.project?.gid;
    if (gid && chosen.has(gid)) return gid;
  }
  return reading;
}

export function taskRow(task: AsanaTask, context: {
  /** The Asana project it goes into when new (its home project). */
  projectGid: string;
  /**
   * The Asana project whose section it takes: its home
   * project, or for a task already here the one it lives in. Null: none
   * (a subtask, or a task living where no Asana project of its own is),
   * and its section is left as it is.
   */
  placementGid?: string | null;
  /**
   * The Asana project being read. With no placement, its section in this
   * project still sets the status and priority (never the section), so a
   * task that moved to another Asana project, or became a subtask, keeps
   * the status Asana shows. Defaults to projectGid.
   */
  readingGid?: string;
  mappings?: readonly SectionMapping[];
  legacy?: boolean;
  previousStatus?: TaskStatus;
  /** The top-level task it joins (a subtask of a subtask joins the top one). */
  parentGid: string | null;
  /** Its own parent's name when that is not the top task. */
  parentName?: string | null;
  people: Map<string, PersonMatch>;
  zone?: string;
}) {
  const placement = context.parentGid ? null : context.placementGid === undefined ? context.projectGid : context.placementGid;
  const headingProject = placement ?? context.readingGid ?? context.projectGid;
  const section = taskSection(task, headingProject);
  const mapped = context.mappings?.some(m => m.project_id === headingProject && m.section_id === section?.gid && m.name === section.name);
  const inferred = classifySection(section?.name);
  const statusChoice = mapped && inferred.kind === 'status' && inferred.status !== 'done';
  // An absent choice is not a request to reset imported open work. A
  // legacy Done heading may have supplied completion itself. Leave that
  // ambiguous case untouched. A reopened task elsewhere follows Asana.
  const previous = context.previousStatus;
  const legacyDone = context.legacy && inferred.kind === 'status' && inferred.status === 'done';
  const keep = previous && !statusChoice && (previous !== 'done' || legacyDone || task.completed == null);
  const status = !task.completed && keep ? previous : taskStatus(task, section?.name ?? null, mapped);
  const assignee = matchPerson(context.people, task.assignee);
  const due = day(task.due_on ?? task.due_at);
  const start = day(task.start_on);
  // Only an explicit null clears a start. Partial responses or malformed
  // ranges must not erase a previously imported plan.
  const validStart = start && (!due || start <= due) && Number.isFinite(Date.parse(start))
    && new Date(start).toISOString().slice(0, 10) === start;
  const row = {
    external_id: task.gid,
    label: task.name ?? '',
    count_as: context.parentGid ? 'subtask' : 'task',
    project_external_id: context.projectGid,
    parent_external_id: context.parentGid,
    title: (task.name ?? '').trim() || 'Untitled task',
    description: taskDescription(task, { parentName: context.parentName, projectGid: placement ?? (context.parentGid ? null : context.projectGid), zone: context.zone, people: context.people }),
    status,
    priority: taskPriority(task, section?.name ?? null, mapped),
    due_date: due,
    ...(task.start_on === null || validStart ? { start_date: start } : {}),
    ...(task.resource_subtype ? { milestone: task.resource_subtype === 'milestone' } : {}),
    tags: taskTags(task),
    created_at: stamp(task.created_at),
    completed_at: task.completed ? stamp(task.completed_at) : null,
    assignee_id: assignee?.member_id ?? null,
    /** Asana's assignee, kept so a later run can tell a reassignment from a person who left the team. */
    asana_assignee: personRef(task.assignee),
  };
  // The project section for this Asana placement (null: none). Left out when there is no placement: the app's stands.
  if (context.legacy && section && inferred.kind !== 'initiative') return row;
  return placement ? { ...row, initiative_external_id: section?.name?.trim() ? section.gid : null } : row;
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
  const text = richText(story.html_text, story.text, people);
  const unmatched = `From Asana: ${author?.name ?? 'Someone'}\n\n${text}`;
  return {
    external_id: story.gid,
    label: Array.from(text).slice(0, 80).join(''),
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
