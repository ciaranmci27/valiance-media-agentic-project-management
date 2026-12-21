'use client';

import { useMemo, type ReactNode } from 'react';
import Link from 'next/link';
import { ChevronLeft, Search, Menu, Plus } from 'lucide-react';
import { useApp } from '@/lib/store';
import type { IntentHandlers } from '@/lib/reads';
import { Avatar } from '@/components/ui/Avatar';
import { Button } from '@/components/ui/Button';
import { TextInput } from '@/components/ui/inputs/TextInput';
import { FilterButton, FilterOption, FilterSection } from '@/components/ui/FilterButton';
import { sentenceCase } from '@/components/ui/Pill';

interface HeaderProps {
  title: ReactNode;
  /** One sentence about the open page. Custom extensions can omit it. */
  subtitle: string | undefined;
  /** Visible sibling tabs. Reserve the tallest caption at this exact width and text size. */
  subtitleOptions?: readonly string[];
  back?: ReactNode;
  /** One short action beside the title, such as New or a page menu. */
  titleAction?: ReactNode;
  /** Secondary controls and menus. Keep counts and status with the content they describe. */
  actions?: ReactNode;
  /** The last control in the toolbar, in both visual and keyboard order. */
  primaryAction?: ReactNode;
  /** Accessible search scope. The adjacent title supplies it visually. */
  searchPlaceholder?: string;
  showFilters?: boolean;
  /** Let a long title wrap instead of truncating (a task's title). */
  wrapTitle?: boolean;
}

/** The description stays with its title. The toolbar can move as a unit. */
export function Header({ title, subtitle, subtitleOptions, back, titleAction, actions, primaryAction, searchPlaceholder, showFilters = false, wrapTitle = false }: HeaderProps) {
  return (
    <header className="@container/page px-4 lg:px-6 pt-3 sm:pt-5 lg:pt-7 pb-1">
      {back && <div className="grid min-w-0 grid-cols-1 justify-items-start text-sm [&>*]:mb-2">{back}</div>}
      <div className="flex flex-wrap items-center justify-between gap-x-5 gap-y-3">
        <div className="min-w-0 basis-full sm:flex-1 sm:basis-72">
          <div className={`page-title-row flex min-w-0 gap-3 ${wrapTitle ? 'items-start' : 'items-center'}`}>
            <button
              type="button"
              onClick={() => window.dispatchEvent(new Event('open-sidebar'))}
              className="lg:hidden p-2 -ml-2 rounded-lg text-zinc-400 hover:text-white hover:bg-white/[0.06] transition-colors flex-shrink-0"
              aria-label="Open menu"
            >
              <Menu size={20} />
            </button>
            <h1 className={`min-w-0 text-2xl lg:text-title font-bold text-white tracking-tight leading-tight ${wrapTitle ? 'flex-1 wrap-anywhere max-lg:pt-0.5' : 'truncate'}`}>{title}</h1>
            {titleAction && <div className="page-actions ml-auto flex shrink-0 items-center empty:hidden">{titleAction}</div>}
          </div>
          {subtitle && (
            <div className="mt-1 grid grid-cols-1 pl-10 text-sm text-zinc-400 lg:pl-0">
              <p className="col-start-1 row-start-1">{subtitle}</p>
              {subtitleOptions?.map(option => (
                <span key={option} aria-hidden="true" data-caption={option}
                  className="invisible col-start-1 row-start-1 select-none before:content-[attr(data-caption)]" />
              ))}
            </div>
          )}
        </div>
        <div className={`page-actions flex max-w-full items-center gap-2 empty:hidden ${searchPlaceholder ? 'w-full @4xl/page:w-auto' : 'flex-wrap'}`}>
          {searchPlaceholder && <HeaderSearch placeholder={searchPlaceholder} />}
          {showFilters && <HeaderFilters />}
          {actions}
          {primaryAction}
        </div>
      </div>
    </header>
  );
}

