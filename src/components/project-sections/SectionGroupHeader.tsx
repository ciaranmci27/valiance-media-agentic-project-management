'use client';

import { useId } from 'react';
import Link from 'next/link';
import { ArrowRight, Calendar, ChevronDown, CircleAlert, LayoutTemplate, Pencil, Plus, Users } from 'lucide-react';
import { useApp } from '@/lib/store';
import { useDemo } from '@/lib/demo-context';
import { warmRead } from '@/lib/query-cache';
import { projectSectionRead } from '@/lib/reads';
import { PROJECT_SECTION_LABEL, progressLabel, progressPercent, projectSectionHref, type ProjectSectionView } from '@/lib/project-sections';
import type { SectionFacts } from '@/lib/project-rows';
import { isDateOverdue } from '@/lib/date-utils';
import { Avatar } from '@/components/ui/Avatar';
import { IconButton } from '@/components/ui/IconButton';
import { Tooltip } from '@/components/ui/Tooltip';
import { ProjectSectionStatusPill, shortDay } from './ProjectSectionBits';

/**
 * A section's row in the project's list: what it is, how it stands, whose it
 * is, how far along, when it is due and what comes next. Pressing the row
 * folds or opens its tasks, the arrow opens its own page. Sections made by
 * hand and ones a template started look and work the same.
 */
export function SectionGroupHeader({ section, facts, matching, open, onToggle, onAdd, onEdit }: {
  section: ProjectSectionView;
  facts: SectionFacts;
  /** While filters are on: how many of its tasks match. */
  matching: number | null;
  open: boolean;
  onToggle: () => void;
  onAdd?: () => void;
  onEdit?: () => void;
}) {
  const { team } = useApp();
  const { isDemoMode } = useDemo();
  const id = useId();
  const { owner } = section;
  const member = owner?.kind === 'member' ? team.find(m => m.id === owner.id) : undefined;
  const done = section.status === 'done';
  const late = !done && !!section.target_date && isDateOverdue(section.target_date);
  const percent = progressPercent(facts);
  const { next } = facts;
  const nextDate = next && (next.due_date || next.start_date);
  const nextLate = !!next?.due_date && isDateOverdue(next.due_date);
  const issues = section.open_issue_count ?? 0;
  const warm = () => void warmRead(projectSectionRead(section.project_id, section.id, isDemoMode));

  const target = section.target_date && (
    <span className={`flex items-center gap-1 whitespace-nowrap ${late ? 'text-red-300' : ''}`}>
      <Calendar size={13} aria-hidden="true" />
      <span className="sr-only">{late ? 'Past its target date, ' : 'Target date '}</span>
      {shortDay(section.target_date)}
    </span>
  );
  const ownerFace = owner && (owner.kind === 'member'
    ? <Avatar name={owner.name} src={member?.avatar || undefined} size="xs" />
    : <Users size={14} aria-hidden="true" />);

  return (
    <div className="flex items-center gap-1 border-b border-white/[0.08] bg-white/[0.02] pr-2">
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        aria-labelledby={id + 'name'}
        aria-describedby={id + 'facts'}
        className="flex min-w-0 flex-1 items-center gap-2.5 px-4 py-3 text-left transition-colors hover:bg-white/[0.03] focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-brand-500"
      >
        <ChevronDown size={14} className={`shrink-0 self-start mt-1 text-zinc-500 transition-transform motion-reduce:transition-none ${open ? '' : '-rotate-90'}`} aria-hidden="true" />
        <span className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
            <span id={id + 'name'} className="min-w-0 break-words text-sm font-semibold text-white">{section.name}</span>
            <ProjectSectionStatusPill section={section} />
            {facts.fromTemplate && (
              <span className="inline-flex items-center gap-1 whitespace-nowrap text-xs text-zinc-500">
                <LayoutTemplate size={12} aria-hidden="true" />
                <span className="max-md:sr-only">From template</span>
              </span>
            )}
          </span>
          <span id={id + 'facts'} className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-xs text-zinc-400">
            {/* The phone's and tablet's share of what sits in columns on wide screens. */}
            <span className="tabular-nums sm:hidden" aria-hidden="true">{facts.done}/{facts.total} done</span>
            <span className="tabular-nums max-sm:sr-only lg:sr-only">{progressLabel(facts)}</span>
            {owner && <span className="flex min-w-0 items-center gap-1.5 lg:sr-only">{ownerFace}<span className="sr-only">Owner </span><span className="truncate max-sm:sr-only">{owner.name}</span></span>}
            {target && <span className="lg:sr-only">{target}</span>}
            {matching !== null && <span className="font-medium text-brand-300">{matching} matching</span>}
            {issues > 0 && (
              <span className="flex items-center gap-1 whitespace-nowrap text-amber-300">
                <CircleAlert size={13} aria-hidden="true" />{issues} open {issues === 1 ? 'issue' : 'issues'}
              </span>
            )}
            {/* Open, the list right below says it. */}
            {!open && !done && next && (
              <span className="flex min-w-0 max-w-full items-center gap-1 max-lg:basis-full">
                <span className="shrink-0 text-zinc-500">Next</span>
                <span className="truncate text-zinc-300">{next.title}</span>
                {nextDate && <span className={`shrink-0 whitespace-nowrap ${nextLate ? 'text-red-300' : ''}`}>{shortDay(nextDate)}{nextLate && <span className="sr-only">, overdue</span>}</span>}
              </span>
            )}
            {!done && !next && facts.total > 0 && facts.done === facts.total && <span className="text-emerald-300">Everything is done</span>}
          </span>
        </span>
        <span className="hidden shrink-0 items-center gap-5 text-xs text-zinc-400 lg:flex" aria-hidden="true">
          <span className="flex w-36 items-center gap-2 xl:w-44">
            <span className="h-1.5 flex-1 overflow-hidden rounded-full bg-white/[0.06]">
              <span className={`block h-full rounded-full transition-[width] duration-500 motion-reduce:transition-none ${done || percent === 100 ? 'bg-emerald-500' : 'bg-brand-500'}`} style={{ width: `${percent}%` }} />
            </span>
            <span className="w-11 text-right tabular-nums">{facts.done}/{facts.total}</span>
          </span>
          <span className="flex w-20 justify-end">{target || <span className="text-zinc-500">No date</span>}</span>
          <span className="flex w-28 min-w-0 items-center gap-1.5 xl:w-32">
            {owner ? <>{ownerFace}<span className="truncate text-zinc-300">{owner.name}</span></> : <span className="text-zinc-500">No owner</span>}
          </span>
        </span>
      </button>
      {onEdit && <IconButton className="max-sm:hidden" icon={<Pencil />} label={`Edit ${section.name}`} onClick={onEdit} />}
      {/* A phone's folded row keeps its width for the facts. */}
      {onAdd && <IconButton className={open ? undefined : 'max-sm:hidden'} icon={<Plus />} label={`Add task to ${section.name}`} onClick={onAdd} />}
      <Tooltip content={`Open ${PROJECT_SECTION_LABEL.lower}`}>
      <Link
        href={projectSectionHref(section.project_id, section.id)}
        onMouseEnter={warm}
        onFocus={warm}
        aria-label={`Open ${section.name}`}
        className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-zinc-400 transition-colors hover:bg-white/[0.06] hover:text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
      >
        <ArrowRight size={18} aria-hidden="true" />
      </Link>
      </Tooltip>
    </div>
  );
}
