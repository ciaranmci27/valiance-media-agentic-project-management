import type { SupabaseClient } from '@supabase/supabase-js';
import type { TimeEntry } from '@/lib/types';
import { buildInvoiceTaskLines, type InvoiceTaskGroup, type TaskLineEntry, type TaskLineTask } from '@/lib/invoice-task-lines';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- rows are read field by field
type Row = Record<string, any>;

/** Ids per request: an `in` filter this long stays well inside a URL. */
const CHUNK = 150;

/** What each billed entry adds for its per-task lines (server side). */
const ENTRY_TASK_FIELDS = 'id, project_id, member_id, start_time, end_time, segments, instance_id, billing_converted_at, raw_time_snapshot, time_entry_tasks ( task_id, tasks ( id, title, deleted_at ) )';

function allocatedEntryIds(allocations: Array<{ time_entry_id?: string | null }>): string[] {
  return [...new Set(allocations.map((allocation) => allocation.time_entry_id).filter((id): id is string => !!id))];
}

/**
 * The entries an invoice's allocations billed, each with its task links,
 * copy and worked clock, and the tasks they name (in Trash too, marked so
 * the line says "Removed task"). One request per 150 entries, all at once.
 * Null when it cannot be read (a database before the update, say): the
 * caller shows no task lines rather than failing.
 */
async function loadBilledEntries(db: SupabaseClient, entryIds: string[]): Promise<{ entries: TaskLineEntry[]; tasks: TaskLineTask[] } | null> {
  if (entryIds.length === 0) return { entries: [], tasks: [] };
  try {
    const chunks: string[][] = [];
    for (let i = 0; i < entryIds.length; i += CHUNK) chunks.push(entryIds.slice(i, i + CHUNK));
    const answers = await Promise.all(chunks.map((ids) =>
      // includes-deleted: the entries the invoice's allocations already billed.
      db.from('project_time_entries').select(ENTRY_TASK_FIELDS).in('id', ids)));
    const entries: TaskLineEntry[] = [];
    const tasks = new Map<string, TaskLineTask>();
    for (const { data, error } of answers) {
      if (error) throw error;
      for (const row of (data ?? []) as Row[]) {
        const links = (Array.isArray(row.time_entry_tasks) ? row.time_entry_tasks : []) as Row[];
        for (const link of links) {
          const task = (Array.isArray(link.tasks) ? link.tasks[0] : link.tasks) as Row | null;
          if (task?.id) tasks.set(task.id, { id: task.id, title: task.title ?? '', deleted_at: task.deleted_at ?? null });
        }
        entries.push({
          id: row.id,
          project_id: row.project_id,
          member_id: row.member_id,
          start_time: row.start_time,
          end_time: row.end_time,
          segments: row.segments ?? [],
          instance_id: row.instance_id ?? null,
          billing_converted_at: row.billing_converted_at ?? null,
          raw_time_snapshot: row.raw_time_snapshot ?? null,
          task_ids: links.map((link) => link.task_id as string),
        });
      }
    }
    return { entries, tasks: [...tasks.values()] };
  } catch (error) {
    console.error('[invoice-task-lines] task lines left out: the billed entries could not be read', error);
    return null;
  }
}

/**
 * Adds what the per-task lines need (task links, copy, worked clock) to the
 * entries the given invoices billed, and the tasks they name, for
 * buildInvoiceData on the server (portal, emails). Only the invoices'
 * allocated entries are read. A failure leaves the entries as they are and
 * no tasks: the invoices render without task lines, never fail.
 */
export async function withInvoiceTaskContext(
  db: SupabaseClient,
  entries: TimeEntry[],
  invoices: Array<{ time_allocations?: Array<{ time_entry_id?: string | null }> | null }>,
): Promise<{ entries: TimeEntry[]; tasks: TaskLineTask[] }> {
  const ids = allocatedEntryIds(invoices.flatMap((invoice) => invoice.time_allocations ?? []));
  const billed = await loadBilledEntries(db, ids);
  if (!billed) return { entries, tasks: [] };
  const extra = new Map(billed.entries.map((entry) => [entry.id, entry]));
  return {
    entries: entries.map((entry) => {
      const more = extra.get(entry.id);
      return more
        ? { ...entry, task_ids: more.task_ids ?? [], instance_id: more.instance_id ?? null, billing_converted_at: more.billing_converted_at ?? null, raw_time_snapshot: more.raw_time_snapshot ?? null }
        : entry;
    }),
    tasks: billed.tasks,
  };
}

/**
 * An invoice's hourly work by project, then task (lib/invoice-task-lines.ts),
 * from its stored allocations and the entries they name. Its hours add up
 * to the allocations, and so to the hourly lines they back. Empty when the
 * entries cannot be read.
 */
export async function invoiceTaskLines(db: SupabaseClient, projectId: string, allocations: Row[]): Promise<InvoiceTaskGroup[]> {
  const [billed, project] = await Promise.all([
    loadBilledEntries(db, allocatedEntryIds(allocations)),
    // includes-deleted: the invoice's own project, named as billed.
    db.from('projects').select('id, name').eq('id', projectId).maybeSingle().then(({ data }) => data as { id: string; name: string } | null),
  ]);
  if (!billed) return [];
  return buildInvoiceTaskLines({
    allocations: allocations.map((allocation) => ({
      time_entry_id: allocation.time_entry_id as string,
      allocated_hours: Number(allocation.allocated_hours) || 0,
      allocated_amount: Number(allocation.allocated_amount) || 0,
    })),
    entries: billed.entries,
    tasks: billed.tasks,
    projects: project ? [project] : [],
    fallbackProjectId: projectId,
  });
}
