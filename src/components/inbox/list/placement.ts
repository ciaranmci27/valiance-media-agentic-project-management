/**
 * Where each row sits. What waits on you comes first, but a row you just
 * finished keeps its place, so nothing moves under a finger: it joins the
 * rest once the list changes for another reason (new mail, someone else's
 * work) or you leave the view. Pure, so it is tested without a browser.
 */
import type { InboxThreadSummary } from '@/lib/communications/inbox-types';

export interface Placement {
  /** Which list this is: another one starts over. */
  key: string;
  server: readonly InboxThreadSummary[];
  shown: readonly InboxThreadSummary[];
  /** The rows in the order they show, the first group first. */
  rows: InboxThreadSummary[];
  /** The ids in the first group. */
  needs: ReadonlySet<string>;
  /** Rows changed here, in this browser: the ones that keep their place. */
  touched: ReadonlySet<string>;
}

interface PlacementInput {
  key: string;
  /** The rows as the server last answered. */
  server: readonly InboxThreadSummary[];
  /** The same rows with this browser's own changes laid over them. */
  shown: readonly InboxThreadSummary[];
  waits: (row: InboxThreadSummary) => boolean;
}

const time = (row: InboxThreadSummary) => Date.parse(row.last_message_at);

function placeAfresh({ key, server, shown, waits }: PlacementInput): Placement {
  const first = shown.filter(waits);
  return {
    key, server, shown,
    rows: first.length ? [...first, ...shown.filter((row) => !waits(row))] : [...shown],
    needs: new Set(first.map((row) => row.id)),
    touched: new Set(),
  };
}

/** Answers `previous` itself when nothing changed. */
export function placeRows(previous: Placement | null, input: PlacementInput): Placement {
  const { key, server, shown, waits } = input;
  if (!previous || previous.key !== key) return placeAfresh(input);
  if (previous.server === server && previous.shown === shown) return previous;

  const serverById = new Map(server.map((row) => [row.id, row]));
  const shownById = new Map(shown.map((row) => [row.id, row]));
  // A change laid over a row makes it another object than the server's.
  const touched = new Set(previous.touched);
  for (const row of server) if (shownById.get(row.id) !== row) touched.add(row.id);

  const before = new Map(previous.rows.map((row) => [row.id, row]));
  const newest = (first: boolean) => Math.max(...previous.rows.filter((row) => previous.needs.has(row.id) === first).map(time));
  const newestOf = { needs: newest(true), rest: newest(false) };
  const elsewhere = shown.some((row) => {
    const was = before.get(row.id);
    const waiting = waits(row);
    // Later pages bring older rows; one newer than its whole group just arrived.
    if (!was) return !touched.has(row.id) && Number.isFinite(waiting ? newestOf.needs : newestOf.rest) && time(row) > (waiting ? newestOf.needs : newestOf.rest);
    if (was.last_message_at !== row.last_message_at) return true;
    const first = previous.needs.has(row.id);
    return waiting ? !first : first && !touched.has(row.id);
  });
  if (elsewhere) return placeAfresh(input);

  const kept = previous.rows.flatMap((was) => {
    const row = shownById.get(was.id);
    if (row) return [row];
    // Finished here and since sorted out of this view: it stays, as done, until the list changes. One that a
    // change of ours just took out of a filter goes at once.
    return touched.has(was.id) && !serverById.has(was.id) ? [was] : [];
  });
  const needs = new Set(kept.filter((row) => previous.needs.has(row.id)).map((row) => row.id));
  const groups = { first: kept.filter((row) => needs.has(row.id)), rest: kept.filter((row) => !needs.has(row.id)) };
  for (const row of shown) {
    if (before.has(row.id)) continue;
    const group = waits(row) ? groups.first : groups.rest;
    if (waits(row)) needs.add(row.id);
    const at = group.findIndex((other) => time(other) < time(row));
    group.splice(at < 0 ? group.length : at, 0, row);
  }
  return { key, server, shown, rows: [...groups.first, ...groups.rest], needs, touched };
}
