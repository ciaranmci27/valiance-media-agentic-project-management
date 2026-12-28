import type { SupabaseClient } from '@supabase/supabase-js';

/**
 * Whether the database has the live templates update
 * (20261226120000_live_templates.sql). New code runs before its migration on
 * an install that updates the app first: until then templates and schedules
 * read and save without what the update adds.
 */
const RECHECK_MS = 30_000;
const known = new WeakMap<object, { has: boolean; at: number }>();

export async function hasLiveTemplates(service: SupabaseClient): Promise<boolean> {
  const seen = known.get(service);
  if (seen && (seen.has || Date.now() - seen.at < RECHECK_MS)) return seen.has;
  const { error } = await service.from('schedules').select('inputs').limit(1);
  // Only a missing column says no. Anything else is for the read itself to report.
  const has = error?.code !== '42703' && error?.code !== 'PGRST204';
  if (!error || !has) known.set(service, { has, at: Date.now() });
  return has;
}

const ADDED = new Set(['inputs', 'day_off', 'original_key_dates', 'planned_start_date', 'finished_on', 'group_id', 'autosaved']);

/** A column list this database can read. */
export async function liveColumns(service: SupabaseClient, columns: string): Promise<string> {
  return await hasLiveTemplates(service) ? columns : columns.split(', ').filter((column) => !ADDED.has(column)).join(', ');
}

/** A row this database can store: without the added columns, unless they hold something, which then fails as a pending update. */
export async function liveRow<T extends Record<string, unknown>>(service: SupabaseClient, row: T): Promise<T> {
  if (await hasLiveTemplates(service)) return row;
  return Object.fromEntries(Object.entries(row).filter(([key, value]) => !ADDED.has(key) || (value !== null && Object.keys(value as object).length > 0) || typeof value === 'string')) as T;
}
