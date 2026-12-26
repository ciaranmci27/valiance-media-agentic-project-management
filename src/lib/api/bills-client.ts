import type { SupabaseClient } from '@supabase/supabase-js';
import { fetchAllRows } from '@/lib/supabase/fetch-all';

/**
 * Projects as the update that adds `bills_client` will fill them in, for code
 * that runs before it: hourly, on a retainer, or already invoiced. With the
 * column there this reads nothing.
 */
export async function withBillsClient<T extends Record<string, unknown>>(service: SupabaseClient, projects: T[]): Promise<T[]> {
  if (projects.every((project) => 'bills_client' in project)) return projects;
  const [retainers, invoices] = await Promise.all([
    fetchAllRows<{ project_id: string }>((from, to, count) => service.from('project_retainers').select('id, project_id', { count }).is('deleted_at', null).order('id').range(from, to)),
    fetchAllRows<{ project_id: string }>((from, to, count) => service.from('project_invoices').select('id, project_id', { count }).is('deleted_at', null).neq('status', 'cancelled').order('id').range(from, to)),
  ]);
  const billed = new Set([...retainers, ...invoices].map((row) => row.project_id));
  return projects.map((project) => ({
    ...project,
    bills_client: project.bills_client ?? (!project.is_home && (project.client_time_billing === 'hourly' || billed.has(project.id as string))),
  }));
}
