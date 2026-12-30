import { fetchAllRows } from '@/lib/supabase/fetch-all';

/** The most ids one request names: they travel in its address, which has a limit. */
export const ID_CHUNK = 100;

/** Every row whose `column` is in `ids`, in chunks (URL length) and pages (row cap). */
export async function readIn<T extends Record<string, unknown>>(
  ids: readonly string[],
  page: (chunk: string[], from: number, to: number, count: 'exact' | undefined) => PromiseLike<{ data: unknown; error: unknown; count?: number | null }>,
): Promise<T[]> {
  const unique = [...new Set(ids.filter(Boolean))];
  const out: T[] = [];
  for (let i = 0; i < unique.length; i += ID_CHUNK) {
    const chunk = unique.slice(i, i + ID_CHUNK);
    out.push(...await fetchAllRows<T>((from, to, count) =>
      page(chunk, from, to, count) as PromiseLike<{ data: T[] | null; error: unknown; count?: number | null }>));
  }
  return out;
}
