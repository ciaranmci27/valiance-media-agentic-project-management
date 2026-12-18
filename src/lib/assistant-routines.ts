import { z } from 'zod';
import { isValidTimeZone } from './member-profile';

export const routineIds = ['triage', 'email-summary', 'open-asks', 'invoice-drafts'] as const;
export type RoutineId = typeof routineIds[number];
export const isRoutineId = (value: unknown): value is RoutineId => routineIds.some(id => id === value);

const reports = z.enum(['email-summary', 'open-asks', 'invoice-drafts']);
export const routineSettingSchema = z.union([
  z.object({ id: reports, enabled: z.literal(false) }).strict(),
  z.object({ id: z.literal('triage'), enabled: z.boolean() }).strict(),
  z.object({
    id: reports,
    enabled: z.boolean(),
    time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
    timezone: z.string().regex(/^[A-Za-z][A-Za-z0-9_+./-]*$/).refine(isValidTimeZone),
    weekdays: z.array(z.number().int().min(0).max(6)).min(1).max(7).refine(days => new Set(days).size === days.length),
  }).strict(),
]);
// use_local is an edit instruction only. The runtime receives no override on resume.
export const routineChangeSchema = z.union([
  routineSettingSchema, z.object({ id: z.enum(routineIds), use_local: z.literal(true) }).strict(),
]);
export type RoutineChange = z.infer<typeof routineChangeSchema>;
export type RoutineSetting = z.infer<typeof routineSettingSchema>;

export function readRoutines(raw: unknown): RoutineSetting[] {
  if (!Array.isArray(raw)) return [];
  const settings = new Map<RoutineId, RoutineSetting>();
  for (const row of raw) {
    const result = routineSettingSchema.safeParse(row);
    if (result.success && settings.get(result.data.id)?.enabled !== false) settings.set(result.data.id, result.data);
  }
  return [...settings.values()];
}

const minute = 60_000;
const day = 24 * 60 * minute;

/** Next cron slot. As in runtime/agent_runtime/cron.py, a missing local
 * time fires when the clocks jump and a repeated time fires only once. */
export function nextRoutineAt(setting: RoutineSetting, now = new Date()): string | null {
  if (!setting.enabled) return null;
  if (setting.id === 'triage') return new Date((Math.floor(now.getTime() / (5 * minute)) + 1) * 5 * minute).toISOString();
  const zone = new Intl.DateTimeFormat('en-US', {
    timeZone: setting.timezone, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  });
  // Represent a local minute as a UTC-based number solely for arithmetic.
  const local = (at: number) => {
    const parts = Object.fromEntries(zone.formatToParts(at).map(part => [part.type, Number(part.value)]));
    return Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute);
  };
  const [h, m] = setting.time.split(':').map(Number);
  const first = Math.floor(local(now.getTime()) / day) * day + (60 * h + m) * minute;
  for (let target = first; target <= first + 14 * day; target += day) {
    if (!setting.weekdays.includes(new Date(target).getUTCDay())) continue;
    // Try the offsets on both sides of any change surrounding this date.
    const candidates = [-day, day].map(delta => target - (local(target + delta) - target - delta)).sort((a, b) => a - b);
    let fire = candidates.find(at => local(at) === target);
    if (fire === undefined) {
      let [lo, hi] = candidates;
      if (hi - lo >= 180 * minute) continue;
      while (hi - lo > minute) {
        const mid = lo + Math.floor((hi - lo) / (2 * minute)) * minute;
        if (local(mid) < target) lo = mid;
        else hi = mid;
      }
      fire = hi;
    }
    if (fire > now.getTime()) return new Date(fire).toISOString();
  }
  return null;
}
