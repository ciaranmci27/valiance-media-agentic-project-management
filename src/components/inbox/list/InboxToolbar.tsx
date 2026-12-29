'use client';

import { useState } from 'react';
import { Filter, Paperclip, Search, SquareCheck, Video, X, type LucideIcon } from 'lucide-react';
import { ICONS } from '@/lib/icons';
import { FilterButton, FilterOption, FilterSection } from '@/components/ui/FilterButton';
import { IconButton } from '@/components/ui/IconButton';
import { TextInput } from '@/components/ui/inputs/TextInput';
import { RowActionsMenu, type RowAction } from '@/components/ui/RowActionsMenu';
import { SubNav } from '@/components/ui/Tabs';
import { Tooltip } from '@/components/ui/Tooltip';
import { INBOX_TAB_LABELS, type InboxFilter, type InboxTab, type InboxTabCounts } from '@/lib/communications/inbox-types';
import { MORE_PLACES, NAV_VIEWS, PLACE_WORDS, filterChoices } from './row-words';

const FILTER_ICONS: Partial<Record<InboxFilter, LucideIcon>> = { meetings: Video, attachments: Paperclip };

/** A choice of one, or none, among things with a name: a project, an inbox. */
export interface PickOne {
  label: string;
  value: string;
  options: { id: string; name: string }[];
  onChange: (id: string) => void;
}

interface InboxToolbarProps {
  tab: InboxTab;
  onTab: (tab: InboxTab) => void;
  onWarmTab: (tab: InboxTab) => void;
  filter: InboxFilter | null;
  onFilter: (filter: InboxFilter | null) => void;
  onClearFilters: () => void;
  counts: InboxTabCounts | undefined;
  /** Inside one project, which has no "No project". */
  inProject: boolean;
  picks: PickOne[];
  /** The list's own search; null when the page around it has the box. */
  search: { text: string; onChange: (text: string) => void; open: boolean; onOpen: (open: boolean) => void } | null;
  /** Whether rows are being ticked; null when there are none to tick. */
  selecting: boolean | null;
  onSelect: () => void;
  /** Null for a person who sets no mail rules. */
  onRules: (() => void) | null;
}

/** The three views, search, the filter and the rest, on one line. */
export function InboxToolbar({ tab, onTab, onWarmTab, filter, onFilter, onClearFilters, counts, inProject, picks, search, selecting, onSelect, onRules }: InboxToolbarProps) {
  const [refocus, setRefocus] = useState(false);
  const closeSearch = () => {
    search?.onChange('');
    search?.onOpen(false);
    setRefocus(true);
  };
  const place = (MORE_PLACES as readonly InboxTab[]).includes(tab);
  const active = Number(!!filter) + Number(place) + picks.filter((pick) => pick.value).length;
  const menu: RowAction[] = [
    ...(selecting === null ? [] : [{ label: selecting ? 'Stop selecting' : 'Select emails', icon: <SquareCheck size={14} aria-hidden="true" />, onClick: onSelect }]),
    ...(onRules ? [{ label: 'Mail rules', icon: <Filter size={14} aria-hidden="true" />, onClick: onRules }] : []),
  ];
  const typing = !!search && (search.open || !!search.text);
  return (
    <div className="flex shrink-0 items-center gap-1 border-b border-white/[0.06] px-1 py-2 max-[360px]:gap-0.5 sm:p-3">
      {typing ? (
        <>
          <div className="min-w-0 flex-1">
            <TextInput
              type="text"
              inputMode="search"
              value={search.text}
              onChange={search.onChange}
              placeholder="Search all email"
              leftIcon={Search}
              autoFocus={search.open && !search.text}
              aria-label="Search all email and meetings"
              onKeyDown={(event) => {
                if (event.key !== 'Escape') return;
                event.preventDefault();
                closeSearch();
              }}
            />
          </div>
          <IconButton label="Close search" icon={<X />} onClick={closeSearch} />
        </>
      ) : (
        <>
          <div className="flex min-w-0 flex-1 overflow-x-auto [scrollbar-width:none] [&>div]:min-w-max">
            <SubNav
              size="sm"
              label="Views"
              // A place opened from the filter is none of these three.
              active={place ? ('' as InboxTab) : tab}
              onChange={onTab}
              items={NAV_VIEWS.map((key) => ({ key, label: INBOX_TAB_LABELS[key], warm: () => onWarmTab(key) }))}
            />
          </div>
          {search && (
            // Closing search hands focus back to the button that opened it.
            <IconButton autoFocus={refocus} label="Search all email" icon={<Search />} onClick={() => search.onOpen(true)} />
          )}
        </>
      )}
      <FilterButton activeCount={active} onClear={onClearFilters} iconOnly="toolbar" focusPanel label="Filter email" title="Filter email">
        <FilterSection label="Show only">
          {filterChoices(filter, inProject).map(({ key, label }) => {
            const Icon = FILTER_ICONS[key];
            return (
              <FilterOption key={key} selected={filter === key} onToggle={() => onFilter(filter === key ? null : key)}>
                {Icon && <Icon size={12} aria-hidden="true" />}
                {label}
                {!!counts?.[key] && <span className="tabular-nums text-zinc-500">{counts[key]}</span>}
              </FilterOption>
            );
          })}
        </FilterSection>
        <FilterSection label="Also in">
          {MORE_PLACES.map((key) => (
            <FilterOption key={key} selected={tab === key} onToggle={() => onTab(tab === key ? 'all' : key)}>
              {PLACE_WORDS[key]}
              {!!counts?.[key] && <span className="tabular-nums text-zinc-500">{counts[key]}</span>}
            </FilterOption>
          ))}
        </FilterSection>
        {picks.filter((pick) => pick.options.length > 0).map((pick) => (
          <FilterSection key={pick.label} label={pick.label}>
            <div className="flex max-h-40 w-full flex-wrap gap-1.5 overflow-y-auto">
              {pick.options.map(({ id, name }) => (
                <FilterOption key={id} selected={pick.value === id} onToggle={() => pick.onChange(pick.value === id ? '' : id)}>{name}</FilterOption>
              ))}
            </div>
          </FilterSection>
        ))}
      </FilterButton>
      {menu.length > 0 && (
        <Tooltip content="More. Keys: J and K move, Enter opens, E is Done, X selects, ? lists them all">
          <RowActionsMenu actions={menu} triggerClassName="inline-flex h-8 w-8 items-center justify-center" label="More inbox actions" icon={<ICONS.more size={16} aria-hidden="true" />} />
        </Tooltip>
      )}
    </div>
  );
}
