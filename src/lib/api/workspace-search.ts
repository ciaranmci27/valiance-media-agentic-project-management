import type { SupabaseClient } from '@supabase/supabase-js';
import type { AccessContext, PermissionKey } from '@/lib/access-control';
import { accessAllows, apiKeyAllows } from './access';
import { hiddenHomeProjectId } from './home-project';
import { projectSectionNames } from './project-sections';
import { taskPlace } from '@/lib/project-sections';
import { guestPeerIds, isGuestReader } from '@/lib/team/guest-reach';
import { comms } from '@/lib/communications/db';
import { canReadInbox, readableInboxIds, type InboxContext } from '@/lib/communications/inbox-service';
import {
  emptyQuickSearchResult,
  quickSearchPattern,
  quickSearchTerm,
  rankQuickSearch,
  QUICK_SEARCH_LIMIT,
  type QuickSearchHit,
  type QuickSearchResult,
} from '@/lib/quick-search';

/**
 * Quick search across what this person may open: tasks, projects, people,
 * contacts and email conversations, up to five of each. One rule for the
 * app (GET /api/workspace/search, channel 'app') and for keys (GET
 * /api/v1/search and the MCP tool search_workspace, channel 'api' with the
 * key's scopes), each group gated exactly as its own list is:
 *
 * - Tasks and projects: tasks.read / projects.read, in the projects the
 *   member reaches (projects.read_all, or projects.read and membership);
 *   never in Trash, never the home project while Projects only hides it.
 * - People: team.read; a guest finds only the people on their projects, by name.
 * - Contacts: contacts.read; without contacts.read_all only those linked to
 *   their projects (GET /api/v1/contacts).
 * - Emails: conversations in the inboxes they read (inbox-visibility.ts);
 *   never for an agent acting for someone else (the inbox routes refuse it).
 *
 * Matching is ILIKE on the title, name, email or subject; best match first
 * (exact, prefix, then recency). A group that fails answers empty rather
 * than taking the others down.
 */

export interface SearchViewer {
  service: SupabaseClient;
  /** Signed-in session only. Assigned-only reads rely on task row policies. */
  session?: SupabaseClient;
  access: AccessContext;
  memberId: string;
  channel: 'app' | 'api';
  /** A key's scopes (channel 'api'): each group also needs its permission on the key. */
  scopes?: string[];
  /** An agent acting for someone else (X-Act-For, not a personal agent): no inboxes. */
  actingForOther?: boolean;
}

/** Rows read per group before ranking keeps five. */
const CANDIDATES = 25;

type Row = Record<string, unknown>;

function allows(viewer: SearchViewer, permission: PermissionKey): boolean {
  if (viewer.channel === 'app') return accessAllows(viewer.access, permission, 'app');
  return apiKeyAllows(viewer.access, viewer.scopes ?? [], permission);
}

/** null: every project; otherwise the ones the member reaches (possibly none). */
function reachableProjects(viewer: SearchViewer): string[] | null {
  if (accessAllows(viewer.access, 'projects.read_all', viewer.channel)) return null;
  if (!accessAllows(viewer.access, 'projects.read', viewer.channel)) return [];
  return viewer.access.project_ids;
}

async function rows(query: PromiseLike<{ data: unknown; error: unknown }>): Promise<Row[]> {
  const { data, error } = await query;
  if (error) throw error;
  return (data ?? []) as Row[];
}

const text = (value: unknown) => (typeof value === 'string' ? value : value == null ? '' : String(value));

