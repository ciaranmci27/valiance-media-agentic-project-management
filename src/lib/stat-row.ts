/**
 * How a scrolling row of figures (components/ui/StatRow) shares its width.
 * Pure, so scripts/verify-navigation.ts checks it alone.
 */

/** How much of the last figure in sight shows, so it is plain that more follow. */
const CUT = { least: 0.2, most: 0.7, usual: 0.6 };

/** Each figure's width: all of them across the row when they fit, else as many as fit and one cut by the edge. `whole` is how many a press moves by. */
export function statCell({ available, min, count }: { available: number; min: number; count: number }): { cell: number; whole: number; more: boolean } {
  if (count * min <= available) return { cell: available / count, whole: count, more: false };
  const seen = available / min;
  const cut = seen % 1;
  if (seen > 1 && cut >= CUT.least && cut <= CUT.most) return { cell: min, whole: Math.floor(seen), more: true };
  const whole = Math.max(1, Math.floor(seen) - (cut < CUT.least ? 1 : 0));
  return { cell: available / (whole + CUT.usual), whole, more: true };
}
