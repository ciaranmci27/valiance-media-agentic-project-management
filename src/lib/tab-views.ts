/**
 * A tab's views menu on an underline tab row (components/ui/Tabs): which
 * tabs offer one, what it lists, what More lists on a narrow row, and how
 * arrow keys move through a menu. Pure, so scripts/verify-navigation.ts
 * checks it alone.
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

export type OverflowEntry<K extends string> =
  /** `grouped`: the tab has views listed under it, so it is their heading, not an item of its own. */
  | { kind: 'tab'; tab: K; grouped: boolean }
  | { kind: 'view'; tab: K; view: TabViewOption };

/**
 * What More lists for the tabs that did not fit: each tab, then its views
 * indented under it when it has more than one, so a phone can jump straight
 * to a view without opening the tab first. A tab with views listed is their
 * heading (its first view opens what the tab would).
 */
export function overflowEntries<K extends string>(
  hidden: readonly { key: K; views?: readonly TabViewOption[] }[],
): OverflowEntry<K>[] {
  return hidden.flatMap((tab) => {
    const views = tabViewMenu(tab.views, { tabOpen: false }) ?? [];
    return [
      { kind: 'tab' as const, tab: tab.key, grouped: views.length > 0 },
      ...views.map(({ key, label }) => ({ kind: 'view' as const, tab: tab.key, view: { key, label } })),
    ];
  });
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
