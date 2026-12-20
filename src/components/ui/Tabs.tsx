'use client';

import { useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { Check, ChevronDown, type LucideIcon } from 'lucide-react';
import { LivePulse } from '@/components/ui/LivePulse';
import { CountBadge } from '@/components/ui/CountBadge';
import { useIntent } from '@/lib/reads';
import { Popover } from '@/components/ui/Popover';
import { fitTabs } from '@/lib/tab-overflow';
import { overflowEntries, stepMenu, tabViewMenu } from '@/lib/tab-views';

/**
 * A page's sections (DESIGN.md Rule 3): an underline tab strip, so it never
 * reads as one more segmented control beside a view switch. Arrow keys, Home
 * and End move between tabs (roving tabindex), as the ARIA tabs pattern
 * expects. A row too narrow for every tab keeps what fits, the open tab
 * always among them, and puts the rest under More (lib/tab-overflow), so tabs
 * never slide off a phone's screen. Each panel takes `role="tabpanel"`, `id={tabPanelId(prefix, key)}`
 * and `aria-labelledby={tabId(prefix, key)}`.
 *
 * A tab with two or more `views` (and `onViewChange` set) shows a chevron
 * beside its label: the label opens the tab as usual, the chevron (or
 * ArrowDown on the focused tab) opens a menu of its views, the open one
 * marked, to jump straight to one. On a narrow row More lists a hidden
 * tab's views indented under it (lib/tab-views).
 *
 * For two to four views or states inside a section, use `SubNav` below.
 */

export interface TabItem<K extends string> {
  key: K;
  label: string;
  /** Small count after the label, e.g. open tasks. Hidden when 0 or absent. */
  count?: number;
  /** Shows the live pulse after the label, e.g. Time tracking while your timer runs. */
  live?: boolean;
  /** Says what the live pulse means, for screen readers. */
  liveLabel?: string;
  /** A count badge after the label (CountBadge), e.g. unread tasks; hidden at 0. */
  badge?: { count: number; label: string };
  /** Warms what the tab reads (reads.ts) when the pointer rests on it or it takes focus. */
  warm?: () => void;
  /** The views inside the tab the viewer can open, in order; two or more give it a views menu. */
  views?: TabView[];
}

export interface TabView {
  key: string;
  label: string;
  /** Warms what the view reads (reads.ts) when the pointer rests on its menu item. */
  warm?: () => void;
}

export const tabId = (prefix: string, key: string) => `${prefix}-tab-${key}`;
export const tabPanelId = (prefix: string, key: string) => `${prefix}-panel-${key}`;

export function Tabs<K extends string>({ tabs, active, onChange, activeView, onViewChange, label, scrollable = false, idPrefix = 'page' }: {
  tabs: TabItem<K>[];
  /** Keep every destination on a horizontally scrollable strip. */
  scrollable?: boolean;
  active: K;
  onChange: (key: K) => void;
  /** The open view inside the open tab, marked in its views menu. */
  activeView?: string;
  /** Opens a view picked from a tab's views menu; without it no tab shows a menu. */
  onViewChange?: (view: string, tab: K) => void;
  /** Names the tab list for screen readers. */
  label: string;
  /** Prefix for the tab and panel ids; unique on the page. */
  idPrefix?: string;
}) {
  const refs = useRef<Partial<Record<string, HTMLButtonElement | null>>>({});
  const intent = useIntent();
  const rowRef = useRef<HTMLDivElement>(null);
  const measureRef = useRef<HTMLDivElement>(null);
  const moreRef = useRef<HTMLButtonElement>(null);
  const [moreOpen, setMoreOpen] = useState(false);
  // The tab whose views menu is open, and the element it hangs from (that tab and its chevron).
  const [viewsOpen, setViewsOpen] = useState<K | null>(null);
  const viewsAnchorRef = useRef<HTMLElement | null>(null);
  const wrapRefs = useRef<Partial<Record<string, HTMLDivElement | null>>>({});
  const menuRef = useRef<HTMLDivElement>(null);
  const menuOf = (tab: TabItem<K>) => (onViewChange ? tabViewMenu(tab.views, { tabOpen: tab.key === active, activeView }) : null);
  // Which tabs sit in the row (fitTabs); null until measured: every tab, as the server drew it.
  const [shownKeys, setShownKeys] = useState<string[] | null>(null);
  const activeIndex = tabs.findIndex((tab) => tab.key === active);
  const tabsKey = tabs.map((tab) => `${tab.key}:${tab.label}:${tab.count ?? ''}:${tab.badge?.count ?? ''}:${tab.live ? 1 : 0}:${menuOf(tab) ? tab.views?.length : 0}`).join('|');

  // A row too narrow for every tab (a phone) keeps what fits and puts the rest under More,
  // so tabs never slide off screen. The open tab always stays in the row.
  useLayoutEffect(() => {
    const row = rowRef.current;
    const measure = measureRef.current;
    if (row && scrollable) {
      const button = refs.current[active];
      if (!button) return;
      // Keep the current view in sight on rotation and when the sidebar opens.
      // Observe geometry only, so a person can still scroll to another tab.
      const reveal = () => {
        if (!row.clientWidth) return;
        const edge = row.getBoundingClientRect();
        const tab = button.getBoundingClientRect();
        if (tab.left < edge.left) row.scrollLeft += tab.left - edge.left - 12;
        else if (tab.right > edge.right) row.scrollLeft += tab.right - edge.right + 12;
      };
      reveal();
      const observer = new ResizeObserver(reveal);
      observer.observe(row);
      observer.observe(button);
      return () => observer.disconnect();
    }
    if (!row || !measure) return;
    const fit = () => {
      const items = [...measure.querySelectorAll<HTMLElement>('[data-measure-tab]')];
      const more = measure.querySelector<HTMLElement>('[data-measure-more]');
      const shown = fitTabs({
        widths: items.map((item) => item.offsetWidth),
        moreWidth: more?.offsetWidth ?? 0,
        available: row.clientWidth,
        activeIndex,
        gap: TAB_GAP,
      });
      const keys = shown.map((index) => tabs[index]?.key).filter(Boolean) as string[];
      setShownKeys((prev) => (prev && prev.join('|') === keys.join('|') ? prev : keys));
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(row);
    return () => observer.disconnect();
    // tabsKey stands for tabs: a new array each render with the same tabs must not re-measure.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tabsKey, activeIndex, scrollable, active]);

  const visible = !scrollable && shownKeys ? tabs.filter((tab) => shownKeys.includes(tab.key)) : tabs;
  const hidden = !scrollable && shownKeys ? tabs.filter((tab) => !shownKeys.includes(tab.key)) : [];
  const hiddenBadges = hidden.reduce((sum, tab) => sum + (tab.badge?.count ?? 0), 0);

  const choose = (key: K) => {
    onChange(key);
    // A tab chosen from More (or by arrow key) moves into the row: focus it once it is drawn.
    requestAnimationFrame(() => refs.current[key]?.focus());
  };

  const openViews = (key: K) => {
    viewsAnchorRef.current = wrapRefs.current[key] ?? null;
    setMoreOpen(false);
    setViewsOpen(key);
    // Focus the open view's item (or the first) once the menu is drawn.
    requestAnimationFrame(() => requestAnimationFrame(() => {
      const items = [...(menuRef.current?.querySelectorAll<HTMLElement>('[role^="menuitem"]') ?? [])];
      (items.find((item) => item.getAttribute('aria-checked') === 'true') ?? items[0])?.focus();
    }));
  };
  // Closing a menu that held focus (Escape, a click outside) puts focus back on the tab.
  const closeViews = () => {
    const key = viewsOpen;
    const hadFocus = !!menuRef.current?.contains(document.activeElement);
    setViewsOpen(null);
    if (key && hadFocus) refs.current[key]?.focus();
  };
  const pickView = (view: string, key: K) => {
    setViewsOpen(null);
    setMoreOpen(false);
    onViewChange?.(view, key);
    requestAnimationFrame(() => refs.current[key]?.focus());
  };
  // Up, Down, Home and End move through a menu's items.
  const onMenuKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const items = [...e.currentTarget.querySelectorAll<HTMLElement>('[role^="menuitem"]')];
    const next = stepMenu(items.indexOf(document.activeElement as HTMLElement), e.key, items.length);
    if (next === -1) return;
    e.preventDefault();
    items[next]?.focus();
  };

  // Tab leaves a views menu the way Escape does: it closes and focus returns to its tab.
  const onViewsMenuKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Tab' && viewsOpen) {
      e.preventDefault();
      const key = viewsOpen;
      setViewsOpen(null);
      refs.current[key]?.focus();
      return;
    }
    onMenuKeyDown(e);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>, index: number) => {
    if (e.key === 'ArrowDown' && menuOf(tabs[index])) {
      e.preventDefault();
      openViews(tabs[index].key);
      return;
    }
    let next = -1;
    if (e.key === 'ArrowRight') next = (index + 1) % tabs.length;
    else if (e.key === 'ArrowLeft') next = (index - 1 + tabs.length) % tabs.length;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = tabs.length - 1;
    if (next === -1) return;
    e.preventDefault();
    refs.current[tabs[next].key]?.focus();
    choose(tabs[next].key);
  };

  const content = (tab: TabItem<K>, selected: boolean) => (
    <>
      {tab.label}
      {tab.live && <LivePulse label={tab.liveLabel ?? 'Live'} />}
      {tab.badge && <CountBadge count={tab.badge.count} label={tab.badge.label} />}
      {!!tab.count && (
        <span className={`text-xs tabular-nums ${selected ? 'text-zinc-300' : 'text-zinc-500'}`}>
          {tab.count}
        </span>
      )}
    </>
  );

  // The hairline is on the wrapper. The strip reaches 1px down over it
  // (-mb-px pb-px), so each underline still covers the hairline but stays
  // inside the strip.
  return (
    <div className="relative border-b border-white/[0.08]">
      {/* Every tab and More at their natural width, unseen: what fitTabs measures. */}
      {!scrollable && <div ref={measureRef} aria-hidden="true" className="pointer-events-none invisible absolute left-0 top-0 flex h-0 max-w-full overflow-hidden whitespace-nowrap" style={{ gap: TAB_GAP }}>
        {tabs.map((tab) => (
          <span key={tab.key} data-measure-tab="" className="flex flex-shrink-0">
            <span className={`${TAB_CLASS} ${menuOf(tab) ? 'pr-1' : ''}`}>{content(tab, false)}</span>
            {menuOf(tab) && <span className={CHEVRON_CLASS}><ChevronDown size={14} /></span>}
          </span>
        ))}
        <span data-measure-more="" className={`${TAB_CLASS} flex-shrink-0`}>More<ChevronDown size={14} /></span>
      </div>}
      <div
        ref={rowRef}
        role="tablist"
        aria-label={label}
        className={`flex items-end -mb-px pb-px ${scrollable ? 'overflow-x-auto overscroll-x-contain [scrollbar-width:none]' : 'overflow-hidden'}`}
        style={{ gap: TAB_GAP }}
      >
        {visible.map((tab) => {
          const selected = tab.key === active;
          const index = tabs.indexOf(tab);
          const menu = menuOf(tab);
          const menuOpen = viewsOpen === tab.key;
          return (
            // The tab and its chevron share one underline; role="presentation" keeps the tab list's children tabs.
            <div
              key={tab.key}
              ref={(el) => { wrapRefs.current[tab.key] = el; }}
              role="presentation"
              className="relative flex flex-shrink-0 items-stretch"
            >
              <button
                ref={(el) => { refs.current[tab.key] = el; }}
                type="button"
                role="tab"
                id={tabId(idPrefix, tab.key)}
                aria-selected={selected}
                aria-controls={tabPanelId(idPrefix, tab.key)}
                aria-keyshortcuts={menu ? 'ArrowDown' : undefined}
                tabIndex={selected ? 0 : -1}
                onClick={() => { setViewsOpen(null); onChange(tab.key); }}
                onKeyDown={(e) => onKeyDown(e, index)}
                {...(tab.warm && !selected ? intent(tab.warm) : {})}
                className={`${TAB_CLASS} ${menu ? 'pr-1' : ''} rounded-t-md transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand-500 ${
                  selected ? 'text-white' : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                {content(tab, selected)}
              </button>
              {menu && (
                // Reached by ArrowDown on the tab, so it stays out of the Tab order.
                <button
                  type="button"
                  tabIndex={-1}
                  aria-label={`${tab.label} views`}
                  aria-haspopup="menu"
                  aria-expanded={menuOpen}
                  onClick={() => (menuOpen ? setViewsOpen(null) : openViews(tab.key))}
                  className={`${CHEVRON_CLASS} rounded-t-md transition-colors focus:outline-none ${
                    menuOpen || selected ? 'text-zinc-300 hover:text-white' : 'text-zinc-500 hover:text-zinc-200'
                  }`}
                >
                  <ChevronDown size={14} aria-hidden="true" className={`transition-transform ${menuOpen ? 'rotate-180' : ''}`} />
                </button>
              )}
              <span
                aria-hidden="true"
                className={`pointer-events-none absolute inset-x-2 -bottom-px h-0.5 rounded-full transition-colors ${selected ? 'bg-brand-400' : 'bg-transparent'}`}
              />
            </div>
          );
        })}
        {hidden.length > 0 && (
          <button
            ref={moreRef}
            type="button"
            aria-haspopup="menu"
            aria-expanded={moreOpen}
            onClick={() => { setViewsOpen(null); setMoreOpen((open) => !open); }}
            className={`${TAB_CLASS} flex-shrink-0 rounded-t-md text-zinc-400 transition-colors hover:text-zinc-200 focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand-500`}
          >
            More
            {hiddenBadges > 0 && <CountBadge count={hiddenBadges} label={`${hiddenBadges} more under More`} />}
            <ChevronDown size={14} aria-hidden="true" className={`transition-transform ${moreOpen ? 'rotate-180' : ''}`} />
          </button>
        )}
      </div>
      <Popover
        anchorRef={moreRef}
        open={moreOpen && hidden.length > 0}
        onClose={() => setMoreOpen(false)}
        width={208}
        className="rounded-lg border border-white/10 bg-surface-overlay py-1 shadow-[0_16px_48px_-12px_rgba(0,0,0,0.7)]"
      >
        <div onKeyDown={onMenuKeyDown}>
          {(() => {
            const entries = overflowEntries(hidden.map((tab) => ({ key: tab.key, views: menuOf(tab) ? tab.views : undefined })));
            const viewItem = (tabKey: K, option: { key: string; label: string }) => {
              const view = tabs.find((t) => t.key === tabKey)?.views?.find((v) => v.key === option.key);
              return (
                <button
                  key={`${tabKey}/${option.key}`}
                  type="button"
                  role="menuitem"
                  onClick={() => pickView(option.key, tabKey)}
                  {...(view?.warm ? intent(view.warm) : {})}
                  className={`${MENU_ITEM_CLASS} pl-6 pr-3 text-zinc-200`}
                >
                  {option.label}
                </button>
              );
            };
            return entries.flatMap((entry) => {
              if (entry.kind === 'view') return [];
              const tab = hidden.find((t) => t.key === entry.tab)!;
              if (!entry.grouped) {
                return [(
                  <button
                    key={tab.key}
                    type="button"
                    role="menuitem"
                    onClick={() => { setMoreOpen(false); choose(tab.key); }}
                    className={`${MENU_ITEM_CLASS} gap-1.5 px-3 text-zinc-200`}
                  >
                    {content(tab, false)}
                  </button>
                )];
              }
              // A heading over its views, named for screen readers by the group: the first view opens what the tab would.
              return [(
                <div key={tab.key} role="group" aria-label={tab.label}>
                  <div role="presentation" className="flex items-center gap-1.5 px-3 pb-1 pt-2 text-sm font-medium text-zinc-500">
                    {content(tab, false)}
                  </div>
                  {entries.flatMap((e) => (e.kind === 'view' && e.tab === tab.key ? [viewItem(tab.key, e.view)] : []))}
                </div>
              )];
            });
          })()}
        </div>
      </Popover>
      <Popover
        anchorRef={viewsAnchorRef}
        open={viewsOpen !== null}
        onClose={closeViews}
        align="start"
        width={208}
        className="rounded-lg border border-white/10 bg-surface-overlay py-1 shadow-[0_16px_48px_-12px_rgba(0,0,0,0.7)]"
      >
        <div ref={menuRef} onKeyDown={onViewsMenuKeyDown}>
          {(() => {
            const tab = tabs.find((t) => t.key === viewsOpen);
            const menu = tab && menuOf(tab);
            if (!tab || !menu) return null;
            return menu.map((item) => {
              const warm = tab.views?.find((v) => v.key === item.key)?.warm;
              return (
                <button
                  key={item.key}
                  type="button"
                  role="menuitemradio"
                  aria-checked={item.current}
                  tabIndex={-1}
                  onClick={() => pickView(item.key, tab.key)}
                  {...(warm && !item.current ? intent(warm) : {})}
                  className={`${MENU_ITEM_CLASS} justify-between gap-3 px-3 ${item.current ? 'text-white' : 'text-zinc-200'}`}
                >
                  {item.label}
                  {item.current && <Check size={14} aria-hidden="true" className="text-brand-400" />}
                </button>
              );
            });
          })()}
        </div>
      </Popover>
    </div>
  );
}

/** The space between tabs, in px (gap-1). */
const TAB_GAP = 4;
const TAB_CLASS = 'relative flex items-center gap-1.5 whitespace-nowrap px-3 pt-2 pb-2.5 text-sm font-medium';
/** A tab's views chevron: the tab's own vertical padding, so it centres on the label. */
const CHEVRON_CLASS = 'flex items-center pl-0.5 pr-3 pt-2 pb-2.5';
const MENU_ITEM_CLASS = 'flex w-full items-center py-2 text-left text-sm transition-colors hover:bg-white/[0.06] focus:outline-none focus-visible:bg-white/[0.06]';

export interface SubNavItem<K extends string> {
  key: K;
  label: string;
  count?: number;
  icon?: LucideIcon;
  /** Shown from sm up; phones show the icon alone when one is set. */
  hideLabelOnMobile?: boolean;
  /** Warms what the view reads (reads.ts) when the pointer rests on it or it takes focus. */
  warm?: () => void;
}

/**
 * Two to four views or states within one section (DESIGN.md Rule 3): a
 * segmented control, so it reads as a level below the underline tab bar.
 * Arrow keys move between the options.
 */
export function SubNav<K extends string>({ items, active, onChange, label, size = 'md' }: {
  /** Use sm for narrower labels in an icon toolbar. Both sizes keep the full control height. */
  size?: 'sm' | 'md';
  items: SubNavItem<K>[];
  active: K;
  onChange: (key: K) => void;
  label: string;
}) {
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const intent = useIntent(active);
  // A filter can open another view, such as FYI. Keep a keyboard entry
  // point without announcing a visible tab as selected in that case.
  const focusIndex = Math.max(0, items.findIndex(item => item.key === active));
  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>, index: number) => {
    let next = -1;
    if (e.key === 'ArrowRight') next = (index + 1) % items.length;
    else if (e.key === 'ArrowLeft') next = (index - 1 + items.length) % items.length;
    if (next === -1) return;
    e.preventDefault();
    refs.current[next]?.focus();
    onChange(items[next].key);
  };
  return (
    <div className={size === 'sm' ? 'seg-track seg-compact' : 'seg-track'} role="tablist" aria-label={label}>
      {items.map((item, index) => (
        <button
          key={item.key}
          ref={(el) => { refs.current[index] = el; }}
          type="button"
          role="tab"
          aria-selected={item.key === active}
          tabIndex={index === focusIndex ? 0 : -1}
          aria-label={item.icon && item.hideLabelOnMobile ? item.label : undefined}
          onClick={() => onChange(item.key)}
          onKeyDown={(e) => onKeyDown(e, index)}
          {...(item.warm && item.key !== active ? intent(item.warm) : {})}
          className={`seg-item flex items-center gap-1.5 whitespace-nowrap ${item.key === active ? 'is-active' : ''}`}
        >
          {item.icon && <item.icon size={size === 'sm' ? 14 : 16} aria-hidden="true" />}
          <span className={item.icon && item.hideLabelOnMobile ? 'hidden sm:inline' : undefined}>{item.label}</span>
          {!!item.count && <span className="text-xs tabular-nums text-zinc-400">{item.count}</span>}
        </button>
      ))}
    </div>
  );
}
