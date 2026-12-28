/**
 * A tab's views menu on an underline tab row (components/ui/Tabs): which
 * tabs offer one, what it lists, and how arrow keys move through a menu.
 * Pure, so scripts/verify-navigation.ts checks it alone.
 */

export interface TabViewOption {
  key: string;
  label: string;
}

export interface TabViewMenuItem extends TabViewOption {
  /** The view open now: only on the open tab. */
  current: boolean;
}

/**
 * The views a tab's menu lists, the open one marked, or null when the tab
 * has fewer than two views the viewer can open (no chevron, no menu).
 */
export function tabViewMenu(
  views: readonly TabViewOption[] | undefined,
  { tabOpen, activeView }: { tabOpen: boolean; activeView?: string },
): TabViewMenuItem[] | null {
  if (!views || views.length < 2) return null;
  return views.map((view) => ({ ...view, current: tabOpen && view.key === activeView }));
}

/**
 * The menu item a key moves focus to: ArrowDown and ArrowUp wrap, Home and
 * End jump to the ends; -1 for any other key or an empty menu.
 */
export function stepMenu(index: number, key: string, length: number): number {
  if (length === 0) return -1;
  if (key === 'ArrowDown') return index < 0 ? 0 : (index + 1) % length;
  if (key === 'ArrowUp') return index < 0 ? length - 1 : (index - 1 + length) % length;
  if (key === 'Home') return 0;
  if (key === 'End') return length - 1;
  return -1;
}