async function searchTasks(viewer: SearchViewer, q: string, hiddenHome: Promise<string | null>): Promise<QuickSearchHit[]> {
  // Assigned-only is an app permission. A user's session applies can_read_task_row
  // before the result cap, including parents and children but never siblings.
  const db = allows(viewer, 'tasks.read') ? viewer.service
    : viewer.channel === 'app' && allows(viewer, 'tasks.read_assigned') ? viewer.session : null;
  if (!db) return [];
  const projects = reachableProjects(viewer);
  if (projects && projects.length === 0) return [];
  let query = db.from('tasks')
    .select('id, title, updated_at, project_id, initiative_id, parent_task_id, project:projects!inner(name, deleted_at)')
    .is('deleted_at', null)
    .is('project.deleted_at', null)
    .ilike('title', quickSearchPattern(q));
  if (projects) query = query.in('project_id', projects);
  const [found, home] = await Promise.all([rows(query.order('updated_at', { ascending: false }).limit(CANDIDATES)), hiddenHome]);
  // A subtask whose parent is in Trash went with it.
  const parentIds = [...new Set(found.map((row) => row.parent_task_id).filter((id): id is string => typeof id === 'string'))];
  const trashedParents = parentIds.length
    ? new Set((await rows(viewer.service.from('tasks').select('id').in('id', parentIds).not('deleted_at', 'is', null))).map((row) => row.id as string))
    : new Set<string>();
  const live = found.filter((row) => row.project_id !== home && !trashedParents.has(row.parent_task_id as string));
  const ranked = rankQuickSearch(live, q, (row) => [text(row.title)], (row) => text(row.updated_at));
  const sections = await projectSectionNames(viewer.service, ranked);
  return ranked.map((row) => ({
    id: row.id as string,
    title: text(row.title),
    detail: taskPlace(sections.get(row.initiative_id as string), text((row.project as Row | null)?.name)) || null,
    href: `/tasks/${row.id}`,
  }));
}

async function searchProjects(viewer: SearchViewer, q: string, hiddenHome: Promise<string | null>): Promise<QuickSearchHit[]> {
  if (!allows(viewer, 'projects.read')) return [];
  const projects = reachableProjects(viewer);
  if (projects && projects.length === 0) return [];
  let query = viewer.service.from('projects').select('id, name, archived_at, updated_at').is('deleted_at', null).ilike('name', quickSearchPattern(q));
  if (projects) query = query.in('id', projects);
  const [found, home] = await Promise.all([rows(query.order('updated_at', { ascending: false }).limit(CANDIDATES)), hiddenHome]);
  return rankQuickSearch(found.filter((row) => row.id !== home), q, (row) => [text(row.name)], (row) => text(row.updated_at)).map((row) => ({
    id: row.id as string,
    title: text(row.name),
    detail: row.archived_at ? 'Archived' : null,
    href: `/projects/${row.id}`,
  }));
}

async function searchPeople(viewer: SearchViewer, q: string): Promise<QuickSearchHit[]> {
  if (!allows(viewer, 'team.read')) return [];
  // A guest (a client) finds only the people on their projects, by name (lib/team/guest-reach).
  const guest = isGuestReader(viewer.access);
  let query = viewer.service.from('team_members').select('id, name, email, role, updated_at');
  if (guest) {
    const peers = await guestPeerIds(viewer.service, viewer.access);
    if (peers.size === 0) return [];
    query = query.in('id', [...peers]).ilike('name', quickSearchPattern(q));
  } else {
    query = query.or(`name.ilike.${quickSearchPattern(q)},email.ilike.${quickSearchPattern(q)}`);
  }
  const found = await rows(query.order('name').limit(CANDIDATES));
  return rankQuickSearch(found, q, (row) => (guest ? [text(row.name)] : [text(row.name), text(row.email)]), (row) => text(row.updated_at)).map((row) => ({
    id: row.id as string,
    title: text(row.name),
    detail: guest ? null : row.role === 'agent' ? 'AI agent' : text(row.email) || null,
    href: `/team/${row.id}`,
  }));
}

async function searchContacts(viewer: SearchViewer, q: string): Promise<QuickSearchHit[]> {
  if (!allows(viewer, 'contacts.read')) return [];
  let query = viewer.service.from('contacts').select('id, name, email, company, updated_at').is('deleted_at', null);
  if (!accessAllows(viewer.access, 'contacts.read_all', viewer.channel)) {
    // Without read_all: only contacts linked to their projects, as GET /api/v1/contacts.
    const projects = viewer.access.project_ids;
    if (projects.length === 0) return [];
    const links = await rows(viewer.service.from('project_contacts').select('contact_id').in('project_id', projects));
    const ids = [...new Set(links.map((row) => row.contact_id as string))];
    if (ids.length === 0) return [];
    query = query.in('id', ids);
  }
  const pattern = quickSearchPattern(q);
  const found = await rows(query.or(`name.ilike.${pattern},email.ilike.${pattern},company.ilike.${pattern}`)
    .order('updated_at', { ascending: false }).limit(CANDIDATES));
  return rankQuickSearch(found, q, (row) => [text(row.name), text(row.email), text(row.company)], (row) => text(row.updated_at)).map((row) => ({
    id: row.id as string,
    title: text(row.name) || text(row.email),
    detail: text(row.company) || text(row.email) || null,
    href: `/contacts/${row.id}`,
  }));
}

