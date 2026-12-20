import type { NotificationGroup, NotificationView, UpdateFilters } from '@/lib/notifications';

/** The group endpoint applies scope but not the sender or project filters on the summary. */
export async function matchingGroupRows(
  group: NotificationGroup,
  filters: UpdateFilters,
  demoAgents: ReadonlySet<string>,
  read: (cursor: string | null) => Promise<{ items: NotificationView[]; next_cursor: string | null }>,
) {
  const rows: NotificationView[] = [];
  let cursor: string | null = null;
  const seen = new Set<string>();
  do {
    const page = await read(cursor);
    for (const row of page.items) {
      if (filters.fromAgents && !(row.actor?.role === 'agent' || (row.actor_id && demoAgents.has(row.actor_id)))) continue;
      if (filters.projectIds.length && (!row.project_id || !filters.projectIds.includes(row.project_id))) continue;
      rows.push(row);
    }
    cursor = page.next_cursor;
    if (!cursor || seen.has(cursor)) break;
    seen.add(cursor);
  } while (rows.length < group.group_count);
  if (rows.length !== group.group_count || rows[0]?.id !== group.latest.id || new Set(rows.map(row => row.id)).size !== rows.length) {
    throw new Error('The notification group changed');
  }
  return rows;
}

/** Done accepts at most 200 IDs. Stop at the first failure and offer Undo only for confirmed batches. */
export async function applyInBatches(ids: string[], write: (batch: string[]) => Promise<boolean>) {
  const confirmed: string[] = [];
  for (let i = 0; i < ids.length; i += 200) {
    const batch = ids.slice(i, i + 200);
    if (!(await write(batch))) break;
    confirmed.push(...batch);
  }
  return confirmed;
}
