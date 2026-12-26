'use client';

import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import {
  Briefcase, CheckSquare, Clock, DollarSign, FileText, FolderKanban, KeyRound, Layers, LayoutTemplate,
  Megaphone, MessageSquare, RotateCcw, ScrollText, Trash2, UserCircle, UsersRound, type LucideIcon,
} from 'lucide-react';
import { useApp } from '@/lib/store';
import { Header, HeaderBack } from '@/components/layout/Header';
import { Button } from '@/components/ui/Button';
import { toast } from '@/components/ui/Toast';
import { Bone, TabToolbar } from '@/components/projects/TabLayout';
import { EmptyState } from '@/components/ui/EmptyState';
import { FilterButton, FilterOption, FilterSection } from '@/components/ui/FilterButton';
import { ShowMore, SHOW_MORE_STEP } from '@/components/ui/ShowMore';
import { formatAgo } from '@/lib/time-format';
import type { TrashItem } from '@/lib/types';
import { useAuth } from '@/lib/auth-context';
import { isModuleEnabled, type AccessContext } from '@/lib/access-control';
import { TRASH_TABLE_MODULE, type TrashTable } from '@/lib/supabase/trash';
import { PROJECT_SECTION_LABEL } from '@/lib/project-sections';

type Group = 'all' | 'projects' | 'tasks' | 'billing' | 'clients' | 'files' | 'team';

const GROUPS: { key: Group; label: string; types: string[] }[] = [
  { key: 'all', label: 'All', types: [] },
  { key: 'projects', label: 'Projects', types: ['projects', 'initiatives', 'initiative_entries'] },
  { key: 'tasks', label: 'Tasks', types: ['tasks', 'task_comments', 'task_files', 'reminders', 'task_templates'] },
  {
    key: 'billing',
    label: 'Billing',
    types: ['project_time_entries', 'project_invoices', 'invoice_payments', 'project_hourly_rates', 'project_retainers', 'project_retainer_amounts'],
  },
  { key: 'clients', label: 'Clients', types: ['contacts', 'leads', 'lead_interactions', 'lead_proposals', 'lead_fields'] },
  { key: 'files', label: 'Files and portal', types: ['entity_files', 'project_credentials', 'portal_updates', 'portal_update_attachments'] },
  { key: 'team', label: 'Team', types: ['groups'] },
];

const TYPES: Record<string, { label: string; icon: LucideIcon }> = {
  projects: { label: 'Project', icon: FolderKanban },
  initiatives: { label: PROJECT_SECTION_LABEL.singular, icon: Layers },
  initiative_entries: { label: `${PROJECT_SECTION_LABEL.singular} log entry`, icon: ScrollText },
  tasks: { label: 'Task', icon: CheckSquare },
  task_comments: { label: 'Comment', icon: MessageSquare },
  task_files: { label: 'Task file', icon: FileText },
  task_templates: { label: 'Template', icon: LayoutTemplate },
  reminders: { label: 'Reminder', icon: Clock },
  project_credentials: { label: 'Project key', icon: KeyRound },
  entity_files: { label: 'File', icon: FileText },
  portal_updates: { label: 'Portal update', icon: Megaphone },
  portal_update_attachments: { label: 'Portal attachment', icon: FileText },
  contacts: { label: 'Contact', icon: UserCircle },
  leads: { label: 'Lead', icon: Briefcase },
  lead_interactions: { label: 'Lead interaction', icon: MessageSquare },
  lead_proposals: { label: 'Proposal', icon: FileText },
  lead_fields: { label: 'Lead field', icon: Briefcase },
  project_time_entries: { label: 'Time entry', icon: Clock },
  project_invoices: { label: 'Invoice', icon: DollarSign },
  invoice_payments: { label: 'Payment', icon: DollarSign },
  project_hourly_rates: { label: 'Hourly rate', icon: DollarSign },
  project_retainers: { label: 'Retainer', icon: DollarSign },
  project_retainer_amounts: { label: 'Retainer amount', icon: DollarSign },
  groups: { label: 'Group', icon: UsersRound },
};

/** Whether a Trash row's module is on: rows of a switched-off module stay in Trash, out of sight. */
function typeShown(access: AccessContext | null, recordType: string): boolean {
  const mod = TRASH_TABLE_MODULE[recordType as TrashTable];
  return !mod || mod === 'core' || isModuleEnabled(access, mod);
}

/**
 * The tabs for the modules that are on: each keeps only its shown types, and
 * one left with none goes. Every Billing type but time entries is Client
 * invoicing's (none is Team pay's), so with it off the tab holds time entries
 * alone and is named Time; with the portal off, Files is just files.
 */
