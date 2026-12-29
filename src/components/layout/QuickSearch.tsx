'use client';

import { useCallback, useEffect, useId, useMemo, useState, type ComponentType } from 'react';
import { useRouter } from 'next/navigation';
import { FolderKanban, Inbox, ListTodo, Search, UserCircle, Users } from 'lucide-react';
import Modal from '@/components/ui/Modal';
import { GroupLabel } from '@/components/ui/GroupLabel';
import { useApp } from '@/lib/store';
import { useAuth } from '@/lib/auth-context';
import { demoQuickSearch } from '@/lib/demo-quick-search';
import { useDemo } from '@/lib/demo-context';
import { useProjectSectionNames } from '@/components/project-sections/useProjectSectionNames';
import {
  emptyQuickSearchResult,
  flattenQuickSearch,
  quickSearchTerm,
  stepQuickSearch,
  QUICK_SEARCH_GROUPS,
  QUICK_SEARCH_LABELS,
  type QuickSearchGroup,
  type QuickSearchResult,
} from '@/lib/quick-search';

/** The window event the sidebar's Search row sends to open this dialog. */
export const OPEN_QUICK_SEARCH_EVENT = 'open-quick-search';

export function openQuickSearch() {
  window.dispatchEvent(new Event(OPEN_QUICK_SEARCH_EVENT));
}

/** The same icons the sidebar gives each area. */
const GROUP_ICONS: Record<QuickSearchGroup, ComponentType<{ size?: number; className?: string; 'aria-hidden'?: boolean }>> = {
  tasks: ListTodo,
  projects: FolderKanban,
  people: Users,
  contacts: UserCircle,
  emails: Inbox,
};

const DEBOUNCE_MS = 150;

type State =
  | { kind: 'idle' }
  | { kind: 'loading'; query: string }
  | { kind: 'done'; query: string; result: QuickSearchResult }
  | { kind: 'error'; query: string };

/**
 * Quick search (Ctrl K / Cmd K, or Search in the sidebar): one box that finds
 * tasks, projects, people, contacts and email the person may open, grouped,
 * five of each (GET /api/workspace/search). Arrow keys move, Enter opens,
 * Escape closes. Answers are per keystroke and never reused, so they are not
 * kept in the read cache; a newer keystroke aborts the request before it.
 */