export function HeaderBack({ href, children }: { href: string; children: string }) {
  return (
    <Link href={href} className="inline-flex min-h-7 max-w-full items-center gap-1 rounded-md pr-1 text-sm text-zinc-400 transition-colors hover:text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500">
      <ChevronLeft size={16} className="shrink-0" aria-hidden="true" />
      <span className="truncate">{children}</span>
    </Link>
  );
}

/** The current collection supplies the noun visually. Keep it in the accessible name. */
export function HeaderCreate({ noun, ...target }: { noun: string } & Partial<IntentHandlers> & (
  { href: string } | { onClick: () => void }
)) {
  return (
    <Button {...target} aria-label={`New ${noun}`} icon={<Plus size={16} aria-hidden="true" />}>
      New
    </Button>
  );
}

function HeaderSearch({ placeholder }: { placeholder: string }) {
  const { filters, setFilters } = useApp();
  return (
    <div className="min-w-0 w-44 grow @5xl/page:w-56">
      <TextInput
        type="search"
        aria-label={placeholder}
        placeholder="Search"
        value={filters.search}
        onChange={v => setFilters({ ...filters, search: v })}
        leftIcon={Search}
        size="default"
      />
    </div>
  );
}

function HeaderFilters() {
  const { filters, setFilters, team, tasks } = useApp();

  const statusOptions = ['backlog', 'todo', 'in_progress', 'in_review', 'done'];
  const priorityOptions = ['low', 'medium', 'high', 'urgent'];
  const allTags = useMemo(() => Array.from(new Set(tasks.flatMap(t => t.tags))).sort(), [tasks]);

  const toggleFilter = (type: 'status' | 'priority', value: string) => {
    const current = filters[type];
    const updated = current.includes(value) ? current.filter(v => v !== value) : [...current, value];
    setFilters({ ...filters, [type]: updated });
  };

  const clearFilters = () => setFilters({ status: [], priority: [], assigneeIds: [], tags: [], search: '' });
  const activeCount = filters.status.length + filters.priority.length + filters.assigneeIds.length + filters.tags.length;

  return (
    <FilterButton activeCount={activeCount} onClear={clearFilters}>
      <FilterSection label="Status">
        {statusOptions.map(status => (
          <FilterOption key={status} selected={filters.status.includes(status)} onToggle={() => toggleFilter('status', status)}>
            {sentenceCase(status)}
          </FilterOption>
        ))}
      </FilterSection>
      <FilterSection label="Priority">
        {priorityOptions.map(priority => (
          <FilterOption key={priority} selected={filters.priority.includes(priority)} onToggle={() => toggleFilter('priority', priority)}>
            {sentenceCase(priority)}
          </FilterOption>
        ))}
      </FilterSection>
      <FilterSection label="Assignee">
        {team.slice(0, 4).map(member => (
          <FilterOption
            key={member.id}
            selected={filters.assigneeIds.includes(member.id)}
            onToggle={() => {
              const current = filters.assigneeIds;
              const updated = current.includes(member.id) ? current.filter(id => id !== member.id) : [...current, member.id];
              setFilters({ ...filters, assigneeIds: updated });
            }}
          >
            <Avatar name={member.name} src={member.avatar || undefined} size="xs" />
            <span>{member.name.split(' ')[0]}</span>
          </FilterOption>
        ))}
      </FilterSection>
      {allTags.length > 0 && (
        <FilterSection label="Tags">
          {allTags.slice(0, 8).map(tag => (
            <FilterOption
              key={tag}
              selected={filters.tags.includes(tag)}
              onToggle={() => {
                const current = filters.tags;
                const updated = current.includes(tag) ? current.filter(t => t !== tag) : [...current, tag];
                setFilters({ ...filters, tags: updated });
              }}
            >
              {tag}
            </FilterOption>
          ))}
        </FilterSection>
      )}
    </FilterButton>
  );
}