function groupsFor(access: AccessContext | null): typeof GROUPS {
  return GROUPS.map((g) => ({
    ...g,
    label: g.key === 'billing' && !isModuleEnabled(access, 'billing') ? 'Time'
      : g.key === 'files' && !isModuleEnabled(access, 'portal') ? 'Files'
      : g.label,
    types: g.types.filter((type) => typeShown(access, type)),
  })).filter((g) => g.key === 'all' || g.types.length > 0);
}

export default function TrashPage() {
  // useSearchParams (?group=projects from the Projects page) needs a Suspense boundary.
  return (
    <Suspense fallback={null}>
      <TrashPageContent />
    </Suspense>
  );
}

function TrashPageContent() {
  const searchParams = useSearchParams();
  const { loadTrash, restoreRecord } = useApp();
  const { access } = useAuth();
  const groups = useMemo(() => groupsFor(access), [access]);
  const initialGroup = GROUPS.some((g) => g.key === searchParams.get('group')) ? (searchParams.get('group') as Group) : 'all';
  const [selectedGroup, selectGroup] = useState<Group>(initialGroup);
  // A tab whose module is off falls back to All.
  const group: Group = groups.some((g) => g.key === selectedGroup) ? selectedGroup : 'all';
  const [allItems, setItems] = useState<TrashItem[] | null>(null);
  const items = useMemo(
    () => (allItems === null ? null : allItems.filter((item) => typeShown(access, item.record_type))),
    [allItems, access],
  );
  const [loadFailed, setLoadFailed] = useState(false);
  const [restoring, setRestoring] = useState<string | null>(null);
  const [query, changeQuery] = useState('');
  const [shown, setShown] = useState(SHOW_MORE_STEP);
  // A new type or search starts the list from the top again.
  const setGroup = (next: Group) => { selectGroup(next); setShown(SHOW_MORE_STEP); };
  const setQuery = (next: string) => { changeQuery(next); setShown(SHOW_MORE_STEP); };
  const clearFilters = () => { setGroup('all'); setQuery(''); };

  // The store's functions change identity on every store update; load once on
  // open and after each restore, not on every render.
  const loadTrashRef = useRef(loadTrash);
  useEffect(() => { loadTrashRef.current = loadTrash; });
  const request = useRef(0);
  const [refreshing, setRefreshing] = useState(false);
  const reload = useCallback(async () => {
    const id = ++request.current;
    setRefreshing(true);
    try {
      const next = await loadTrashRef.current();
      if (request.current !== id) return;
      setItems(next);
      setLoadFailed(false);
    } catch {
      // Never show "Trash is empty" for a Trash that failed to load.
      if (request.current === id) setLoadFailed(true);
    } finally {
      if (request.current === id) setRefreshing(false);
    }
  }, []);

  useEffect(() => { void reload(); }, [reload]);

  const restore = async (item: Pick<TrashItem, 'record_type' | 'id' | 'label'>) => {
    if (restoring || refreshing || loadFailed) return;
    setRestoring(item.id);
    try {
      if (await restoreRecord(item.record_type, item.id)) {
        setItems((current) => current?.filter((row) => row.record_type !== item.record_type || row.id !== item.id) ?? null);
        toast('success', `${TYPES[item.record_type]?.label ?? 'Item'} restored`);
      }
    } finally {
      await reload();
      setRestoring(null);
    }
  };

  const search = query.trim().toLowerCase();
  const visible = useMemo(() => {
    const types = groups.find((g) => g.key === group)?.types ?? [];
    return (items ?? []).filter((item) =>
      (types.length === 0 || types.includes(item.record_type))
      && (!search || item.label.toLowerCase().includes(search) || (item.context ?? '').toLowerCase().includes(search)));
  }, [items, groups, group, search]);

  const counts = useMemo(() => {
    const result: Partial<Record<Group, number>> = {};
    for (const g of groups) {
      result[g.key] = (items ?? []).filter((item) => g.types.length === 0 || g.types.includes(item.record_type)).length;
    }
    return result;
  }, [items, groups]);

  // A record whose project is in Trash can come back once its project does.
  const trashedProjects = useMemo(
    () => new Map((items ?? []).filter((item) => item.record_type === 'projects').map((item) => [item.id, item])),
    [items],
  );

  return (
    <div className="animate-fadeIn min-h-screen">
      <Header
        title="Trash"
        subtitle="Find and restore deleted items whenever you need them."
        back={<HeaderBack href="/settings/data">Data settings</HeaderBack>}
      />

      {/* Full width like every app page (Rule 9). */}
      <div className="p-4 lg:p-6">
        <TabToolbar
          search={{ value: query, onChange: setQuery, placeholder: 'Search Trash' }}
          filters={(
            // Seven kinds is more than a segmented control holds: one Filter button (Rule 3).
            <FilterButton activeCount={group === 'all' ? 0 : 1} onClear={() => setGroup('all')} title="Filter Trash" width={300} align="start">
              <FilterSection label="Type">
                {groups.map((g) => (
                  <FilterOption key={g.key} selected={group === g.key} onToggle={() => setGroup(group === g.key ? 'all' : g.key)}>
                    {g.label}{items ? <span className="tabular-nums text-zinc-500">{counts[g.key] ?? 0}</span> : null}
                  </FilterOption>
                ))}
              </FilterSection>
            </FilterButton>
          )}
        />

        {loadFailed && items !== null && (
          <EmptyState compact variant="error" title="Trash needs refreshing before you can restore more items"
            onRetry={refreshing ? undefined : () => void reload()} />
        )}
        {loadFailed && items === null && !refreshing ? (
          <EmptyState
            framed
            variant="error"
            title="Trash could not load"
            description="Nothing has been lost. Check your connection and try again."
            onRetry={() => void reload()}
          />
        ) : items === null ? (
          <div className="glass-card rounded-xl divide-y divide-white/[0.06]" role="status" aria-busy="true" aria-label="Loading Trash">
            {[0, 1, 2, 3].map((n) => (
              <div key={n} className="flex items-center gap-3 px-5 py-4">
                <Bone className="w-8 h-8 rounded-lg" />
                <div className="flex-1 space-y-2">
                  <Bone className="h-3.5 w-1/2" />
                  <Bone className="h-3 w-1/3" />
                </div>
                <Bone className="h-8 w-20 rounded-lg" />
              </div>
            ))}
          </div>
        ) : items.length === 0 ? (
          <EmptyState
            framed
            icon={<Trash2 />}
            title="Trash is empty"
            description="When you delete a project, task, file or anything else, it lands here and you can bring it back."
          />
        ) : (
          <div className="glass-card rounded-xl">
            {visible.length === 0 ? (
              <EmptyState variant="filtered" title="Nothing in Trash matches" onClearFilters={clearFilters} />
            ) : (
              <>
              <ul className="divide-y divide-white/[0.06]">
                {visible.slice(0, shown).map((item) => {
                  const type = TYPES[item.record_type] ?? { label: 'Item', icon: FileText };
                  const Icon = type.icon;
                  // Offer the project's restore only when the project is what blocks it.
                  const parentProject = item.blocker?.startsWith('Restore the project') && item.project_id
                    ? trashedProjects.get(item.project_id) : undefined;
                  return (
                    <li key={`${item.record_type}:${item.id}`} className="flex flex-col gap-3 px-4 py-3 sm:flex-row sm:items-center lg:px-5">
                      <div className="flex items-start gap-3 min-w-0 flex-1">
                        <div className="w-8 h-8 rounded-lg bg-white/[0.06] flex items-center justify-center flex-shrink-0">
                          <Icon size={16} className="text-zinc-400" aria-hidden="true" />
                        </div>
                        <div className="min-w-0">
                          <p className="text-sm font-medium text-white break-words">{item.label}</p>
                          <p className="text-xs text-zinc-400 break-words">
                            {/* A subtask's context already says whose subtask it is. */}
                            {item.record_type === 'tasks' && item.context?.startsWith('Subtask of ')
                              ? item.context
                              : `${type.label}${item.context ? ` in ${item.context}` : ''}`}
                            {' · '}deleted {formatAgo(item.deleted_at, { midSentence: true })}{item.deleted_by_name ? ` by ${item.deleted_by_name}` : ''}
                          </p>
                          {item.blocker && <p className="text-xs text-amber-300 mt-1">{item.blocker}</p>}
                        </div>
                      </div>
                      <div className="flex items-center gap-2 sm:flex-shrink-0">
                        {parentProject ? (
                          <Button
                            size="sm"
                            variant="secondary"
                            icon={<RotateCcw size={14} />}
                            disabled={refreshing || loadFailed || restoring !== null}
                            onClick={() => void restore(parentProject)}
                          >
                            {restoring === parentProject.id ? 'Restoring project' : 'Restore project'}<span className="sr-only"> {parentProject.label}</span>
                          </Button>
                        ) : (
                          <Button
                            size="sm"
                            variant="secondary"
                            icon={<RotateCcw size={14} />}
                            disabled={refreshing || loadFailed || restoring !== null || !!item.blocker}
                            onClick={() => void restore(item)}
                          >
                            {restoring === item.id ? 'Restoring' : 'Restore'}
                            <span className="sr-only"> {type.label.toLowerCase()} {item.label}</span>
                          </Button>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>
              <ShowMore shown={Math.min(shown, visible.length)} total={visible.length} onMore={() => setShown((n) => n + SHOW_MORE_STEP)} noun="items" className="border-t border-white/[0.06]" />
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
