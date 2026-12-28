/**
 * How an underline tab row (components/ui/Tabs) behaves when it is too narrow
 * for its tabs: it scrolls sideways, the last tab in sight is always cut by
 * the edge so it is plain that more follow, and the open tab sits in the
 * middle. Pure, so scripts/verify-navigation.ts checks it alone.
 */

/** How wide the fade at a row's edge is where more tabs follow. */
export const STRIP_FADE = 28;
/** Enough of a cut tab to read as one: its padding, then a letter or two. */
const PEEK = 30;
/** Enough of it missing to look cut: its padding, then the edge of its last letter, under the fade. */
const CUT = 13;
const MOST_EXTRA_GAP = 14;

/**
 * The space between tabs. The usual one, unless the row would end neatly
 * between two tabs and hide that it scrolls: then the nearest one, tighter or
 * wider, that puts a tab across the edge.
 */
export function stripGap({ widths, available, padding, gap }: {
  /** Each tab's natural width, in order. */
  widths: readonly number[];
  /** The row's width, its padding included. */
  available: number;
  /** The row's padding at each end. */
  padding: number;
  gap: number;
}): number {
  const total = 2 * padding + widths.reduce((sum, width) => sum + width, 0) + gap * Math.max(0, widths.length - 1);
  if (total <= available) return gap;
  const cuts = (space: number) => {
    let left = padding;
    for (const width of widths) {
      const seen = available - left;
      if (seen < width) return seen >= PEEK && width - seen >= CUT;
      left += width + space;
    }
    return false;
  };
  for (let by = 0; by <= MOST_EXTRA_GAP; by += 1) {
    if (gap - by >= 0 && cuts(gap - by)) return gap - by;
    if (cuts(gap + by)) return gap + by;
  }
  return gap;
}

/** Where to scroll the row so a tab sits in the middle, as near as its ends allow. */
export function stripCenter({ left, width, available, content }: {
  /** The tab's place from the start of the row's content. */
  left: number;
  width: number;
  available: number;
  /** The whole row's content width. */
  content: number;
}): number {
  return Math.round(Math.max(0, Math.min(left + width / 2 - available / 2, content - available)));
}

/** The fade at each end: none at an end with nothing past it, growing as the row leaves it. */
export function stripFade({ scrolled, available, content }: { scrolled: number; available: number; content: number }): { start: number; end: number } {
  const fade = (past: number) => Math.round(Math.max(0, Math.min(STRIP_FADE, past)));
  // A pixel of rounding is not another tab.
  const rest = content - available - scrolled;
  return { start: scrolled > 1 ? fade(scrolled) : 0, end: rest > 1 ? fade(rest) : 0 };
}