async function searchEmails(viewer: SearchViewer, q: string): Promise<QuickSearchHit[]> {
  if (viewer.actingForOther) return [];
  // A key needs inbound_email.read, as GET /api/v1/inbox/threads does; in the
  // app a personal inbox's owner reads it without (canReadInbox).
  if (viewer.channel === 'api' && !allows(viewer, 'inbound_email.read')) return [];
  const ctx: InboxContext = { service: viewer.service, access: viewer.access, memberId: viewer.memberId, ...(viewer.channel === 'api' ? { scopes: viewer.scopes ?? [] } : {}) };
  if (!canReadInbox(ctx)) return [];
  const readable = await readableInboxIds(ctx);
  if (readable.length === 0) return [];
  // subject_normalized is stored lowercase without Re:/Fwd:, so the query matches it the same way.
  const found = await rows(comms(viewer.service).from('conversations')
    .select('id, inbox_id, subject_normalized, last_message_at')
    .in('inbox_id', readable)
    .ilike('subject_normalized', quickSearchPattern(q))
    .order('last_message_at', { ascending: false })
    .limit(CANDIDATES));
  const top = rankQuickSearch(found, q, (row) => [text(row.subject_normalized)], (row) => text(row.last_message_at));
  if (top.length === 0) return [];
  // The subject as people wrote it (the newest email's) and each inbox's name.
  const [messages, inboxes] = await Promise.all([
    rows(comms(viewer.service).from('messages').select('thread_id, subject, received_at')
      .in('thread_id', top.map((row) => row.id as string)).neq('status', 'receiving')
      .order('received_at', { ascending: false }).limit(QUICK_SEARCH_LIMIT * 20)),
    rows(comms(viewer.service).from('inboxes').select('id, name').in('id', [...new Set(top.map((row) => row.inbox_id as string))])),
  ]);
  const subjects = new Map<string, string>();
  for (const message of messages) {
    const subject = text(message.subject).trim();
    if (subject && !subjects.has(message.thread_id as string)) subjects.set(message.thread_id as string, subject);
  }
  const inboxNames = new Map(inboxes.map((row) => [row.id as string, text(row.name)]));
  return top.map((row) => ({
    id: row.id as string,
    title: subjects.get(row.id as string) ?? text(row.subject_normalized),
    detail: inboxNames.get(row.inbox_id as string) || null,
    href: `/inbox?thread=${row.id}`,
  }));
}

/** The groups for one query, read in parallel. An empty query answers empty groups. */
export async function searchWorkspace(viewer: SearchViewer, rawQuery: string | null | undefined): Promise<QuickSearchResult> {
  // Only wildcards or list characters: nothing to look for, nothing read.
  const q = quickSearchTerm(rawQuery);
  if (!q) return emptyQuickSearchResult();
  const hiddenHome = hiddenHomeProjectId(viewer.service).catch(() => null);
  const guard = (label: string, work: Promise<QuickSearchHit[]>) => work.catch((error: unknown) => {
    // Fails closed: a group that cannot be read shows nothing.
    console.error(`[search] ${label} failed:`, error);
    return [] as QuickSearchHit[];
  });
  const [tasks, projects, people, contacts, emails] = await Promise.all([
    guard('tasks', searchTasks(viewer, q, hiddenHome)),
    guard('projects', searchProjects(viewer, q, hiddenHome)),
    guard('people', searchPeople(viewer, q)),
    guard('contacts', searchContacts(viewer, q)),
    guard('emails', searchEmails(viewer, q)),
  ]);
  return { tasks, projects, people, contacts, emails };
}
