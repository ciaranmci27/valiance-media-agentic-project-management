'use client';

import type { ReactNode } from 'react';
import { Search, Menu } from 'lucide-react';
import { useApp } from '@/lib/store';
import { Avatar } from '@/components/ui/Avatar';
import { TextInput } from '@/components/ui/inputs/TextInput';
import { FilterButton, FilterOption, FilterSection } from '@/components/ui/FilterButton';
import { sentenceCase } from '@/components/ui/Pill';

interface HeaderProps {
  title: ReactNode;
  subtitle?: ReactNode;
  actions?: ReactNode;
  searchPlaceholder?: string;
  showFilters?: boolean;
  /** Let a long title wrap instead of truncating (a task's title). */
  wrapTitle?: boolean;
}

/**
 * Integrated page header — lives in the content flow (no sticky chrome bar).
 * Title + subtitle on the left, search + page actions on the right. Every page
 * renders this, so the header is consistent across the app. Global chrome
 * (notifications, user) lives in the sidebar, not here.
 */
export function Header({ title, subtitle, actions, searchPlaceholder, showFilters = false, wrapTitle = false }: HeaderProps) {
  const { filters, setFilters, team, tasks } = useApp();

  const statusOptions = ['backlog', 'todo', 'in_progress', 'in_review', 'done'];
  const priorityOptions = ['low', 'medium', 'high', 'urgent'];
  const allTags = Array.from(new Set(tasks.flatMap(t => t.tags))).sort();

  const toggleFilter = (type: 'status' | 'priority', value: string) => {
    const current = filters[type];
    const updated = current.includes(value) ? current.filter(v => v !== value) : [...current, value];
    setFilters({ ...filters, [type]: updated });
  };

  const clearFilters = () => setFilters({ status: [], priority: [], assigneeIds: [], tags: [], search: '' });
  const activeCount = filters.status.length + filters.priority.length + filters.assigneeIds.length + filters.tags.length;

  return (
    <div className="px-4 lg:px-6 pt-3 sm:pt-5 lg:pt-7 pb-1">
      <div className={`flex flex-wrap justify-between gap-2 sm:gap-3 lg:gap-4 ${wrapTitle ? 'items-start' : 'items-center'}`}>
        <div className={`flex gap-3 min-w-0 ${wrapTitle ? 'flex-1 basis-40 items-start' : 'items-center'}`}>
          <button
            onClick={() => window.dispatchEvent(new Event('open-sidebar'))}
            className="lg:hidden p-2 -ml-2 rounded-lg text-zinc-400 hover:text-white hover:bg-white/[0.06] transition-colors flex-shrink-0"
            aria-label="Open menu"
          >
            <Menu size={20} />
          </button>
          <div className={`min-w-0 ${wrapTitle ? 'flex-1' : ''}`}>
            <h1 className={`text-2xl lg:text-title font-bold text-white tracking-tight leading-tight ${wrapTitle ? 'break-words' : 'truncate'}`}>{title}</h1>
            {subtitle && <div className="text-sm text-zinc-400 mt-1">{subtitle}</div>}
          </div>
        </div>

        <div className="flex max-w-full flex-wrap items-center gap-2 lg:gap-3 empty:hidden">
          {searchPlaceholder && (
            <div className="hidden md:block w-44 lg:w-64">
              <TextInput
                type="search"
                placeholder={searchPlaceholder}
                value={filters.search}
                onChange={v => setFilters({ ...filters, search: v })}
                leftIcon={Search}
                size="default"
              />
            </div>
          )}

          {showFilters && (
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
          )}

          {actions}
        </div>
      </div>

      {/* Mobile search */}
      {searchPlaceholder && (
        <div className="md:hidden mt-3">
          <TextInput
            type="search"
            placeholder={searchPlaceholder}
            value={filters.search}
            onChange={v => setFilters({ ...filters, search: v })}
            leftIcon={Search}
            size="default"
          />
        </div>
      )}
    </div>
  );
}