export function QuickSearch({ open, onClose }: { open: boolean; onClose: () => void }) {
  const router = useRouter();
  const { isDemoMode } = useDemo();
  const { access } = useAuth();
  const { tasks, visibleProjects } = useApp();
  const sections = useProjectSectionNames();
  const [query, setQuery] = useState('');
  const [state, setState] = useState<State>({ kind: 'idle' });
  // The last answer stays on screen while the next one loads, so nothing jumps.
  const [shown, setShown] = useState<QuickSearchResult>(emptyQuickSearchResult);
  const [active, setActive] = useState(-1);
  const listId = useId();
  const optionId = (index: number) => `${listId}-option-${index}`;

  const q = quickSearchTerm(query);
  const demo = useMemo(() => open && isDemoMode ? demoQuickSearch(q, access, visibleProjects, tasks, sections) : null,
    [q, access, visibleProjects, tasks, sections, open, isDemoMode]);
  const result = demo ?? shown;
  const rows = useMemo(() => flattenQuickSearch(result), [result]);

  // Keep the old rows in place while the next answer loads, but never let
  // a key or click open a result for a different term, even before the effect.
  const current = state.kind === 'done' && state.query === q && state.result === result;

  // A fresh box each time it opens.
  useEffect(() => {
    if (open) return;
    setQuery('');
    setState({ kind: 'idle' });
    setShown(emptyQuickSearchResult());
    setActive(-1);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    if (demo) {
      setState({ kind: 'done', query: q, result: demo });
      setActive(flattenQuickSearch(demo).length ? 0 : -1);
      return;
    }
    if (!q) {
      setState({ kind: 'idle' });
      setShown(emptyQuickSearchResult());
      setActive(-1);
      return;
    }
    const controller = new AbortController();
    setState({ kind: 'loading', query: q });
    const timer = setTimeout(async () => {
      try {
        const response = await fetch(`/api/workspace/search?q=${encodeURIComponent(q)}`, { signal: controller.signal });
        if (!response.ok) throw new Error(`search ${response.status}`);
        const body = await response.json() as { data?: QuickSearchResult };
        const result = { ...emptyQuickSearchResult(), ...body.data };
        if (controller.signal.aborted) return;
        setShown(result);
        setActive(flattenQuickSearch(result).length ? 0 : -1);
        setState({ kind: 'done', query: q, result });
      } catch (error) {
        if (controller.signal.aborted) return;
        console.error('[search] failed:', error);
        setShown(emptyQuickSearchResult());
        setActive(-1);
        setState({ kind: 'error', query: q });
      }
    }, DEBOUNCE_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [q, open, demo]);

  // Keep the highlighted row in view as the arrows move.
  useEffect(() => {
    if (active < 0) return;
    document.getElementById(optionId(active))?.scrollIntoView({ block: 'nearest' });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- optionId is derived from the stable listId
  }, [active]);

  const go = useCallback((href: string) => {
    onClose();
    router.push(href);
  }, [onClose, router]);

  const onKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (!current) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      setActive((current) => stepQuickSearch(current, rows.length, event.key === 'ArrowDown' ? 1 : -1));
    } else if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
      const row = rows[active];
      if (!row) return;
      event.preventDefault();
      go(row.hit.href);
    }
  };

  const nothing = current && rows.length === 0;
  const line = !q
      ? isDemoMode ? 'Type to find demo tasks and projects.' : 'Type to find tasks, projects, people, contacts and email.'
      : state.kind === 'error'
        ? 'Search did not work. Check your connection and type again.'
        : nothing
          ? `Nothing matches "${q}".`
          // The first answer is on its way; later ones load behind the rows already shown.
          // No dots: busy labels are bare words (DESIGN.md Rule 12).
          : state.kind === 'loading' && rows.length === 0
            ? 'Searching'
            : null;

  let index = -1;
  return (
    <Modal isOpen={open} onClose={onClose} title="Quick search" size="lg">
      <div className="space-y-3">
        <div className="relative">
          <Search size={16} aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-zinc-500" />
          <input
            autoFocus
            type="text"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={onKeyDown}
            placeholder={isDemoMode ? 'Search demo tasks and projects' : 'Search tasks, projects, people and email'}
            aria-label="Search"
            role="combobox"
            aria-autocomplete="list"
            aria-expanded={rows.length > 0}
            aria-controls={listId}
            aria-activedescendant={current && active >= 0 ? optionId(active) : undefined}
            autoComplete="off"
            spellCheck={false}
            enterKeyHint="go"
            // 16px on phones so the browser never zooms in (DESIGN.md Rule 23).
            className="w-full rounded-lg border border-input-border bg-input-bg py-[7px] pl-9 pr-3 text-base text-input-text outline-none transition-all duration-150 placeholder:text-input-text-placeholder hover:border-input-border-hover focus:border-input-border-focus focus:ring-2 focus:ring-input-ring sm:text-sm"
          />
        </div>

        {line && <p className="px-1 text-sm text-zinc-400" role="status">{line}</p>}

        {rows.length > 0 && q && (
          <div
            id={listId}
            role="listbox"
            aria-label="Results"
            aria-busy={!current || undefined}
            className={`max-h-[55dvh] space-y-3 overflow-y-auto transition-opacity motion-reduce:transition-none ${!current ? 'opacity-70' : ''}`}
          >
            {QUICK_SEARCH_GROUPS.filter((group) => result[group].length > 0).map((group) => {
              const Icon = GROUP_ICONS[group];
              const labelId = `${listId}-${group}`;
              return (
                <div key={group} role="group" aria-labelledby={labelId}>
                  <GroupLabel id={labelId} className="mb-1 px-2">{QUICK_SEARCH_LABELS[group]}</GroupLabel>
                  {result[group].map((hit) => {
                    index += 1;
                    const at = index;
                    const selected = current && at === active;
                    return (
                      <div
                        key={`${group}:${hit.id}`}
                        id={optionId(at)}
                        role="option"
                        aria-selected={selected}
                        aria-disabled={!current || undefined}
                        onMouseMove={() => { if (current && !selected) setActive(at); }}
                        onMouseDown={(event) => event.preventDefault()}
                        onClick={current ? () => go(hit.href) : undefined}
                        className={`flex items-center gap-3 rounded-lg px-2 py-2 transition-colors ${current ? 'cursor-pointer' : 'cursor-wait'} ${selected ? 'bg-white/[0.06]' : ''}`}
                      >
                        <Icon size={16} aria-hidden={true} className={selected ? 'shrink-0 text-brand-300' : 'shrink-0 text-zinc-500'} />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-sm text-zinc-200">{hit.title || 'Untitled'}</span>
                          {hit.detail && <span className={`${group === 'tasks' ? 'line-clamp-3 wrap-anywhere' : 'block truncate'} text-xs text-zinc-500`}>{hit.detail}</span>}
                        </span>
                      </div>
                    );
                  })}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </Modal>
  );
}
