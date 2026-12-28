import { z } from 'zod';

/**
 * Groups of templates: templates for the same kind of work, listed together,
 * with everything started from any of them in one place. Pure and client-safe.
 */

export const GROUP_NAME_MAX = 80;

export const templateGroupSchema = z.object({ name: z.string().trim().min(1, 'Give the group a name').max(GROUP_NAME_MAX, `At most ${GROUP_NAME_MAX} characters`)
  // Only spaces nobody can see is no name.
  .regex(/[\p{L}\p{N}\p{P}\p{S}]/u, 'Give the group a name') }).strict();
export type TemplateGroupInput = z.infer<typeof templateGroupSchema>;

/** group_id null: out of its group. */
export const setTemplateGroupSchema = z.object({ group_id: z.string().uuid().nullable() }).strict();
export type SetTemplateGroupInput = z.infer<typeof setTemplateGroupSchema>;

export interface TemplateGroup {
  id: string;
  name: string;
  /** Templates in it the reader can open. */
  template_count: number;
  /** Work started from them that is not finished, in projects the reader can open. 0 for a guest. */
  in_use: number;
  created_at: string;
  updated_at: string;
}

export interface GroupedSection<T> { id: string; name: string; in_use: number; rows: T[] }

/**
 * A list of templates in their groups, by name, then the ones in none; the
 * first `limit` rows across all of it. keepEmpty: groups with nothing in them
 * show too. A group the list knows and `groups` does not (not read yet) still
 * heads its templates.
 */
export function inGroups<T extends { group?: { id: string; name: string } | null }>(rows: readonly T[], groups: readonly Pick<TemplateGroup, 'id' | 'name' | 'in_use'>[], { limit, keepEmpty }: { limit: number; keepEmpty: boolean }): { sections: GroupedSection<T>[]; other: T[] } {
  const known = new Map(groups.map((group) => [group.id, { id: group.id, name: group.name, in_use: group.in_use }]));
  for (const { group } of rows) if (group && !known.has(group.id)) known.set(group.id, { ...group, in_use: 0 });
  let from = 0;
  const window = (list: T[]) => { const shown = list.slice(0, Math.max(0, limit - from)); from += list.length; return shown; };
  const sections = [...known.values()].sort((a, b) => a.name.localeCompare(b.name)).flatMap((group) => {
    const own = rows.filter((row) => row.group?.id === group.id);
    const shown = window(own);
    return shown.length || (keepEmpty && !own.length) ? [{ ...group, rows: shown }] : [];
  });
  return { sections, other: window(rows.filter((row) => !row.group)) };
}
