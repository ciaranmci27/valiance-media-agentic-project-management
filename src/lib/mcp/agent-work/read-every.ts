import type { CallRoute, RouteResult } from '../core';

/** Rows per page when every row is read (the routes' maximum). */
const PAGE_SIZE = 100;

/**
 * Every row of a paged task list (comments, reviews), or the answer that
 * stopped it: a rerun's check for what an earlier run already wrote must see
 * the whole list, not only its first page.
 */
export async function readEvery<T>(call: CallRoute, path: string, taskId: string): Promise<{ rows: T[] } | { stopped: RouteResult }> {
  const rows: T[] = [];
  for (let page = 1; ; page++) {
    const result = await call({ method: 'GET', path, params: { id: taskId }, query: { page, limit: PAGE_SIZE } });
    if (result.status !== 200 || !result.envelope?.success || !Array.isArray(result.envelope.data)) return { stopped: result };
    const batch = result.envelope.data as T[];
    rows.push(...batch);
    const total = Number(result.envelope.meta?.total ?? rows.length);
    if (batch.length < PAGE_SIZE || rows.length >= total) return { rows };
  }
}
